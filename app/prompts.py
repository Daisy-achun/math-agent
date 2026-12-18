"""系统提示词的装配与编辑。

提示词 = prompts/system.md + prompts/playbooks/*.md（按文件名排序依次拼接）。
全部是纯文本文件，可以直接用编辑器改，也可以在调试界面的"提示词"面板里改；改完下一条消息即生效。
"""
from __future__ import annotations

import hashlib
import re
import shutil
from pathlib import Path
from typing import Any

from .config import PROMPTS_DIR

_NAME = re.compile(r"^[A-Za-z0-9_\-]{1,60}\.md$")


def _files() -> list[Path]:
    files = []
    main = PROMPTS_DIR / "system.md"
    if main.exists():
        files.append(main)
    pb = PROMPTS_DIR / "playbooks"
    if pb.exists():
        files.extend(sorted(p for p in pb.glob("*.md") if _NAME.match(p.name)))
    return files


def _channel_file(channel: str | None) -> Path | None:
    if not channel or not re.fullmatch(r"[a-z]{1,20}", channel):
        return None
    p = PROMPTS_DIR / "channels" / f"{channel}.md"
    return p if p.exists() else None


def build_system(channel: str | None = None) -> str:
    """channel：前端渠道（如 "app" 为正式产品页），会在末尾追加 prompts/channels/<channel>.md 的说话风格要求。"""
    parts = []
    files = _files()
    extra = _channel_file(channel)
    if extra:
        files.append(extra)
    for p in files:
        text = p.read_text(encoding="utf-8").strip()
        # 文件开头的 <!-- … --> 是写给维护者看的说明，不发给模型
        text = re.sub(r"\A(?:<!--.*?-->\s*)+", "", text, flags=re.S).strip()
        if text:
            parts.append(text)
    if not parts:
        return "你是一位面向数学系本科生的学习助手。"
    return "\n\n".join(parts)


def system_hash() -> str:
    return hashlib.sha256(build_system().encode("utf-8")).hexdigest()[:12]


def list_files() -> list[dict[str, Any]]:
    out = []
    ch = PROMPTS_DIR / "channels"
    extra = sorted(p for p in ch.glob("*.md") if _NAME.match(p.name)) if ch.exists() else []
    for p in _files() + extra:
        rel = p.relative_to(PROMPTS_DIR).as_posix()
        text = p.read_text(encoding="utf-8")
        first = next((ln.strip("# ").strip() for ln in text.splitlines() if ln.startswith("#")), rel)
        out.append({"path": rel, "title": first, "chars": len(text), "has_backup": p.with_suffix(".md.orig").exists()})
    return out


def _resolve(rel: str) -> Path:
    if rel == "system.md":
        return PROMPTS_DIR / "system.md"
    m = re.fullmatch(r"(playbooks|channels)/([A-Za-z0-9_\-]{1,60}\.md)", rel)
    if not m:
        raise ValueError("只能编辑 prompts/system.md、prompts/playbooks/*.md 和 prompts/channels/*.md")
    return PROMPTS_DIR / m.group(1) / m.group(2)


def read_file(rel: str) -> str:
    p = _resolve(rel)
    if not p.exists():
        raise FileNotFoundError(rel)
    return p.read_text(encoding="utf-8")


def write_file(rel: str, text: str) -> None:
    p = _resolve(rel)
    if len(text) > 400_000:
        raise ValueError("内容过长")
    orig = p.with_suffix(".md.orig")
    if p.exists() and not orig.exists():
        shutil.copyfile(p, orig)  # 第一次修改前留一份原稿，方便恢复
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")


def restore_file(rel: str) -> bool:
    p = _resolve(rel)
    orig = p.with_suffix(".md.orig")
    if not orig.exists():
        return False
    shutil.copyfile(orig, p)
    return True
