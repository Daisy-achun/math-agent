"""每轮对话注入给模型的"学生状态"：今天的日期、档案、目标与进展、记忆、番茄钟、已有页面。

系统提示词本身是固定不变的（这样提示缓存才能命中）；所有会变的东西都放在这里，
作为用户消息里的一个独立文本块发给模型，并且只在内容发生变化时才重新注入。
"""
from __future__ import annotations

import hashlib
from datetime import date, datetime
from typing import Any

from . import artifacts, materials, planner, practice, search, storage

WEEKDAYS = "一二三四五六日"


def _days_until(text: str, today: date) -> int | None:
    try:
        return (date.fromisoformat(str(text)[:10]) - today).days
    except (ValueError, TypeError):
        return None


def _ago(iso: str, today: date) -> str:
    try:
        d = (today - datetime.fromisoformat(iso).date()).days
    except (ValueError, TypeError):
        return ""
    return "今天" if d <= 0 else ("昨天" if d == 1 else f"{d} 天前")


def _goal_lines(g: dict[str, Any], today: date) -> list[str]:
    ms = g.get("milestones") or []
    done = sum(1 for m in ms if m.get("done"))
    head = f"- [{g['id']}] {g.get('title', '')}"
    if g.get("status") and g["status"] != "active":
        head += f"（{ {'paused': '已暂停', 'done': '已完成', 'dropped': '已放弃'}.get(g['status'], g['status']) }）"
    if g.get("deadline"):
        n = _days_until(g["deadline"], today)
        head += f"｜截止 {g['deadline']}" + (f"（还有 {n} 天）" if n is not None and n >= 0 else (f"（已过期 {-n} 天）" if n is not None else ""))
    if ms:
        head += f"｜里程碑 {done}/{len(ms)}"
    lines = [head]
    if g.get("why"):
        lines.append(f"  为什么：{g['why']}")
    for m in ms:
        if m.get("done"):
            continue
        n = _days_until(m.get("due", ""), today)
        due = f"（{m['due']}" + (f"，还有 {n} 天）" if n is not None and n >= 0 else (f"，已过期 {-n} 天）" if n is not None else "）")) if m.get("due") else ""
        lines.append(f"  ☐ [{m['id']}] {m['text']}{due}")
        if len(lines) > 7:
            lines.append("  …")
            break
    if g.get("next_action"):
        lines.append(f"  下一步：{g['next_action']}")
    log = g.get("log") or []
    if log:
        last = log[-1]
        lines.append(f"  最近进展（{_ago(last.get('ts', ''), today)}）：{last.get('note', '')}" + (f"｜状态：{last['mood']}" if last.get("mood") else ""))
        streak = storage.streak_days(g)
        if streak >= 2:
            lines.append(f"  已连续 {streak} 天有记录")
    else:
        lines.append(f"  还没有进展记录（目标创建于 {_ago(g.get('created', ''), today) or '不久前'}）")
    if g.get("cadence"):
        lines.append(f"  跟进节奏：{g['cadence']}")
    return lines


def build(uid: str, conv: dict[str, Any], settings: dict[str, Any], provider: str) -> str:
    today = date.today()
    out = ["<student_context>", f"今天：{today.isoformat()}（周{WEEKDAYS[today.weekday()]}）"]

    prof = {k: v for k, v in storage.get_profile(uid).items() if not k.startswith("_") and v}
    if prof:
        out.append("档案：")
        for k, v in prof.items():
            out.append(f"- {storage.PROFILE_FIELDS.get(k, k).split('（')[0]}：{v}")
    else:
        out.append("档案：空（还不了解这位同学；需要时自然地问，不要一上来就盘问）")

    goals = storage.get_goals(uid)
    active = [g for g in goals if g.get("status", "active") == "active"]
    others = [g for g in goals if g.get("status", "active") != "active"]
    if active:
        out.append("进行中的目标：")
        for g in active[:6]:
            out.extend(_goal_lines(g, today))
    else:
        out.append("进行中的目标：无")
    if others:
        out.append("其它目标：" + "；".join(f"[{g['id']}] {g.get('title', '')}（{g.get('status')}）" for g in others[:6]))

    out.extend(planner.context_lines(uid, today))
    out.extend(materials.context_lines(uid))
    out.extend(practice.context_lines(uid))

    mem = storage.get_memory(uid)
    if mem:  # 全部注入：遗忘由模型在写满时按重要性决定，而不是这里按时间截断
        used, limit = storage.memory_usage(mem), storage.MEMORY_LIMIT
        # 评测发现：不管记忆满不满，模型都常常只顾着回答（比如开书单）而忘了记他这轮说的新情况，所以这句提醒一直带着
        must = "他这轮说了新的进展、决定或变化，就要记下，并改掉被它推翻的旧条目"
        # 评测也发现：要求"一次腾到八成以下"会让模型当场大整理（一轮十几次调用、回复慢一倍），还会删掉仍有效的条目，
        # 所以这里只要求腾出够用的地方；大整理留给以后的对话后复盘
        room = "只腾出这次要记的地方：把同一件事的几条并成一条、删掉已经过去的，够用就停，不要借机把整份记忆重新整理一遍"
        if used > limit:
            out.append(f"记忆（{used}/{limit} 字，已超出上限。{must}；{room}）：")
        elif used > limit * 0.85:
            out.append(f"记忆（{used}/{limit} 字，快满了。{must}，满了也照样记；{room}）：")
        else:
            out.append(f"记忆（{used}/{limit} 字。{must}）：")
        for m in mem:
            out.append(f"- [{m['id']}] {m.get('text', '')}")

    fs = storage.focus_summary(uid)
    if fs["week_minutes"]:
        line = f"番茄钟：今天 {fs['today_count']} 个番茄、{fs['today_minutes']} 分钟；近 7 天共 {fs['week_minutes']} 分钟，{fs['week_days']} 天有专注"
        out.append(line + (f"；已连续 {fs['streak']} 天" if fs["streak"] >= 2 else ""))

    arts = artifacts.list_artifacts(uid)
    if arts:
        out.append("已有页面：")
        for a in arts[:12]:
            line = f"- [{a['id']}] {a.get('title', '')}（{a.get('kind', '')}，{str(a.get('updated', ''))[:10]}）"
            prog = artifacts.store_summary(uid, a["id"])
            if prog:
                line += "｜" + "；".join(prog[:2])
            out.append(line)

    if provider == "anthropic":
        web = bool(settings.get("web_search", True)) and (not settings.get("anthropic_base_url") or bool(settings.get("anthropic_full_features")))
    else:
        web = bool(settings.get("web_search", True)) and search.available(settings)
    out.append("联网搜索：" + ("可用" if web else "不可用（无法核实最新日期与政策；涉及时效信息时请如实说明并提醒以官网为准）"))
    out.append("</student_context>")
    return "\n".join(out)


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
