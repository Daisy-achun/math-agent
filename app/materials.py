"""学习资料：用户上传的课件 PPT、讲义、笔记、往年试卷等，抽出文字后供 Coco 阅读、检索、出题。

data/users/<uid>/materials/<mid>/
  meta.json   {id, title, filename, ext, kind, course, pages, chars, created, warning}
  source.<ext>  原文件
  text.txt    抽出的文字，按页用 “=== 第 N 页 ===” 分隔

只用标准库 + macOS 自带的 PDFKit（osascript JXA）抽字：没有装 pypdf 等第三方库也能用。
"""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

from . import storage

EXTS = ("pdf", "pptx", "docx", "txt", "md", "tex")
KINDS = ("lecture", "notes", "exam", "homework", "textbook", "other")
KIND_CN = {"lecture": "课件", "notes": "笔记", "exam": "试卷", "homework": "作业", "textbook": "教材", "other": "其他"}
MAX_BYTES = 40 * 1024 * 1024
PAGE_RE = re.compile(r"^=== 第 (\d+) 页 ===$", re.M)

_PDF_JXA = r"""
ObjC.import('Quartz');
function run(argv) {
  var doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  if (!doc || doc.isNil()) return "ERROR: cannot open";
  var out = [];
  for (var i = 0; i < doc.pageCount; i++) {
    var p = doc.pageAtIndex(i); var s = p.string;
    out.push("=== 第 " + (i + 1) + " 页 ===\n" + (s && !s.isNil() ? s.js : ""));
  }
  return out.join("\n");
}
"""


def _root(uid: str) -> Path:
    p = storage.user_dir(uid) / "materials"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _dir(uid: str, mid: str) -> Path:
    return _root(uid) / storage.safe_id(mid, "资料 id")


# ------------------------------------------------------------------ 抽字
def _pdf_text(path: Path) -> str:
    try:
        import pypdf  # type: ignore
        reader = pypdf.PdfReader(str(path))
        return "\n".join(f"=== 第 {i + 1} 页 ===\n{(pg.extract_text() or '')}" for i, pg in enumerate(reader.pages))
    except ImportError:
        pass
    if sys.platform != "darwin" or not shutil.which("osascript"):
        raise RuntimeError("这台机器上没有可用的 PDF 解析工具（需要 macOS 或安装 pypdf）")
    proc = subprocess.run(["osascript", "-l", "JavaScript", "-e", _PDF_JXA, str(path)], capture_output=True, text=True, timeout=120)
    out = proc.stdout
    if proc.returncode != 0 or out.startswith("ERROR"):
        raise RuntimeError("PDF 打不开：" + (proc.stderr or out)[:200])
    return out.rstrip("\n")


_A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _slide_lines(xml: bytes) -> list[str]:
    root = ET.fromstring(xml)
    lines = []
    for para in root.iter(_A + "p"):
        t = "".join(x.text or "" for x in para.iter(_A + "t")).strip()
        if t:
            lines.append(t)
    return lines


def _pptx_text(path: Path) -> str:
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        slides = sorted((n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)), key=lambda n: int(re.findall(r"\d+", n)[-1]))
        out = []
        for i, n in enumerate(slides, 1):
            lines = _slide_lines(z.read(n))
            num = re.findall(r"\d+", n)[-1]
            note = f"ppt/notesSlides/notesSlide{num}.xml"
            if note in names:
                nl = [x for x in _slide_lines(z.read(note)) if not x.isdigit()]
                if nl:
                    lines.append("【备注】" + " ".join(nl))
            out.append(f"=== 第 {i} 页 ===\n" + "\n".join(lines))
        return "\n".join(out)


def _docx_text(path: Path) -> str:
    with zipfile.ZipFile(path) as z:
        root = ET.fromstring(z.read("word/document.xml"))
    paras = []
    for p in root.iter(_W + "p"):
        t = "".join(x.text or "" for x in p.iter(_W + "t"))
        if p.find(f".//{_W}br[@{_W}type='page']") is not None:
            paras.append("\f")
        paras.append(t)
    text = "\n".join(paras)
    return _paginate(text)


def _paginate(text: str, size: int = 2500) -> str:
    """没有天然分页的文本：按分页符或大约 size 字一页切开，方便按页引用。"""
    chunks: list[str] = []
    for block in text.split("\f"):
        buf = ""
        for line in block.splitlines():
            if len(buf) + len(line) > size and buf:
                chunks.append(buf)
                buf = ""
            buf += line + "\n"
        if buf.strip():
            chunks.append(buf)
    chunks = chunks or [""]
    return "\n".join(f"=== 第 {i} 页 ===\n{c.strip()}" for i, c in enumerate(chunks, 1))


