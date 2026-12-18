"""Agent 主循环：把一条用户消息跑成"模型 ↔ 工具"的若干步，边跑边把事件推给界面，并把历史落盘。

历史（conv["messages"]）使用 Anthropic Messages 的规范格式，并且只增不改：
助手消息原样保存、原样回传；会变化的"学生状态"作为用户消息里的独立文本块注入。
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any, AsyncIterator

from . import context, prompts, storage, tools
from .config import PRODUCT_MODE, get_settings
from .providers import ProviderError, make_provider

MAX_IMAGES = 3
IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"}

CHECKIN_TEXT = "【今日签到】"
IMAGE_ONLY_TEXT = "（只发了图片，没有附文字）"

_runs: dict[str, "Run"] = {}


class Run:
    def __init__(self) -> None:
        self.queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        self.cancel = asyncio.Event()
        self.task: asyncio.Task | None = None


def is_running(cid: str) -> bool:
    r = _runs.get(cid)
    return bool(r and r.task and not r.task.done())


def stop(cid: str) -> bool:
    r = _runs.get(cid)
    if r and r.task and not r.task.done():
        r.cancel.set()
        return True
    return False


def _preview_input(name: str, args: Any) -> Any:
    """存进界面回放记录里的工具入参：大段内容（页面源码）只留长度。"""
    if not isinstance(args, dict):
        return args
    out = {}
    for k, v in args.items():
        if isinstance(v, str) and len(v) > 600:
            out[k] = v[:200] + f" …（共 {len(v)} 字符）"
        elif k == "edits" and isinstance(v, list):
            out[k] = [{"old": str(e.get("old", ""))[:120], "new": str(e.get("new", ""))[:120]} for e in v[:8] if isinstance(e, dict)]
        else:
            out[k] = v
    return out


class Recorder:
    """把流式事件整理成界面回放用的条目（与前端的渲染逻辑一一对应）。"""

    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        self.step_start = 0
        self.usage = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "steps": 0}

    def begin_step(self) -> None:
        self.step_start = len(self.items)

    def on(self, etype: str, data: dict[str, Any]) -> None:
        items = self.items
        if etype in ("text", "thinking"):
            if items and items[-1]["type"] == etype:
                items[-1]["text"] += data.get("text", "")
            else:
                items.append({"type": etype, "text": data.get("text", "")})
        elif etype == "tool_start":
            items.append({"type": "tool", "id": data.get("id"), "name": data.get("name"), "status": "running"})
        elif etype == "tool_call":
            it = self._tool(data.get("id"))
            if it is None:
                it = {"type": "tool", "id": data.get("id"), "name": data.get("name"), "status": "running"}
                items.append(it)
            it["input"] = _preview_input(data.get("name", ""), data.get("input"))
        elif etype == "tool_result":
            it = self._tool(data.get("id"))
            if it is not None:
                it.update(status="error" if data.get("is_error") else "ok", result=data.get("preview", ""), ms=data.get("ms"))
        elif etype == "server_tool":
            if data.get("phase") == "input":
                for it in reversed(items):
                    if it["type"] == "server_tool" and it.get("id") == data.get("id"):
                        it["input"] = data.get("input")
                        break
            else:
                items.append({"type": "server_tool", "id": data.get("id"), "name": data.get("name"), "label": data.get("label")})
        elif etype == "citation":
            if items and items[-1]["type"] == "text":
                cites = items[-1].setdefault("citations", [])
                if not any(c.get("url") == data.get("url") for c in cites):
                    cites.append({"url": data.get("url"), "title": data.get("title")})
        elif etype == "artifact_check":
            for it in reversed(items):
                if it["type"] == "artifact" and it.get("id") == data.get("id"):
                    it["check"] = {"status": data.get("status"), "errors": data.get("errors"), "warnings": data.get("warnings")}
                    break
        elif etype in ("sources", "component", "artifact", "notice", "error"):
            items.append({"type": etype, **data})
        elif etype == "reset_partial":
            del items[self.step_start:]
        elif etype == "usage":
            for k in ("input", "output", "cache_read", "cache_write"):
                self.usage[k] += int(data.get(k) or 0)
            self.usage["steps"] += 1

    def _tool(self, tid: Any) -> dict[str, Any] | None:
        for it in reversed(self.items):
            if it["type"] == "tool" and it.get("id") == tid:
                return it
        return None


def _dangling_tool_results(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """上一轮如果在“模型已发出工具调用、结果还没写回”时被打断（进程重启、异常），历史末尾会留下没有结果的 tool_use。
    下一次请求前必须给它们补上 tool_result，否则模型接口会拒绝整个请求。"""
    if not messages or messages[-1].get("role") != "assistant" or not isinstance(messages[-1].get("content"), list):
        return []
    return [{"type": "tool_result", "tool_use_id": b["id"], "is_error": True, "content": "上一轮被中断，这个工具没有执行。"}
            for b in messages[-1]["content"] if b.get("type") == "tool_use" and b.get("id")]


def _user_content(text: str, images: list[dict[str, Any]], ctx_text: str | None,
                  pending: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    content: list[dict[str, Any]] = list(pending or [])  # tool_result 必须排在这条用户消息的最前面
    if ctx_text:
        content.append({"type": "text", "text": ctx_text})
    for img in images:
        content.append({"type": "image", "source": {"type": "base64", "media_type": img["media_type"], "data": img["data"]}})
    content.append({"type": "text", "text": text})
    return content


def clean_images(raw: Any) -> list[dict[str, Any]]:
    out = []
    for img in (raw or [])[:MAX_IMAGES]:
        if not isinstance(img, dict):
            continue
        mt, data = img.get("media_type"), img.get("data")
        if mt in IMAGE_TYPES and isinstance(data, str) and 100 < len(data) < 7_000_000:
            out.append({"media_type": mt, "data": data})
    return out


def start(uid: str, conv: dict[str, Any], text: str, *, kind: str, images: list[dict[str, Any]], origin: str,
          channel: str | None = None) -> Run:
    run = Run()
    _runs[conv["id"]] = run
    run.task = asyncio.get_running_loop().create_task(_run(run, uid, conv, text, kind, images, origin, channel))
    return run


async def events(run: Run) -> AsyncIterator[dict[str, Any]]:
    while True:
        ev = await run.queue.get()
        if ev is None:
            return
        yield ev


def _clock_line() -> str:
    """正式产品页用：让 Coco 知道现在大概几点（精确到小时，避免每分钟都让提示词缓存失效）。"""
    from datetime import datetime
    h = datetime.now().hour
    part = ("凌晨" if h < 5 else "早上" if h < 9 else "上午" if h < 12 else "中午" if h < 14 else
            "下午" if h < 18 else "晚上" if h < 23 else "深夜")
    return f"现在的时间：大约{part} {h} 点多（本地时间）。"


_log = logging.getLogger("uvicorn.error")


def _error_for_user(message: str, hint: str, retryable: bool, transient: bool = False) -> dict[str, Any]:
    """出错时发给界面的内容。本机调试原样给，方便排查；产品模式只给用户看得懂的话，原始信息写进服务器日志。

    transient：一会儿就可能好的错误（超时、断线、限流、服务端 5xx），提示用户重试。
    """
    if not PRODUCT_MODE:
        out: dict[str, Any] = {"message": message, "hint": hint}
        if retryable:
            out["retryable"] = True
        return out
    _log.warning("对话出错：%s｜%s", message, hint)
    if transient:
        return {"message": "Coco 这会儿有点忙，没能回复。", "hint": "点“重试”再发一次。", "retryable": True}
    return {"message": "Coco 这边出了点问题，没能回复。", "hint": "稍后再试一次；一直这样的话，告诉网站的维护者。", "retryable": retryable}


async def _run(run: Run, uid: str, conv: dict[str, Any], text: str, kind: str, images: list[dict[str, Any]], origin: str,
               channel: str | None = None) -> None:
    rec = Recorder()
    settings = get_settings()
    turn = {"role": "assistant", "ts": storage.now_iso(), "items": rec.items, "usage": rec.usage, "model": ""}

    async def emit(etype: str, data: dict[str, Any]) -> None:
        rec.on(etype, data)
        await run.queue.put({"type": etype, **data})

    stop_reason = "end_turn"
    try:
        try:
            provider = make_provider(settings)
        except ProviderError as e:
            await emit("error", _error_for_user(e.message, e.hint, False))
            stop_reason = "error"
            return
        turn["model"] = provider.label()
        messages: list[dict[str, Any]] = conv["messages"]
        retry = kind == "retry" and bool(messages) and messages[-1].get("role") == "user"
        dropped_images = False
        inject = False
        if kind == "retry" and not retry and not text.strip():
            await emit("error", {"message": "没有可以重试的请求。", "hint": "上一条消息已经有了完整的回复，直接发新消息即可。"})
            stop_reason = "error"
            return
        if not retry:
            ctx_text = context.build(uid, conv, settings, provider.name)
            h = context.digest(ctx_text)
            inject = h != conv.get("ctx_hash")
            conv["ctx_hash"] = h
            if images and not provider.supports_images:
                images, dropped_images = [], True
            messages.append({"role": "user", "content": _user_content(text, images, ctx_text if inject else None,
                                                                      _dangling_tool_results(messages))})
            conv["display"].append({"role": "user", "ts": storage.now_iso(), "text": text, "kind": kind, "images": len(images)})
            if conv.get("title") in ("", "新对话"):
                conv["title"] = ("签到 " + storage.today_str()) if kind == "checkin" else (text.strip().splitlines()[0][:28] if text.strip() else "新对话")
        conv["display"].append(turn)
        conv["provider"] = provider.name
        storage.save_conversation(uid, conv)
        await emit("start", {"conversation_id": conv["id"], "title": conv["title"], "model": provider.label()})
        if dropped_images:
            await emit("notice", {"text": "我这边暂时看不了图片，这条消息里的图片没有发出去。可以把题目打成文字发给我。" if PRODUCT_MODE else
                                  "当前接入的模型接口不支持图片，这条消息里的图片没有发给模型。可以把题目打成文字，"
                                  "或在“设置”里换用支持图片的模型（OpenAI 兼容接口可打开“支持图片输入”）。"})

        system = prompts.build_system(channel)
        if channel == "app":
            system += "\n\n" + _clock_line()
        tool_defs = tools.tool_defs(settings, provider.name)
        ctx = tools.ToolContext(uid=uid, conv=conv, settings=settings, origin=origin, emit=emit, provider=provider.name,
                                tool_images=bool(getattr(provider, "tool_images", False)))
        max_steps = int(settings.get("max_iterations") or 24)
        truncated_rounds = 0

        for step in range(max_steps):
            if run.cancel.is_set():
                stop_reason = "stopped"
                break
            rec.begin_step()
            call = asyncio.ensure_future(provider.stream_turn(system=system, messages=messages, tools=tool_defs, conv=conv, emit=emit))
            waiter = asyncio.ensure_future(run.cancel.wait())
            done, _ = await asyncio.wait({call, waiter}, return_when=asyncio.FIRST_COMPLETED)
            if call not in done:  # 用户点了停止：丢弃这一步尚未完成的输出
                call.cancel()
                try:
                    await call
                except (asyncio.CancelledError, Exception):  # noqa: BLE001
                    pass
                await emit("notice", {"text": "已停止。"})
                stop_reason = "stopped"
                break
            waiter.cancel()
            result = call.result()  # ProviderError 等异常在这里抛出，由外层统一处理

            for n in result.notices:
                await emit("notice", {"text": n})
            if result.container_id:
                conv["container_id"] = result.container_id
            await emit("usage", {**result.usage, "model": result.model, "step": step + 1})
            content = result.content
            invalid = {b["id"]: b.pop("_invalid_json") for b in content if b.get("type") == "tool_use" and "_invalid_json" in b}
            sr = result.stop_reason
            stop_reason = sr

            if sr == "refusal":
                # 拒答可能把一个 tool_use 截在半截：这些块不能留在历史里（否则下一次请求会因缺少 tool_result 而失败）
                content = [b for b in content if b.get("type") != "tool_use"]
                cat = (result.stop_details or {}).get("category")
                await emit("notice", {"text": "模型的安全策略拒绝了这次请求" + (f"（类别：{cat}）" if cat else "") + "。可以换一种问法，或新建对话。"})
                if content:
                    messages.append({"role": "assistant", "content": content})
                elif messages and messages[-1].get("role") == "user" and not retry:
                    messages.pop()  # 没有任何输出：把这条被拒的消息从历史里拿掉，避免后续请求继续被拒
                    if inject:
                        conv["ctx_hash"] = ""  # 学生状态是随这条消息注入的，一起撤掉了：下一条消息要重新注入
                break

            if not content:
                await emit("notice", {"text": "模型这一步没有返回内容。"})
                break
            messages.append({"role": "assistant", "content": content})
            storage.save_conversation(uid, conv)

            if sr == "pause_turn":  # 服务端工具（联网搜索）达到单次迭代上限：原样追加后重发即可继续
                continue
            tool_uses = [b for b in content if b.get("type") == "tool_use"]
            if sr == "model_context_window_exceeded":
                await emit("notice", {"text": "对话长度超过了模型的上下文上限。请新建一个对话继续（档案、目标和页面都会保留）。"})
                if tool_uses:
                    messages.pop()
                break
            if sr == "max_tokens":
                if not tool_uses:
                    await emit("notice", {"text": "回答达到单次输出上限被截断了。可以说“继续”让我接着写。"})
                    break
                truncated_rounds += 1
                results = []
                for tu in tool_uses:
                    await emit("tool_call", {"id": tu["id"], "name": tu["name"], "input": tu.get("input")})
                    msg = ("输出达到长度上限，工具参数被截断，工具没有执行。请把内容拆小后重试："
                           "页面先写核心部分并保持精简，其余内容之后用 update_artifact 补充。")
                    results.append({"type": "tool_result", "tool_use_id": tu["id"], "is_error": True, "content": msg})
                    await emit("tool_result", {"id": tu["id"], "name": tu["name"], "is_error": True, "preview": msg})
                messages.append({"role": "user", "content": results})
                storage.save_conversation(uid, conv)
                if truncated_rounds >= 2:
                    await emit("notice", {"text": "连续两次因输出过长被截断，已停止。可以让我把内容拆成几部分来做。"})
                    break
                continue
            if not tool_uses:
                break

            results = []
            for tu in tool_uses:
                tid, name, args = tu["id"], tu["name"], tu.get("input")
                await emit("tool_call", {"id": tid, "name": name, "input": args})
                t0 = time.monotonic()
                if run.cancel.is_set():
                    res = tools.ToolResult("用户中止了这一轮，工具没有执行。", is_error=True)
                elif tid in invalid:
                    res = tools.ToolResult(json.dumps({"INVALID_JSON": invalid[tid]}, ensure_ascii=False), is_error=True)
                else:
                    res = await tools.execute(ctx, name, args)
                block: dict[str, Any] = {"type": "tool_result", "tool_use_id": tid, "content": res.blocks(getattr(provider, "tool_images", False))}
                if res.is_error:
                    block["is_error"] = True
                results.append(block)
                await emit("tool_result", {"id": tid, "name": name, "is_error": res.is_error, "preview": res.text[:3000],
                                           "ms": int((time.monotonic() - t0) * 1000), "images": len(res.images)})
            messages.append({"role": "user", "content": results})
            storage.save_conversation(uid, conv)
        else:
            stop_reason = "max_steps"
            await emit("notice", {"text": f"这一轮已经执行了 {max_steps} 步，先停在这里。可以让我继续。"})
    except ProviderError as e:
        stop_reason = "error"
        await emit("error", _error_for_user(e.message, e.hint, True, e.retryable))
    except asyncio.CancelledError:
        stop_reason = "stopped"
        raise
    except Exception as e:  # noqa: BLE001 - 任何未预料的错误都要让界面看到，而不是静默卡住
        stop_reason = "error"
        await emit("error", _error_for_user("服务器内部错误。", f"{type(e).__name__}: {str(e)[:400]}", True))
    finally:
        turn["stop_reason"] = stop_reason
        try:
            storage.save_conversation(uid, conv)
        except Exception:  # noqa: BLE001
            pass
        await run.queue.put({"type": "done", "stop_reason": stop_reason, "title": conv.get("title", ""), "usage": rec.usage,
                             "conversation_id": conv["id"]})
        await run.queue.put(None)
        if _runs.get(conv["id"]) is run:
            _runs.pop(conv["id"], None)
