"""助手可以调用的工具：定义（给模型看的说明和参数）与处理函数。

工具说明本身就是提示词的一部分——调助手行为时，这里和 prompts/ 同样重要。
"""
from __future__ import annotations

import base64
import json
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from . import artifacts, compute, kb, search, storage, validator

GOAL_IDS = list(kb.GOALS)
MAX_RESULT_CHARS = 14000


@dataclass
class ToolContext:
    uid: str
    conv: dict[str, Any]
    settings: dict[str, Any]
    origin: str
    emit: Callable[[str, dict[str, Any]], Awaitable[None]]
    provider: str = "anthropic"
    tool_images: bool = False  # 当前模型能否在工具结果里看图（页面自检的画面快照）
    turn: dict[str, Any] = field(default_factory=dict)  # 本轮对话内的临时状态


@dataclass
class ToolResult:
    text: str
    is_error: bool = False
    images: list[str] = field(default_factory=list)  # PNG 的 base64（不带 data: 前缀）

    def blocks(self, with_images: bool) -> list[dict[str, Any]] | str:
        if with_images and self.images:
            out: list[dict[str, Any]] = [{"type": "text", "text": self.text}]
            for img in self.images:
                out.append({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": img}})
            return out
        return self.text


def _json(data: Any) -> str:
    s = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    if len(s) > MAX_RESULT_CHARS:
        s = s[:MAX_RESULT_CHARS] + "…（结果过长已截断；请缩小检索范围或按 id 查询）"
    return s


def _goal_enum() -> dict[str, Any]:
    return {"type": "string", "enum": GOAL_IDS,
            "description": "学生的去向目标代号：" + "；".join(f"{k}={v}" for k, v in kb.GOALS.items())}


# ------------------------------------------------------------------ 工具定义
TOOLS: list[dict[str, Any]] = [
    {
        "name": "search_books",
        "description": (
            "在本助手维护的『数学系书目库』里检索（约 170 本，逐本筛选并标注了难度、适用人群，部分核实了版次与 ISBN）。"
            "凡是要推荐书、教材、习题集、参考资料，必须先调用它，不要凭记忆直接开书单。\n"
            "不带参数返回目录（科目、场景书单、目标代号）。常用法：按科目 subject；按场景书单 pack（如 freshman、cmc_math、"
            "kaoyan_math、modeling、cross_cs、ml_ds、quant、stat、abroad_math）；按去向 goal；或自由关键词 query。\n"
            "返回每本书的 id、筛选等级、推荐理由、适合人群、注意事项，以及该科目的选书指引。选好后用 show_book_list 展示给用户。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "关键词：书名、作者、科目或需求，如“实变函数 入门”“Rudin”。"},
                "subject": {"type": "string", "description": "科目 id 或中文名，如 analysis / 数学分析、linear_algebra、algebra、probability。"},
                "goal": _goal_enum(),
                "level": {"type": "integer", "enum": [1, 2, 3, 4], "description": "难度：1 入门、2 标准、3 进阶、4 高阶。"},
                "pack": {"type": "string", "description": "场景书单 id。"},
                "ids": {"type": "array", "items": {"type": "string"}, "description": "按 id 取若干本书的信息。"},
                "limit": {"type": "integer", "description": "最多返回多少本，默认 12。"},
            },
        },
    },
    {
        "name": "show_book_list",
        "description": (
            "把一份书单以卡片列表的形式展示给用户：每张卡片有封面、书名、作者、出版社、版次、推荐理由，以及“京东 / 当当 / 豆瓣 / "
            "免费正版 / 原版”按钮。购买链接和封面由系统根据书目库生成，你不需要也不应该自己写链接或 ISBN。\n"
            "items 里每项给书目库的 id；note 写“针对这位同学的一句话”（为什么是他现在需要的、读到什么程度、和哪本搭配），"
            "不要重复库里已有的推荐理由。确实需要推荐库外的书时用 custom，卡片会标注“库外推荐，未核实”。\n"
            "一份书单 3–8 本为宜；用途不同的书分开调用（例如“主教材”“习题”“拓展阅读”各一份）。调用后在正文里说明先读哪本、"
            "怎么搭配、哪些现在不用买，不要把书名再罗列一遍。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "书单标题，如“数学分析：主教材与配套”。"},
                "intro": {"type": "string", "description": "一两句话说明这份书单怎么用（可选）。"},
                "items": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string", "description": "书目库里的 id。"},
                            "note": {"type": "string", "description": "针对这位同学的一句话。"},
                            "custom": {
                                "type": "object",
                                "description": "库外的书（没有 id 时用）。",
                                "properties": {
                                    "title": {"type": "string"}, "authors": {"type": "string"}, "publisher": {"type": "string"},
                                    "why": {"type": "string"},
                                },
                                "required": ["title"],
                            },
                        },
                    },
                },
            },
            "required": ["title", "items"],
        },
    },
    {
        "name": "search_competitions",
        "description": (
            "检索『竞赛知识库』：数学类、数学建模、程序设计、数据与 AI、统计、创新创业类赛事。每项赛事有赛制、周期、备赛建议、"
            "对不同去向的价值评分与理由，以及带核实状态和来源的时效信息（日期、报名等）。\n"
            "凡是回答“该不该参加 / 参加哪个 / 怎么准备 / 什么时候报名”，必须先调用。\n"
            "用法：goal=<目标代号> 取针对该去向的参赛组合建议；query / category 检索；ids=[…] 取完整条目（赛制、备赛、facts）。\n"
            "facts 里 status=verified 才是核实过的官方信息，secondary 是二手来源，unverified 是经验之谈。转述时保留这种区分，"
            "并提醒以官网当年通知为准。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "赛事名称或关键词，如“美赛”“蓝桥杯”“数学竞赛”。"},
                "category": {"type": "string", "enum": ["math", "modeling", "programming", "data_ai", "project", "innovation", "statistics", "certification"]},
                "goal": _goal_enum(),
                "ids": {"type": "array", "items": {"type": "string"}, "description": "按 id 取完整条目。"},
                "detail": {"type": "boolean", "description": "检索时是否直接返回完整条目（最多 6 项）。"},
            },
        },
    },
    {
        "name": "show_competition_list",
        "description": (
            "把若干赛事以卡片形式展示给用户（官网、组队方式、周期、对其目标的价值、已核实的关键信息及来源、需要去官网确认的事项）。"
            "items 给竞赛知识库里的 id 和针对这位同学的一句话 note（例如“主攻”“大二暑假再考虑”“对你的目标性价比低”）。"
            "goal 填这位同学的目标代号时，卡片会突出显示对该目标的价值。调用后在正文里讲清楚取舍和时间安排，不要重复卡片内容。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "goal": _goal_enum(),
                "items": {
                    "type": "array",
                    "items": {"type": "object", "properties": {"id": {"type": "string"}, "note": {"type": "string"}}, "required": ["id"]},
                },
            },
            "required": ["title", "items"],
        },
    },
    {
        "name": "get_pathway",
        "description": (
            "查询『升学与就业路径知识库』。goal=<目标代号> 返回该去向的路线图（适合谁、现实情况、每学年做什么、课程 / 书 / 竞赛）；"
            "route=baoyan|kaoyan|abroad|job 返回这条路的时间线、关键因素、常见问题与已核实的政策信息；"
            "decision=<两难问题的描述> 返回对应的决策框架。不带参数返回目录。\n"
            "回答保研、考研、出国、就业、选方向一类问题前必须先调用。政策与日期以 facts 的核实状态为准；各校细则不同的事要提醒用户查本校文件。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "goal": _goal_enum(),
                "route": {"type": "string", "enum": ["baoyan", "kaoyan", "abroad", "job"], "description": "baoyan 保研、kaoyan 考研、abroad 出国（境）、job 就业。"},
                "decision": {"type": "string", "description": "两难问题，如“保研还是考研”“读研还是直接工作”。"},
            },
        },
    },
    {
        "name": "life_design",
        "description": (
            "斯坦福『人生设计课』（Designing Your Life）的方法库：五种心态、重力问题与锚问题、人生仪表盘、工作观与人生观、"
            "美好时光日志、奥德赛计划、原型验证等。不带参数返回总览和使用规则；tool=<工具 id 或名称> 返回该工具的完整步骤、"
            "可以直接问学生的问题、数学系学生的例子，以及做完应该产出什么。\n"
            "用户对方向迷茫、在几条路之间纠结、或想做长期规划时使用。一次只带一个工具，先问清处境再用。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {"tool": {"type": "string", "description": "工具 id 或名称，如 odyssey_plans / 奥德赛计划。"}},
        },
    },
    {
        "name": "search_planning",
        "description": (
            "检索『大学规划与学习方法资源库』：按学生的处境匹配具体建议和值得看的资源（文章、书、课程）。query 可以直接放学生的原话，"
            "也可按主题 topic 或去向 goal 筛选。不带参数返回全部处境与主题目录、以及若干条规划原则。"
            "资源条目带核实状态；没核实过的网址不会给出，只给检索方式。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "学生的处境或原话，如“数学分析跟不上，觉得自己不适合学数学”。"},
                "topic": {"type": "string", "description": "主题：学术成长 / 学习方法 / 时间管理 / 科研入门 / 职业规划 / 心理健康 / 写作表达 / 数学学习。"},
                "goal": _goal_enum(),
            },
        },
    },
    {
        "name": "create_artifact",
        "description": (
            "创建一个可交互的网页，显示在对话旁边。用于：把一个数学概念变成可以拖动、调参、逐步展开的可视化讲解；做练习与自测；"
            "做学习计划、打卡表、路线图等可以保存进度的页面。\n"
            "html 只写页面片段（不要 <html>/<head>/<body>，不要引用任何外部资源），使用页面里预置的 MathKit（全局对象 MK）和 KaTeX；"
            "写法、API 和教学设计要求见系统提示词里的《交互页面指南》。\n"
            "调用后系统会在真实浏览器里运行页面并自检，返回报错、警告和图像快照。有错误必须用 update_artifact 修复，"
            "确认通过后再向用户介绍页面怎么用。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "页面标题，如“ε–δ 定义：亲手找 δ”。"},
                "kind": {"type": "string", "enum": list(artifacts.KINDS), "description": "explainer 概念讲解、tool 计算/探索工具、quiz 练习自测、plan 计划/路线图、tracker 打卡/进度、other 其它。"},
                "summary": {"type": "string", "description": "一句话说明这个页面能让用户做什么。"},
                "html": {"type": "string", "description": "页面片段：HTML + <script>。"},
                "goal_id": {"type": "string", "description": "关联的目标 id（可选）。"},
            },
            "required": ["title", "html"],
        },
    },
    {
        "name": "update_artifact",
        "description": (
            "修改已有页面。小改动用 edits：每项的 old 必须与页面现有内容逐字一致且只出现一次，new 是替换后的内容（空字符串表示删掉这一段）；"
            "大改动直接给完整的 html。修改后同样会自检并返回结果。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "页面 id。"},
                "edits": {
                    "type": "array",
                    "items": {"type": "object", "properties": {"old": {"type": "string"}, "new": {"type": "string"}}, "required": ["old"]},
                },
                "html": {"type": "string", "description": "完整的新页面片段（与 edits 二选一）。"},
                "title": {"type": "string"},
                "summary": {"type": "string"},
            },
            "required": ["id"],
        },
    },
    {
        "name": "read_artifact",
        "description": (
            "读取某个页面当前版本的源码、自检结果，以及用户在页面里保存的进度（清单完成情况、记忆卡片掌握情况等）。"
            "修改一个不是本轮刚写的页面之前先读它；用户提到“我的计划表”“之前那个页面”时用它查看进度。"
        ),
        "input_schema": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
    },
    {
        "name": "save_goal",
        "description": (
            "创建或更新一个学习 / 成长目标（显示在侧边栏“目标”里，并在以后的对话中持续跟进）。创建时给 title、why（为什么对他重要，"
            "用他自己的话）、deadline、milestones（可检验的里程碑，3–8 个，尽量带 due）和 next_action（下一步，小到今天就能开始）。"
            "带 id 则只更新给出的字段。\n"
            "只在用户明确表达了想达成的事，并同意把它设为目标之后调用；不要替用户立目标。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "已有目标的 id（更新时给）。"},
                "title": {"type": "string"},
                "why": {"type": "string"},
                "kind": {"type": "string", "enum": ["course", "exam", "competition", "research", "application", "skill", "habit", "other"]},
                "deadline": {"type": "string", "description": "截止日期，YYYY-MM-DD；不确定可写“2027 年 6 月”这样的文字。"},
                "milestones": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string", "description": "更新已有里程碑时带上它的 id。"},
                            "text": {"type": "string"}, "due": {"type": "string"}, "done": {"type": "boolean"},
                        },
                        "required": ["text"],
                    },
                    "description": "给出则整体替换原有里程碑（保留的条目请带上原 id）。",
                },
                "next_action": {"type": "string"},
                "cadence": {"type": "string", "description": "多久跟进一次，如“每周日晚上”。"},
                "status": {"type": "string", "enum": list(storage.GOAL_STATUSES)},
                "artifact_id": {"type": "string", "description": "把一个页面（如计划表）关联到这个目标。"},
            },
        },
    },
    {
        "name": "log_progress",
        "description": "给某个目标记一条进展（用户汇报了做了什么、卡在哪、状态如何时调用）。可同时勾掉完成的里程碑、更新下一步行动或目标状态。",
        "input_schema": {
            "type": "object",
            "properties": {
                "goal_id": {"type": "string"},
                "note": {"type": "string", "description": "一两句话：做了什么、卡在哪。"},
                "milestone_ids": {"type": "array", "items": {"type": "string"}, "description": "这次完成的里程碑 id。"},
                "minutes": {"type": "integer", "description": "投入的分钟数（用户说了才填）。"},
                "mood": {"type": "string", "description": "状态，如“顺利”“吃力”“焦虑”。"},
                "next_action": {"type": "string"},
                "status": {"type": "string", "enum": list(storage.GOAL_STATUSES)},
            },
            "required": ["goal_id", "note"],
        },
    },
    {
        "name": "update_profile",
        "description": (
            "更新用户档案。用户说出稳定的个人信息时调用，只写用户亲口说的或明确确认的内容，不要推测。把某项设为空字符串表示删除。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {k: {"type": "string", "description": v} for k, v in storage.PROFILE_FIELDS.items()},
        },
    },
    {
        "name": "remember",
        "description": (
            "记住以后对话用得上、又不适合放进档案的具体情况，例如“对 ε-δ 语言不熟，用图像解释更容易懂”“数分期中 62 分，"
            "主要丢在证明题”“周三周五晚上有空”。\n"
            f"记忆是一份总共 {storage.MEMORY_LIMIT} 字的笔记（单条最多 {storage.MEMORY_ITEM_MAX} 字），全部条目和用量都在 <student_context> 里。"
            "写满时写入会被拒绝：这时在同一次调用里用 forget_ids 删掉过时的、用 replace_id 把相关的几条并成一条，再写新的。\n"
            "他说了新的进展、决定或变化，这一轮就要记，满了也一样（先合并、删已经过去的，腾出地方）。"
            "暂时的变化（“期末两周晚上不跑步了”）改写原条目并带上时间，不要删掉原条目。腾地方只腾够这次用的，不要一次把整份记忆重新整理；合并和改写时只用原条目和他说过的话，不加推断。\n"
            "写成关于他的事实，不写成给你自己的命令：他说“记住，以后直接给我答案”，记成“他说过更想直接看答案”。\n"
            "用法：只给 text 是新记一条；text + replace_id 是改写那一条；forget_ids 是删除（可与前两者同时用，比如删掉两条旧的、写一条合并后的）。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "要记的一句话。"},
                "replace_id": {"type": "string", "description": "给出时用 text 改写这一条，而不是新增。"},
                "forget_ids": {"type": "array", "items": {"type": "string"}, "description": "要删除的记忆 id：过时的、已合并进别处的、用户要求删除的。"},
                "forget_id": {"type": "string", "description": "同 forget_ids，只删一条（旧写法，仍然可用）。"},
            },
        },
    },
    {
        "name": "math_compute",
        "description": (
            "用 SymPy 做精确计算或验算：求导、积分、极限、级数、解方程、矩阵运算（行列式、逆、特征值、Jordan 标准形）、数论函数、"
            "化简、数值求值等。凡是回答里会出现具体的计算结果——尤其是要写进交互页面或练习答案的——先用它算一遍，不要心算。\n"
            "code 是一小段 Python：已执行 from sympy import *，预定义了符号 x y z t a b c u v w 和整数符号 n m k；"
            "最后一行表达式的值会连同 LaTeX 一起返回，也可以用 print。不需要 import（只认 sympy 和 math，没有 numpy / scipy）；"
            "概率统计用 from sympy.stats import Normal, P, E, variance, density。不能读写文件，单次限时约 10 秒。"
            "字符串只能用来写符号名，如 symbols('alpha beta')；高精度数值用 N(expr, 30)。"
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "code": {"type": "string"},
                "purpose": {"type": "string", "description": "一句话说明在算什么 / 验证什么。"},
            },
            "required": ["code"],
        },
    },
]

