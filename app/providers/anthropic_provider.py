"""Claude（Anthropic 官方 SDK）。

要点：
- 流式输出；自适应思考（adaptive thinking）+ effort；系统提示词与历史走提示缓存；
- 助手消息原样保存、原样回传（包括 thinking 块的签名、服务端工具块、fallback 块）；
- 服务端联网搜索 / 抓取工具；安全分类器拒答时由服务端自动换模型重试（fallbacks）；
- 调试时会中途改提示词，所以让服务端在"历史前缀变了"时丢弃旧的思考块而不是报错。
经第三方中转（自定义 base_url）时，上述 beta 能力默认全部关闭，只保留最通用的请求形状。
"""
from __future__ import annotations

import copy
import re
from typing import Any

import anthropic

from .base import Emit, ProviderError, TurnResult

FALLBACK_BETA = "server-side-fallback-2026-07-01"
BINDING_BETA = "thinking-binding-controls-2026-08-01"
# 官方文档建议默认开启服务端 fallbacks 的模型
FALLBACK_MODELS = ("claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5")
SERVER_TOOL_NAMES = {"web_search": "联网搜索", "web_fetch": "读取网页", "code_execution": "整理搜索结果",
                     "bash_code_execution": "整理搜索结果", "text_editor_code_execution": "整理搜索结果"}
NO_CREDENTIALS_HINT = ("在本机终端运行 `ant auth login` 登录 Claude Console（不需要手动创建 Key），或在“设置”里填 Anthropic API Key"
                       "（也可以设环境变量 ANTHROPIC_API_KEY 后重启）。只想先看看界面的话，把“设置 → 提供方”切到“离线演示”。")


def dump_block(block: Any) -> dict[str, Any]:
    """与 SDK 自己回传历史时用的序列化方式保持一致，保证回传内容与收到的逐字段相同。"""
    return block.model_dump(exclude_unset=True, mode="json", by_alias=True, exclude=getattr(block, "__api_exclude__", None))


