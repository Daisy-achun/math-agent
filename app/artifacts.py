"""交互页面（Artifacts）：保存、版本、外壳页、静态检查、自检回传、页面内持久化存储、导出单文件。

助手只写“页面片段”（HTML + <script>），服务器把它套进带有 MathKit / KaTeX 的外壳页，
并以沙箱方式提供（Content-Security-Policy: sandbox），页面脚本拿不到主界面的任何数据。
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import html as html_lib
import json
import re
from pathlib import Path
from typing import Any

from . import storage
from .config import DATA_DIR, WEB_DIR, server_secret

KIT_FILES = ["mathkit.num.js", "mathkit.core.js", "mathkit.plot.js", "mathkit.plot3d.js", "mathkit.widgets.js"]
MAX_HTML_BYTES = 400_000
MAX_STORE_BYTES = 512_000
KINDS = ("explainer", "tool", "tracker", "plan", "quiz", "other")


# ------------------------------------------------------------------ 路径与索引
def _index_path() -> Path:
    return DATA_DIR / "artifact_index.json"


def _art_dir(uid: str, aid: str) -> Path:
    return storage.user_dir(uid) / "artifacts" / storage.safe_id(aid, "artifact id")


def owner_of(aid: str) -> str | None:
    idx = storage.read_json(_index_path(), {})
    uid = idx.get(aid) if isinstance(idx, dict) else None
    return uid if isinstance(uid, str) else None


def token_for(aid: str) -> str:
    return hmac.new(server_secret().encode(), aid.encode(), hashlib.sha256).hexdigest()[:32]


def check_token(aid: str, token: str | None) -> bool:
    return bool(token) and hmac.compare_digest(token_for(aid), str(token))


# ------------------------------------------------------------------ 片段规整与静态检查
_TEX_WORDS = (
    "frac|dfrac|tfrac|sqrt|alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|sigma|omega|infty|partial|nabla|"
    "sum|prod|int|lim|sin|cos|tan|log|ln|exp|mathbb|mathrm|mathbf|mathcal|text|left|right|cdot|times|leq|geq|neq|"
    "approx|to|rightarrow|Rightarrow|forall|exists|in|notin|subset|cup|cap|begin|end|quad|vec|hat|bar|overline|binom|"
    "pi|mu|nu|rho|tau|phi|varphi|psi|xi|zeta|eta|kappa|Delta|Gamma|Sigma|Omega|Phi|le|ge|ne|pm|mp|ldots|cdots|displaystyle"
)
_TEX_IN_STRING = re.compile(r"(?<!\\)\\(" + _TEX_WORDS + r")(?![A-Za-z])")


def _strip_document_wrappers(src: str) -> tuple[str, list[str]]:
    """模型偶尔会给出完整的 <html> 文档：取出 <style> 与 <body> 内容，丢掉外层。"""
    notes: list[str] = []
    s = src.strip()
    # 去掉 ```html 围栏
    m = re.match(r"^```[a-zA-Z]*\s*\n(.*)\n```\s*$", s, re.S)
    if m:
        s = m.group(1)
        notes.append("已去掉外层的 ``` 代码围栏。")
    if re.search(r"<html[\s>]|<!doctype|<body[\s>]|<head[\s>]", s, re.I):
        head_styles = "".join(re.findall(r"<style\b[^>]*>.*?</style>", re.search(r"<head\b.*?</head>", s, re.I | re.S).group(0), re.I | re.S)) if re.search(r"<head\b.*?</head>", s, re.I | re.S) else ""
        body = re.search(r"<body\b[^>]*>(.*)</body>", s, re.I | re.S)
        inner = body.group(1) if body else re.sub(r"<!doctype[^>]*>|</?html[^>]*>|<head\b.*?</head>|</?body[^>]*>", "", s, flags=re.I | re.S)
        s = (head_styles + "\n" + inner).strip()
        notes.append("收到的是完整 HTML 文档，已自动取出 <body> 内容；以后只写页面片段即可（外壳会自动加载 MathKit 与 KaTeX）。")
    return s, notes


def lint_fragment(src: str) -> tuple[list[str], list[str]]:
    """不运行页面就能发现的问题。返回 (errors, warnings)。"""
    errors: list[str] = []
    warnings: list[str] = []
    if len(src.encode("utf-8")) > MAX_HTML_BYTES:
        errors.append(f"页面太大（超过 {MAX_HTML_BYTES // 1000} KB）。请精简：数据用循环生成，不要把大段数据写死在页面里。")
    if not src.strip():
        errors.append("页面内容为空。")
        return errors, warnings
    # 外部资源
    ext = re.findall(r"""<(?:script|link|img|iframe|video|audio|source)\b[^>]*?\b(?:src|href)\s*=\s*["']?\s*((?:https?:)?//[^"'\s>]+)""", src, re.I)
    if ext:
        errors.append("页面引用了外部资源（" + "、".join(sorted(set(ext))[:3]) + "）。沙箱里无法加载任何外部链接，请只用内置的 MathKit（MK.*）与 KaTeX；需要图形请用 MK.plot / <canvas> / 内联 <svg>。")
    if re.search(r"\bimport\s*\(|\bimport\s+[^;]*\bfrom\s+['\"]https?:", src):
        errors.append("页面里用了 import 加载外部模块，沙箱里无法加载。")
    opens = len(re.findall(r"<script\b", src, re.I))
    closes = len(re.findall(r"</script\s*>", src, re.I))
    if opens != closes:
        errors.append(f"<script> 标签不成对（{opens} 个开始、{closes} 个结束）——页面可能被截断了。")
    scripts = re.findall(r"<script\b[^>]*>(.*?)</script\s*>", src, re.I | re.S)
    js = "\n".join(scripts)
    if re.search(r"\beval\s*\(|\bnew\s+Function\s*\(", js):
        warnings.append("用了 eval / new Function：沙箱会拦截。解析用户输入的表达式请用 MK.parse(expr, ['x'])。")
    if re.search(r"\bdocument\.write\s*\(", js):
        warnings.append("用了 document.write，可能把整页内容冲掉；请改用 MK.html(target, html) 或 element.innerHTML。")
    if re.search(r"\b(?:localStorage|sessionStorage)\b", js):
        warnings.append("沙箱里不能用 localStorage / sessionStorage；需要保存状态请用 MK.store.get / MK.store.set。")
    if re.search(r"\b(?:alert|confirm|prompt)\s*\(", js):
        warnings.append("沙箱里 alert / confirm / prompt 不会弹出；请把提示直接显示在页面上。")
    if re.search(r"\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b", js):
        warnings.append("页面不能访问网络（fetch / XHR 会被拦截）；所有数据请在页面内计算或生成。")
    # JS 普通字符串里的 TeX 反斜杠
    if scripts:
        suspicious = _tex_in_plain_strings(js)
        if suspicious:
            warnings.append("JS 普通字符串里的 TeX 反斜杠会被吃掉（例如 " + "、".join(suspicious[:3]) + "）。含 TeX 的字符串请写成 String.raw`...`，或者把公式直接写在 HTML 里。")
    # HTML 正文里公式中的 < 号
    body_only = re.sub(r"<script\b.*?</script\s*>|<style\b.*?</style\s*>", "", src, flags=re.I | re.S)
    if re.search(r"\$[^$\n<]{0,60}<\s?[A-Za-z0-9\\(][^$\n]{0,60}\$", body_only) and not re.search(r"\$[^$\n]*<(?:span|b|i|em|strong|br|sub|sup)\b", body_only):
        warnings.append("HTML 正文的公式里出现了 “<”，浏览器可能把它当成标签开头。请改写为 \\lt、\\le（大于号用 \\gt、\\ge）。")
    if not scripts and not re.search(r"<details|<svg|<table", src, re.I):
        warnings.append("页面里没有任何 <script>：这只是一段静态内容。交互页面应当至少有一个可操作的控件或图。")
    return errors, warnings


def _tex_in_plain_strings(js: str) -> list[str]:
    """粗略扫描 JS 源码里的字符串字面量，找出不在 String.raw 里、却含 TeX 命令的反斜杠。"""
    found: list[str] = []
    i, n = 0, len(js)
    while i < n and len(found) < 5:
        ch = js[i]
        if ch == "/" and i + 1 < n and js[i + 1] == "/":
            j = js.find("\n", i)
            i = n if j < 0 else j
            continue
        if ch == "/" and i + 1 < n and js[i + 1] == "*":
            j = js.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if ch in "\"'`":
            raw = ch == "`" and js[max(0, i - 10):i].rstrip().endswith(("String.raw", ".raw"))
            j = i + 1
            while j < n and js[j] != ch:
                if js[j] == "\\" and j + 1 < n:
                    j += 2
                    continue
                if ch != "`" and js[j] == "\n":
                    break
                j += 1
            body = js[i + 1:j]
            if not raw:
                m = _TEX_IN_STRING.search(body)
                # \n \t 后面跟普通英文单词（如 "\nnext"）不算；只报确实拼出了 TeX 命令的情况
                if m and ("$" in body or "\\" + m.group(1) + "{" in body or m.group(1) not in ("to", "in", "le", "ge", "ne", "nu", "text", "times", "end", "tan", "exp", "int", "log")):
                    found.append("\\" + m.group(1))
            i = j + 1
            continue
        i += 1
    return found


# ------------------------------------------------------------------ 增删改查
def _meta_path(uid: str, aid: str) -> Path:
    return _art_dir(uid, aid) / "meta.json"


def get_meta(uid: str, aid: str) -> dict[str, Any] | None:
    m = storage.read_json(_meta_path(uid, aid), None)
    return m if isinstance(m, dict) else None


def read_html(uid: str, aid: str, version: int | None = None) -> str | None:
    meta = get_meta(uid, aid)
    if not meta:
        return None
    v = version or meta.get("version", 1)
    p = _art_dir(uid, aid) / f"v{int(v)}.html"
    return p.read_text(encoding="utf-8") if p.exists() else None


def list_artifacts(uid: str) -> list[dict[str, Any]]:
    base = storage.user_dir(uid) / "artifacts"
    out = []
    if base.exists():
        for d in base.iterdir():
            m = storage.read_json(d / "meta.json", None)
            if isinstance(m, dict) and m.get("id"):
                out.append(m)
    out.sort(key=lambda m: m.get("updated", ""), reverse=True)
    return out


def create(uid: str, title: str, html: str, *, kind: str = "explainer", summary: str = "", conversation_id: str | None = None,
           goal_id: str | None = None) -> tuple[dict[str, Any], list[str]]:
    frag, notes = _strip_document_wrappers(html)
    aid = storage.new_id("a") + storage.new_id("")[:4]
    d = _art_dir(uid, aid)
    d.mkdir(parents=True, exist_ok=True)
    meta = {
        "id": aid, "title": title.strip()[:120] or "未命名页面", "kind": kind if kind in KINDS else "other",
        "summary": summary.strip()[:400], "version": 1, "created": storage.now_iso(), "updated": storage.now_iso(),
        "conversation_id": conversation_id, "goal_id": goal_id, "size": len(frag),
    }
    (d / "v1.html").write_text(frag, encoding="utf-8")
    storage.write_json(d / "meta.json", meta)
    idx = storage.read_json(_index_path(), {})
    if not isinstance(idx, dict):
        idx = {}
    idx[aid] = uid
    storage.write_json(_index_path(), idx)
    return meta, notes


def apply_edits(src: str, edits: list[dict[str, Any]]) -> tuple[str, list[str]]:
    """按顺序做“查找-替换”。每个 old 必须在页面里恰好出现一次，否则报错（返回的 errors 非空时不应保存）。"""
    errors: list[str] = []
    out = src
    for i, e in enumerate(edits):
        old, new = e.get("old"), e.get("new", "")
        if not isinstance(old, str) or not old:
            errors.append(f"第 {i + 1} 处修改缺少 old。")
            continue
        cnt = out.count(old)
        if cnt == 0:
            errors.append(f"第 {i + 1} 处修改的 old 在页面里找不到（需要与原文逐字一致，含空格与换行）：{old[:60]!r}…")
        elif cnt > 1:
            errors.append(f"第 {i + 1} 处修改的 old 在页面里出现了 {cnt} 次，请多带一些上下文使其唯一：{old[:60]!r}…")
        else:
            out = out.replace(old, new if isinstance(new, str) else str(new), 1)
    return out, errors


def update(uid: str, aid: str, *, html: str | None = None, title: str | None = None, summary: str | None = None,
           kind: str | None = None) -> tuple[dict[str, Any], list[str]]:
    meta = get_meta(uid, aid)
    if not meta:
        raise KeyError(f"没有 id 为 {aid} 的页面")
    notes: list[str] = []
    if html is not None:
        frag, notes = _strip_document_wrappers(html)
        meta["version"] = int(meta.get("version", 1)) + 1
        (_art_dir(uid, aid) / f"v{meta['version']}.html").write_text(frag, encoding="utf-8")
        meta["size"] = len(frag)
    if title:
        meta["title"] = title.strip()[:120]
    if summary is not None:
        meta["summary"] = summary.strip()[:400]
    if kind in KINDS:
        meta["kind"] = kind
    meta["updated"] = storage.now_iso()
    storage.write_json(_meta_path(uid, aid), meta)
    return meta, notes


def delete(uid: str, aid: str) -> bool:
    d = _art_dir(uid, aid)
    if not d.exists():
        return False
    for p in d.iterdir():
        p.unlink()
    d.rmdir()
    idx = storage.read_json(_index_path(), {})
    if isinstance(idx, dict) and aid in idx:
        del idx[aid]
        storage.write_json(_index_path(), idx)
    return True


# ------------------------------------------------------------------ 页面内持久化存储（MK.store）
def store_get(uid: str, aid: str) -> dict[str, Any]:
    data = storage.read_json(_art_dir(uid, aid) / "store.json", {})
    return data if isinstance(data, dict) else {}


def store_set(uid: str, aid: str, key: str, value: Any) -> bool:
    if not isinstance(key, str) or not key or len(key) > 120:
        return False
    data = store_get(uid, aid)
    if value is None:
        data.pop(key, None)
    else:
        data[key] = value
    if len(json.dumps(data, ensure_ascii=False).encode("utf-8")) > MAX_STORE_BYTES:
        return False
    storage.write_json(_art_dir(uid, aid) / "store.json", data)
    return True


def store_summary(uid: str, aid: str) -> list[str]:
    """把页面里保存的学习进度压缩成几行给助手看的文字（清单完成度、卡片掌握度等）。"""
    lines: list[str] = []
    for key, v in store_get(uid, aid).items():
        if not isinstance(v, dict):
            continue
        if key.startswith("checklist:"):
            done = len(v.get("done") or {})
            lines.append(f"清单“{v.get('title') or key[10:]}”：已完成 {done}/{v.get('total', '?')}（最近更新 {str(v.get('updated', ''))[:10]}）")
        elif key.startswith("cards:"):
            lines.append(f"记忆卡片“{key[6:]}”：已掌握 {v.get('mastered', 0)}/{v.get('total', '?')}（最近练习 {str(v.get('updated', ''))[:10]}）")
    return lines


# ------------------------------------------------------------------ 自检报告
_waiters: dict[tuple[str, int], list[asyncio.Future]] = {}
_latest: dict[tuple[str, int], dict[str, Any]] = {}


def submit_report(aid: str, version: int, report: dict[str, Any]) -> None:
    key = (aid, int(version))
    prev = _latest.get(key)
    # 自检报告优先；之后到达的零散错误合并进去
    if report.get("kind") == "selftest" or prev is None:
        _latest[key] = report
    else:
        prev["errors"] = report.get("errors") or prev.get("errors") or []
    if len(_latest) > 200:
        for k in list(_latest)[:100]:
            _latest.pop(k, None)
    if report.get("kind") == "selftest":
        for fut in _waiters.pop(key, []):
            if not fut.done():
                fut.set_result(_latest[key])


async def wait_report(aid: str, version: int, timeout: float) -> dict[str, Any] | None:
    key = (aid, int(version))
    cur = _latest.get(key)
    if cur and cur.get("kind") == "selftest":
        return cur
    fut: asyncio.Future = asyncio.get_running_loop().create_future()
    _waiters.setdefault(key, []).append(fut)
    try:
        return await asyncio.wait_for(fut, timeout)
    except asyncio.TimeoutError:
        return _latest.get(key)
    finally:
        lst = _waiters.get(key)
        if lst and fut in lst:
            lst.remove(fut)


def latest_report(aid: str, version: int) -> dict[str, Any] | None:
    return _latest.get((aid, int(version)))


# ------------------------------------------------------------------ 外壳页
def csp_header(origin: str) -> str:
    o = origin.rstrip("/")
    return (
        "default-src 'none'; "
        f"script-src 'self' {o} 'unsafe-inline'; "
        f"style-src 'self' {o} 'unsafe-inline'; "
        f"img-src 'self' {o} data: blob:; "
        f"font-src 'self' {o} data:; "
        f"connect-src 'self' {o}; "
        "media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; "
        "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox"
    )


def render_shell(uid: str, aid: str, origin: str, version: int | None = None) -> str | None:
    meta = get_meta(uid, aid)
    frag = read_html(uid, aid, version)
    if not meta or frag is None:
        return None
    v = int(version or meta.get("version", 1))
    o = origin.rstrip("/")
    boot = json.dumps({"id": aid, "v": v, "api": f"{o}/api/artifacts/{aid}", "token": token_for(aid)})
    kit = "\n".join(f'<script src="{o}/kit/{name}"></script>' for name in KIT_FILES)
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html_lib.escape(meta.get('title', ''))}</title>
<link rel="stylesheet" href="{o}/vendor/katex/katex.min.css">
<link rel="stylesheet" href="{o}/kit/mathkit.css">
<script src="{o}/vendor/katex/katex.min.js"></script>
<script src="{o}/vendor/katex/contrib/auto-render.min.js"></script>
{kit}
</head>
<body>
<main class="mk-page">
{frag}
</main>
<script>MK._boot({boot});</script>
</body>
</html>
"""


def export_standalone(uid: str, aid: str) -> str | None:
    """导出为可离线打开的单个 HTML 文件（内联 MathKit、KaTeX 与字体）。"""
    meta = get_meta(uid, aid)
    frag = read_html(uid, aid)
    if not meta or frag is None:
        return None
    katex_dir = WEB_DIR / "vendor" / "katex"
    css = (katex_dir / "katex.min.css").read_text(encoding="utf-8")

    def inline_font(m: re.Match) -> str:
        name = m.group(1)
        p = katex_dir / "fonts" / name
        if name.endswith(".woff2") and p.exists():
            return "url(data:font/woff2;base64," + base64.b64encode(p.read_bytes()).decode() + ")"
        return m.group(0)

    css = re.sub(r"url\(fonts/([^)]+)\)", inline_font, css)
    # 只保留 woff2 来源，去掉指向不存在文件的 woff / ttf
    css = re.sub(r",url\(fonts/[^)]+\) format\(\"(?:woff|truetype)\"\)", "", css)
    kit_css = (WEB_DIR / "kit" / "mathkit.css").read_text(encoding="utf-8")
    js_parts = [(katex_dir / "katex.min.js").read_text(encoding="utf-8"), (katex_dir / "contrib" / "auto-render.min.js").read_text(encoding="utf-8")]
    js_parts += [(WEB_DIR / "kit" / name).read_text(encoding="utf-8") for name in KIT_FILES]
    scripts = "\n".join("<script>" + s.replace("</script", "<\\/script") + "</script>" for s in js_parts)
    boot = json.dumps({"id": aid, "v": meta.get("version", 1)})
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html_lib.escape(meta.get('title', ''))}</title>
<style>{css}</style>
<style>{kit_css}</style>
{scripts}
</head>
<body>
<main class="mk-page">
{frag}
</main>
<script>MK._boot({boot});</script>
</body>
</html>
"""
