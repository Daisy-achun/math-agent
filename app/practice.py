"""刷题与批改：Coco 出的练习卷、每次批改的结果、错题本。

data/users/<uid>/practice.json
{
  "sets": [{id, title, course, material_id, minutes, created,
            questions: [{no, stem, answer, solution, points, topic, difficulty}],
            attempts: [{id, at, score, total, summary}]}],
  "mistakes": [{id, set_id, no, title, question, student_answer, correct_answer, error_type, comment, topic,
                status: "open" | "mastered", created, reviewed}]
}
"""
from __future__ import annotations

from typing import Any

from . import storage

ERROR_TYPES = ("概念不清", "计算失误", "证明逻辑", "审题", "书写规范", "没有思路", "其他")
VERDICTS = ("correct", "partial", "wrong", "blank")
MAX_SETS = 200
MAX_MISTAKES = 1000


def _path(uid: str):
    return storage.user_dir(uid) / "practice.json"


def get_all(uid: str) -> dict[str, Any]:
    data = storage.read_json(_path(uid), {})
    if not isinstance(data, dict):
        data = {}
    data.setdefault("sets", [])
    data.setdefault("mistakes", [])
    return data


def _save(uid: str, data: dict[str, Any]) -> None:
    data["sets"] = data["sets"][-MAX_SETS:]
    data["mistakes"] = data["mistakes"][-MAX_MISTAKES:]
    storage.write_json(_path(uid), data)


