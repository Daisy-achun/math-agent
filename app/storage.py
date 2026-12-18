"""本地 JSON 文件存储：每个用户一个目录（调试时只有一个 default 用户）。

data/
  users/<uid>/profile.json        学生档案
  users/<uid>/goals.json          目标（含里程碑、进展记录）
  users/<uid>/memory.json         助手记下的长期备忘
  users/<uid>/focus.json          番茄钟：每一段专注的记录
  users/<uid>/conversations/<cid>.json
  users/<uid>/artifacts/<aid>/…   交互页面（见 artifacts.py）
"""
from __future__ import annotations

import json
import os
import re
import secrets
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import DATA_DIR

_lock = threading.RLock()
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def today_str() -> str:
    return datetime.now().astimezone().strftime("%Y-%m-%d")


def new_id(prefix: str = "") -> str:
    return prefix + secrets.token_hex(6)


def safe_id(value: str, what: str = "id") -> str:
    """所有会拼进路径的标识都必须通过这里，防止目录穿越。"""
    if not isinstance(value, str) or not _ID_RE.match(value):
        raise ValueError(f"非法的 {what}: {value!r}")
    return value


def user_dir(uid: str) -> Path:
    d = DATA_DIR / "users" / safe_id(uid, "uid")
    d.mkdir(parents=True, exist_ok=True)
    return d


def read_json(path: Path, default: Any) -> Any:
    with _lock:
        if not path.exists():
            return default
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default


def write_json(path: Path, data: Any) -> None:
    with _lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, path)


# ------------------------------------------------------------------ 档案
PROFILE_FIELDS = {
    "name": "称呼",
    "school": "学校（或学校层次，如 985 / 211 / 双非）",
    "major": "专业（数学与应用数学 / 信息与计算科学 / 统计学 …）",
    "grade": "年级（如 大一下、大二上）",
    "direction": "目前倾向的去向（保研本专业 / 跨保计算机 / 考研 / 出国 / 就业 / 还没想好）",
    "interests": "感兴趣的方向",
    "courses": "这学期在上的课",
    "level": "基础与成绩情况（排名、绩点、薄弱环节）",
    "constraints": "现实约束（时间、经济、家庭、身体等）",
    "style": "偏好的交流与学习方式",
}


def get_profile(uid: str) -> dict[str, Any]:
    data = read_json(user_dir(uid) / "profile.json", {})
    return data if isinstance(data, dict) else {}


