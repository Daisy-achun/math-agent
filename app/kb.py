"""知识库：读取 kb/*.yaml，提供检索与"卡片"数据。

知识库是助手回答书目、竞赛、升学路径、规划方法类问题的依据。这里的函数只做检索和整理，
不做任何联网请求；所有链接要么来自知识库里核实过的地址，要么是各网站的站内搜索地址。
"""
from __future__ import annotations

import re
import threading
from pathlib import Path
from typing import Any
from urllib.parse import quote

import yaml

from .config import KB_DIR

GOALS = {
    "math_academia": "继续读数学（学术路线）",
    "cross_cs": "转计算机 / 人工智能",
    "stat_ds": "统计 / 数据科学 / 运筹",
    "quant_finance": "金融工程 / 量化 / 精算",
    "abroad": "出国（境）读研读博",
    "job_direct": "本科毕业直接就业",
    "teacher": "当中学数学老师",
    "undecided": "还没想好",
}
LEVELS = {1: "入门", 2: "标准", 3: "进阶", 4: "高阶"}
TIERS = {"A": "首选", "B": "优质备选", "C": "特定需求"}
STATUS_LABEL = {"verified": "已核实", "secondary": "二手来源", "unverified": "未核实"}

_lock = threading.Lock()
_cache: dict[str, tuple[float, Any]] = {}


def _load(name: str) -> Any:
    """按文件修改时间缓存；改了 YAML 不用重启服务。文件不存在或格式错误时返回空字典。"""
    path = KB_DIR / name
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return {}
    with _lock:
        hit = _cache.get(name)
        if hit and hit[0] == mtime:
            return hit[1]
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except Exception as e:  # 格式错误不应让整个服务不可用
        data = {"_error": f"{name} 解析失败：{e}"}
    with _lock:
        _cache[name] = (mtime, data)
    return data


def status() -> dict[str, Any]:
    """各知识库文件的加载情况（给 /api/health 和界面用）。"""
    out = {}
    for name, key in (("books.yaml", "books"), ("competitions.yaml", "competitions"), ("pathways.yaml", "goals"),
                      ("lifedesign.yaml", "tools"), ("planning.yaml", "resources")):
        d = _load(name)
        out[name] = {"ok": bool(d) and "_error" not in d, "count": len(d.get(key) or []) if isinstance(d, dict) else 0,
                     "error": d.get("_error") if isinstance(d, dict) else None,
                     "updated": (d.get("meta") or {}).get("updated") if isinstance(d, dict) else None}
    return out


# ------------------------------------------------------------------ 文本检索
_WORD = re.compile(r"[A-Za-z0-9+#.]+|[一-鿿]+")

# 口语里到处都有、对检索没有区分度的二元组。模型常把学生的原话直接当 query 传进来
# （“我很迷茫不知道以后干什么”），不去掉它们，“不知道”三个字就能把不相干的条目带出来。
_STOP_BIGRAMS = frozenset("""
不知 知道 怎么 什么 以后 是不 不是 还是 要不 不要 可以 一个 自己 觉得 现在 时候 有点 没有 这个 那个 如何 为什 怎样
应该 能不 不能 一下 一点 有没 是否 想要 我想 我的 我是 我很 我该 我要 我们 的话 感觉 但是 因为 所以 如果 就是 这样 那样
这些 那些 一些 非常 比较 特别 真的 好像 已经 而且 或者 以及 还有 只是 只有 都是 也是 请问 推荐 哪些 哪个 哪本 几本
有什 么书 的书 本书 一本 适合 到底 究竟 一直 总是 老是 然后 其实 可能 会不 不会 么办 该怎 么样 有哪 想问 问一 请推 荐几
值得 需要 什么的 的人 的是 了解 关于 对于 方面 东西 问题 时间 开始 起来 出来 上来 下来 之间 之后 之前 一样 多少
""".split())
_STOP_EN = frozenset("the of and to in for an on with by from at is are be or as it this that what how why which".split())

# 修饰词：只用来调整排序，单靠它们不算“对上了”。搜“数论入门”不该带出《LaTeX入门》。
SOFT_BOOK = frozenset("入门 教材 教程 习题 基础 进阶 经典 简单 直观 讲义 导论 引论 初学 自学 考研 国内 国外 中文 英文 外文 课本 "
                      "参考 辅导 提高 难度 易懂 通俗 详细 系统 全面 新手 小白 题集 解答 答案 刷题 练习 好书 书籍 书单 竞赛 保研 "
                      "大一 大二 大三 大四 本科 数学".split())
# 竞赛库里几乎每条都有的词。
STOP_COMP = frozenset("竞赛 比赛 大赛 全国 大学 学生 国大 参加 参赛 赛事".split())


