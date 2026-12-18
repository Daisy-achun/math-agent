"""书籍封面。

封面图片不随项目分发（版权属于出版社），而是在**你自己的电脑上**按需获取并缓存：
1. kb/covers/<书的 id>.jpg|png|webp —— 手工放进去的封面，优先级最高；
2. data/covers/ —— 自动获取后的本地缓存；
3. 联网获取（设置里可关闭）：豆瓣读书（按 ISBN 或书名）→ Open Library（按 ISBN）；
4. 都拿不到时，生成一张带书名的占位封面（SVG），保证卡片上始终有图。

联网获取只访问下面白名单里的站点，只下载图片，单张不超过 2MB。
说明：这部分在开发环境里无法访问外网实测，能否取到封面取决于你所在网络和这些站点当时的策略。
"""
from __future__ import annotations

import asyncio
import hashlib
import html
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

import httpx

from . import kb
from .config import DATA_DIR, KB_DIR

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
IMAGE_HOST_SUFFIXES = ("doubanio.com", "covers.openlibrary.org", "archive.org")
EXT = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif"}
MIME = {v: k for k, v in EXT.items()}
MISS_TTL = 7 * 24 * 3600
MAX_BYTES = 2_000_000

_sem = asyncio.Semaphore(2)
_inflight: dict[str, asyncio.Task] = {}


def _cache_dir() -> Path:
    d = DATA_DIR / "covers"
    d.mkdir(parents=True, exist_ok=True)
    return d


def local_file(bid: str) -> Path | None:
    for base in (KB_DIR / "covers", _cache_dir()):
        for ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
            p = base / f"{bid}{ext}"
            if p.exists() and p.stat().st_size > 500:
                return p
    return None


def mime_of(path: Path) -> str:
    return MIME.get(".jpg" if path.suffix == ".jpeg" else path.suffix, "image/jpeg")


def _recent_miss(bid: str) -> bool:
    p = _cache_dir() / f"{bid}.miss"
    try:
        return time.time() - p.stat().st_mtime < MISS_TTL
    except OSError:
        return False


def _allowed_image_url(url: str) -> bool:
    try:
        u = urlparse(url)
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and any(host == s or host.endswith("." + s) for s in IMAGE_HOST_SUFFIXES)


async def _download(client: httpx.AsyncClient, url: str, referer: str) -> tuple[bytes, str] | None:
    if not _allowed_image_url(url):
        return None
    r = await client.get(url, headers={"Referer": referer}, follow_redirects=True)
    if r.status_code != 200 or not _allowed_image_url(str(r.url)):
        return None
    ctype = r.headers.get("content-type", "").split(";")[0].strip().lower()
    if ctype not in EXT or not (800 < len(r.content) <= MAX_BYTES):
        return None
    return r.content, ctype


def _norm(s: str) -> str:
    return re.sub(r"[\s（）()·:：,，.。\-—《》]+", "", s).lower()


async def _from_douban(client: httpx.AsyncClient, b: dict[str, Any]) -> tuple[bytes, str] | None:
    verified = b.get("isbn_confidence") in ("high", "medium")
    isbns = [v["isbn13"] for v in b.get("volumes") or [] if v.get("isbn13")] if verified else []
    title = kb._clean_title(b.get("title", ""))
    queries = isbns[:1] + [title + " " + (b.get("authors") or [""])[0]]
    for q in queries:
        try:
            r = await client.get("https://book.douban.com/j/subject_suggest", params={"q": q}, headers={"Referer": "https://book.douban.com/"})
            items = r.json() if r.status_code == 200 else []
        except (httpx.HTTPError, ValueError):
            items = []
        if not isinstance(items, list):
            continue
        want = _norm(title)
        for it in items[:5]:
            if not isinstance(it, dict) or it.get("type") not in (None, "b"):
                continue
            got = _norm(str(it.get("title", "")))
            # 按 ISBN 查到的直接用；按书名查到的要求书名能对上，避免张冠李戴
            if q in isbns or (want and (want in got or got in want) and len(got) >= 2):
                pic = str(it.get("pic") or "")
                if pic and "book-default" not in pic:
                    img = await _download(client, pic.replace("/s/public/", "/l/public/").replace("/view/subject/s/", "/view/subject/l/"), "https://book.douban.com/")
                    if img is None:
                        img = await _download(client, pic, "https://book.douban.com/")
                    if img:
                        return img
    for isbn in isbns[:1]:  # 退一步：从条目页的 og:image 取
        try:
            r = await client.get(f"https://book.douban.com/isbn/{isbn}/", headers={"Referer": "https://book.douban.com/"}, follow_redirects=True)
        except httpx.HTTPError:
            continue
        if r.status_code == 200 and (urlparse(str(r.url)).hostname or "").endswith("douban.com"):
            m = re.search(r'<meta\s+property="og:image"\s+content="([^"]+)"', r.text)
            if m:
                img = await _download(client, html.unescape(m.group(1)), "https://book.douban.com/")
                if img:
                    return img
    return None


