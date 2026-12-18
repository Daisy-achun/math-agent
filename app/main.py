"""FastAPI 入口：调试界面、对话流（SSE）、档案 / 目标 / 页面 / 设置 / 提示词等接口。

启动：  python -m app          （或 uvicorn app.main:app --port 8000）
"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse

import asyncio

from . import agent, artifacts, covers, kb, materials, planner, practice, prompts, providers, storage, tools, validator
from .config import PRODUCT_MODE, WEB_DIR, get_settings, product_config_error, public_settings, update_settings

# 在 Vercel 上运行时，内部 rewrite 会把路径变成 /api/index.py/<原始路径>，用 root_path 让路由匹配时剥掉此前缀。
app = FastAPI(title="数学系学习助手", docs_url=None, redoc_url=None,
              root_path="/api/index.py" if os.environ.get("VERCEL") else "")

mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")

CORS_ANY = {"Access-Control-Allow-Origin": "*"}


# ------------------------------------------------------------------ 通用
UID_COOKIE = "ma_uid"


def uid_of(request: Request) -> str:
    # 本机调试：没有 cookie 的都是 default 这一个用户。产品模式：每个浏览器第一次来时由 guard 发一个随机 id。
    raw = request.cookies.get(UID_COOKIE) or getattr(request.state, "new_uid", None) or "default"
    try:
        return storage.safe_id(raw, "uid")
    except ValueError:
        return "default"


def origin_of(request: Request) -> str:
    return f"{request.url.scheme}://{request.headers.get('host') or request.url.netloc}"


# 正式产品模式下不存在的地址（见 config.PRODUCT_MODE）：调试台、挑形象的页面，以及只给调试台用的接口
DEBUG_ONLY_PAGES = ("/debug", "/pets")
DEBUG_ONLY_API = ("/api/settings", "/api/prompts", "/api/tools")
_DEBUG_LINK = re.compile(r'<a\b[^>]*href="/debug"[^>]*>.*?</a>\s*', re.S)  # 产品页上指向调试台的按钮


def _valid_uid(raw: str | None) -> bool:
    try:
        return bool(raw) and storage.safe_id(raw, "uid") == raw and raw != "default"
    except ValueError:
        return False


def _debug_only(path: str) -> bool:
    path = path.rstrip("/") or "/"
    return path in DEBUG_ONLY_PAGES or any(path == p or path.startswith(p + "/") for p in DEBUG_ONLY_API)


def _is_token_endpoint(path: str) -> bool:
    return path.startswith("/api/artifacts/") and (path.endswith("/report") or path.endswith("/store"))


@app.middleware("http")
async def guard(request: Request, call_next):
    """拒绝来自其它来源（包括沙箱页面的 null 来源）的写请求：交互页面里的脚本不能调用主界面的接口。"""
    # TEMP DEBUG（部署调试完即删）：打印作用域信息，定位 Vercel 改写后的路径形状。
    _scope = request.scope
    _hay = (_scope.get("path") or "") + "?" + (_scope.get("query_string") or b"").decode("utf-8", "replace") + "".join(request.headers.values())
    if "__scope_debug__" in _hay:
        return JSONResponse({
            "path": _scope.get("path"), "raw_path": (_scope.get("raw_path") or b"").decode("utf-8", "replace"),
            "root_path": _scope.get("root_path"),
            "query_string": (_scope.get("query_string") or b"").decode("utf-8", "replace"),
            "headers": dict(request.headers),
        })
    path = request.url.path
    if PRODUCT_MODE and _debug_only(path):
        return JSONResponse({"error": "not found"}, status_code=404)
    new_uid = None
    if PRODUCT_MODE and not _valid_uid(request.cookies.get(UID_COOKIE)):
        # 公网上不能让所有人共用 default：每个浏览器一个随机 id，各自的对话、档案、记忆互不可见
        new_uid = request.state.new_uid = "u" + secrets.token_hex(16)
    if path.startswith("/api/") and request.method not in ("GET", "HEAD", "OPTIONS") and not _is_token_endpoint(path):
        origin = request.headers.get("origin")
        if origin is not None:
            host = request.headers.get("host", "")
            if origin == "null" or urlsplit(origin).netloc != host:
                return JSONResponse({"error": "跨来源的请求被拒绝"}, status_code=403)
        ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        is_upload = path == "/api/materials" and request.method == "POST" and ctype == "application/octet-stream"
        if request.headers.get("content-length", "0") not in ("0", "") and ctype != "application/json" and not is_upload:
            return JSONResponse({"error": "请使用 application/json"}, status_code=415)
    response = await call_next(request)
    if new_uid:
        response.set_cookie(UID_COOKIE, new_uid, max_age=400 * 86400, path="/", httponly=True, samesite="lax",
                            secure=request.url.scheme == "https")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response


async def body_json(request: Request) -> dict[str, Any]:
    try:
        data = await request.json()
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(400, "请求体不是合法的 JSON")
    if not isinstance(data, dict):
        raise HTTPException(400, "请求体应为 JSON 对象")
    return data


# ------------------------------------------------------------------ 静态文件
def _static(base: Path, rel: str, *, cors: bool = False, cache: str = "no-cache") -> Response:
    target = (base / rel).resolve()
    if not target.is_file() or not target.is_relative_to(base.resolve()):
        raise HTTPException(404, "not found")
    headers = {"Cache-Control": cache}
    if cors:
        headers.update(CORS_ANY)
    return FileResponse(target, headers=headers)


@app.get("/")
async def index() -> Response:
    """正式产品页。产品模式下去掉指向调试台的按钮。"""
    if PRODUCT_MODE:
        html = (WEB_DIR / "app.html").read_text(encoding="utf-8")
        return HTMLResponse(_DEBUG_LINK.sub("", html), headers={"Cache-Control": "no-cache"})
    return _static(WEB_DIR, "app.html")


@app.get("/debug")
async def debug_console() -> Response:
    """调试台：看工具调用、token、提示词，用来打磨 Agent 的输出。"""
    return _static(WEB_DIR, "index.html")


@app.get("/pets")
async def pet_gallery() -> Response:
    """给 Coco 挑形象：几款候选在各个状态下的样子。"""
    return _static(WEB_DIR, "pets.html")


@app.get("/static/{rel:path}")
async def static_files(rel: str) -> Response:
    return _static(WEB_DIR / "static", rel)


@app.get("/kit/{rel:path}")
async def kit_files(rel: str) -> Response:
    return _static(WEB_DIR / "kit", rel, cors=True)


@app.get("/vendor/{rel:path}")
async def vendor_files(rel: str) -> Response:
    return _static(WEB_DIR / "vendor", rel, cors=True, cache="public, max-age=86400")


@app.get("/favicon.ico")
async def favicon() -> Response:
    svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2563eb"/><text x="32" y="45" font-size="38" text-anchor="middle" fill="#fff" font-family="Georgia,serif" font-style="italic">∑</text></svg>'
    return Response(svg, media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=86400"})


# ------------------------------------------------------------------ 交互页面
@app.get("/artifacts/{aid}")
async def artifact_page(aid: str, request: Request, v: int | None = None) -> Response:
    uid = artifacts.owner_of(aid)
    if not uid:
        raise HTTPException(404, "页面不存在")
    origin = origin_of(request)
    html = artifacts.render_shell(uid, aid, origin, v)
    if html is None:
        raise HTTPException(404, "页面不存在")
    return HTMLResponse(html, headers={"Content-Security-Policy": artifacts.csp_header(origin), "Cache-Control": "no-store"})


@app.get("/artifacts/{aid}/export")
async def artifact_export(aid: str) -> Response:
    uid = artifacts.owner_of(aid)
    html = artifacts.export_standalone(uid, aid) if uid else None
    if html is None:
        raise HTTPException(404, "页面不存在")
    return HTMLResponse(html, headers={"Content-Disposition": f'attachment; filename="{aid}.html"'})


@app.options("/api/artifacts/{aid}/report")
@app.options("/api/artifacts/{aid}/store")
async def artifact_preflight(aid: str) -> Response:
    return Response(status_code=204, headers={**CORS_ANY, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type"})


async def _token_body(aid: str, request: Request, t: str | None) -> tuple[str, dict[str, Any]]:
    uid = artifacts.owner_of(aid)
    if not uid or not artifacts.check_token(aid, t):
        raise HTTPException(403, "令牌无效")
    raw = await request.body()
    if len(raw) > 600_000:
        raise HTTPException(413, "内容过大")
    try:
        data = json.loads(raw.decode("utf-8")) if raw else {}
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(400, "不是合法的 JSON")
    return uid, data if isinstance(data, dict) else {}


@app.post("/api/artifacts/{aid}/report")
async def artifact_report(aid: str, request: Request, t: str | None = None) -> Response:
    """页面自检结果（由沙箱里的页面直接回传，用令牌鉴权）。"""
    uid, data = await _token_body(aid, request, t)
    meta = artifacts.get_meta(uid, aid) or {}
    version = int(data.get("v") or meta.get("version", 1))
    report = {
        "kind": "selftest" if data.get("kind") == "selftest" else "error",
        "ok": bool(data.get("ok")) and not data.get("errors"),
        "errors": [e for e in (data.get("errors") or []) if isinstance(e, dict)][:12],
        "warnings": [str(w)[:400] for w in (data.get("warnings") or [])][:12],
        "stats": data.get("stats") if isinstance(data.get("stats"), dict) else {},
        "snapshots": [s for s in (data.get("snapshots") or []) if isinstance(s, dict) and str(s.get("dataUrl", "")).startswith("data:image/png;base64,")][:2],
    }
    artifacts.submit_report(aid, version, report)
    return JSONResponse({"ok": True}, headers=CORS_ANY)


@app.get("/api/artifacts/{aid}/store")
async def artifact_store_get(aid: str, t: str | None = None) -> Response:
    uid = artifacts.owner_of(aid)
    if not uid or not artifacts.check_token(aid, t):
        raise HTTPException(403, "令牌无效")
    return JSONResponse({"data": artifacts.store_get(uid, aid)}, headers={**CORS_ANY, "Cache-Control": "no-store"})


@app.post("/api/artifacts/{aid}/store")
async def artifact_store_set(aid: str, request: Request, t: str | None = None) -> Response:
    uid, data = await _token_body(aid, request, t)
    ok = artifacts.store_set(uid, aid, data.get("key"), data.get("value"))
    return JSONResponse({"ok": ok}, status_code=200 if ok else 400, headers=CORS_ANY)


@app.get("/api/artifacts")
async def artifact_list(request: Request) -> Response:
    return JSONResponse({"artifacts": artifacts.list_artifacts(uid_of(request))})


@app.get("/api/artifacts/{aid}")
async def artifact_get(aid: str, request: Request, v: int | None = None) -> Response:
    uid = uid_of(request)
    meta = artifacts.get_meta(uid, aid)
    if not meta:
        raise HTTPException(404, "页面不存在")
    return JSONResponse({"meta": meta, "html": artifacts.read_html(uid, aid, v), "store": artifacts.store_get(uid, aid),
                         "report": artifacts.latest_report(aid, v or meta.get("version", 1))})


@app.delete("/api/artifacts/{aid}")
async def artifact_delete(aid: str, request: Request) -> Response:
    return JSONResponse({"ok": artifacts.delete(uid_of(request), aid)})


# ------------------------------------------------------------------ 档案 / 目标 / 备忘
@app.get("/api/state")
async def get_state(request: Request) -> Response:
    uid = uid_of(request)
    return JSONResponse({
        "profile": storage.get_profile(uid), "profile_fields": storage.PROFILE_FIELDS, "goals": storage.get_goals(uid),
        "memory": storage.get_memory(uid), "memory_limit": storage.MEMORY_LIMIT, "artifacts": artifacts.list_artifacts(uid), "conversations": storage.list_conversations(uid),
        "today": storage.today_str(),
    })


@app.put("/api/profile")
async def put_profile(request: Request) -> Response:
    return JSONResponse({"profile": storage.update_profile(uid_of(request), await body_json(request))})


@app.put("/api/goals/{gid}/milestones/{mid}")
async def put_milestone(gid: str, mid: str, request: Request) -> Response:
    data = await body_json(request)
    goal = storage.set_milestone(uid_of(request), gid, mid, bool(data.get("done")))
    if goal is None:
        raise HTTPException(404, "目标不存在")
    return JSONResponse({"goal": goal})


@app.post("/api/goals")
async def post_goal(request: Request) -> Response:
    """用户自己在「目标」标签里新建一个目标。"""
    data = await body_json(request)
    title = str(data.get("title") or "").strip()
    if not title:
        raise HTTPException(400, "目标不能为空")
    fields = {k: data.get(k) for k in ("title", "why", "deadline") if data.get(k)}
    fields["title"] = title
    return JSONResponse({"goal": storage.save_goal(uid_of(request), fields)})


@app.put("/api/goals/{gid}")
async def put_goal(gid: str, request: Request) -> Response:
    data = await body_json(request)
    data["id"] = gid
    try:
        return JSONResponse({"goal": storage.save_goal(uid_of(request), data)})
    except KeyError:
        raise HTTPException(404, "目标不存在")


@app.delete("/api/goals/{gid}")
async def del_goal(gid: str, request: Request) -> Response:
    return JSONResponse({"ok": storage.delete_goal(uid_of(request), gid)})


@app.post("/api/memory")
async def post_memory(request: Request) -> Response:
    """手动加一条记忆（调试台造学生状态、评测预置用）。不受总字数上限约束，好造出"已经写满"的状态来测。"""
    text = str((await body_json(request)).get("text") or "").strip()
    if not text:
        raise HTTPException(400, "text 不能为空")
    try:
        return JSONResponse({"memory": storage.add_memory(uid_of(request), text)})
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/memory/{mid}")
async def del_memory(mid: str, request: Request) -> Response:
    return JSONResponse({"ok": storage.delete_memory(uid_of(request), mid)})


# ------------------------------------------------------------------ 学习计划（日历）
@app.get("/api/plan")
async def get_plan_api(request: Request, start: str | None = None, end: str | None = None) -> Response:
    from datetime import date, timedelta
    uid = uid_of(request)
    plan = planner.get_plan(uid)
    lo = planner.parse_date(start) or (date.today() - timedelta(days=45))
    hi = planner.parse_date(end) or (date.today() + timedelta(days=120))
    today = date.today()
    return JSONResponse({"availability": plan.get("availability") or {}, "items": planner.items_between(plan, lo, hi),
                         "overdue": planner.overdue(plan, today), "week": planner.week_stats(plan, today),
                         "today": today.isoformat(), "kinds": planner.KIND_CN})


@app.post("/api/plan/items")
async def add_plan_item(request: Request) -> Response:
    data = await body_json(request)
    try:
        res = planner.add_items(uid_of(request), [data], source="user")
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not res["added"]:
        raise HTTPException(400, "需要标题和日期")
    return JSONResponse({"item": res["added"][0]})


@app.put("/api/plan/items/{tid}")
async def put_plan_item(tid: str, request: Request) -> Response:
    try:
        it = planner.update_item(uid_of(request), tid, await body_json(request))
    except ValueError as e:
        raise HTTPException(400, str(e))
    if it is None:
        raise HTTPException(404, "任务不存在")
    return JSONResponse({"item": it})


@app.delete("/api/plan/items/{tid}")
async def del_plan_item(tid: str, request: Request) -> Response:
    return JSONResponse({"ok": planner.delete_item(uid_of(request), tid)})


@app.put("/api/plan/availability")
async def put_availability(request: Request) -> Response:
    return JSONResponse({"availability": planner.set_availability(uid_of(request), await body_json(request))})


# ------------------------------------------------------------------ 学习资料 / 练习 / 错题本
@app.get("/api/materials")
async def list_materials_api(request: Request) -> Response:
    uid = uid_of(request)
    data = practice.get_all(uid)
    sets = [{**practice.public_set(s), "created": s.get("created"), "last": (s.get("attempts") or [None])[-1]} for s in data["sets"]]
    return JSONResponse({"materials": materials.list_materials(uid), "kinds": materials.KIND_CN, "exts": list(materials.EXTS),
                         "sets": list(reversed(sets))[:30], "mistakes": list(reversed(data["mistakes"]))[:200]})


@app.post("/api/materials")
async def upload_material(request: Request, filename: str = "", kind: str = "", course: str = "") -> Response:
    raw = await request.body()
    try:
        meta = await asyncio.to_thread(materials.add, uid_of(request), filename, raw, kind=kind, course=course)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return JSONResponse({"material": meta})


@app.get("/api/materials/{mid}")
async def get_material(mid: str, request: Request, pages: str = "") -> Response:
    res = materials.read(uid_of(request), mid, pages, max_chars=60000)
    if "error" in res:
        raise HTTPException(404, res["error"])
    return JSONResponse(res)


@app.get("/api/materials/{mid}/file")
async def material_file(mid: str, request: Request) -> Response:
    uid = uid_of(request)
    p = materials.source_path(uid, mid)
    meta = materials.get_meta(uid, mid)
    if not p or not meta:
        raise HTTPException(404, "资料不存在")
    return FileResponse(p, filename=meta.get("filename") or p.name, headers={"Cache-Control": "no-cache"})


@app.put("/api/materials/{mid}")
async def put_material(mid: str, request: Request) -> Response:
    meta = materials.update_meta(uid_of(request), mid, await body_json(request))
    if not meta:
        raise HTTPException(404, "资料不存在")
    return JSONResponse({"material": meta})


@app.delete("/api/materials/{mid}")
async def del_material(mid: str, request: Request) -> Response:
    return JSONResponse({"ok": materials.delete(uid_of(request), mid)})


@app.get("/api/practice/{sid}")
async def get_practice_set(sid: str, request: Request) -> Response:
    s = practice.get_set(uid_of(request), sid)
    if not s:
        raise HTTPException(404, "练习不存在")
    return JSONResponse({"set": practice.public_set(s)})


@app.put("/api/mistakes/{xid}")
async def put_mistake(xid: str, request: Request) -> Response:
    m = practice.update_mistake(uid_of(request), xid, await body_json(request))
    if not m:
        raise HTTPException(404, "错题不存在")
    return JSONResponse({"mistake": m})


@app.delete("/api/mistakes/{xid}")
async def del_mistake(xid: str, request: Request) -> Response:
    return JSONResponse({"ok": practice.delete_mistake(uid_of(request), xid)})


# ------------------------------------------------------------------ 对话记录
@app.get("/api/conversations/{cid}")
async def get_conv(cid: str, request: Request) -> Response:
    try:
        conv = storage.get_conversation(uid_of(request), cid)
    except ValueError:
        conv = None
    if not conv:
        raise HTTPException(404, "对话不存在")
    return JSONResponse({"id": conv["id"], "title": conv.get("title", ""), "display": conv.get("display", []), "updated": conv.get("updated", ""),
                         "running": agent.is_running(conv["id"]),
                         "messages": conv.get("messages", []) if request.query_params.get("raw") else None})


@app.delete("/api/conversations/{cid}")
async def del_conv(cid: str, request: Request) -> Response:
    try:
        return JSONResponse({"ok": storage.delete_conversation(uid_of(request), cid)})
    except ValueError:
        raise HTTPException(404, "对话不存在")


# ------------------------------------------------------------------ 设置
@app.get("/api/settings")
async def get_settings_api() -> Response:
    return JSONResponse(public_settings())


@app.put("/api/settings")
async def put_settings_api(request: Request) -> Response:
    result = update_settings(await body_json(request))
    providers.reset_cache()
    return JSONResponse(result)


# ------------------------------------------------------------------ 专注（番茄钟）
@app.get("/api/focus")
async def get_focus(request: Request) -> Response:
    return JSONResponse({"sessions": storage.get_focus(uid_of(request))[-1000:], "today": storage.today_str()})


@app.post("/api/focus")
async def post_focus(request: Request) -> Response:
    try:
        rec = storage.add_focus(uid_of(request), await body_json(request))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return JSONResponse({"session": rec})


@app.get("/api/health")
async def health() -> Response:
    s = get_settings()
    return JSONResponse({
        "ok": True, "provider": s.get("provider"),
        "model": s.get("anthropic_model") if s.get("provider") == "anthropic" else (s.get("openai_model") if s.get("provider") == "openai" else "mock"),
        "kb": kb.status(), "headless_validator": validator.available(), "headless_mode": validator.mode(),
        "prompt_hash": prompts.system_hash(), "product_mode": PRODUCT_MODE,
    })


# ------------------------------------------------------------------ 对话（SSE）
def _sse(event: dict[str, Any]) -> bytes:
    return ("data: " + json.dumps(event, ensure_ascii=False) + "\n\n").encode("utf-8")


@app.post("/api/chat")
async def chat(request: Request) -> Response:
    uid = uid_of(request)
    body = await body_json(request)
    kind = body.get("kind") if body.get("kind") in ("chat", "checkin", "retry") else "chat"
    text = str(body.get("text") or "").strip()
    images = agent.clean_images(body.get("images")) if kind == "chat" else []
    if kind == "checkin":
        text = agent.CHECKIN_TEXT + (("\n" + text) if text else "")
    if not text and images:
        text = agent.IMAGE_ONLY_TEXT  # 只拍了一张题目照片、没打字：模型接口不接受空文本块
    if not text and kind != "retry":
        raise HTTPException(400, "消息不能为空")
    if len(text) > 60_000:
        raise HTTPException(413, "消息太长")
    cid = body.get("conversation_id")
    conv = None
    if cid:
        try:
            conv = storage.get_conversation(uid, str(cid))
        except ValueError:
            conv = None
        if conv is None:
            raise HTTPException(404, "对话不存在")
        if agent.is_running(conv["id"]):
            raise HTTPException(409, "这个对话正在生成中，请等它结束或先点“停止”。")
    else:
        conv = storage.new_conversation(uid)
    # 产品页的对话在调试台里接着聊时，沿用产品页的说话风格，方便复现
    channel = body.get("channel") if body.get("channel") in ("app",) else conv.get("channel")
    if channel:
        conv["channel"] = channel
    run = agent.start(uid, conv, text, kind=kind, images=images, origin=origin_of(request), channel=channel)

    async def gen():
        # 不能用 wait_for(it.__anext__(), ...)：超时会取消 __anext__，进而关闭整个异步生成器，
        # 流在第一次心跳后就结束了（模型 15 秒内没有输出时，回答会整段丢失）。
        # 所以把“取下一个事件”放进一个持续存在的任务里，超时只发心跳、不取消它。
        it = agent.events(run).__aiter__()
        nxt = asyncio.ensure_future(it.__anext__())
        try:
            while True:
                done, _ = await asyncio.wait({nxt}, timeout=15)
                if not done:
                    yield b": ping\n\n"  # 心跳，防止中间代理因长时间无数据而断开
                    continue
                try:
                    ev = nxt.result()
                except StopAsyncIteration:
                    return
                yield _sse(ev)
                nxt = asyncio.ensure_future(it.__anext__())
        finally:
            nxt.cancel()

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


@app.post("/api/chat/{cid}/stop")
async def chat_stop(cid: str) -> Response:
    return JSONResponse({"ok": agent.stop(cid)})


# ------------------------------------------------------------------ 提示词
@app.get("/api/prompts")
async def prompts_list() -> Response:
    text = prompts.build_system()
    return JSONResponse({"files": prompts.list_files(), "assembled_chars": len(text), "hash": prompts.system_hash()})


@app.get("/api/prompts/assembled")
async def prompts_assembled() -> Response:
    return PlainTextResponse(prompts.build_system())


@app.get("/api/prompts/file")
async def prompts_get(path: str) -> Response:
    try:
        return JSONResponse({"path": path, "text": prompts.read_file(path)})
    except (ValueError, FileNotFoundError):
        raise HTTPException(404, "没有这个提示词文件")


@app.put("/api/prompts/file")
async def prompts_put(request: Request) -> Response:
    body = await body_json(request)
    try:
        prompts.write_file(str(body.get("path") or ""), str(body.get("text") or ""))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return JSONResponse({"ok": True, "hash": prompts.system_hash()})


@app.post("/api/prompts/restore")
async def prompts_restore(request: Request) -> Response:
    body = await body_json(request)
    try:
        ok = prompts.restore_file(str(body.get("path") or ""))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return JSONResponse({"ok": ok, "hash": prompts.system_hash()})


@app.get("/api/tools")
async def tools_list() -> Response:
    s = get_settings()
    return JSONResponse({"tools": tools.tool_defs(s, s.get("provider", "anthropic"))})


# ------------------------------------------------------------------ 封面
@app.get("/api/cover/{bid}")
async def cover(bid: str, t: str = "", a: str = "") -> Response:
    if bid == "_":  # 书目库以外的书：只生成占位封面
        return Response(covers.placeholder_svg(t[:80], a[:40], "库外推荐"), media_type="image/svg+xml",
                        headers={"Cache-Control": "max-age=86400", "X-Cover": "placeholder"})
    try:
        storage.safe_id(bid, "book id")
    except ValueError:
        raise HTTPException(404, "没有这本书")
    if not kb.book(bid):
        raise HTTPException(404, "没有这本书")
    path = covers.local_file(bid)
    if path:
        return FileResponse(path, media_type=covers.mime_of(path), headers={"Cache-Control": "max-age=604800", "X-Cover": "real"})
    pending = bool(get_settings().get("cover_fetch", True)) and covers.ensure_fetching(bid)
    return Response(covers.placeholder_for(bid), media_type="image/svg+xml",
                    headers={"Cache-Control": "no-store", "X-Cover": "pending" if pending else "placeholder"})


@app.on_event("startup")
async def _check_product() -> None:
    """产品模式：配置不对就不启动，免得网站开着、每条消息都出错（或者拿演示脚本回答真实用户）。"""
    msg = product_config_error()
    if msg:
        print("\n" + msg + "\n", flush=True)
        raise RuntimeError(msg)


@app.on_event("shutdown")
async def _shutdown() -> None:
    await validator.shutdown()