def _terms(query: str, stop: frozenset[str] = frozenset(), soft: frozenset[str] = frozenset()) -> list[tuple[str, float, bool]]:
    """把 query 拆成（片段, 权重, 是否修饰词）。英文按词；中文取整段和 2～4 字的片段，越长的片段权重越高
    （“数学分析”整个对上比只对上“数学”重要得多）。没有区分度的口语片段不算。"""
    out: dict[str, tuple[float, bool]] = {}
    stops = _STOP_BIGRAMS | stop

    def add(t: str, w: float, is_soft: bool = False) -> None:
        if w > 0 and out.get(t, (0, False))[0] < w:
            out[t] = (w, is_soft)

    for w in _WORD.findall(query.lower()):
        if re.match(r"[一-鿿]", w):
            n = len(w)
            if n <= 4:
                # 用户明确给出的短词：即使是口语词也保留
                add(w, {1: 0.0, 2: 1.0, 3: 2.0, 4: 3.0}[n], w in soft)
            else:
                add(w, 3.0)
            for size, weight in ((2, 1.0), (3, 2.0), (4, 3.0)):
                if n <= size:
                    break
                for i in range(n - size + 1):
                    piece = w[i:i + size]
                    grams = [piece[j:j + 2] for j in range(size - 1)]
                    if size == 2:
                        if piece in stops:
                            continue
                        add(piece, weight, piece in soft)
                        continue
                    # “不知道读”“以后干”这类一头是口语词的片段不要；全由口语词、修饰词拼成的也不要。
                    # 修饰词在一头的要留着：“数学分析”的“数学”单独看没有区分度，但“数学分”有。
                    if grams[0] in stops or grams[-1] in stops or all(g in stops or g in soft for g in grams):
                        continue
                    add(piece, weight)
        elif (len(w) > 1 or w.isdigit()) and w not in _STOP_EN:
            add(w, 2.0 if len(w) > 2 else 1.0)
    return [(t, w, sf) for t, (w, sf) in out.items()]


# 学生嘴里的简称 → 书目库里用的叫法。只在检索书时展开。
_SYNONYMS = {
    "数分": "数学分析", "高代": "高等代数", "线代": "线性代数", "抽代": "抽象代数", "近世代数": "抽象代数", "概统": "概率论 数理统计",
    "常微": "常微分方程", "偏微": "偏微分方程", "ode": "常微分方程", "pde": "偏微分方程", "微几": "微分几何", "点拓": "点集拓扑",
    "代拓": "代数拓扑", "数模": "数学建模", "高数": "微积分", "高等数学": "微积分", "ml": "机器学习", "dl": "深度学习",
    "数值计算": "数值分析", "计算方法": "数值分析", "数理方程": "数学物理方程", "数据结构与算法": "数据结构 算法",
}


def _expand(query: str) -> str:
    """把简称换成全称：“数分怎么学” → “数学分析怎么学”。只在词的开头或结尾出现时才换，免得误伤。"""
    def fix(m: re.Match[str]) -> str:
        w = m.group(0)
        low = w.lower()
        if low in _SYNONYMS:
            return _SYNONYMS[low]
        if not re.match(r"[一-鿿]", w):
            return w
        for key, full in _SYNONYMS.items():
            if full in w or not re.match(r"[一-鿿]", key):
                continue
            if w.startswith(key):
                return full + w[len(key):]
            if w.endswith(key):
                return w[:-len(key)] + full
        return w
    return _WORD.sub(fix, query)


_ASCII = re.compile(r"[a-z0-9+#.]+")


# 中文没有分词，有些词会藏在别的词里：“复变函数论”里有“数论”。这里列出已知的假朋友，匹配前先从文本里挖掉。
_FALSE_FRIENDS = {"数论": ("函数论",), "初等数论": ("函数论",)}


def _has(term: str, text: str) -> bool:
    """英文和数字按整词匹配（搜 Stein 不该对上 Blitzstein），中文按子串。"""
    if _ASCII.fullmatch(term):
        return re.search(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])", text) is not None
    for trap in _FALSE_FRIENDS.get(term, ()):
        text = text.replace(trap, " ")
    return term in text


def _score_parts(query: str, strong: str, weak: str = "", stop: frozenset[str] = frozenset(),
                 soft: frozenset[str] = frozenset()) -> tuple[float, float]:
    """返回（主题得分, 修饰词得分）。整句出现在强字段里 +12；片段出现在强字段 3×权重、只出现在弱字段 1×权重。"""
    if not query:
        return 0.0, 0.0
    strong_l, weak_l = strong.lower(), weak.lower()
    q = query.lower().strip()
    terms = _terms(query, stop, soft)
    only_soft = bool(terms) and all(sf for _, _, sf in terms)      # 整个 query 只有修饰词（“入门”）：那它就是主题
    hard = soft_s = 0.0
    if q and _has(q, strong_l):
        hard += 12
    for t, w, sf in terms:
        v = 3 * w if _has(t, strong_l) else (1 * w if _has(t, weak_l) else 0.0)
        if sf and not only_soft:
            soft_s += v
        else:
            hard += v
    return hard, soft_s


