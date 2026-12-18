"""学习计划（日历）、学习资料、刷题批改、情绪调节小组件——这几组工具的定义与处理函数。

由 tools.py 在末尾合并进 TOOLS / HANDLERS。
"""
from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path
from typing import Any

from . import artifacts, materials, planner, practice, storage
from .tools import ToolContext, ToolResult, _json

WELLBEING_DIR = Path(__file__).resolve().parent / "wellbeing"
WELLBEING = {
    "breathing": ("一起深呼吸", "跟着圆圈呼吸几轮（生理叹息 / 方块呼吸 / 4-7-8），让身体先慢下来。"),
    "grounding": ("5-4-3-2-1 回到当下", "用五种感官把注意力拉回此刻，适合心慌、脑子停不下来的时候。"),
    "meditation": ("几分钟的冥想", "数呼吸或身体扫描，1 / 3 / 5 分钟，跟着引导慢慢放松。"),
    "bubbles": ("捏泡泡", "随手捏一捏的解压小游戏。"),
    "worry_box": ("烦恼收纳盒", "把担心写下来、分一分类，放进盒子里，先放下。"),
}

_TASK_ITEM = {
    "type": "object",
    "properties": {
        "date": {"type": "string", "description": "YYYY-MM-DD"},
        "title": {"type": "string", "description": "具体到能直接开始做，如“数分：看完 4.2 节一致连续，做课后 1、3、5”。"},
        "detail": {"type": "string", "description": "怎么做、做到什么程度算完成（可选）。"},
        "minutes": {"type": "integer", "description": "预计分钟数。"},
        "kind": {"type": "string", "enum": list(planner.KINDS)},
        "time": {"type": "string", "description": "具体时间，如 19:30（固定日程才需要）。"},
        "goal_id": {"type": "string"},
    },
    "required": ["date", "title"],
}

