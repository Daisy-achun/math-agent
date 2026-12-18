"""学习计划与日历：每天要做的具体任务、固定日程（考试、课、截止）、每周可用时间。

data/users/<uid>/plan.json
{
  "availability": {"mon": 120, ..., "sun": 180, "note": "周三晚上有课"},   # 每天大约能拿出多少分钟学习
  "items": [
    {"id", "date": "YYYY-MM-DD", "title", "detail", "minutes", "kind", "goal_id",
     "status": "todo" | "done" | "skipped", "done_at", "note", "time": "19:30"（可选）, "source": "xiaoke" | "user",
     "created", "updated"}
  ],
  "updated": ...
}

kind：study（学新内容）/ review（复习）/ practice（做题）/ exam（考试，固定日程）/ class（课程）/ deadline（截止）/ rest（休息、缓冲）/ other。
其中 exam / class / deadline 是“固定日程”，不算学习任务，也不会被 Coco 随手挪动。
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from . import storage

WEEKDAY_KEYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
WEEKDAY_CN = "一二三四五六日"
KINDS = ("study", "review", "practice", "exam", "class", "deadline", "rest", "other")
FIXED_KINDS = ("exam", "class", "deadline")
STATUSES = ("todo", "done", "skipped")
KIND_CN = {"study": "学", "review": "复习", "practice": "练习", "exam": "考试", "class": "课", "deadline": "截止", "rest": "缓冲", "other": "其他"}
MAX_ITEMS = 3000


def _path(uid: str):
    return storage.user_dir(uid) / "plan.json"


def get_plan(uid: str) -> dict[str, Any]:
    data = storage.read_json(_path(uid), {})
    if not isinstance(data, dict):
        data = {}
    data.setdefault("availability", {})
    data.setdefault("items", [])
    return data


def _save(uid: str, plan: dict[str, Any]) -> None:
    plan["updated"] = storage.now_iso()
    items = plan.get("items", [])
    if len(items) > MAX_ITEMS:  # 太旧的已完成项先丢
        items.sort(key=lambda it: it.get("date", ""))
        plan["items"] = items[-MAX_ITEMS:]
    storage.write_json(_path(uid), plan)


def parse_date(text: Any) -> date | None:
    try:
        return date.fromisoformat(str(text).strip()[:10])
    except (TypeError, ValueError):
        return None


def _clean_item(raw: dict[str, Any], base: dict[str, Any] | None = None) -> dict[str, Any]:
    it = dict(base or {})
    if "date" in raw:
        d = parse_date(raw.get("date"))
        if d is None:
            raise ValueError(f"日期格式不对：{raw.get('date')!r}，要用 YYYY-MM-DD")
        it["date"] = d.isoformat()
    for key, limit in (("title", 120), ("detail", 600), ("note", 300), ("time", 12)):
        if key in raw and raw[key] is not None:
            it[key] = str(raw[key]).strip()[:limit]
    if "minutes" in raw and raw["minutes"] is not None:
        try:
            it["minutes"] = max(0, min(int(raw["minutes"]), 24 * 60))
        except (TypeError, ValueError):
            pass
    if raw.get("kind") in KINDS:
        it["kind"] = raw["kind"]
    if "goal_id" in raw:
        it["goal_id"] = str(raw.get("goal_id") or "")[:40]
    if raw.get("status") in STATUSES:
        if raw["status"] != it.get("status"):
            it["done_at"] = storage.now_iso() if raw["status"] == "done" else ""
        it["status"] = raw["status"]
    return it


def add_items(uid: str, items: list[dict[str, Any]], *, source: str = "xiaoke", goal_id: str | None = None,
              replace_from: str | None = None, replace_to: str | None = None) -> dict[str, Any]:
    """加一批任务。给了 replace_from/replace_to 时，先删掉这段日期里（同一目标的）还没完成的、Coco 排的学习任务——
    用来“重排一段时间”。已完成 / 跳过的记录和用户自己加的、固定日程都保留。"""
    with storage._lock:
        plan = get_plan(uid)
        removed = 0
        if replace_from or replace_to:
            lo = parse_date(replace_from) or date.min
            hi = parse_date(replace_to) or date.max
            kept = []
            for it in plan["items"]:
                d = parse_date(it.get("date"))
                in_range = d is not None and lo <= d <= hi
                same_goal = not goal_id or it.get("goal_id") == goal_id
                movable = it.get("status", "todo") == "todo" and it.get("source") != "user" and it.get("kind") not in FIXED_KINDS
                if in_range and same_goal and movable:
                    removed += 1
                    continue
                kept.append(it)
            plan["items"] = kept
        added = []
        for raw in items[:200]:
            if not isinstance(raw, dict) or not str(raw.get("title") or "").strip():
                continue
            it = _clean_item(raw, {"kind": "study", "status": "todo", "minutes": 0, "detail": "", "note": ""})
            if "date" not in it:
                raise ValueError(f"任务“{raw.get('title')}”缺少 date")
            if goal_id and not it.get("goal_id"):
                it["goal_id"] = goal_id
            it.update(id=storage.new_id("t"), source=source if source in ("xiaoke", "user") else "xiaoke",
                      created=storage.now_iso(), updated=storage.now_iso())
            plan["items"].append(it)
            added.append(it)
        _save(uid, plan)
        return {"added": added, "removed": removed}


def update_item(uid: str, tid: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    with storage._lock:
        plan = get_plan(uid)
        for i, it in enumerate(plan["items"]):
            if it.get("id") == tid:
                new = _clean_item(patch, it)
                new["updated"] = storage.now_iso()
                plan["items"][i] = new
                _save(uid, plan)
                return new
        return None


def delete_item(uid: str, tid: str) -> bool:
    with storage._lock:
        plan = get_plan(uid)
        kept = [it for it in plan["items"] if it.get("id") != tid]
        if len(kept) == len(plan["items"]):
            return False
        plan["items"] = kept
        _save(uid, plan)
        return True


def set_availability(uid: str, patch: dict[str, Any]) -> dict[str, Any]:
    with storage._lock:
        plan = get_plan(uid)
        av = plan.setdefault("availability", {})
        for k in WEEKDAY_KEYS:
            if k in patch and patch[k] is not None:
                try:
                    av[k] = max(0, min(int(patch[k]), 16 * 60))
                except (TypeError, ValueError):
                    pass
        if "note" in patch and patch["note"] is not None:
            av["note"] = str(patch["note"]).strip()[:300]
        _save(uid, plan)
        return av


def items_between(plan: dict[str, Any], lo: date, hi: date) -> list[dict[str, Any]]:
    out = []
    for it in plan.get("items", []):
        d = parse_date(it.get("date"))
        if d is not None and lo <= d <= hi:
            out.append(it)
    out.sort(key=lambda it: (it.get("date", ""), it.get("time") or "99", it.get("created", "")))
    return out


def day_load(plan: dict[str, Any], d: date) -> int:
    return sum(int(it.get("minutes") or 0) for it in plan.get("items", [])
               if it.get("date") == d.isoformat() and it.get("kind") not in FIXED_KINDS and it.get("status") != "skipped")


def capacity(plan: dict[str, Any], d: date) -> int | None:
    v = (plan.get("availability") or {}).get(WEEKDAY_KEYS[d.weekday()])
    return int(v) if isinstance(v, (int, float)) else None


def overloaded_days(plan: dict[str, Any], lo: date, hi: date) -> list[str]:
    out = []
    d = lo
    while d <= hi:
        cap, load = capacity(plan, d), day_load(plan, d)
        if cap is not None and load > cap * 1.1 and load - cap >= 15:
            out.append(f"{d.isoformat()}（安排 {load} 分钟，可用约 {cap} 分钟）")
        d += timedelta(days=1)
    return out


def overdue(plan: dict[str, Any], today: date, days: int = 14) -> list[dict[str, Any]]:
    lo = today - timedelta(days=days)
    return [it for it in items_between(plan, lo, today - timedelta(days=1))
            if it.get("status", "todo") == "todo" and it.get("kind") not in FIXED_KINDS]


def week_stats(plan: dict[str, Any], today: date) -> dict[str, int]:
    """本周（周一到今天）学习任务的完成情况。"""
    monday = today - timedelta(days=today.weekday())
    tasks = [it for it in items_between(plan, monday, today) if it.get("kind") not in FIXED_KINDS]
    return {"total": len(tasks), "done": sum(1 for it in tasks if it.get("status") == "done"),
            "skipped": sum(1 for it in tasks if it.get("status") == "skipped"),
            "minutes_done": sum(int(it.get("minutes") or 0) for it in tasks if it.get("status") == "done")}


def view(it: dict[str, Any]) -> dict[str, Any]:
    """给模型看的精简形式。"""
    out = {"id": it.get("id"), "date": it.get("date"), "title": it.get("title"), "kind": it.get("kind"),
           "minutes": it.get("minutes"), "status": it.get("status")}
    for k in ("time", "detail", "note", "goal_id"):
        if it.get(k):
            out[k] = it[k]
    if it.get("source") == "user":
        out["source"] = "user"
    return out


def line(it: dict[str, Any], with_date: bool = False) -> str:
    mark = {"done": "☑", "skipped": "⤼"}.get(it.get("status", "todo"), "☐")
    if it.get("kind") in FIXED_KINDS:
        mark = "◆"
    d = parse_date(it.get("date"))
    head = f"{it.get('date')}（周{WEEKDAY_CN[d.weekday()]}）" if with_date and d else ""
    bits = [f"{mark} [{it.get('id')}] {head}{it.get('time', '') + ' ' if it.get('time') else ''}{it.get('title', '')}"]
    extra = []
    if it.get("minutes"):
        extra.append(f"{it['minutes']} 分钟")
    if it.get("kind") and it["kind"] not in ("study",):
        extra.append(KIND_CN.get(it["kind"], it["kind"]))
    if it.get("source") == "user":
        extra.append("他自己加的")
    if it.get("note"):
        extra.append(f"备注：{it['note']}")
    if extra:
        bits.append("（" + "，".join(extra) + "）")
    return "".join(bits)


def context_lines(uid: str, today: date) -> list[str]:
    """注入给模型的“计划”部分。没有计划时返回空列表。"""
    plan = get_plan(uid)
    av = plan.get("availability") or {}
    has_av = any(isinstance(av.get(k), (int, float)) for k in WEEKDAY_KEYS)
    if not plan.get("items") and not has_av:
        return []
    out = ["学习计划（日历）："]
    if has_av:
        out.append("  每天可用时间：" + "，".join(f"周{WEEKDAY_CN[i]} {av[k]} 分钟" for i, k in enumerate(WEEKDAY_KEYS)
                                          if isinstance(av.get(k), (int, float))) + (f"；{av['note']}" if av.get("note") else ""))
    else:
        out.append("  每天可用时间：还不知道（排计划前要先问）")
    todays = items_between(plan, today, today)
    out.append("  今天：" + ("无安排" if not todays else ""))
    out.extend("    " + line(it) for it in todays)
    nxt = items_between(plan, today + timedelta(days=1), today + timedelta(days=2))
    if nxt:
        out.append("  接下来两天：")
        out.extend("    " + line(it, True) for it in nxt[:10])
    od = overdue(plan, today)
    if od:
        out.append(f"  过期没完成的（最近两周，{len(od)} 项）：")
        out.extend("    " + line(it, True) for it in od[:8])
        if len(od) > 8:
            out.append("    …")
    ws = week_stats(plan, today)
    if ws["total"]:
        out.append(f"  本周到今天：学习任务 {ws['total']} 项，完成 {ws['done']}，跳过 {ws['skipped']}，已完成约 {ws['minutes_done']} 分钟")
    fixed = [it for it in items_between(plan, today, today + timedelta(days=60)) if it.get("kind") in FIXED_KINDS]
    if fixed:
        out.append("  接下来的固定日程：" + "；".join(f"{it['date']} {it.get('title', '')}" for it in fixed[:6]))
    last = max((parse_date(it.get("date")) for it in plan["items"] if it.get("kind") not in FIXED_KINDS and parse_date(it.get("date"))),
               default=None)
    if last is not None:
        left = (last - today).days
        out.append(f"  计划已经排到 {last.isoformat()}" + (f"（还剩 {left} 天）" if left >= 0 else "（已经排完了，需要接着排）"))
    return out