def _score(query: str, strong: str, weak: str = "") -> float:
    return sum(_score_parts(query, strong, weak))


def _max_score(query: str, stop: frozenset[str] = frozenset(), soft: frozenset[str] = frozenset()) -> float:
    """这个 query 理论上能拿到的最高主题得分，用来判断“最好的那条到底对上了多少”。"""
    return 12 + sum(3 * w for _, w, sf in _terms(query, stop, soft) if not sf)


def _relevant(scored: list[tuple[float, Any]], ratio: float = 0.45) -> list[tuple[float, Any]]:
    """按关键词检索时，只沾了一点边的结果会混在尾部：搜“卓里奇”带出“伍德里奇”、搜“实变函数”带出“复变函数”。
    只保留得分不低于最高分一定比例的条目。scored 里的分数应当只含主题得分，不含档次、修饰词等加分。"""
    if not scored:
        return scored
    best = max(s for s, _ in scored)
    floor = max(1.0, best * ratio)
    return [(s, x) for s, x in scored if s >= floor]


def _flat(x: Any) -> str:
    if x is None:
        return ""
    if isinstance(x, str):
        return x
    if isinstance(x, (int, float)):
        return str(x)
    if isinstance(x, dict):
        return " ".join(_flat(v) for v in x.values())
    if isinstance(x, (list, tuple)):
        return " ".join(_flat(v) for v in x)
    return ""


# ------------------------------------------------------------------ 书
def _books() -> dict[str, Any]:
    d = _load("books.yaml")
    return d if isinstance(d, dict) else {}


def book(bid: str) -> dict[str, Any] | None:
    for b in _books().get("books") or []:
        if b.get("id") == bid:
            return b
    return None


def subjects() -> list[dict[str, Any]]:
    return _books().get("subjects") or []


def packs() -> list[dict[str, Any]]:
    return _books().get("packs") or []


def _subject_name(sid: str) -> str:
    for s in subjects():
        if s.get("id") == sid:
            return s.get("name", sid)
    return sid


def _clean_title(title: str) -> str:
    t = re.sub(r"[（(][^（）()]*[）)]", " ", title)
    return re.sub(r"\s+", " ", t.replace("：", " ").replace(":", " ")).strip()


def book_query(b: dict[str, Any]) -> str:
    """站内搜索用的检索词：书名 + 第一作者 + 出版社。"""
    if b.get("search"):
        return b["search"]
    parts = [_clean_title(b.get("title", ""))]
    authors = b.get("authors") or []
    if authors:
        parts.append(str(authors[0]).split("、")[0])
    pub = b.get("publisher") or ""
    if pub and "/" not in pub and re.search(r"出版", pub):
        parts.append(pub)
    return " ".join(p for p in parts if p)


def _stores() -> list[dict[str, Any]]:
    d = _load("stores.yaml")
    return (d.get("stores") if isinstance(d, dict) else None) or []


def book_links(b: dict[str, Any]) -> list[dict[str, Any]]:
    q = book_query(b)
    verified = b.get("isbn_confidence") in ("high", "medium")
    isbns = [v.get("isbn13") for v in b.get("volumes") or [] if v.get("isbn13")] if verified else []
    orig = b.get("original") or {}
    links: list[dict[str, Any]] = []
    if b.get("free_url"):
        links.append({"label": "免费正版", "url": b["free_url"], "kind": "free",
                      "hint": "作者或出版方提供的正版电子版" + ("" if b.get("free_url_checked") else "（链接未复核）")})
    no_cn_store = bool(re.search(r"自出版|作者主页|开源|作者自行", b.get("publisher") or ""))
    for s in _stores():
        tpl = s.get("template")
        if not tpl:
            continue
        if s.get("original_only"):
            # 有外文原版的书才给“原版”；作者免费公开的书（自出版、开源）给了免费正版就不再给。
            # 自出版又不免费的书（如量化面试题集）国内书店买不到，“原版”是它唯一的入口，必须给。
            if (not orig and b.get("lang") != "en") or (no_cn_store and not orig.get("isbn13") and b.get("free_url")):
                continue
            oq = orig.get("isbn13") or (isbns[0] if no_cn_store and isbns else None) or orig.get("title") or q
            links.append({"label": s.get("name", "原版"), "url": tpl.replace("{q}", quote(str(oq))), "kind": "original",
                          "hint": "外文原版检索"})
            continue
        if no_cn_store:
            continue
        if s.get("isbn_template") and len(isbns) == 1:
            links.append({"label": s["name"], "url": s["isbn_template"].replace("{isbn}", isbns[0]), "kind": "store",
                          "hint": "按 ISBN 打开"})
        else:
            links.append({"label": s["name"], "url": tpl.replace("{q}", quote(q)), "kind": "store", "hint": f"站内搜索：{q}"})
    return links