def clean_for_replay(content: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """中途发生过 fallback 的回合：最后一个 fallback 块之前的 thinking / tool_use 等要去掉，fallback 块本身保留在原位。"""
    last = max((i for i, b in enumerate(content) if b.get("type") == "fallback"), default=-1)
    if last < 0:
        return content
    paired = {b.get("tool_use_id") for b in content if str(b.get("type", "")).endswith("_tool_result")}
    out = []
    for i, b in enumerate(content):
        t = b.get("type")
        if i < last:
            if t in ("thinking", "redacted_thinking", "tool_use"):
                continue
            if t == "server_tool_use" and b.get("id") not in paired:
                continue
            if t not in ("text", "fallback", "server_tool_use") and not str(t).endswith("_tool_result"):
                continue
        out.append(b)
    return out


def strip_thinking(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for m in messages:
        if m.get("role") == "assistant" and isinstance(m.get("content"), list):
            kept = [b for b in m["content"] if b.get("type") not in ("thinking", "redacted_thinking")]
            out.append({**m, "content": kept or [{"type": "text", "text": "（略）"}]})
        else:
            out.append(m)
    return out


class AnthropicProvider:
    name = "anthropic"
    supports_images = True
    tool_images = True

    def __init__(self, settings: dict[str, Any]):
        self.s = settings
        kwargs: dict[str, Any] = {}
        if settings.get("anthropic_api_key"):
            kwargs["api_key"] = settings["anthropic_api_key"]
        if settings.get("anthropic_base_url"):
            kwargs["base_url"] = settings["anthropic_base_url"]
        # 不传 api_key 时，SDK 会自己解析环境变量或 `ant auth login` 的登录态
        self.client = anthropic.AsyncAnthropic(**kwargs)
        self.custom_base = bool(settings.get("anthropic_base_url"))
        # official=True 才会发送官方接口独有的字段（服务端搜索工具、自动缓存、fallbacks、思考块绑定控制、工具参数逐字流式）
        self.official = not self.custom_base or bool(settings.get("anthropic_full_features"))
        self.model = settings.get("anthropic_model") or "claude-opus-5-5"
        # 被接口以 400 拒绝过的可选能力：本实例之后的请求不再带（设置一变就会新建实例，重新探测）
        self.disabled: set[str] = set()

    def label(self) -> str:
        return self.model + ("（经自定义地址）" if self.custom_base else "")

    # ---------------------------------------------------------------- 请求
    def _features(self) -> set[str]:
        """这次请求要带哪些可选能力。official=False（第三方中转）时只保留最通用的几项。"""
        s = self.s
        feats = {"system_cache"}
        if not self.model.startswith("claude-haiku-4-5"):  # 唯一还在用 budget_tokens 的现役模型：直接不开思考
            feats |= {"thinking", "effort"}
        if self.official:
            feats.add("auto_cache")
            if s.get("eager_tool_streaming", True):
                feats.add("eager")
            if s.get("web_search", True):
                feats.add("server_tools")
            if s.get("thinking_drop_on_edit", True) and "thinking" in feats:
                feats.add("binding")
            if s.get("refusal_fallback", True) and self.model.startswith(FALLBACK_MODELS):
                feats.add("fallback")
        return feats - self.disabled

    def _params(self, system: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]], conv: dict[str, Any],
                feats: set[str]) -> dict[str, Any]:
        s = self.s
        tool_params: list[dict[str, Any]] = []
        for t in tools:
            p = {"name": t["name"], "description": t["description"], "input_schema": t["input_schema"]}
            if "eager" in feats:
                p["eager_input_streaming"] = True
            tool_params.append(p)
        if "server_tools" in feats:
            tool_params.append({"type": "web_search_20260318", "name": "web_search", "max_uses": 6})
            tool_params.append({"type": "web_fetch_20260318", "name": "web_fetch", "max_uses": 4})
        sys_block: dict[str, Any] = {"type": "text", "text": system}
        if "system_cache" in feats:
            sys_block["cache_control"] = {"type": "ephemeral"}
        params: dict[str, Any] = {
            "model": self.model,
            "max_tokens": int(s.get("max_tokens") or 64000),
            "system": [sys_block],
            "messages": messages,
            "tools": tool_params,
        }
        betas: list[str] = []
        if "thinking" in feats:
            thinking: dict[str, Any] = {"type": "adaptive", "display": "summarized" if s.get("show_thinking", True) else "omitted"}
            if "binding" in feats:
                thinking["block_binding"] = {"prefix_mismatch_behavior": "drop_block"}
                betas.append(BINDING_BETA)
            params["thinking"] = thinking
        if "effort" in feats:
            params["output_config"] = {"effort": s.get("effort") or "high"}
        if "auto_cache" in feats:
            params["cache_control"] = {"type": "ephemeral"}  # 自动把缓存断点放在最后一个可缓存块上
        if "fallback" in feats:
            params["fallbacks"] = "default"
            betas.append(FALLBACK_BETA)
        if conv.get("container_id") and "server_tools" in feats:
            params["container"] = conv["container_id"]
        if betas:
            params["betas"] = betas
        return params

    def _which_to_drop(self, msg: str, feats: set[str]) -> tuple[str, str] | None:
        """接口用 400 拒绝了某个可选字段：返回 (要去掉的能力, 给用户的说明)。认不出来就返回 None，按普通错误处理。"""
        low = msg.lower()
        if "binding" in feats and "block_binding" in low:
            return "binding", ""
        if "fallback" in feats and "fallback" in low:
            return "fallback", ""
        if "eager" in feats and "eager_input_streaming" in low:
            return "eager", ""
        if "server_tools" in feats and ("web_search" in low or "web_fetch" in low):
            return "server_tools", ("这个账号或接口不支持服务端联网搜索，已自动关闭后继续（涉及时效的信息无法联网核实）。"
                                    "要开通请到 Claude Console 的组织设置里启用 Web search；不需要的话在“设置”里关掉“联网搜索”。")
        if "auto_cache" in feats and re.match(r"\s*cache_control\b", low):
            return "auto_cache", ""
        if "effort" in feats and ("output_config" in low or "effort" in low):
            return "effort", ""
        if "thinking" in feats and "signature" not in low and ("adaptive" in low or re.match(r"\s*thinking\b", low)):
            return "thinking", "这个模型不支持自适应思考，已关闭思考后继续。建议在“设置”里换用默认的 claude-opus-5-5。"
        return None

    async def stream_turn(self, *, system: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]],
                          conv: dict[str, Any], emit: Emit) -> TurnResult:
        msgs = messages
        json_retries = 0
        container_reset = False
        notices: list[str] = []
        for _attempt in range(10):
            feats = self._features()
            params = self._params(system, msgs, tools, conv, feats)
            try:
                return await self._once(params, emit, notices)
            except ValueError as e:
                if "tool parameter JSON" not in str(e):
                    raise
                # 工具参数的 JSON 完全无法解析（开启逐字流式后由客户端负责校验）。此时没有可回答的 tool_use_id，只能重发这一轮。
                json_retries += 1
                if json_retries > 2:
                    raise ProviderError("模型连续三次生成了无法解析的工具参数。", hint="请重试；如果反复出现，可在设置里关闭“工具参数逐字流式”。") from e
                await emit("notice", {"text": "模型生成的工具参数格式有误，正在重试这一步…"})
                await emit("reset_partial", {})
                continue
            except anthropic.BadRequestError as e:
                msg = _err_text(e)
                if conv.get("container_id") and "container" in msg.lower() and not container_reset:
                    conv.pop("container_id", None)  # 搜索用的服务端容器过期了：不带容器 id 重发，服务端会新建一个
                    container_reset = True
                    continue
                drop = self._which_to_drop(msg, feats)
                if drop is not None:
                    self.disabled.add(drop[0])  # 去掉这个字段重试，并记住：之后的请求不再带
                    if drop[0] == "thinking":
                        self.disabled |= {"binding", "effort"}
                    if drop[1] and drop[1] not in notices:
                        notices.append(drop[1])
                    continue
                if "signature" in msg.lower() and "thinking" in msg.lower() and msgs is messages:
                    msgs = strip_thinking(messages)  # 历史里的思考块失效（改过提示词或换过模型）：去掉思考块后重试一次
                    notices.append("历史中的思考内容已失效（通常是因为中途改了提示词或换了模型），本次请求已去掉旧的思考块。")
                    continue
                raise _translate(e) from e
            except anthropic.APIError as e:
                raise _translate(e) from e
            except anthropic.AnthropicError as e:  # 凭据类错误（登录态过期、凭据文件损坏等）不属于 APIError
                raise ProviderError("Claude 的访问凭据不可用。", hint=NO_CREDENTIALS_HINT + " 原始信息：" + str(e)[:300]) from e
            except TypeError as e:
                if "authentication" not in str(e).lower():
                    raise
                # 没有任何凭据时，SDK 在发请求那一刻抛的是 TypeError
                raise ProviderError("还没有配置 Claude 的访问凭据。", hint=NO_CREDENTIALS_HINT) from e
        raise ProviderError("请求多次重试仍未成功。")

    async def _once(self, params: dict[str, Any], emit: Emit, notices: list[str]) -> TurnResult:
        async with self.client.beta.messages.stream(**params) as stream:
            async for event in stream:
                et = event.type
                if et == "text":
                    await emit("text", {"text": event.text})
                elif et == "thinking":
                    await emit("thinking", {"text": event.thinking})
                elif et == "content_block_start":
                    cb = event.content_block
                    if cb.type == "tool_use":
                        await emit("tool_start", {"id": cb.id, "name": cb.name})
                    elif cb.type == "server_tool_use":
                        await emit("server_tool", {"id": cb.id, "name": cb.name, "label": SERVER_TOOL_NAMES.get(cb.name, cb.name), "phase": "start"})
                    elif cb.type == "fallback":
                        await emit("notice", {"text": "这一步被安全分类器拦下，已由服务端自动换用备用模型继续。"})
                elif et == "input_json":
                    await emit("tool_input", {"delta": event.partial_json})
                elif et == "citation":
                    c = event.citation
                    url = getattr(c, "url", None)
                    if url:
                        await emit("citation", {"url": url, "title": getattr(c, "title", None) or url})
                elif et == "content_block_stop":
                    cb = event.content_block
                    if cb.type == "server_tool_use":
                        await emit("server_tool", {"id": cb.id, "name": cb.name, "label": SERVER_TOOL_NAMES.get(cb.name, cb.name),
                                                   "phase": "input", "input": cb.input if isinstance(cb.input, dict) else {}})
                    elif cb.type == "web_search_tool_result":
                        items = cb.content if isinstance(cb.content, list) else []
                        results = [{"title": getattr(r, "title", ""), "url": getattr(r, "url", "")} for r in items if getattr(r, "url", None)]
                        if results:
                            await emit("sources", {"results": results[:8]})
                        elif not isinstance(cb.content, list):
                            await emit("notice", {"text": f"联网搜索没有成功（{getattr(cb.content, 'error_code', '未知原因')}）。"})
                    elif cb.type == "web_fetch_tool_result":
                        url = getattr(cb.content, "url", None)
                        if url:
                            await emit("sources", {"results": [{"title": url, "url": url}]})
            message = await stream.get_final_message()

        if message.stop_reason is None:
            # 流正常关闭了，却始终没有收到带 stop_reason 的结束事件：连接在中途被掐断（多见于不稳定的网络或中转服务）。
            # SDK 此时会把已收到的半截内容当作完整消息返回，绝不能把它写进历史，更不能执行里面的工具调用。
            raise ProviderError("模型的回答在中途断开了。", hint="多半是网络或中转服务不稳定。已经显示出来的半截内容不会保存，点“重试”再来一次。", retryable=True)
        content = clean_for_replay([dump_block(b) for b in message.content])
        usage = {}
        if message.usage is not None:
            u = message.usage
            usage = {"input": u.input_tokens or 0, "output": u.output_tokens or 0,
                     "cache_read": getattr(u, "cache_read_input_tokens", 0) or 0,
                     "cache_write": getattr(u, "cache_creation_input_tokens", 0) or 0}
        for tr in getattr(message, "input_transformations", None) or []:
            if getattr(tr, "type", "") == "thinking_dropped":
                reason = {"prefix_binding_mismatch": "历史被改动（例如改了提示词）", "model_binding_mismatch": "换了模型",
                          "organization_binding_mismatch": "换了账号"}.get(getattr(tr, "reason", ""), getattr(tr, "reason", ""))
                note = f"服务端丢弃了一部分旧的思考内容（原因：{reason}），不影响继续对话。"
                if note not in notices:
                    notices.append(note)
        details = None
        if message.stop_details is not None:
            details = copy.deepcopy(message.stop_details.model_dump(mode="json", exclude_none=True))
        return TurnResult(
            content=content, stop_reason=message.stop_reason or "end_turn", stop_details=details, usage=usage,
            model=message.model or self.model, container_id=(message.container.id if message.container is not None else None),
            notices=list(notices),
        )