def update_profile(uid: str, patch: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        prof = get_profile(uid)
        for k, v in patch.items():
            if not isinstance(k, str) or len(k) > 40:
                continue
            if v is None or (isinstance(v, str) and not v.strip()):
                prof.pop(k, None)
            else:
                prof[k] = v.strip()[:600] if isinstance(v, str) else v
        prof["_updated"] = now_iso()
        write_json(user_dir(uid) / "profile.json", prof)
        return prof


# ------------------------------------------------------------------ 备忘
def get_memory(uid: str) -> list[dict[str, Any]]:
    data = read_json(user_dir(uid) / "memory.json", [])
    return data if isinstance(data, list) else []


# 记忆是"一份有总字数上限的笔记"（借鉴 Hermes Agent）：全部注入给模型，写满就拒绝，由模型自己合并或删掉过时的。
# 这样遗忘按重要性由模型决定，而不是按时间悄悄丢掉最早的条目。
MEMORY_LIMIT = 1500       # 全部条目的总字数
MEMORY_ITEM_MAX = 200     # 单条上限：一条记一件事


class MemoryFull(Exception):
    """写入后会超过上限。带上写入前后的用量，由调用方决定怎么告诉模型。"""

    def __init__(self, message: str, used_before: int, used_after: int):
        super().__init__(message)
        self.used_before, self.used_after = used_before, used_after


def memory_usage(mem: list[dict[str, Any]]) -> int:
    return sum(len(str(m.get("text") or "")) for m in mem)


def change_memory(uid: str, *, add: list[str] | None = None, replace: dict[str, str] | None = None,
                  forget: list[str] | None = None, enforce_limit: bool = True) -> dict[str, Any]:
    """一次原子地完成删除、改写、新增。

    enforce_limit：写入后超过 MEMORY_LIMIT 且用量比写入前更多时拒绝（抛 MemoryFull），什么都不改。
    只减不增的操作（删除、改短）永远放行，这样已经超限的旧数据也能一步步合并下来。
    返回 {"added": [...], "replaced": [...], "forgotten": [...], "missing": [...], "used": n, "limit": MEMORY_LIMIT}。
    """
    add = [t.strip() for t in (add or []) if t and t.strip()]
    replace = {k: v.strip() for k, v in (replace or {}).items() if k and v and v.strip()}
    forget = [f for f in (forget or []) if f]
    for t in add + list(replace.values()):
        if len(t) > MEMORY_ITEM_MAX:
            raise ValueError(f"单条记忆最多 {MEMORY_ITEM_MAX} 字（这条 {len(t)} 字）。一条只记一件事，拆开或写得更精炼。")
    with _lock:
        mem = get_memory(uid)
        before = memory_usage(mem)
        ids = {m.get("id") for m in mem}
        missing = [i for i in forget + list(replace) if i not in ids]
        forgotten = [i for i in forget if i in ids]
        kept = [m for m in mem if m.get("id") not in set(forgotten)]
        replaced = []
        for m in kept:
            if m.get("id") in replace:
                m["text"], m["ts"] = replace[m["id"]], now_iso()
                replaced.append(m)
        existing = {str(m.get("text") or "") for m in kept}
        added = []
        for t in add:
            if t in existing:  # 一字不差的重复不再写
                continue
            item = {"id": new_id("m"), "text": t, "kind": "note", "ts": now_iso()}
            kept.append(item)
            existing.add(t)
            added.append(item)
        after = memory_usage(kept)
        if enforce_limit and after > MEMORY_LIMIT and after > before:
            raise MemoryFull(f"记忆写入后会是 {after}/{MEMORY_LIMIT} 字，超出上限。", before, after)
        write_json(user_dir(uid) / "memory.json", kept)
        return {"added": added, "replaced": replaced, "forgotten": forgotten, "missing": missing, "used": after, "limit": MEMORY_LIMIT}


def add_memory(uid: str, text: str, kind: str = "note") -> dict[str, Any]:
    """手动添加（调试台、评测预置用），不受总字数上限约束。"""
    res = change_memory(uid, add=[text], enforce_limit=False)
    return res["added"][0] if res["added"] else next(m for m in get_memory(uid) if m.get("text") == text.strip())


def delete_memory(uid: str, mid: str) -> bool:
    with _lock:
        mem = get_memory(uid)
        kept = [m for m in mem if m.get("id") != mid]
        write_json(user_dir(uid) / "memory.json", kept)
        return len(kept) != len(mem)


# ------------------------------------------------------------------ 目标
GOAL_STATUSES = ("active", "paused", "done", "dropped")


def get_goals(uid: str) -> list[dict[str, Any]]:
    data = read_json(user_dir(uid) / "goals.json", [])
    return data if isinstance(data, list) else []


def _save_goals(uid: str, goals: list[dict[str, Any]]) -> None:
    write_json(user_dir(uid) / "goals.json", goals)


def get_goal(uid: str, gid: str) -> dict[str, Any] | None:
    for g in get_goals(uid):
        if g.get("id") == gid:
            return g
    return None


def save_goal(uid: str, data: dict[str, Any]) -> dict[str, Any]:
    """新建或更新目标。data 里带 id 则更新对应目标（只改给出的字段）。"""
    with _lock:
        goals = get_goals(uid)
        gid = data.get("id")
        goal = next((g for g in goals if g.get("id") == gid), None) if gid else None
        if goal is None:
            if gid:
                raise KeyError(f"没有 id 为 {gid} 的目标")
            goal = {
                "id": new_id("g"), "title": "", "why": "", "kind": "other", "deadline": "", "status": "active",
                "milestones": [], "next_action": "", "log": [], "artifact_ids": [], "created": now_iso(),
            }
            goals.append(goal)
        for key in ("title", "why", "kind", "deadline", "next_action", "metric", "cadence"):
            if key in data and data[key] is not None:
                goal[key] = str(data[key]).strip()[:400]
        if data.get("status") in GOAL_STATUSES:
            goal["status"] = data["status"]
        if isinstance(data.get("milestones"), list):
            old = {m.get("id"): m for m in goal.get("milestones", [])}
            new_ms = []
            for i, m in enumerate(data["milestones"][:40]):
                if isinstance(m, str):
                    m = {"text": m}
                if not isinstance(m, dict) or not str(m.get("text", "")).strip():
                    continue
                mid = m.get("id") or f"s{i + 1}"
                prev = old.get(mid, {})
                done = bool(m.get("done", prev.get("done", False)))
                new_ms.append({
                    "id": str(mid)[:20], "text": str(m["text"]).strip()[:300], "due": str(m.get("due", prev.get("due", "")) or "")[:40],
                    "done": done, "done_at": prev.get("done_at") or (now_iso() if done else ""),
                })
            goal["milestones"] = new_ms
        if data.get("artifact_id"):
            ids = goal.setdefault("artifact_ids", [])
            if data["artifact_id"] not in ids:
                ids.append(data["artifact_id"])
        goal["updated"] = now_iso()
        _save_goals(uid, goals)
        return goal


def log_progress(uid: str, gid: str, note: str, *, milestone_ids: list[str] | None = None, minutes: int | None = None,
                 mood: str | None = None, next_action: str | None = None, status: str | None = None) -> dict[str, Any]:
    with _lock:
        goals = get_goals(uid)
        goal = next((g for g in goals if g.get("id") == gid), None)
        if goal is None:
            raise KeyError(f"没有 id 为 {gid} 的目标")
        entry: dict[str, Any] = {"ts": now_iso(), "date": today_str(), "note": note.strip()[:600]}
        if minutes:
            entry["minutes"] = int(minutes)
        if mood:
            entry["mood"] = str(mood)[:40]
        done_now = []
        for m in goal.get("milestones", []):
            if milestone_ids and m.get("id") in milestone_ids and not m.get("done"):
                m["done"] = True
                m["done_at"] = now_iso()
                done_now.append(m["id"])
        if done_now:
            entry["milestones_done"] = done_now
        goal.setdefault("log", []).append(entry)
        if len(goal["log"]) > 400:
            goal["log"] = goal["log"][-400:]
        if next_action is not None:
            goal["next_action"] = next_action.strip()[:400]
        if status in GOAL_STATUSES:
            goal["status"] = status
        goal["updated"] = now_iso()
        _save_goals(uid, goals)
        return goal


def set_milestone(uid: str, gid: str, mid: str, done: bool) -> dict[str, Any] | None:
    with _lock:
        goals = get_goals(uid)
        goal = next((g for g in goals if g.get("id") == gid), None)
        if goal is None:
            return None
        for m in goal.get("milestones", []):
            if m.get("id") == mid:
                m["done"] = bool(done)
                m["done_at"] = now_iso() if done else ""
        goal["updated"] = now_iso()
        _save_goals(uid, goals)
        return goal


def delete_goal(uid: str, gid: str) -> bool:
    with _lock:
        goals = get_goals(uid)
        kept = [g for g in goals if g.get("id") != gid]
        _save_goals(uid, kept)
        return len(kept) != len(goals)


def streak_days(goal: dict[str, Any]) -> int:
    """连续有进展记录的天数（截至今天或昨天）。"""
    days = sorted({e.get("date") for e in goal.get("log", []) if e.get("date")}, reverse=True)
    if not days:
        return 0
    from datetime import date, timedelta

    try:
        cur = date.fromisoformat(days[0])
    except ValueError:
        return 0
    if (date.today() - cur).days > 1:
        return 0
    n = 1
    for d in days[1:]:
        try:
            prev = date.fromisoformat(d)
        except ValueError:
            break
        if (cur - prev).days == 1:
            n += 1
            cur = prev
        else:
            break
    return n


# ------------------------------------------------------------------ 对话
def conv_dir(uid: str) -> Path:
    d = user_dir(uid) / "conversations"
    d.mkdir(parents=True, exist_ok=True)
    return d


def new_conversation(uid: str) -> dict[str, Any]:
    conv = {
        "id": new_id("c"), "title": "新对话", "created": now_iso(), "updated": now_iso(),
        "messages": [],      # 发给模型的规范消息（Anthropic Messages 格式，只增不改）
        "display": [],       # 界面回放用的事件列表
        "ctx_hash": "",      # 上一次注入的“学生状态”摘要的哈希
        "container_id": None,
        "provider": "",
    }
    save_conversation(uid, conv)
    return conv


def get_conversation(uid: str, cid: str) -> dict[str, Any] | None:
    data = read_json(conv_dir(uid) / f"{safe_id(cid, 'conversation id')}.json", None)
    return data if isinstance(data, dict) else None


def save_conversation(uid: str, conv: dict[str, Any]) -> None:
    conv["updated"] = now_iso()
    write_json(conv_dir(uid) / f"{safe_id(conv['id'], 'conversation id')}.json", conv)


def list_conversations(uid: str) -> list[dict[str, Any]]:
    out = []
    for p in conv_dir(uid).glob("*.json"):
        c = read_json(p, None)
        if isinstance(c, dict) and c.get("id"):
            out.append({"id": c["id"], "title": c.get("title", ""), "updated": c.get("updated", ""), "turns": sum(1 for d in c.get("display", []) if d.get("role") == "user")})
    out.sort(key=lambda c: c["updated"], reverse=True)
    return out


def delete_conversation(uid: str, cid: str) -> bool:
    p = conv_dir(uid) / f"{safe_id(cid, 'conversation id')}.json"
    if p.exists():
        p.unlink()
        return True
    return False


# ------------------------------------------------------------------ 专注（番茄钟）
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
FOCUS_KEEP = 3000


def get_focus(uid: str) -> list[dict[str, Any]]:
    data = read_json(user_dir(uid) / "focus.json", [])
    return data if isinstance(data, list) else []


def add_focus(uid: str, data: dict[str, Any]) -> dict[str, Any]:
    """记一段专注。start / end 是浏览器给的毫秒时间戳，date 是他那边的本地日期；同一个 start 重复提交只记一次。"""
    try:
        start, end = int(data.get("start")), int(data.get("end"))
        minutes = int(data.get("minutes"))
        planned = int(data.get("planned") or minutes)
    except (TypeError, ValueError):
        raise ValueError("专注记录格式不对")
    if end <= start or not 1 <= minutes <= 240 or not 1 <= planned <= 240:
        raise ValueError("专注时长不合理")
    day = str(data.get("date") or "")
    if not _DATE_RE.match(day):
        day = datetime.fromtimestamp(start / 1000).astimezone().strftime("%Y-%m-%d")
    path = user_dir(uid) / "focus.json"
    with _lock:
        items = get_focus(uid)
        for it in items:
            if it.get("start_ms") == start:
                return it
        rec = {
            "id": new_id("f_"), "date": day,
            "start": datetime.fromtimestamp(start / 1000).astimezone().isoformat(timespec="seconds"),
            "start_ms": start, "end_ms": end, "minutes": minutes, "planned": planned, "completed": bool(data.get("completed")),
        }
        items.append(rec)
        write_json(path, items[-FOCUS_KEEP:])
    return rec


def focus_summary(uid: str) -> dict[str, Any]:
    """今天 / 近 7 天的专注情况，给模型的上下文用。"""
    from datetime import date, timedelta

    today = date.today()
    week = {(today - timedelta(days=i)).isoformat() for i in range(7)}
    by_day: dict[str, int] = {}
    t_count = t_min = 0
    for it in get_focus(uid):
        d = it.get("date", "")
        by_day[d] = by_day.get(d, 0) + int(it.get("minutes") or 0)
        if d == today.isoformat():
            t_min += int(it.get("minutes") or 0)
            t_count += 1 if it.get("completed") else 0
    streak, cur = 0, today if today.isoformat() in by_day else today - timedelta(days=1)
    while cur.isoformat() in by_day:
        streak += 1
        cur -= timedelta(days=1)
    return {
        "today_count": t_count, "today_minutes": t_min,
        "week_minutes": sum(m for d, m in by_day.items() if d in week), "week_days": sum(1 for d in by_day if d in week),
        "streak": streak,
    }