def book_card(b: dict[str, Any], note: str | None = None) -> dict[str, Any]:
    """给界面渲染的一张书卡。"""
    verified = b.get("isbn_confidence") in ("high", "medium")
    vols = []
    for v in b.get("volumes") or []:
        if verified and v.get("isbn13"):
            vols.append({"label": v.get("label") or "", "isbn": v["isbn13"], "year": v.get("year")})
    orig = b.get("original") or {}
    return {
        "id": b["id"],
        "title": b.get("title", ""),
        "authors": b.get("authors") or [],
        "translators": b.get("translators") or [],
        "publisher": b.get("publisher") or "",
        "edition": b.get("edition") or "",
        "year": b.get("year"),
        "lang": b.get("lang", "zh"),
        "subject": _subject_name(b.get("subject", "")),
        "type": b.get("type", ""),
        "level": LEVELS.get(b.get("level"), ""),
        "tier": TIERS.get(b.get("tier"), ""),
        "why": b.get("why", ""),
        "best_for": b.get("best_for", ""),
        "caution": b.get("caution") or "",
        "note": note or "",
        "volumes": vols,
        "isbn_verified": verified and bool(vols),
        "edition_note": b.get("edition_note") or "",
        "original": ({"title": orig.get("title"), "edition": orig.get("edition"), "isbn": orig.get("isbn13")} if orig.get("title") else None),
        "cover": f"/api/cover/{b['id']}",
        "links": book_links(b),
        "in_catalog": True,
    }


def custom_book_card(item: dict[str, Any]) -> dict[str, Any]:
    """书目库以外的书（助手临时补充的）。只给站内搜索链接，并明确标注未核实。"""
    title = str(item.get("title", "")).strip()[:120]
    authors = item.get("authors") or []
    if isinstance(authors, str):
        authors = [a.strip() for a in re.split(r"[、,，;；]", authors) if a.strip()]
    publisher = str(item.get("publisher") or "").strip()[:60]
    pseudo = {"title": title, "authors": authors, "publisher": publisher, "lang": "en" if re.fullmatch(r"[\x00-\x7f]+", title) else "zh"}
    q = book_query(pseudo)
    links = [{"label": s["name"], "url": s["template"].replace("{q}", quote(q)), "kind": "store", "hint": f"站内搜索：{q}"}
             for s in _stores() if s.get("template") and not s.get("original_only")]
    return {
        "id": None, "title": title, "authors": authors, "translators": [], "publisher": publisher, "edition": "", "year": None,
        "lang": pseudo["lang"], "subject": "", "type": "", "level": "", "tier": "", "why": str(item.get("why") or "")[:300],
        "best_for": "", "caution": "", "note": str(item.get("note") or "")[:300], "volumes": [], "isbn_verified": False,
        "edition_note": "", "original": None, "cover": f"/api/cover/_?t={quote(title)}&a={quote(authors[0] if authors else '')}",
        "links": links, "in_catalog": False,
    }


def _book_brief(b: dict[str, Any]) -> dict[str, Any]:
    out = {
        "id": b["id"], "title": b.get("title"), "authors": "、".join(b.get("authors") or []), "publisher": b.get("publisher"),
        "subject": b.get("subject"), "type": b.get("type"), "level": f"{b.get('level')} {LEVELS.get(b.get('level'), '')}",
        "tier": f"{b.get('tier')} {TIERS.get(b.get('tier'), '')}", "why": b.get("why"), "best_for": b.get("best_for"),
    }
    if b.get("caution"):
        out["caution"] = b["caution"]
    if b.get("lang") == "en":
        out["lang"] = "英文"
    if b.get("free_url"):
        out["free"] = "有官方免费正版"
    if b.get("edition_note"):
        out["edition_note"] = b["edition_note"]
    out["isbn"] = "已核实" if b.get("isbn_confidence") in ("high", "medium") and any(v.get("isbn13") for v in b.get("volumes") or []) else "未核实"
    return out


