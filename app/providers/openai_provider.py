"""OpenAI 兼容接口（DeepSeek、通义千问、豆包、智谱、Kimi、自建网关等），使用 openai 官方 SDK 的 chat.completions。

内部历史统一用 Anthropic Messages 的内容块格式保存；这里负责在请求时转换成 chat.completions 的消息格式，
并把流式结果转换回来。思考内容（reasoning_content）只用于界面展示，不进入历史。
"""
from __future__ import annotations

import json
from typing import Any

import httpx
import openai

from .base import Emit, ProviderError, TurnResult

# 两次收到数据之间最多等多久。SDK 默认是 600 秒：上游连接一旦卡住，学生要干等 10 分钟才看到报错。
# 实测 DeepSeek 流式输出（含思考、工具参数）的最长空档不到 20 秒，90 秒足够宽裕。
# 注意：这里必须传纯数字（秒），不能传 httpx.Timeout 对象——新版 openai SDK 内部换成了 httpx2，
# 会拒绝 httpx.Timeout 类型直接抛 TypeError（线上 Vercel 实测踩过这个坑）。数字在所有版本都通用。
STREAM_TIMEOUT = 90.0


class _StalledBeforeOutput(Exception):
    """还没往界面发出任何内容时流就断了 / 超时了：可以安全地整体重试一次。"""

    def __init__(self, cause: BaseException):
        super().__init__(str(cause))
        self.cause = cause


def _stall_error(e: BaseException) -> ProviderError:
    if isinstance(e, httpx.TimeoutException):
        return ProviderError("模型服务长时间没有响应。", hint="可能是网络卡住了，点“重试”再发一次。", retryable=True)
    return ProviderError("和模型服务的连接中断了。", hint=f"点“重试”再发一次。原始信息：{type(e).__name__}", retryable=True)


def to_openai_messages(system: str, messages: list[dict[str, Any]], vision: bool = False) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [{"role": "system", "content": system}]
    for m in messages:
        content = m.get("content")
        if isinstance(content, str):
            out.append({"role": m["role"], "content": content})
            continue
        if m["role"] == "user":
            texts = [b.get("text", "") for b in content if b.get("type") == "text"]
            for b in content:
                if b.get("type") == "tool_result":
                    c = b.get("content")
                    if isinstance(c, list):
                        c = "\n".join(x.get("text", "") for x in c if x.get("type") == "text")
                    out.append({"role": "tool", "tool_call_id": b.get("tool_use_id"), "content": str(c or "")})
            images = [b["source"] for b in content if b.get("type") == "image" and isinstance(b.get("source"), dict)
                      and b["source"].get("type") == "base64"] if vision else []
            joined = "\n\n".join(t for t in texts if t)
            if images:
                parts: list[dict[str, Any]] = [{"type": "text", "text": joined or "（见图片）"}]
                parts += [{"type": "image_url", "image_url": {"url": f"data:{src.get('media_type')};base64,{src.get('data')}"}} for src in images]
                out.append({"role": "user", "content": parts})
            elif texts:
                out.append({"role": "user", "content": joined})
        else:
            text = "".join(b.get("text", "") for b in content if b.get("type") == "text")
            calls = [{"id": b["id"], "type": "function",
                      "function": {"name": b["name"], "arguments": json.dumps(b.get("input") or {}, ensure_ascii=False)}}
                     for b in content if b.get("type") == "tool_use"]
            msg: dict[str, Any] = {"role": "assistant", "content": text or None}
            if calls:
                msg["tool_calls"] = calls
            if text or calls:
                out.append(msg)
    return out