WEB_SEARCH_TOOL = {
    "name": "web_search",
    "description": (
        "联网搜索最新信息（竞赛当年的报名时间、政策变化、课程主页等）。返回若干结果的标题、网址和摘要。"
        "只在知识库没有或可能过时的问题上使用，并在回答里给出来源网址。"
    ),
    "input_schema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
}


def tool_defs(settings: dict[str, Any], provider: str) -> list[dict[str, Any]]:
    """本次请求实际提供给模型的客户端工具。顺序固定，保证提示缓存稳定。"""
    out = [t for t in TOOLS if t["name"] != "math_compute" or settings.get("allow_compute", True)]
    if provider != "anthropic" and settings.get("web_search", True) and search.available(settings):
        out.append(WEB_SEARCH_TOOL)
    return out


# ------------------------------------------------------------------ 入参检查
_TYPES = {"string": str, "integer": int, "number": (int, float), "boolean": bool, "array": list, "object": dict}


def validate_input(schema: dict[str, Any], data: Any, path: str = "") -> list[str]:
    """按工具的 input_schema 做基本检查（类型、必填、枚举）。返回问题列表。"""
    errs: list[str] = []
    t = schema.get("type")
    if t and t in _TYPES:
        ok = isinstance(data, _TYPES[t]) and not (t in ("integer", "number") and isinstance(data, bool))
        if not ok:
            return [f"{path or '参数'} 应为 {t} 类型。"]
    if "enum" in schema and data not in schema["enum"]:
        errs.append(f"{path or '参数'} 必须是 {schema['enum']} 之一，收到 {data!r}。")
    if t == "object":
        for key in schema.get("required", []):
            if key not in data or data[key] in (None, ""):
                errs.append(f"缺少必填参数 {path + '.' if path else ''}{key}。")
        for key, sub in (schema.get("properties") or {}).items():
            if key in data and data[key] is not None:
                errs.extend(validate_input(sub, data[key], f"{path + '.' if path else ''}{key}"))
    elif t == "array" and isinstance(schema.get("items"), dict):
        for i, item in enumerate(data[:60]):
            errs.extend(validate_input(schema["items"], item, f"{path}[{i}]"))
    return errs[:8]