def search_books(query: str = "", subject: str = "", goal: str = "", level: int | None = None, pack: str = "",
                 ids: list[str] | None = None, limit: int = 12) -> dict[str, Any]:
    data = _books()
    all_books = data.get("books") or []
    if data.get("_error"):
        return {"error": data["_error"]}
    limit = max(1, min(int(limit or 12), 30))

    if ids:
        found = [b for b in all_books if b.get("id") in ids]
        missing = [i for i in ids if i not in {b["id"] for b in found}]
        res: dict[str, Any] = {"books": [_book_brief(b) for b in found]}
        if missing:
            res["not_found"] = missing
        return res

    if pack:
        p = next((p for p in packs() if p.get("id") == pack), None)
        if not p:
            return {"error": f"没有名为 {pack} 的书单。", "packs": [{"id": x["id"], "name": x["name"]} for x in packs()]}
        items = []
        for it in p.get("items") or []:
            b = book(it.get("id"))
            if b:
                items.append({**_book_brief(b), "role": it.get("role")})
        return {"pack": {"id": p["id"], "name": p["name"], "for_whom": p.get("for_whom"), "how": p.get("how")}, "books": items}

    if not (query or subject or goal or level):
        return {
            "hint": "不带参数时只返回目录。请用 query / subject / goal / pack 检索。",
            "subjects": [{"id": s["id"], "name": s["name"], "stage": s.get("stage"), "count": sum(1 for b in all_books if b.get("subject") == s["id"])} for s in subjects()],
            "packs": [{"id": p["id"], "name": p["name"], "for_whom": p.get("for_whom")} for p in packs()],
            "goals": GOALS,
        }

    sid = subject
    if subject and subject not in {s["id"] for s in subjects()}:
        # 允许传中文科目名
        best = max(subjects(), key=lambda s: _score(subject, s.get("name", "") + " " + s["id"]), default=None)
        sid = best["id"] if best and _score(subject, best.get("name", "") + " " + best["id"]) > 0 else ""
        if not sid:
            return {"error": f"没有“{subject}”这个科目。", "subjects": [{"id": s["id"], "name": s["name"]} for s in subjects()]}

    query = _expand(query)
    scored = []
    for b in all_books:
        if sid and b.get("subject") != sid:
            continue
        if goal and goal not in (b.get("goals") or []):
            continue
        if level and b.get("level") != level:
            continue
        s = 0.0
        if query:
            strong = " ".join([b.get("title", ""), _flat(b.get("authors")), _subject_name(b.get("subject", "")), b.get("search") or "",
                               _flat((b.get("original") or {}).get("title"))])
            weak = " ".join([b.get("why", ""), b.get("best_for", ""), b.get("type", ""), b.get("publisher") or ""])
            s, extra = _score_parts(query, strong, weak, soft=SOFT_BOOK)
            if s <= 0:
                continue
            b = {**b, "_extra": extra}
        scored.append((s, b))
    if query:
        scored = _relevant(scored)
    tier_bonus = {"A": 2.0, "B": 1.0, "C": 0.0}
    scored = [(s + b.get("_extra", 0.0) + tier_bonus.get(b.get("tier"), 0), b) for s, b in scored]
    scored.sort(key=lambda x: (-x[0], x[1].get("level", 9)))
    out: dict[str, Any] = {"books": [_book_brief(b) for _, b in scored[:limit]], "total": len(scored)}
    subj_ids = []
    for _, b in scored[:limit]:
        if b.get("subject") not in subj_ids:
            subj_ids.append(b.get("subject"))
    guides = [{"subject": s["name"], "stage": s.get("stage"), "guide": s.get("guide")} for s in subjects() if s["id"] in subj_ids[:3]]
    if guides:
        out["subject_guides"] = guides
    related = [{"id": p["id"], "name": p["name"]} for p in packs()
               if (goal and goal in (p.get("goals") or [])) or (query and _score(query, p.get("name", "") + " " + p.get("for_whom", "")) > 0)]
    if related:
        out["related_packs"] = related[:4]
    if not scored:
        out["hint"] = "书目库里没有匹配的书。可以换个关键词，或不带参数查看目录。库外的书可以推荐，但必须告诉用户它不在核实过的书目库里。"
    return out


# ------------------------------------------------------------------ 竞赛
def _comp() -> dict[str, Any]:
    d = _load("competitions.yaml")
    return d if isinstance(d, dict) else {}


def competition(cid: str) -> dict[str, Any] | None:
    for c in _comp().get("competitions") or []:
        if c.get("id") == cid:
            return c
    return None


def _comp_brief(c: dict[str, Any], goal: str = "") -> dict[str, Any]:
    out = {k: c.get(k) for k in ("id", "name", "short", "category", "scope", "team", "who", "cycle") if c.get(k)}
    val = c.get("value") or {}
    if goal and goal in val:
        out["value_for_goal"] = val[goal]
    else:
        out["value_scores"] = {k: v.get("score") for k, v in val.items() if isinstance(v, dict)}
    return out