async def _from_openlibrary(client: httpx.AsyncClient, b: dict[str, Any]) -> tuple[bytes, str] | None:
    isbns = []
    orig = (b.get("original") or {}).get("isbn13")
    if orig:
        isbns.append(orig)
    if b.get("lang") == "en" and b.get("isbn_confidence") in ("high", "medium"):
        isbns.extend(v["isbn13"] for v in b.get("volumes") or [] if v.get("isbn13"))
    for isbn in isbns[:2]:
        try:
            img = await _download(client, f"https://covers.openlibrary.org/b/isbn/{quote(str(isbn))}-L.jpg?default=false", "https://openlibrary.org/")
        except httpx.HTTPError:
            img = None
        if img:
            return img
    return None


async def fetch(bid: str) -> Path | None:
    """联网取一本书的封面并写入缓存。取不到返回 None，并记一个"近期不再重试"的标记。"""
    b = kb.book(bid)
    if not b:
        return None
    async with _sem:
        hit = local_file(bid)
        if hit:
            return hit
        img = None
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(8.0, connect=4.0), headers={"User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9"}) as client:
                for source in (_from_douban, _from_openlibrary):
                    try:
                        img = await source(client, b)
                    except (httpx.HTTPError, ValueError):
                        img = None
                    if img:
                        break
        except Exception:  # noqa: BLE001 - 封面获取失败不应影响任何其它功能
            img = None
        if not img:
            (_cache_dir() / f"{bid}.miss").write_text(str(int(time.time())))
            return None
        data, ctype = img
        path = _cache_dir() / f"{bid}{EXT[ctype]}"
        path.write_bytes(data)
        return path


def ensure_fetching(bid: str) -> bool:
    """后台开始获取（去重）。返回是否有获取任务在进行。"""
    if _recent_miss(bid):
        return False
    task = _inflight.get(bid)
    if task is None or task.done():
        task = asyncio.get_running_loop().create_task(fetch(bid))
        _inflight[bid] = task
        task.add_done_callback(lambda _t, k=bid: _inflight.pop(k, None) if _inflight.get(k) is _t else None)
    return True


# ------------------------------------------------------------------ 占位封面
PALETTE = [("#1f3a5f", "#e8eef7"), ("#5b2a3c", "#f7e9ee"), ("#27503f", "#e8f4ee"), ("#5a4520", "#f8f0de"), ("#3d2f66", "#eeeaf8"),
           ("#254f5c", "#e6f3f6"), ("#63331f", "#f9ebe4"), ("#33415c", "#eaedf3")]


def _wrap(text: str, per_line: int, max_lines: int) -> list[str]:
    lines, cur, width = [], "", 0.0
    for ch in text:
        w = 1.0 if ord(ch) > 0x2E7F else 0.55
        if width + w > per_line and cur:
            lines.append(cur)
            cur, width = "", 0.0
            if len(lines) == max_lines:
                break
        cur += ch
        width += w
    if cur and len(lines) < max_lines:
        lines.append(cur)
    elif cur and lines:
        lines[-1] = lines[-1][:-1] + "…"
    return lines


def placeholder_svg(title: str, author: str = "", tag: str = "") -> str:
    key = int(hashlib.md5((tag or title).encode("utf-8")).hexdigest(), 16)
    bg, fg = PALETTE[key % len(PALETTE)]
    title = kb._clean_title(title)[:60] or "书"
    lines = _wrap(title, 6.2, 4)
    y0 = 92 - (len(lines) - 1) * 13
    tspans = "".join(f'<tspan x="90" y="{y0 + i * 27}">{html.escape(ln)}</tspan>' for i, ln in enumerate(lines))
    author_line = html.escape(_wrap(author, 11, 1)[0]) if author else ""
    tag_line = html.escape(tag[:10]) if tag else ""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 250" width="180" height="250">'
        f'<rect width="180" height="250" fill="{bg}"/>'
        f'<rect x="10" y="10" width="160" height="230" fill="none" stroke="{fg}" stroke-opacity=".35"/>'
        f'<rect x="0" y="0" width="7" height="250" fill="#000" fill-opacity=".18"/>'
        f'<text fill="{fg}" font-family="\'Noto Serif SC\',\'Songti SC\',\'SimSun\',serif" font-size="22" font-weight="700" text-anchor="middle">{tspans}</text>'
        f'<line x1="62" y1="176" x2="118" y2="176" stroke="{fg}" stroke-opacity=".5"/>'
        f'<text x="90" y="198" fill="{fg}" fill-opacity=".85" font-family="system-ui,sans-serif" font-size="12" text-anchor="middle">{author_line}</text>'
        f'<text x="90" y="228" fill="{fg}" fill-opacity=".55" font-family="system-ui,sans-serif" font-size="10" text-anchor="middle">{tag_line}</text>'
        "</svg>"
    )


def placeholder_for(bid: str) -> str:
    b = kb.book(bid) or {}
    return placeholder_svg(b.get("title", bid), "、".join((b.get("authors") or [])[:2]), kb._subject_name(b.get("subject", "")))