TOOL_DEFS: list[dict[str, Any]] = [
    {
        "name": "plan_schedule",
        "description": (
            "往学习日历里排任务（显示在“目标 → 日历”，每天提醒他今天做什么）。用于：为一个目标做逐日计划、把考试/课/截止日期记进日历、"
            "重排一段时间的计划。\n"
            "排之前必须清楚：目标与截止日期、他现在的水平和还剩哪些内容、每天大约能拿出多少时间（不知道就先问，并用 availability 记下来）。"
            "详细任务只排最近 7–14 天，更远的用每周一条 review/milestone 性质的粗任务；每天的量不超过可用时间的八成，每周留一个缓冲日。\n"
            "replace_from/replace_to：先清掉这段日期里（同一 goal_id 的）还没完成、由 Coco 排的学习任务再写入新的，用来重排；"
            "已完成的记录、他自己加的任务和固定日程不会被删。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "goal_id": {"type": "string", "description": "这批任务服务的目标 id（可选）。"},
                "tasks": {"type": "array", "items": _TASK_ITEM},
                "replace_from": {"type": "string", "description": "重排的起始日期 YYYY-MM-DD（可选）。"},
                "replace_to": {"type": "string", "description": "重排的结束日期 YYYY-MM-DD（可选）。"},
                "availability": {
                    "type": "object",
                    "description": "每天可用于学习的分钟数（他说了才填），如 {\"mon\":120,\"sat\":240,\"note\":\"周三晚上有课\"}。",
                    "properties": {**{k: {"type": "integer"} for k in planner.WEEKDAY_KEYS}, "note": {"type": "string"}},
                },
                "summary": {"type": "string", "description": "一句话说明这次排了什么 / 为什么这样调整（会显示给用户）。"},
            },
        },
    },
    {
        "name": "plan_update",
        "description": (
            "修改日历里已有的任务：标记完成 / 跳过、改日期（顺延）、改内容或时长、删除。用户说“今天的做完了”“明天有事”“这个太多了”时用。"
            "批量顺延就在 changes 里逐条给新 date。也可以只更新 availability。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "changes": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "status": {"type": "string", "enum": list(planner.STATUSES)},
                            "date": {"type": "string"}, "title": {"type": "string"}, "detail": {"type": "string"},
                            "minutes": {"type": "integer"}, "note": {"type": "string", "description": "完成情况或原因，如“只做了一半，第 3 题不会”。"},
                            "delete": {"type": "boolean"},
                        },
                        "required": ["id"],
                    },
                },
                "availability": {
                    "type": "object",
                    "properties": {**{k: {"type": "integer"} for k in planner.WEEKDAY_KEYS}, "note": {"type": "string"}},
                },
            },
        },
    },
    {
        "name": "get_plan",
        "description": "查看日历里某段日期的全部任务（含完成情况和 id）。学生上下文只列了今天、近两天和过期项；要重排、做周复盘或看更远的安排时先用它。",
        "input_schema": {
            "type": "object",
            "properties": {
                "from": {"type": "string", "description": "YYYY-MM-DD，默认今天。"},
                "to": {"type": "string", "description": "YYYY-MM-DD，默认 from 之后 13 天。"},
            },
        },
    },
    {
        "name": "read_material",
        "description": (
            "读取用户上传的学习资料（课件、笔记、试卷、作业）的文字内容，可按页读。讲题、出题、复习前先读相关的页，"
            "回答里引用“第几页”。一次最多返回约一万二千字；长资料先用 search_materials 定位再读。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "资料 id（学生上下文里的 [m…]）。"},
                "pages": {"type": "string", "description": "页码，如 \"3-5,8\"；不填则从头读。"},
            },
            "required": ["id"],
        },
    },
    {
        "name": "search_materials",
        "description": "在用户的全部学习资料（或指定的一份）里按关键词查找，返回命中的资料、页码和片段。关键词用资料里可能出现的原词，如“一致连续”“Cauchy”。",
        "input_schema": {
            "type": "object",
            "properties": {"query": {"type": "string"}, "id": {"type": "string", "description": "只在这一份资料里找（可选）。"}},
            "required": ["query"],
        },
    },
    {
        "name": "create_practice",
        "description": (
            "出一套练习题，在对话里显示成练习卡片：用户可以点“开始计时”进入专注刷题，做完在卡片里写答案或拍照交给你批改。"
            "题目根据他的资料（往年试卷、课件、作业）、薄弱点和错题本来出，难度循序渐进；答案和解析要准确（计算题先用 math_compute 验算），"
            "答案只存进系统、不显示给用户，批改时你能看到。一次 3–8 题为宜。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "如“数分 · 一致连续 专项 5 题”。"},
                "course": {"type": "string"},
                "material_id": {"type": "string", "description": "出题依据的资料 id（可选）。"},
                "minutes": {"type": "integer", "description": "建议用时（分钟）。"},
                "questions": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "stem": {"type": "string", "description": "题干，公式用 $…$。"},
                            "answer": {"type": "string", "description": "标准答案 / 要点。"},
                            "solution": {"type": "string", "description": "解题过程或评分要点（可选）。"},
                            "points": {"type": "number"},
                            "topic": {"type": "string", "description": "知识点，如“一致连续”。"},
                            "difficulty": {"type": "string", "enum": ["基础", "中等", "提高"]},
                        },
                        "required": ["stem", "answer"],
                    },
                },
            },
            "required": ["title", "questions"],
        },
    },
    {
        "name": "grade_work",
        "description": (
            "批改用户交上来的作业 / 练习（文字或照片），在对话里显示成批改单，并把做错和部分对的题自动收进错题本。"
            "像认真负责的家教那样批：逐题判对错、给分；comment 指出具体错在哪一步、为什么错、怎么改（证明题看逻辑链是否完整、条件是否用全）；"
            "error_type 归类错因；对的题也简短说一句好在哪。照片看不清的地方如实说明，不要猜。"
            "批改练习卡片时带上 set_id，标准答案用 get_practice 查。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "set_id": {"type": "string", "description": "对应的练习 id（批改 create_practice 出的题时给）。"},
                "title": {"type": "string", "description": "如“数分第 4 周作业”。"},
                "items": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "no": {"type": "string", "description": "题号。"},
                            "question": {"type": "string", "description": "题目（简述即可；练习卡片的题可省略）。"},
                            "student_answer": {"type": "string", "description": "他的答案 / 关键步骤（简述）。"},
                            "verdict": {"type": "string", "enum": list(practice.VERDICTS)},
                            "score": {"type": "number"},
                            "points": {"type": "number"},
                            "comment": {"type": "string", "description": "空白题可以不写。"},
                            "error_type": {"type": "string", "enum": list(practice.ERROR_TYPES)},
                            "correct_answer": {"type": "string", "description": "正确答案或关键修正。"},
                            "topic": {"type": "string"},
                        },
                        "required": ["no", "verdict"],
                    },
                },
                "summary": {"type": "string", "description": "总评：整体掌握情况、最该补的一点、下一步练什么（2–3 句）。"},
            },
            "required": ["title", "items", "summary"],
        },
    },
    {
        "name": "get_practice",
        "description": "查看练习卷（含标准答案与解析）或错题本。批改练习前、出“错题重练”前、复盘时用。",
        "input_schema": {
            "type": "object",
            "properties": {
                "set_id": {"type": "string", "description": "给出则返回这套练习的题目、答案和历次得分。"},
                "mistakes": {"type": "string", "enum": ["open", "mastered", "all"], "description": "返回错题本（默认 open：还没掌握的）。"},
                "topic": {"type": "string", "description": "只看某个知识点的错题。"},
                "mark_mastered": {"type": "array", "items": {"type": "string"}, "description": "把这些错题 id 标记为已掌握（他重做对了时）。"},
            },
        },
    },
    {
        "name": "show_wellbeing",
        "description": (
            "在对话旁打开一个情绪调节小组件。breathing 跟着圆圈深呼吸（紧张、心慌、考前）；grounding 5-4-3-2-1 感官着陆（焦虑、思绪乱转）；"
            "meditation 1/3/5 分钟数呼吸或身体扫描（疲惫、紧绷、想换个状态）；bubbles 捏泡泡解压小游戏（烦躁、学不进去想放空一下）；"
            "worry_box 烦恼收纳盒（担心的事太多、脑子停不下来）。\n"
            "先接住他的情绪、征得同意（或他主动要）再打开，一次只给一个；打开后用一两句话说怎么用，不要长篇说教。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": list(WELLBEING)},
                "note": {"type": "string", "description": "给他的一句话，会显示在页面标题下（可选）。"},
            },
            "required": ["kind"],
        },
    },
]