def search_competitions(query: str = "", category: str = "", goal: str = "", ids: list[str] | None = None,
                        detail: bool = False) -> dict[str, Any]:
    data = _comp()
    if not data:
        return {"error": "竞赛知识库（kb/competitions.yaml）不存在或为空。请如实告诉用户，并建议以各竞赛官网为准。"}
    if data.get("_error"):
        return {"error": data["_error"]}
    comps = data.get("competitions") or []
    if ids:
        found = [c for c in comps if c.get("id") in ids]
        res: dict[str, Any] = {"competitions": found}
        missing = [i for i in ids if i not in {c["id"] for c in found}]
        if missing:
            res["not_found"] = missing
            res["all_ids"] = [c["id"] for c in comps]
        return res
    out: dict[str, Any] = {}
    if goal:
        if goal not in GOALS:
            return {"error": f"goal 必须是 {list(GOALS)} 之一。"}
        rec = next((r for r in data.get("recommendations") or [] if r.get("goal") == goal), None)
        if rec:
            out["recommendation"] = rec
    scored = []
    for c in comps:
        if category and c.get("category") != category:
            continue
        s = 1.0
        if query:
            strong = " ".join([c.get("name", ""), c.get("short") or "", _flat(c.get("aliases")), c.get("category", "")])
            s = _score_parts(query, strong, _flat([c.get("who"), c.get("format"), c.get("organizer")]), stop=STOP_COMP)[0]
        scored.append((s, c))
    if query:
        best = max((s for s, _ in scored), default=0.0)
        if best > 0 and best / _max_score(query, STOP_COMP) >= 0.2:
            scored = _relevant([(s, c) for s, c in scored if s > 0])
        elif len(query.strip()) > 8:
            # 一整句话（“我想跨保计算机应该参加什么比赛”）对不上具体赛事：不拿它筛选，免得只剩下几条碰巧沾边的
            out["note"] = ("query 像一句话而不是赛事名或关键词，没有用它筛选，下面是" + ("按该去向价值排序的" if goal else "") +
                           "全部赛事。按去向筛选用 goal，按类别用 category，查具体赛事请给名称（如“美赛”“蓝桥杯”）。")
            scored = [(1.0, c) for _, c in scored]
        else:
            scored = [(s, c) for s, c in scored if s > 0]
            if not scored:
                out["note"] = f"知识库里没有匹配“{query}”的赛事。不带 query 可看全部条目；库里没有的赛事请如实说明，并建议以官网为准。"
    if goal:
        scored = [(s + float(((c.get("value") or {}).get(goal) or {}).get("score") or 0), c) for s, c in scored]
    scored.sort(key=lambda x: -x[0])
    top = [c for _, c in scored[:(6 if detail else 30)]]
    out["competitions"] = top if detail else [_comp_brief(c, goal) for c in top]
    if not query and not category and not goal:
        out["general_advice"] = data.get("general_advice")
        out["categories"] = sorted({c.get("category") for c in comps if c.get("category")})
    if not detail:
        out["hint"] = "这是概览。要拿到某项赛事的赛制、备赛建议、已核实的日期等完整信息，请用 ids=[…] 再查一次。"
    out["kb_updated"] = (data.get("meta") or {}).get("updated")
    return out


def competition_card(c: dict[str, Any], goal: str = "", note: str | None = None) -> dict[str, Any]:
    val = c.get("value") or {}
    site = c.get("official_site") or {}
    facts = []
    for f in c.get("facts") or []:
        if isinstance(f, dict) and f.get("text"):
            facts.append({"text": f["text"], "status": f.get("status", "unverified"), "status_label": STATUS_LABEL.get(f.get("status"), "未核实"),
                          "as_of": f.get("as_of"), "source": f.get("source")})
    return {
        "id": c["id"], "name": c.get("name", ""), "short": c.get("short") or "", "category": c.get("category", ""), "scope": c.get("scope", ""),
        "organizer": c.get("organizer") or "", "team": c.get("team") or "", "who": c.get("who") or "", "cycle": c.get("cycle") or "",
        "workload": c.get("workload") or "", "official": ({"name": site.get("name") or "官网", "url": site.get("url"), "verified": bool(site.get("verified"))} if site.get("url") else None),
        "value": ({"goal": GOALS.get(goal, goal), **val[goal]} if goal in val else None),
        "values": {GOALS.get(k, k): v.get("score") for k, v in val.items() if isinstance(v, dict)},
        "facts": facts[:6], "check_official": (c.get("check_official") or [])[:5], "note": note or "",
    }


# ------------------------------------------------------------------ 路径
def get_pathway(goal: str = "", route: str = "", decision: str = "") -> dict[str, Any]:
    data = _load("pathways.yaml")
    if not data:
        return {"error": "升学路径知识库（kb/pathways.yaml）不存在或为空。请如实告诉用户，并提醒以学校和招生单位的官方文件为准。"}
    if data.get("_error"):
        return {"error": data["_error"]}
    out: dict[str, Any] = {"kb_updated": (data.get("meta") or {}).get("updated")}
    hit = False
    if goal:
        g = next((g for g in data.get("goals") or [] if g.get("id") == goal), None)
        if g:
            out["goal"] = g
            hit = True
        else:
            out["goal_error"] = f"goal 必须是 {[g.get('id') for g in data.get('goals') or []]} 之一。"
    if route:
        r = next((r for r in data.get("routes") or [] if r.get("id") == route), None)
        if r:
            out["route"] = r
            hit = True
        else:
            out["route_error"] = f"route 必须是 {[r.get('id') for r in data.get('routes') or []]} 之一。"
    if decision:
        ds = data.get("decision_help") or []
        ranked = sorted(ds, key=lambda d: -_score(decision, d.get("question", ""), _flat(d.get("consider"))))
        out["decision_help"] = ranked[:2]
        hit = True
    if not hit:
        out["goals"] = [{"id": g.get("id"), "name": g.get("name"), "fit": g.get("fit")} for g in data.get("goals") or []]
        out["routes"] = [{"id": r.get("id"), "name": r.get("name"), "summary": r.get("summary")} for r in data.get("routes") or []]
        out["decision_questions"] = [d.get("question") for d in data.get("decision_help") or []]
        out["hint"] = "这是目录。用 goal / route / decision 取具体内容。"
    return out


