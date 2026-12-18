"""Vercel Serverless Function entry point for FastAPI. TEMP DEBUG VERSION."""
import json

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
        raw_path = scope.get("path") or ""
        if "__scope_debug__" in raw_path:
            body = json.dumps({
                "path": raw_path,
                "raw_path": (scope.get("raw_path") or b"").decode("utf-8", "replace"),
                "root_path": scope.get("root_path"),
                "query_string": (scope.get("query_string") or b"").decode("utf-8", "replace"),
                "method": scope.get("method"),
                "headers": headers,
            }).encode()
            await send({"type": "http.response.start", "status": 200, "headers": [
                [b"content-type", b"application/json"],
                [b"content-length", str(len(body)).encode()],
            ]})
            await send({"type": "http.response.body", "body": body})
            return
        path = raw_path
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