def _num(v: Any, default: float = 0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def create_set(uid: str, title: str, questions: list[dict[str, Any]], *, course: str = "", material_id: str = "",
               minutes: int | None = None) -> dict[str, Any]:
    qs = []
    for i, q in enumerate(questions[:40], 1):
        if not isinstance(q, dict) or not str(q.get("stem") or "").strip():
            continue
        qs.append({"no": len(qs) + 1, "stem": str(q["stem"]).strip()[:3000], "answer": str(q.get("answer") or "").strip()[:3000],
                   "solution": str(q.get("solution") or "").strip()[:4000], "points": _num(q.get("points"), 10) or 10,
                   "topic": str(q.get("topic") or "").strip()[:40], "difficulty": str(q.get("difficulty") or "").strip()[:10]})
    if not qs:
        raise ValueError("至少要有一道题（每题要有 stem）")
    s = {"id": storage.new_id("p"), "title": (title or "练习").strip()[:80], "course": course.strip()[:40],
         "material_id": material_id or "", "minutes": int(minutes) if minutes else max(10, 8 * len(qs)),
         "created": storage.now_iso(), "questions": qs, "attempts": []}
    with storage._lock:
        data = get_all(uid)
        data["sets"].append(s)
        _save(uid, data)
    return s


def get_set(uid: str, sid: str) -> dict[str, Any] | None:
    return next((s for s in get_all(uid)["sets"] if s.get("id") == sid), None)


def public_set(s: dict[str, Any]) -> dict[str, Any]:
    """给前端卡片用：不带答案。"""
    return {"id": s["id"], "title": s["title"], "course": s.get("course", ""), "minutes": s.get("minutes"),
            "questions": [{"no": q["no"], "stem": q["stem"], "points": q.get("points"), "topic": q.get("topic", "")} for q in s["questions"]],
            "attempts": len(s.get("attempts", []))}


def record_grading(uid: str, *, set_id: str, title: str, items: list[dict[str, Any]], summary: str) -> dict[str, Any]:
    """保存一次批改；做错 / 部分对的题自动进错题本。返回 {attempt, mistakes_added, items}。"""
    clean = []
    for i, it in enumerate(items[:60], 1):
        if not isinstance(it, dict):
            continue
        verdict = it.get("verdict") if it.get("verdict") in VERDICTS else "wrong"
        points = _num(it.get("points"), 10)
        score = _num(it.get("score"), points if verdict == "correct" else 0)
        clean.append({"no": str(it.get("no") or i)[:10], "question": str(it.get("question") or "").strip()[:2000],
                      "student_answer": str(it.get("student_answer") or "").strip()[:2000], "verdict": verdict,
                      "score": max(0.0, min(score, points)), "points": points,
                      "comment": str(it.get("comment") or "").strip()[:1500],
                      "error_type": it.get("error_type") if it.get("error_type") in ERROR_TYPES else ("" if verdict == "correct" else "其他"),
                      "correct_answer": str(it.get("correct_answer") or "").strip()[:2000],
                      "topic": str(it.get("topic") or "").strip()[:40]})
    if not clean:
        raise ValueError("items 里至少要有一题")
    total = sum(c["points"] for c in clean)
    got = sum(c["score"] for c in clean)
    attempt = {"id": storage.new_id("a"), "at": storage.now_iso(), "score": round(got, 1), "total": round(total, 1),
               "summary": summary.strip()[:1500]}
    added = []
    with storage._lock:
        data = get_all(uid)
        s = next((x for x in data["sets"] if x.get("id") == set_id), None) if set_id else None
        if s is not None:
            s.setdefault("attempts", []).append(attempt)
            qmap = {str(q["no"]): q for q in s["questions"]}
            for c in clean:
                q = qmap.get(c["no"])
                if q and not c["question"]:
                    c["question"] = q["stem"]
                if q and not c["topic"]:
                    c["topic"] = q.get("topic", "")
        for c in clean:
            if c["verdict"] in ("wrong", "partial", "blank"):
                m = {"id": storage.new_id("x"), "set_id": set_id or "", "no": c["no"], "title": title.strip()[:80],
                     "question": c["question"], "student_answer": c["student_answer"], "correct_answer": c["correct_answer"],
                     "error_type": c["error_type"], "comment": c["comment"], "topic": c["topic"], "status": "open",
                     "created": storage.now_iso(), "reviewed": 0}
                data["mistakes"].append(m)
                added.append(m)
                c["mistake_id"] = m["id"]
        _save(uid, data)
    return {"attempt": attempt, "items": clean, "mistakes_added": added}


def list_mistakes(uid: str, status: str = "open", topic: str = "") -> list[dict[str, Any]]:
    out = [m for m in get_all(uid)["mistakes"] if (not status or status == "all" or m.get("status") == status)
           and (not topic or topic in (m.get("topic") or "") or topic in (m.get("question") or ""))]
    return list(reversed(out))


def update_mistake(uid: str, xid: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    with storage._lock:
        data = get_all(uid)
        for m in data["mistakes"]:
            if m.get("id") == xid:
                if patch.get("status") in ("open", "mastered"):
                    m["status"] = patch["status"]
                if patch.get("reviewed"):
                    m["reviewed"] = int(m.get("reviewed") or 0) + 1
                    m["last_review"] = storage.now_iso()
                if "note" in patch:
                    m["note"] = str(patch.get("note") or "")[:500]
                _save(uid, data)
                return m
    return None


def delete_mistake(uid: str, xid: str) -> bool:
    with storage._lock:
        data = get_all(uid)
        kept = [m for m in data["mistakes"] if m.get("id") != xid]
        if len(kept) == len(data["mistakes"]):
            return False
        data["mistakes"] = kept
        _save(uid, data)
        return True


def context_lines(uid: str) -> list[str]:
    data = get_all(uid)
    open_m = [m for m in data["mistakes"] if m.get("status") == "open"]
    recent = [(s, a) for s in data["sets"] for a in s.get("attempts", [])]
    recent.sort(key=lambda sa: sa[1].get("at", ""), reverse=True)
    if not open_m and not recent and not data["sets"]:
        return []
    out = ["刷题与错题："]
    if recent:
        out.append("  最近批改：" + "；".join(f"{s['title']} {a['score']:g}/{a['total']:g}（{a['at'][:10]}）" for s, a in recent[:3]))
    untried = [s for s in data["sets"] if not s.get("attempts")]
    if untried:
        out.append("  出了还没批改的练习：" + "；".join(f"[{s['id']}] {s['title']}" for s in untried[-3:]))
    if open_m:
        by_type: dict[str, int] = {}
        for m in open_m:
            by_type[m.get("error_type") or "其他"] = by_type.get(m.get("error_type") or "其他", 0) + 1
        out.append(f"  错题本未掌握 {len(open_m)} 题（" + "，".join(f"{k} {v}" for k, v in sorted(by_type.items(), key=lambda kv: -kv[1])) + "）")
        topics = [m.get("topic") for m in open_m if m.get("topic")]
        if topics:
            freq: dict[str, int] = {}
            for t in topics:
                freq[t] = freq.get(t, 0) + 1
            out.append("  错得多的知识点：" + "，".join(f"{k}×{v}" for k, v in sorted(freq.items(), key=lambda kv: -kv[1])[:5]))
    return out