# ------------------------------------------------------------------ 人生设计与规划资源
def lifedesign(tool: str = "") -> dict[str, Any]:
    data = _load("lifedesign.yaml")
    if not data:
        return {"error": "人生设计课知识库（kb/lifedesign.yaml）不存在或为空。"}
    if data.get("_error"):
        return {"error": data["_error"]}
    tools = data.get("tools") or []
    if tool:
        t = next((t for t in tools if t.get("id") == tool), None)
        if t is None:
            ranked = sorted(tools, key=lambda t: -_score(tool, _flat([t.get("name"), t.get("en"), t.get("id")]), _flat([t.get("purpose"), t.get("when_to_use")])))
            t = ranked[0] if ranked and _score(tool, _flat(ranked[0])) > 0 else None
        if t is None:
            return {"error": f"没有“{tool}”这个工具。", "tools": [{"id": t.get("id"), "name": t.get("name")} for t in tools]}
        return {"tool": t, "attribution": (data.get("course") or {}).get("attribution"), "usage_rules": data.get("usage_rules")}
    return {
        "course": data.get("course"),
        "mindsets": data.get("mindsets"),
        "tools": [{"id": t.get("id"), "name": t.get("name"), "en": t.get("en"), "purpose": t.get("purpose"), "when_to_use": t.get("when_to_use"),
                   "status": t.get("status")} for t in tools],
        "dysfunctional_beliefs": data.get("dysfunctional_beliefs"),
        "usage_rules": data.get("usage_rules"),
        "hint": "这是总览。带 tool=<id> 可拿到某个工具的完整步骤和可以直接问学生的问题。",
    }


def search_planning(query: str = "", topic: str = "", goal: str = "") -> dict[str, Any]:
    data = _load("planning.yaml")
    if not data:
        return {"error": "规划资源知识库（kb/planning.yaml）不存在或为空。"}
    if data.get("_error"):
        return {"error": data["_error"]}
    resources = data.get("resources") or []
    out: dict[str, Any] = {"kb_updated": (data.get("meta") or {}).get("updated")}
    if not (query or topic or goal):
        out["situations"] = [s.get("situation") for s in data.get("by_situation") or []]
        out["topics"] = sorted({t for r in resources for t in (r.get("topics") or [])})
        out["principles"] = data.get("principles")
        out["hint"] = "带 query（学生的处境或原话）可匹配到对应的处境建议和资源。"
        return out
    all_sits = data.get("by_situation") or []
    if query:
        # 标题和人工挑的 keywords 算强字段；signals 是整句的口语，碰巧对上两个字的机会多（“学不会”对上
        # “老师会不会嫌我什么都不会”），只算弱字段；advice 太长，不参与。至少要对上一个强字段的词才算。
        ranked = [(_score_parts(query, _flat([s.get("situation"), s.get("keywords")]), _flat(s.get("signals")))[0], s) for s in all_sits]
        ranked = sorted([(v, s) for v, s in ranked if v >= 3], key=lambda x: -x[0])
        sits = [s for v, s in ranked if v >= ranked[0][0] * 0.5][:2]
        if sits:
            out["situations"] = [{k: v for k, v in s.items() if k != "keywords"} for s in sits]
        others = [s.get("situation") for s in all_sits if s not in sits]
        if others:
            out["other_situations"] = others
            out["situation_hint"] = ("situations 是按字面匹配出来的，可能不准。" if sits else "没有按字面匹配到处境。") + \
                "如果 other_situations 里有更贴近这位同学的，把那条处境的原文作为 query 再查一次。"
    want_ids = {rid for s in out.get("situations") or [] for rid in (s.get("resource_ids") or [])}
    scored = []
    for r in resources:
        if topic and topic not in (r.get("topics") or []):
            continue
        if goal and goal not in (r.get("for_goals") or []):
            continue
        pinned = r.get("id") in want_ids          # 匹配到的处境点名的资源：一定带上
        qs = 0.0
        if query:
            qs = _score_parts(query, _flat([r.get("title"), r.get("author"), r.get("topics")]),
                              _flat([r.get("when_to_recommend"), r.get("key_takeaways")]))[0]
        elif topic or goal:
            qs = 1.0
        if pinned or qs > 0:
            scored.append((qs, (pinned, r)))
    if query:
        keep = {id(x[1]) for _, x in _relevant([(q, x) for q, x in scored if not x[0]])}
        scored = [(q, x) for q, x in scored if x[0] or id(x[1]) in keep]
    scored = [(q + (3.0 if pin else 0.0), r) for q, (pin, r) in scored]
    scored.sort(key=lambda x: -x[0])
    out["resources"] = [r for _, r in scored[:6]]
    if not out.get("situations") and not out["resources"]:
        out["hint"] = ("没有按字面匹配到内容。" + ("看看 other_situations 里有没有贴近的处境，用它的原文再查；" if out.get("other_situations") else "") +
                       "也可以不带参数查看全部处境、主题和规划原则。")
    return out