def extract(path: Path, ext: str) -> str:
    if ext == "pdf":
        return _pdf_text(path)
    if ext == "pptx":
        return _pptx_text(path)
    if ext == "docx":
        return _docx_text(path)
    raw = path.read_bytes()
    for enc in ("utf-8", "gb18030"):
        try:
            return _paginate(raw.decode(enc))
        except UnicodeDecodeError:
            continue
    return _paginate(raw.decode("utf-8", "replace"))


def split_pages(text: str) -> list[str]:
    parts = PAGE_RE.split(text)
    # parts = [前缀, 页号, 内容, 页号, 内容, ...]
    pages = [parts[i + 1].strip() for i in range(1, len(parts) - 1, 2)]
    return pages or [text.strip()]


# ------------------------------------------------------------------ 增删查
def guess_kind(name: str) -> str:
    n = name.lower()
    if any(k in n for k in ("试卷", "期末", "期中", "真题", "exam", "final", "midterm", "卷")):
        return "exam"
    if any(k in n for k in ("作业", "习题", "homework", "hw", "练习")):
        return "homework"
    if any(k in n for k in ("笔记", "note")):
        return "notes"
    if any(k in n for k in ("教材", "textbook", "课本")):
        return "textbook"
    if n.endswith(".pptx") or any(k in n for k in ("课件", "lecture", "讲义", "slides", "chapter", "第")):
        return "lecture"
    return "other"


def add(uid: str, filename: str, data: bytes, *, title: str = "", kind: str = "", course: str = "") -> dict[str, Any]:
    filename = Path(filename or "资料").name[:120]
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in EXTS:
        raise ValueError(f"暂不支持 .{ext or '?'} 文件。支持：{', '.join(EXTS)}（老版 .ppt / .doc 请另存为 .pptx / .docx；图片请直接发在对话里）")
    if not data:
        raise ValueError("文件是空的")
    if len(data) > MAX_BYTES:
        raise ValueError(f"文件太大（{len(data) // 1024 // 1024} MB），上限 {MAX_BYTES // 1024 // 1024} MB")
    mid = storage.new_id("m")
    d = _root(uid) / mid
    d.mkdir(parents=True)
    src = d / f"source.{ext}"
    src.write_bytes(data)
    try:
        text = extract(src, ext)
    except Exception as e:  # noqa: BLE001
        shutil.rmtree(d, ignore_errors=True)
        raise ValueError(f"没能读出文件内容：{str(e)[:200]}")
    pages = split_pages(text)
    chars = sum(len(p) for p in pages)
    warning = ""
    if chars < 30 * max(1, len(pages)) and ext == "pdf":
        warning = "几乎没有读出文字，可能是扫描件 / 图片版 PDF。Coco 读不到内容，可以把需要的页截图发在对话里。"
    (d / "text.txt").write_text(text, encoding="utf-8")
    meta = {"id": mid, "title": (title or filename.rsplit(".", 1)[0]).strip()[:80], "filename": filename, "ext": ext,
            "kind": kind if kind in KINDS else guess_kind(filename), "course": course.strip()[:40], "pages": len(pages),
            "chars": chars, "size": len(data), "created": storage.now_iso(), "warning": warning}
    storage.write_json(d / "meta.json", meta)
    return meta


def list_materials(uid: str) -> list[dict[str, Any]]:
    out = []
    for d in _root(uid).iterdir():
        m = storage.read_json(d / "meta.json", None) if d.is_dir() else None
        if isinstance(m, dict):
            out.append(m)
    out.sort(key=lambda m: m.get("created", ""), reverse=True)
    return out


def get_meta(uid: str, mid: str) -> dict[str, Any] | None:
    try:
        m = storage.read_json(_dir(uid, mid) / "meta.json", None)
    except ValueError:
        return None
    return m if isinstance(m, dict) else None