class OpenAIProvider:
    name = "openai"
    supports_images = False
    tool_images = False

    def __init__(self, settings: dict[str, Any]):
        self.s = settings
        self.supports_images = bool(settings.get("openai_vision"))  # 多数兼容接口的文本模型不支持图片，默认关闭
        if not settings.get("openai_model"):
            raise ProviderError("还没有配置模型。", hint="在“设置”里填 OpenAI 兼容接口的地址（base_url）、API Key 和模型名。")
        kwargs: dict[str, Any] = {"timeout": STREAM_TIMEOUT}
        if settings.get("openai_api_key"):
            kwargs["api_key"] = settings["openai_api_key"]
        if settings.get("openai_base_url"):
            kwargs["base_url"] = settings["openai_base_url"]
        try:
            self.client = openai.AsyncOpenAI(**kwargs)
        except Exception as e:
            raise ProviderError("OpenAI 兼容接口初始化失败。",
                                hint=f"请检查 API Key、接口地址和模型名配置。原始信息：{type(e).__name__}: {e}") from e
        self.model = settings["openai_model"]
        self._usage_ok = True

    def label(self) -> str:
        return self.model

    async def stream_turn(self, *, system: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]],
                          conv: dict[str, Any], emit: Emit) -> TurnResult:
        params: dict[str, Any] = {
            "model": self.model,
            "messages": to_openai_messages(system, messages, vision=self.supports_images),
            "stream": True,
            "max_tokens": min(int(self.s.get("max_tokens") or 8192), int(self.s.get("openai_max_tokens") or 8192)),
        }
        if tools:
            params["tools"] = [{"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["input_schema"]}}
                               for t in tools]
        usage_retry = True  # 有些网关不认识 stream_options：去掉后重试一次
        stall_retry = True  # 还没输出任何内容就卡住 / 断开：整体重试一次，学生察觉不到
        while True:
            if self._usage_ok:
                params["stream_options"] = {"include_usage": True}
            else:
                params.pop("stream_options", None)
            try:
                return await self._once(params, emit)
            except _StalledBeforeOutput as e:
                if stall_retry:
                    stall_retry = False
                    continue
                raise _stall_error(e.cause) from e.cause
            except openai.BadRequestError as e:
                if self._usage_ok and usage_retry and "stream_options" in str(e):
                    usage_retry = False
                    self._usage_ok = False
                    continue
                raise _translate(e) from e
            except openai.APIError as e:
                raise _translate(e) from e

    async def _once(self, params: dict[str, Any], emit: Emit) -> TurnResult:
        text_parts: list[str] = []
        calls: dict[int, dict[str, Any]] = {}
        finish = None
        usage: dict[str, Any] = {}
        model = self.model
        show_reasoning = bool(self.s.get("openai_reasoning_field", True)) and bool(self.s.get("show_thinking", True))
        emitted = False  # 是否已经往界面发过内容：发过就不能整体重试（会重复）

        async def out(etype: str, data: dict[str, Any]) -> None:
            nonlocal emitted
            emitted = True
            await emit(etype, data)

        try:
            stream = await self.client.chat.completions.create(**params)
            async for chunk in stream:
                if chunk.model:
                    model = chunk.model
                if chunk.usage is not None:
                    usage = {"input": chunk.usage.prompt_tokens or 0, "output": chunk.usage.completion_tokens or 0}
                    details = getattr(chunk.usage, "prompt_tokens_details", None)
                    if details is not None and getattr(details, "cached_tokens", None):
                        usage["cache_read"] = details.cached_tokens
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = choice.delta
                if delta is not None:
                    reasoning = getattr(delta, "reasoning_content", None) or getattr(delta, "reasoning", None)
                    if reasoning and show_reasoning and isinstance(reasoning, str):
                        await out("thinking", {"text": reasoning})
                    if delta.content:
                        text_parts.append(delta.content)
                        await out("text", {"text": delta.content})
                    for tc in delta.tool_calls or []:
                        slot = calls.setdefault(tc.index, {"id": "", "name": "", "args": ""})
                        if tc.id:
                            slot["id"] = tc.id
                        if tc.function is not None:
                            if tc.function.name:
                                first = not slot["name"]
                                slot["name"] = tc.function.name
                                if first:
                                    await out("tool_start", {"id": slot["id"] or f"call_{tc.index}", "name": slot["name"]})
                            if tc.function.arguments:
                                slot["args"] += tc.function.arguments
                                await out("tool_input", {"delta": tc.function.arguments})
                if choice.finish_reason:
                    finish = choice.finish_reason
        except httpx.TransportError as e:
            # 流式读取中途卡住（ReadTimeout）或连接被断开：SDK 不会把它包装成 openai 的异常，
            # 以前会一路落到“服务器内部错误”。
            if not emitted:
                raise _StalledBeforeOutput(e) from e
            raise _stall_error(e) from e

        content: list[dict[str, Any]] = []
        text = "".join(text_parts)
        if text:
            content.append({"type": "text", "text": text})
        truncated = finish == "length"
        for idx in sorted(calls):
            c = calls[idx]
            try:
                args = json.loads(c["args"]) if c["args"].strip() else {}
                bad = not isinstance(args, dict)
            except ValueError:
                args, bad = {}, True
            block = {"type": "tool_use", "id": c["id"] or f"call_{idx}", "name": c["name"], "input": args if not bad else {}}
            if bad and not truncated:
                block["_invalid_json"] = c["args"][:2000]  # 由 Agent 循环回一条 INVALID_JSON 的 tool_result；该字段不会进入历史
            content.append(block)
        stop = {"stop": "end_turn", "length": "max_tokens", "tool_calls": "tool_use", "function_call": "tool_use",
                "content_filter": "refusal"}.get(finish or "stop", "end_turn")
        if any(b["type"] == "tool_use" for b in content) and stop == "end_turn":
            stop = "tool_use"  # 个别网关在调用工具时也返回 stop
        return TurnResult(content=content, stop_reason=stop, usage=usage, model=model)


def _translate(e: Exception) -> ProviderError:
    msg = str(getattr(e, "message", "") or e)[:500]
    status = getattr(e, "status_code", None)
    if isinstance(e, openai.AuthenticationError):
        return ProviderError("接口鉴权失败。", hint="检查“设置”里的 API Key 和接口地址。原始信息：" + msg, status=status)
    if isinstance(e, openai.NotFoundError):
        return ProviderError("接口地址或模型名不对。", hint="base_url 一般以 /v1 结尾；模型名要与服务商文档一致。原始信息：" + msg, status=status)
    if isinstance(e, openai.RateLimitError):
        return ProviderError("请求过于频繁或余额不足（429）。", hint=msg, status=status, retryable=True)
    if isinstance(e, openai.APITimeoutError):
        return ProviderError("请求超时。", hint="检查网络后重试。", retryable=True)
    if isinstance(e, openai.APIConnectionError):
        return ProviderError("连不上模型服务。", hint="检查网络和接口地址。原始信息：" + msg, retryable=True)
    if isinstance(e, openai.BadRequestError):
        hint = msg
        if "tool" in msg.lower() or "function" in msg.lower():
            hint = "这个模型可能不支持工具调用（function calling），本助手需要支持工具调用的模型。原始信息：" + msg
        return ProviderError("请求被模型服务拒绝（400）。", hint=hint, status=status)
    if isinstance(e, openai.APIStatusError):
        return ProviderError(f"模型服务返回错误（{status}）。", hint=msg, status=status, retryable=bool(status and status >= 500))
    return ProviderError("调用模型时出错。", hint=f"{type(e).__name__}: {msg}")