def validate() -> list[str]:
    """交叉引用检查，返回问题列表（scripts/check_kb.py 调用）。"""
    problems: list[str] = []
    b = _books()
    ids = [x.get("id") for x in b.get("books") or []]
    if len(ids) != len(set(ids)):
        problems.append("books.yaml 里有重复的 id")
    idset = set(ids)
    sids = {s.get("id") for s in b.get("subjects") or []}
    for x in b.get("books") or []:
        if x.get("subject") not in sids:
            problems.append(f"书 {x.get('id')} 的 subject 不存在：{x.get('subject')}")
        for g in x.get("goals") or []:
            if g not in GOALS:
                problems.append(f"书 {x.get('id')} 的 goal 不存在：{g}")
        for v in x.get("volumes") or []:
            isbn = v.get("isbn13")
            if isbn and not _isbn13_ok(str(isbn)):
                problems.append(f"书 {x.get('id')} 的 ISBN 校验位不对：{isbn}")
    for p in b.get("packs") or []:
        for it in p.get("items") or []:
            if it.get("id") not in idset:
                problems.append(f"书单 {p.get('id')} 引用了不存在的书：{it.get('id')}")
    c = _comp()
    cids = {x.get("id") for x in c.get("competitions") or []}
    for x in c.get("competitions") or []:
        for bid in x.get("book_ids") or []:
            if bid not in idset:
                problems.append(f"竞赛 {x.get('id')} 引用了不存在的书：{bid}")
        for g in (x.get("value") or {}):
            if g not in GOALS:
                problems.append(f"竞赛 {x.get('id')} 的 value 里有未知目标：{g}")
    for r in c.get("recommendations") or []:
        for sec in ("core", "optional", "skip"):
            for it in r.get(sec) or []:
                if it.get("id") not in cids:
                    problems.append(f"竞赛推荐 {r.get('goal')} 引用了不存在的竞赛：{it.get('id')}")
    p = _load("pathways.yaml")
    for g in (p.get("goals") or []) if isinstance(p, dict) else []:
        for bid in g.get("book_ids") or []:
            if bid not in idset:
                problems.append(f"路径 {g.get('id')} 引用了不存在的书：{bid}")
        for cid in g.get("competition_ids") or []:
            if cids and cid not in cids:
                problems.append(f"路径 {g.get('id')} 引用了不存在的竞赛：{cid}")
    ld = _load("lifedesign.yaml")
    tids = {t.get("id") for t in (ld.get("tools") or [])} if isinstance(ld, dict) else set()
    pl = _load("planning.yaml")
    if isinstance(pl, dict):
        rids = {r.get("id") for r in pl.get("resources") or []}
        for r in pl.get("resources") or []:
            if r.get("book_id") and r["book_id"] not in idset:
                problems.append(f"规划资源 {r.get('id')} 引用了不存在的书：{r['book_id']}")
        for s in pl.get("by_situation") or []:
            for rid in s.get("resource_ids") or []:
                if rid not in rids:
                    problems.append(f"处境“{s.get('situation')}”引用了不存在的资源：{rid}")
            for tid in s.get("lifedesign_tool_ids") or []:
                if tids and tid not in tids:
                    problems.append(f"处境“{s.get('situation')}”引用了不存在的人生设计工具：{tid}")
    for name in ("books.yaml", "competitions.yaml", "pathways.yaml", "lifedesign.yaml", "planning.yaml"):
        d = _load(name)
        if not d:
            problems.append(f"{name} 不存在或为空")
        elif isinstance(d, dict) and d.get("_error"):
            problems.append(d["_error"])
    return problems


def _isbn13_ok(s: str) -> bool:
    if not re.fullmatch(r"\d{13}", s):
        return False
    total = sum(int(ch) * (1 if i % 2 == 0 else 3) for i, ch in enumerate(s[:12]))
    return (10 - total % 10) % 10 == int(s[12])