def update_meta(uid: str, mid: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    meta = get_meta(uid, mid)
    if not meta:
        return None
    if patch.get("title"):
        meta["title"] = str(patch["title"]).strip()[:80]
    if patch.get("kind") in KINDS:
        meta["kind"] = patch["kind"]
    if "course" in patch:
        meta["course"] = str(patch.get("course") or "").strip()[:40]
    storage.write_json(_dir(uid, mid) / "meta.json", meta)
    return meta


def delete(uid: str, mid: str) -> bool:
    try:
        d = _dir(uid, mid)
    except ValueError:
        return False
    if not d.is_dir():
        return False
    shutil.rmtree(d)
    return True


def source_path(uid: str, mid: str) -> Path | None:
    meta = get_meta(uid, mid)
    if not meta:
        return None
    p = _dir(uid, mid) / f"source.{meta['ext']}"
    return p if p.is_file() else None


def pages_of(uid: str, mid: str) -> list[str]:
    try:
        text = (_dir(uid, mid) / "text.txt").read_text(encoding="utf-8")
    except (OSError, ValueError):
        return []
    return split_pages(text)


def parse_range(spec: str, n: int) -> list[int]:
    """'3-5,8' → [3,4,5,8]（1 开始，裁剪到 1..n）。"""
    out: list[int] = []
    for part in re.split(r"[,，\s]+", str(spec or "").strip()):
        if not part:
            continue
        m = re.fullmatch(r"(\d+)\s*[-–~到]\s*(\d+)", part)
        if m:
            a, b = int(m.group(1)), int(m.group(2))
            out.extend(range(min(a, b), max(a, b) + 1))
        elif part.isdigit():
            out.append(int(part))
    return [p for p in dict.fromkeys(out) if 1 <= p <= n]


def read(uid: str, mid: str, pages: str = "", max_chars: int = 12000) -> dict[str, Any]:
    meta = get_meta(uid, mid)
    if not meta:
        return {"error": f"没有 id 为 {mid} 的资料"}
    all_pages = pages_of(uid, mid)
    n = len(all_pages)
    want = parse_range(pages, n) if pages else list(range(1, n + 1))
    if not want:
        return {"error": f"页码超出范围，这份资料共 {n} 页"}
    chunks, used, last = [], 0, want[0]
    for p in want:
        body = all_pages[p - 1]
        piece = f"=== 第 {p} 页 ===\n{body}"
        if used + len(piece) > max_chars and chunks:
            break
        chunks.append(piece[: max_chars - used] if not chunks else piece)
        used += len(piece)
        last = p
    out = {"id": mid, "title": meta["title"], "kind": KIND_CN.get(meta.get("kind", ""), ""), "total_pages": n,
           "pages_shown": f"{want[0]}-{last}" if last != want[0] else str(last), "text": "\n".join(chunks)}
    rest = [p for p in want if p > last]
    if rest:
        out["more"] = f"内容较长，只返回到第 {last} 页；需要的话接着读 pages=\"{rest[0]}-{rest[-1]}\""
    if meta.get("warning"):
        out["warning"] = meta["warning"]
    return out


def _terms(query: str) -> list[str]:
    q = query.strip().lower()
    terms = [t for t in re.split(r"[\s,，。、；;:：?？!！()（）]+", q) if t]
    extra = []
    for t in terms:
        if len(t) >= 4 and re.search(r"[一-鿿]", t):  # 长的中文词再拆成两字片段，提高召回
            extra.extend(t[i:i + 2] for i in range(len(t) - 1))
    return list(dict.fromkeys(terms + extra))


def search(uid: str, query: str, mid: str = "", limit: int = 8) -> dict[str, Any]:
    terms = _terms(query)
    if not terms:
        return {"error": "请给出要找的关键词"}
    metas = [m for m in list_materials(uid) if not mid or m["id"] == mid]
    hits = []
    for m in metas:
        for i, page in enumerate(pages_of(uid, m["id"]), 1):
            low = page.lower()
            score = 0.0
            for t in terms:
                c = low.count(t)
                if c:
                    score += (3 if len(t) > 2 or not re.search(r"[一-鿿]", t) else 1) * min(c, 5)
            if score <= 0:
                continue
            pos = min((low.find(t) for t in terms if t in low), default=0)
            start = max(0, pos - 80)
            snippet = re.sub(r"\s+", " ", page[start:start + 260]).strip()
            hits.append({"material_id": m["id"], "title": m["title"], "page": i, "score": round(score, 1), "snippet": snippet})
    hits.sort(key=lambda h: -h["score"])
    return {"query": query, "results": hits[:limit], "searched": len(metas)} if hits else \
        {"query": query, "results": [], "searched": len(metas), "message": "资料里没有找到相关内容"}


def context_lines(uid: str) -> list[str]:
    mats = list_materials(uid)
    if not mats:
        return []
    out = [f"学习资料（{len(mats)} 份，可用 read_material / search_materials 读取）："]
    for m in mats[:12]:
        bits = [KIND_CN.get(m.get("kind", ""), ""), f"{m.get('pages', '?')} 页"]
        if m.get("course"):
            bits.insert(0, m["course"])
        line = f"- [{m['id']}] {m['title']}（{'，'.join(b for b in bits if b)}）"
        if m.get("warning"):
            line += "｜读不出文字"
        out.append(line)
    if len(mats) > 12:
        out.append("- …")
    return out