def _err_text(e: Exception) -> str:
    body = getattr(e, "body", None)
    if isinstance(body, dict):
        err = body.get("error")
        if isinstance(err, dict) and err.get("message"):
            return str(err["message"])
    return str(getattr(e, "message", "") or e)


def _err_type(e: Exception) -> str:
    body = getattr(e, "body", None)
    if isinstance(body, dict) and isinstance(body.get("error"), dict):
        return str(body["error"].get("type") or "")
    return ""


def _translate(e: Exception) -> ProviderError:
    msg = _err_text(e)[:500]
    status = getattr(e, "status_code", None)
    etype = _err_type(e)
    if status is not None and status < 400:
        # 流式响应已经开始（HTTP 200）之后服务端才报错：按错误类型说明，已经显示出来的半截内容不会进入历史
        if etype == "overloaded_error":
            return ProviderError("模型服务繁忙（过载），这一步中断了。", hint="稍等一会儿点“重试”。", status=status, retryable=True)
        if etype == "rate_limit_error":
            return ProviderError("请求过于频繁或额度不足，这一步中断了。", hint="稍等片刻再点“重试”。原始信息：" + msg, status=status, retryable=True)
        return ProviderError("模型服务在生成过程中出错，这一步中断了。", hint="点“重试”再来一次。原始信息：" + (etype + "：" if etype else "") + msg,
                             status=status, retryable=True)
    if isinstance(e, anthropic.AuthenticationError):
        return ProviderError("Claude 接口鉴权失败。", status=status,
                             hint="在本机终端运行 `ant auth login` 登录，或在“设置”里填 Anthropic API Key（也可设环境变量 ANTHROPIC_API_KEY）。原始信息：" + msg)
    if isinstance(e, anthropic.PermissionDeniedError):
        return ProviderError("当前账号没有权限使用这个模型或功能。", hint=msg, status=status)
    if isinstance(e, anthropic.NotFoundError):
        return ProviderError("模型名称不对，或该账号下没有这个模型。", hint="检查“设置”里的模型 ID（默认 claude-opus-5-5）。原始信息：" + msg, status=status)
    if isinstance(e, anthropic.RateLimitError):
        return ProviderError("请求过于频繁或额度不足（429）。", hint="稍等片刻再试。原始信息：" + msg, status=status, retryable=True)
    if isinstance(e, anthropic.APITimeoutError):
        return ProviderError("请求超时。", hint="检查网络后重试。", retryable=True)
    if isinstance(e, anthropic.APIConnectionError):
        return ProviderError("连不上模型服务。", hint="检查网络、代理或自定义的接口地址。原始信息：" + msg, retryable=True)
    if isinstance(e, anthropic.BadRequestError):
        hint = msg
        if "prompt is too long" in msg or "context" in msg.lower():
            hint = "对话太长了，请新建一个对话再继续。原始信息：" + msg
        return ProviderError("请求被模型服务拒绝（400）。", hint=hint, status=status)
    if isinstance(e, anthropic.APIStatusError):
        if status and status >= 500:
            return ProviderError(f"模型服务暂时不可用（{status}）。", hint="稍后重试。原始信息：" + msg, status=status, retryable=True)
        return ProviderError(f"模型服务返回错误（{status}）。", hint=msg, status=status)
    return ProviderError("调用模型时出错。", hint=f"{type(e).__name__}: {msg}")