# ------------------------------------------------------------------ 计划
def _plan_result(uid: str, changed_dates: list[str]) -> dict[str, Any]:
    plan = planner.get_plan(uid)
    days = sorted({d for d in changed_dates if planner.parse_date(d)})
    out: dict[str, Any] = {}
    if days:
        lo, hi = planner.parse_date(days[0]), planner.parse_date(days[-1])
        over = planner.overloaded_days(plan, lo, hi)
        if over:
            out["overloaded"] = over
            out["hint"] = "这些天的安排超过了他的可用时间，考虑减量或挪到别的天。"
    if not any(isinstance((plan.get("availability") or {}).get(k), (int, float)) for k in planner.WEEKDAY_KEYS):
        out["availability_unknown"] = "还不知道他每天能拿出多少时间；方便时问一句并用 availability 记下。"
    return out


async def _plan_schedule(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    if a.get("availability"):
        planner.set_availability(ctx.uid, a["availability"])
    tasks = a.get("tasks") or []
    goal_id = a.get("goal_id") or None
    if goal_id and not storage.get_goal(ctx.uid, goal_id):
        return ToolResult(_json({"error": f"没有 id 为 {goal_id} 的目标。",
                                 "goals": [{"id": g["id"], "title": g.get("title")} for g in storage.get_goals(ctx.uid)]}), is_error=True)
    if not tasks and not a.get("availability"):
        return ToolResult(_json({"error": "请给出 tasks 或 availability。"}), is_error=True)
    res = planner.add_items(ctx.uid, tasks, goal_id=goal_id, replace_from=a.get("replace_from"), replace_to=a.get("replace_to"))
    await ctx.emit("state", {"changed": ["plan"]})
    added = res["added"]
    if added:
        dates = sorted(it["date"] for it in added)
        await ctx.emit("component", {"component": "plan_update", "data": {
            "summary": a.get("summary") or "", "added": len(added), "removed": res["removed"], "from": dates[0], "to": dates[-1],
            "preview": [planner.view(it) for it in sorted(added, key=lambda x: x["date"])[:6]]}})
    out = {"added": len(added), "removed_old": res["removed"],
           "range": f"{min(it['date'] for it in added)} ~ {max(it['date'] for it in added)}" if added else "",
           **_plan_result(ctx.uid, [it["date"] for it in added])}
    out["message"] = "已写入日历。回复里简短说明这周怎么安排、为什么这样排，提醒他在“目标 → 日历”里每天勾选完成。"
    return ToolResult(_json(out))


async def _plan_update(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    out: dict[str, Any] = {"updated": [], "deleted": [], "not_found": []}
    dates = []
    for ch in a.get("changes") or []:
        tid = ch.get("id") or ""
        if ch.get("delete"):
            (out["deleted"] if planner.delete_item(ctx.uid, tid) else out["not_found"]).append(tid)
            continue
        it = planner.update_item(ctx.uid, tid, {k: v for k, v in ch.items() if k != "id"})
        if it is None:
            out["not_found"].append(tid)
        else:
            out["updated"].append(planner.view(it))
            dates.append(it["date"])
    if a.get("availability"):
        out["availability"] = planner.set_availability(ctx.uid, a["availability"])
    await ctx.emit("state", {"changed": ["plan"]})
    out.update(_plan_result(ctx.uid, dates))
    if out["not_found"]:
        out["hint"] = "有的 id 不存在；用 get_plan 查一下当前任务的 id。"
    return ToolResult(_json(out), is_error=bool(out["not_found"]) and not out["updated"] and not out["deleted"])


async def _get_plan(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    lo = planner.parse_date(a.get("from")) or date.today()
    hi = planner.parse_date(a.get("to")) or lo + timedelta(days=13)
    if (hi - lo).days > 120:
        hi = lo + timedelta(days=120)
    plan = planner.get_plan(ctx.uid)
    items = planner.items_between(plan, lo, hi)
    out: dict[str, Any] = {"from": lo.isoformat(), "to": hi.isoformat(), "availability": plan.get("availability") or {},
                           "items": [planner.view(it) for it in items[:150]]}
    if len(items) > 150:
        out["truncated"] = f"共 {len(items)} 项，只显示前 150 项，请缩小日期范围。"
    over = planner.overloaded_days(plan, lo, hi)
    if over:
        out["overloaded"] = over
    od = planner.overdue(plan, date.today())
    if od:
        out["overdue"] = [planner.view(it) for it in od[:20]]
    return ToolResult(_json(out))


# ------------------------------------------------------------------ 资料
async def _read_material(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    res = materials.read(ctx.uid, a.get("id") or "", a.get("pages") or "")
    if "error" in res:
        res["materials"] = [{"id": m["id"], "title": m["title"], "pages": m.get("pages")} for m in materials.list_materials(ctx.uid)[:20]]
        return ToolResult(_json(res), is_error=True)
    return ToolResult(_json(res))


async def _search_materials(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    if not materials.list_materials(ctx.uid):
        return ToolResult(_json({"error": "他还没有上传任何资料。可以提醒他在“目标 → 学习资料”里上传课件、笔记或往年试卷。"}), is_error=True)
    res = materials.search(ctx.uid, a.get("query") or "", a.get("id") or "")
    return ToolResult(_json(res), is_error="error" in res)


# ------------------------------------------------------------------ 刷题批改
async def _create_practice(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    s = practice.create_set(ctx.uid, a.get("title") or "练习", a.get("questions") or [], course=a.get("course") or "",
                            material_id=a.get("material_id") or "", minutes=a.get("minutes"))
    await ctx.emit("component", {"component": "practice", "data": practice.public_set(s)})
    await ctx.emit("state", {"changed": ["practice"]})
    return ToolResult(_json({"id": s["id"], "questions": len(s["questions"]), "minutes": s["minutes"],
                             "message": "练习卡片已显示（不含答案）。回复里一两句话：这套题练什么、建议用时，做完在卡片里交卷或拍照发来。不要把题目再抄一遍。"}))


async def _grade_work(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    set_id = a.get("set_id") or ""
    if set_id and not practice.get_set(ctx.uid, set_id):
        set_id = ""
    res = practice.record_grading(ctx.uid, set_id=set_id, title=a.get("title") or "批改", items=a.get("items") or [],
                                  summary=a.get("summary") or "")
    att = res["attempt"]
    await ctx.emit("component", {"component": "grading", "data": {
        "title": a.get("title") or "批改", "score": att["score"], "total": att["total"], "summary": att["summary"],
        "items": res["items"], "mistakes_added": len(res["mistakes_added"])}})
    await ctx.emit("state", {"changed": ["practice"]})
    wrong_topics = sorted({c["topic"] for c in res["items"] if c["verdict"] != "correct" and c["topic"]})
    return ToolResult(_json({"score": f"{att['score']:g}/{att['total']:g}", "mistakes_added": len(res["mistakes_added"]),
                             "weak_topics": wrong_topics,
                             "message": "批改单已显示（逐题详情不用在回复里重复）。回复里：先肯定做得好的地方，再说最关键的一个问题，"
                                        "问他要不要针对错题讲一讲或再练几道；如果和日历上的任务对应，记得用 plan_update 标记完成。"}))


async def _get_practice(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    out: dict[str, Any] = {}
    for xid in a.get("mark_mastered") or []:
        m = practice.update_mistake(ctx.uid, xid, {"status": "mastered", "reviewed": True})
        out.setdefault("marked_mastered", []).append(xid if m else f"{xid}（不存在）")
    if a.get("set_id"):
        s = practice.get_set(ctx.uid, a["set_id"])
        if not s:
            sets = practice.get_all(ctx.uid)["sets"][-10:]
            return ToolResult(_json({"error": "没有这套练习。", "sets": [{"id": x["id"], "title": x["title"]} for x in sets]}), is_error=True)
        out["set"] = s
    if a.get("mistakes") or not a.get("set_id"):
        ms = practice.list_mistakes(ctx.uid, a.get("mistakes") or "open", a.get("topic") or "")
        out["mistakes"] = ms[:30]
        out["mistakes_total"] = len(ms)
    if out.get("marked_mastered"):
        await ctx.emit("state", {"changed": ["practice"]})
    return ToolResult(_json(out))


# ------------------------------------------------------------------ 情绪小组件
async def _show_wellbeing(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    kind = a.get("kind") or ""
    if kind not in WELLBEING:
        return ToolResult(_json({"error": f"kind 只能是 {list(WELLBEING)}"}), is_error=True)
    path = WELLBEING_DIR / f"{kind}.html"
    if not path.is_file():
        return ToolResult(_json({"error": "这个小组件暂时不可用，请改用文字陪他做。"}), is_error=True)
    title, summary = WELLBEING[kind]
    html = path.read_text(encoding="utf-8")
    note = (a.get("note") or "").strip()
    if note:
        import html as _h
        html = f'<p class="mk-note" style="text-align:center;opacity:.8;margin:0 0 8px">{_h.escape(note[:120])}</p>\n' + html
    meta, _notes = artifacts.create(ctx.uid, title, html, kind="tool", summary=summary, conversation_id=ctx.conv.get("id"))
    await ctx.emit("artifact", {"id": meta["id"], "title": meta["title"], "kind": "tool", "summary": summary,
                                "version": meta.get("version", 1), "url": f"/artifacts/{meta['id']}?v={meta.get('version', 1)}"})
    await ctx.emit("state", {"changed": ["artifacts"]})
    return ToolResult(_json({"opened": title, "id": meta["id"],
                             "message": "小组件已在旁边打开。用一两句温和的话告诉他怎么开始，不要再长篇解释；结束后可以问问他现在感觉怎么样。"}))


HANDLERS = {
    "plan_schedule": _plan_schedule, "plan_update": _plan_update, "get_plan": _get_plan,
    "read_material": _read_material, "search_materials": _search_materials,
    "create_practice": _create_practice, "grade_work": _grade_work, "get_practice": _get_practice,
    "show_wellbeing": _show_wellbeing,
}
