"""Vercel Serverless Function entry point for FastAPI.

Vercel 的内部 rewrite 会把请求路径改成目标函数路径（构建日志里有 WARNING 提示），
所以进到这里的 scope["path"] 会变成 /api/index.py/<原始路径>。
这里把它剥掉前缀还原成原始路径，FastAPI 才能匹配到 /、/api/health 等路由。
"""
from app.main import app as _fastapi_app

_PREFIXES = ("/api/index.py", "/api/index")


async def app(scope, receive, send):
    if scope.get("type") == "http":
        headers = {}
        for key, value in scope.get("headers") or []:
            try:
                headers[key.decode("latin-1").lower()] = value.decode("latin-1")
            except Exception:
                continue
        path = scope.get("path") or ""
        matched = headers.get("x-matched-path") or ""
        if matched.startswith("/") and not matched.startswith(_PREFIXES):
            path = matched.split("?", 1)[0]
        else:
            for prefix in _PREFIXES:
                if path == prefix or path.startswith(prefix + "/"):
                    path = path[len(prefix):] or "/"
                    break
        scope["path"] = path
        scope["raw_path"] = path.encode("utf-8")
        if scope.get("root_path") in _PREFIXES:
            scope["root_path"] = ""
    await _fastapi_app(scope, receive, send)