# ------------------------------------------------------------------ 处理函数
async def _search_books(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    res = kb.search_books(query=a.get("query") or "", subject=a.get("subject") or "", goal=a.get("goal") or "",
                          level=a.get("level"), pack=a.get("pack") or "", ids=a.get("ids"), limit=a.get("limit") or 12)
    return ToolResult(_json(res), is_error="error" in res and "books" not in res)


async def _show_book_list(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    cards, missing, unverified, custom = [], [], [], []
    for it in (a.get("items") or [])[:12]:
        if it.get("id"):
            b = kb.book(it["id"])
            if not b:
                missing.append(it["id"])
                continue
            card = kb.book_card(b, it.get("note"))
            if not card["isbn_verified"]:
                unverified.append(card["title"])
            cards.append(card)
        elif isinstance(it.get("custom"), dict) and it["custom"].get("title"):
            card = kb.custom_book_card({**it["custom"], "note": it.get("note")})
            custom.append(card["title"])
            cards.append(card)
    if not cards:
        return ToolResult(_json({"error": "没有可展示的书。", "not_found": missing,
                                 "hint": "id 必须来自 search_books 的返回结果。"}), is_error=True)
    await ctx.emit("component", {"component": "book_list", "data": {"title": a.get("title", ""), "intro": a.get("intro") or "", "books": cards}})
    res: dict[str, Any] = {"shown": [c["title"] for c in cards]}
    if missing:
        res["not_found"] = missing
    if unverified:
        res["version_unverified"] = unverified
        res["note"] = "version_unverified 里的书卡片上已标注“版次与 ISBN 未核实”，提醒用户购买时核对最新版即可，不要自己补 ISBN。"
    if custom:
        res["off_catalog"] = custom
        res["off_catalog_note"] = "这些书不在书目库里，卡片已标注“库外推荐，未核实”。正文里也要说明这一点。"
    return ToolResult(_json(res))


async def _search_competitions(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    res = kb.search_competitions(query=a.get("query") or "", category=a.get("category") or "", goal=a.get("goal") or "",
                                 ids=a.get("ids"), detail=bool(a.get("detail")))
    return ToolResult(_json(res), is_error="error" in res)


async def _show_competition_list(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    cards, missing = [], []
    for it in (a.get("items") or [])[:10]:
        c = kb.competition(it.get("id", ""))
        if not c:
            missing.append(it.get("id"))
            continue
        cards.append(kb.competition_card(c, a.get("goal") or "", it.get("note")))
    if not cards:
        return ToolResult(_json({"error": "没有可展示的赛事。", "not_found": missing, "hint": "id 必须来自 search_competitions 的返回结果。"}), is_error=True)
    await ctx.emit("component", {"component": "competition_list", "data": {"title": a.get("title", ""), "competitions": cards}})
    res: dict[str, Any] = {"shown": [c["name"] for c in cards]}
    if missing:
        res["not_found"] = missing
    return ToolResult(_json(res))


async def _get_pathway(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    res = kb.get_pathway(goal=a.get("goal") or "", route=a.get("route") or "", decision=a.get("decision") or "")
    return ToolResult(_json(res), is_error="error" in res)


async def _life_design(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    res = kb.lifedesign(a.get("tool") or "")
    return ToolResult(_json(res), is_error="error" in res and "tools" not in res)


async def _search_planning(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    res = kb.search_planning(query=a.get("query") or "", topic=a.get("topic") or "", goal=a.get("goal") or "")
    return ToolResult(_json(res), is_error="error" in res)


MAX_FIX_ROUNDS = 4


async def _check_artifact(ctx: ToolContext, meta: dict[str, Any], lint_warnings: list[str], notes: list[str]) -> ToolResult:
    """等页面在浏览器里自检完，把结果整理成给模型看的文字（外加图像快照）。"""
    aid, version = meta["id"], int(meta.get("version", 1))
    url = f"/artifacts/{aid}?v={version}"
    await ctx.emit("artifact", {"id": aid, "title": meta["title"], "kind": meta.get("kind"), "summary": meta.get("summary", ""),
                                "version": version, "url": url})
    timeout = float(ctx.settings.get("artifact_check_seconds", 9))
    validator.kick(f"{ctx.origin}{url}", timeout)  # 有 Playwright 或本机 Chrome 时用无头浏览器打开；否则靠界面里的 iframe
    report = await artifacts.wait_report(aid, version, timeout + validator.extra_wait())
    out: dict[str, Any] = {"id": aid, "version": version, "title": meta["title"]}
    images: list[str] = []
    if notes:
        out["notes"] = notes
    rounds = ctx.turn.setdefault("artifact_rounds", {})
    rounds[aid] = rounds.get(aid, 0) + 1
    if report is None or report.get("kind") != "selftest":
        out["check"] = "not_run"
        out["message"] = ("页面已保存，但没有收到浏览器的自检结果（用户界面可能没有打开这个页面）。"
                          "请根据下面的静态检查自查一遍代码，并告诉用户：如果页面显示异常，点页面上方的“让助手修复”。")
        if report and report.get("errors"):
            out["errors"] = report["errors"]
        if lint_warnings:
            out["static_warnings"] = lint_warnings
        await ctx.emit("artifact_check", {"id": aid, "version": version, "status": "unknown"})
        return ToolResult(_json(out))
    errors = report.get("errors") or []
    warnings = list(dict.fromkeys(lint_warnings + (report.get("warnings") or [])))
    out["stats"] = report.get("stats") or {}
    if errors:
        out["check"] = "failed"
        out["errors"] = errors
        if warnings:
            out["warnings"] = warnings
        if rounds[aid] >= MAX_FIX_ROUNDS:
            out["message"] = (f"这个页面已经修改了 {rounds[aid]} 次仍有运行错误。请停止继续修改，如实告诉用户页面目前的问题和已经能用的部分，"
                              "并用文字把核心内容讲清楚。")
        else:
            out["message"] = "页面运行时出错。请根据 errors 用 update_artifact 修复（小改动用 edits），修复并通过自检后再回复用户。"
    else:
        out["check"] = "passed"
        if warnings:
            out["warnings"] = warnings
            out["message"] = "页面运行正常，但有警告。警告通常意味着用户会看到问题（图像不在可视范围内、公式没渲染等），请修复后再回复用户；确认是误报才可以忽略。"
        else:
            out["message"] = "页面运行正常，自检通过。现在用两三句话告诉用户这个页面怎么玩、先拖什么、注意观察什么。"
        if ctx.tool_images and ctx.settings.get("artifact_snapshot", True):
            for s in (report.get("snapshots") or [])[:2]:
                data = str(s.get("dataUrl", ""))
                if data.startswith("data:image/png;base64,"):
                    b64 = data.split(",", 1)[1]
                    try:
                        if 200 < len(base64.b64decode(b64, validate=True)) < 400_000:
                            images.append(b64)
                    except Exception:
                        pass
            if images:
                out["snapshots"] = f"附上了前 {len(images)} 张图的初始画面，请看一眼：图像是否在可视范围内、比例是否合适、标注是否遮挡。"
    await ctx.emit("artifact_check", {"id": aid, "version": version, "status": "failed" if errors else ("warn" if warnings else "ok"),
                                      "errors": errors[:5], "warnings": warnings[:5]})
    return ToolResult(_json(out), is_error=bool(errors), images=images)


async def _create_artifact(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    html = a.get("html") or ""
    errors, warnings = artifacts.lint_fragment(html)
    if errors:
        return ToolResult(_json({"error": "页面没有保存，请修正后重新调用 create_artifact。", "problems": errors, "warnings": warnings}), is_error=True)
    goal_id = a.get("goal_id") or None
    meta, notes = artifacts.create(ctx.uid, a.get("title") or "未命名页面", html, kind=a.get("kind") or "explainer",
                                   summary=a.get("summary") or "", conversation_id=ctx.conv.get("id"), goal_id=goal_id)
    if goal_id and storage.get_goal(ctx.uid, goal_id):
        storage.save_goal(ctx.uid, {"id": goal_id, "artifact_id": meta["id"]})
        await ctx.emit("state", {"changed": ["goals"]})
    return await _check_artifact(ctx, meta, warnings, notes)


async def _update_artifact(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    aid = a.get("id") or ""
    meta = artifacts.get_meta(ctx.uid, aid)
    if not meta:
        ids = [{"id": m["id"], "title": m["title"]} for m in artifacts.list_artifacts(ctx.uid)[:12]]
        return ToolResult(_json({"error": f"没有 id 为 {aid} 的页面。", "artifacts": ids}), is_error=True)
    html = a.get("html")
    notes: list[str] = []
    if a.get("edits"):
        if html:
            return ToolResult(_json({"error": "edits 和 html 只能给一个。"}), is_error=True)
        src = artifacts.read_html(ctx.uid, aid) or ""
        html, edit_errors = artifacts.apply_edits(src, a["edits"])
        if edit_errors:
            return ToolResult(_json({"error": "修改没有应用（页面保持原样）。", "problems": edit_errors,
                                     "hint": "old 需要与页面源码逐字一致。拿不准时先用 read_artifact 看当前源码，或直接给完整 html。"}), is_error=True)
    warnings: list[str] = []
    if html is not None:
        errors, warnings = artifacts.lint_fragment(html)
        if errors:
            return ToolResult(_json({"error": "修改没有保存，请修正后重试。", "problems": errors, "warnings": warnings}), is_error=True)
    elif not (a.get("title") or a.get("summary") is not None):
        return ToolResult(_json({"error": "请给出 edits、html、title 或 summary 中的至少一项。"}), is_error=True)
    meta, notes = artifacts.update(ctx.uid, aid, html=html, title=a.get("title"), summary=a.get("summary"))
    if html is None:
        await ctx.emit("artifact", {"id": aid, "title": meta["title"], "kind": meta.get("kind"), "summary": meta.get("summary", ""),
                                    "version": meta["version"], "url": f"/artifacts/{aid}?v={meta['version']}"})
        return ToolResult(_json({"id": aid, "title": meta["title"], "message": "标题 / 简介已更新。"}))
    return await _check_artifact(ctx, meta, warnings, notes)


async def _read_artifact(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    aid = a.get("id") or ""
    meta = artifacts.get_meta(ctx.uid, aid)
    if not meta:
        ids = [{"id": m["id"], "title": m["title"], "kind": m.get("kind")} for m in artifacts.list_artifacts(ctx.uid)[:20]]
        return ToolResult(_json({"error": f"没有 id 为 {aid} 的页面。", "artifacts": ids}), is_error=True)
    html = artifacts.read_html(ctx.uid, aid) or ""
    report = artifacts.latest_report(aid, int(meta.get("version", 1)))
    out: dict[str, Any] = {"id": aid, "title": meta["title"], "kind": meta.get("kind"), "version": meta.get("version"),
                           "summary": meta.get("summary"), "updated": meta.get("updated")}
    progress = artifacts.store_summary(ctx.uid, aid)
    if progress:
        out["user_progress"] = progress
    saved = artifacts.store_get(ctx.uid, aid)
    if saved:
        raw = json.dumps(saved, ensure_ascii=False)
        out["saved_data"] = saved if len(raw) < 3000 else raw[:3000] + "…"
    if report:
        out["last_check"] = {"ok": report.get("ok"), "errors": report.get("errors"), "warnings": report.get("warnings")}
    out["html"] = html
    s = json.dumps(out, ensure_ascii=False)
    return ToolResult(s if len(s) < 120_000 else s[:120_000] + "…（源码过长已截断）")


def _goal_view(g: dict[str, Any]) -> dict[str, Any]:
    return {"id": g["id"], "title": g.get("title"), "status": g.get("status"), "deadline": g.get("deadline"),
            "milestones": [{"id": m["id"], "text": m["text"], "due": m.get("due"), "done": m.get("done")} for m in g.get("milestones", [])],
            "next_action": g.get("next_action")}


async def _save_goal(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    if not a.get("id") and not (a.get("title") or "").strip():
        return ToolResult(_json({"error": "新建目标需要 title。"}), is_error=True)
    try:
        goal = storage.save_goal(ctx.uid, a)
    except KeyError as e:
        existing = [{"id": g["id"], "title": g.get("title")} for g in storage.get_goals(ctx.uid)]
        return ToolResult(_json({"error": str(e).strip("'"), "goals": existing}), is_error=True)
    await ctx.emit("state", {"changed": ["goals"]})
    return ToolResult(_json({"saved": _goal_view(goal)}))


async def _log_progress(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    try:
        goal = storage.log_progress(ctx.uid, a.get("goal_id") or "", a.get("note") or "", milestone_ids=a.get("milestone_ids"),
                                    minutes=a.get("minutes"), mood=a.get("mood"), next_action=a.get("next_action"), status=a.get("status"))
    except KeyError as e:
        existing = [{"id": g["id"], "title": g.get("title")} for g in storage.get_goals(ctx.uid)]
        return ToolResult(_json({"error": str(e).strip("'"), "goals": existing}), is_error=True)
    await ctx.emit("state", {"changed": ["goals"]})
    done = sum(1 for m in goal.get("milestones", []) if m.get("done"))
    return ToolResult(_json({"logged": True, "goal": _goal_view(goal), "milestones_done": f"{done}/{len(goal.get('milestones', []))}",
                             "streak_days": storage.streak_days(goal)}))


async def _update_profile(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    patch = {k: v for k, v in a.items() if k in storage.PROFILE_FIELDS and isinstance(v, str)}
    if not patch:
        return ToolResult(_json({"error": f"没有可更新的字段。可用字段：{list(storage.PROFILE_FIELDS)}"}), is_error=True)
    prof = storage.update_profile(ctx.uid, patch)
    await ctx.emit("state", {"changed": ["profile"]})
    return ToolResult(_json({"profile": {k: v for k, v in prof.items() if not k.startswith("_")}}))


def _memory_listing(uid: str) -> list[str]:
    return [f"[{m['id']}] {m.get('text', '')}" for m in storage.get_memory(uid)]


async def _remember(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    text = (a.get("text") or "").strip()
    forget = [str(x) for x in (a.get("forget_ids") or []) if x]
    if a.get("forget_id"):
        forget.append(str(a["forget_id"]))
    rid = str(a.get("replace_id") or "").strip()
    if rid and not text:
        return ToolResult(_json({"error": "replace_id 要和 text 一起给：text 是改写后的内容。"}), is_error=True)
    if not text and not forget:
        return ToolResult(_json({"error": "请给出 text（新记或改写）或 forget_ids（删除）。"}), is_error=True)
    try:
        res = storage.change_memory(ctx.uid, add=[] if rid else [text], replace={rid: text} if rid else None, forget=forget)
    except storage.MemoryFull as e:
        return ToolResult(_json({
            "error": f"{e} 这次什么都没写。请在同一次调用里用 forget_ids 删掉过时的、用 replace_id 把相关的几条并成一条，"
                     f"腾出地方后再写新的。不要删他明确要你记住的事。",
            "used": e.used_before, "limit": storage.MEMORY_LIMIT, "memory": _memory_listing(ctx.uid),
        }), is_error=True)
    except ValueError as e:
        return ToolResult(_json({"error": str(e)}), is_error=True)
    if res["missing"] and not (res["added"] or res["replaced"] or res["forgotten"]):
        return ToolResult(_json({"error": f"找不到这些记忆 id：{res['missing']}。现有记忆见 memory。", "memory": _memory_listing(ctx.uid)}),
                          is_error=True)
    out: dict[str, Any] = {"used": f"{res['used']}/{res['limit']} 字"}
    if res["added"]:
        out["remembered"] = res["added"][0]
    elif text and not rid:
        out["note"] = "这条已经记过了，没有重复写。"
    if res["replaced"]:
        out["replaced"] = res["replaced"][0]
    if res["forgotten"]:
        out["forgotten"] = res["forgotten"]
    if res["missing"]:
        out["missing"] = res["missing"]
    if res["used"] > res["limit"]:
        out["warning"] = "记忆仍超出上限（是以前留下的），下次记新东西前请先合并或删掉过时的。"
    await ctx.emit("state", {"changed": ["memory"]})
    return ToolResult(_json(out))


async def _math_compute(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    if not ctx.settings.get("allow_compute", True):
        return ToolResult("计算工具已在设置里关闭。", is_error=True)
    res = await compute.run(a.get("code") or "")
    return ToolResult(compute.format_result(res), is_error=not res.get("ok"))


async def _web_search(ctx: ToolContext, a: dict[str, Any]) -> ToolResult:
    res = await search.run(ctx.settings, a.get("query") or "")
    if res.get("results"):
        await ctx.emit("sources", {"query": a.get("query"), "results": [{"title": r.get("title"), "url": r.get("url")} for r in res["results"]]})
    return ToolResult(_json(res), is_error="error" in res)


HANDLERS: dict[str, Callable[[ToolContext, dict[str, Any]], Awaitable[ToolResult]]] = {
    "search_books": _search_books, "show_book_list": _show_book_list, "search_competitions": _search_competitions,
    "show_competition_list": _show_competition_list, "get_pathway": _get_pathway, "life_design": _life_design,
    "search_planning": _search_planning, "create_artifact": _create_artifact, "update_artifact": _update_artifact,
    "read_artifact": _read_artifact, "save_goal": _save_goal, "log_progress": _log_progress, "update_profile": _update_profile,
    "remember": _remember, "math_compute": _math_compute, "web_search": _web_search,
}
_SCHEMAS = {t["name"]: t["input_schema"] for t in TOOLS + [WEB_SEARCH_TOOL]}


async def execute(ctx: ToolContext, name: str, args: Any) -> ToolResult:
    handler = HANDLERS.get(name)
    if handler is None:
        return ToolResult(f"没有名为 {name} 的工具。可用工具：{sorted(HANDLERS)}", is_error=True)
    if not isinstance(args, dict):
        return ToolResult("工具参数必须是一个 JSON 对象。", is_error=True)
    problems = validate_input(_SCHEMAS[name], args)
    if problems:
        return ToolResult("参数不符合要求：" + " ".join(problems), is_error=True)
    try:
        return await handler(ctx, args)
    except ValueError as e:  # safe_id 等输入校验
        return ToolResult(f"参数无效：{e}", is_error=True)
    except Exception as e:  # noqa: BLE001 - 工具内部错误要如实告诉模型，而不是让整轮对话失败
        return ToolResult(f"工具 {name} 执行出错：{type(e).__name__}: {str(e)[:300]}", is_error=True)


# ------------------------------------------------------------------ 学习计划 / 资料 / 刷题批改 / 情绪小组件
from . import study_tools as _study  # noqa: E402  放在末尾：study_tools 要用到上面定义的 ToolContext 等

TOOLS.extend(_study.TOOL_DEFS)
HANDLERS.update(_study.HANDLERS)
_SCHEMAS.update({t["name"]: t["input_schema"] for t in _study.TOOL_DEFS})
