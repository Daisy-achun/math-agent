"""可选：用无头浏览器打开交互页面，让它完成自检并回传报告。

平时页面是在用户界面的 iframe 里自检的；但跑评测脚本、或界面没开着的时候没有浏览器来运行页面。
这里在后台用无头浏览器打开页面——页面自己会把自检结果回传给服务器，所以这里只负责"打开并等一会儿"。

两种方式，按顺序选：
1. 装了 Python 版 Playwright（`pip install playwright && playwright install chromium`）：用它的无头 Chromium。
2. 没装 Playwright，但本机装了 Chrome / Chromium / Edge：直接用浏览器自带的命令行无头模式打开页面。
都没有时本模块什么都不做。

环境变量：
- MATH_AGENT_CHROMIUM：指定浏览器可执行文件的路径（两种方式都用它）。
- MATH_AGENT_HEADLESS=0：关掉无头自检。
"""
from __future__ import annotations

import asyncio
import os
import shutil
import tempfile
from typing import Any

try:  # pragma: no cover - 取决于是否安装
    from playwright.async_api import async_playwright  # type: ignore

    _HAVE = True
except Exception:  # noqa: BLE001
    _HAVE = False

_CHROME_CANDIDATES = (
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome", "msedge",
)

_state: dict[str, Any] = {"pw": None, "browser": None, "pw_failed": False, "chrome": None, "last_error": ""}
_lock = asyncio.Lock()
_cli_slots = asyncio.Semaphore(2)  # 命令行方式同时最多开两个浏览器进程
_tasks: set[asyncio.Task] = set()


def _chrome_path() -> str:
    """本机 Chrome / Chromium / Edge 的路径（找不到时是空字符串）。只找一次。"""
    if _state["chrome"] is None:
        found = ""
        env = os.environ.get("MATH_AGENT_CHROMIUM")
        for cand in ([env] if env else []) + list(_CHROME_CANDIDATES):
            path = cand if os.path.isabs(cand) else shutil.which(cand)
            if path and os.path.isfile(path) and os.access(path, os.X_OK):
                found = path
                break
        _state["chrome"] = found
    return _state["chrome"]


def mode() -> str:
    """当前用哪种方式自检：playwright / chrome-cli；没有可用的浏览器时是空字符串。"""
    if os.environ.get("MATH_AGENT_HEADLESS", "1") == "0":
        return ""
    if _HAVE and not _state["pw_failed"]:
        return "playwright"
    return "chrome-cli" if _chrome_path() else ""


def available() -> bool:
    return bool(mode())


def extra_wait() -> float:
    """等自检报告时，在页面自检时长之外再多等几秒：浏览器要启动。报告一到就不再等，所以多给几秒没有代价。"""
    return {"playwright": 4.0, "chrome-cli": 10.0}.get(mode(), 0.0)


async def _browser():
    async with _lock:
        if _state["browser"] is None or not _state["browser"].is_connected():
            pw = _state["pw"] or await async_playwright().start()
            _state["pw"] = pw
            exe = os.environ.get("MATH_AGENT_CHROMIUM") or None
            _state["browser"] = await pw.chromium.launch(executable_path=exe, args=["--no-sandbox"] if os.name == "posix" and os.geteuid() == 0 else [])
        return _state["browser"]


def _is_selftest_report(req: Any) -> bool:
    try:
        return req.method == "POST" and "/report" in req.url and '"kind":"selftest"' in (req.post_data or "")
    except Exception:  # noqa: BLE001
        return False


async def _open_with_playwright(url: str, seconds: float) -> None:
    """这里不在页面里执行任何脚本（不用 wait_for_function / evaluate）：页面的安全策略禁止 eval，
    往里注入表达式会被拦截，还会被页面当成一条安全策略错误记进自检报告。"""
    try:
        browser = await _browser()
        page = await browser.new_page(viewport={"width": 900, "height": 800})
        try:
            ms = int(seconds * 1000)
            async with page.expect_event("requestfinished", predicate=_is_selftest_report, timeout=ms):
                await page.goto(url, wait_until="load", timeout=ms)
        finally:
            await page.close()
    except Exception as e:  # noqa: BLE001 - 校验器失败不应影响对话
        _state["last_error"] = f"{type(e).__name__}: {str(e)[:300]}"
        if "Executable doesn't exist" in str(e) or "playwright install" in str(e):
            _state["pw_failed"] = True  # 之后改用命令行方式（如果本机有浏览器）


def _chrome_env() -> dict[str, str]:
    """给浏览器用的环境变量：HOME 换回当前用户真正的主目录。

    测试会把应用的 HOME 指到一个空的临时目录；macOS 上的 Chrome 在空的 HOME 下会卡住几十秒才退出，
    自检报告等不到。浏览器的配置已经用 --user-data-dir 隔离，HOME 用真实的不会碰到测试数据。
    """
    env = dict(os.environ)
    try:
        import pwd
        home = pwd.getpwuid(os.getuid()).pw_dir
    except (ImportError, KeyError, OSError):  # Windows 没有 pwd
        return env
    if home and os.path.isdir(home):
        env["HOME"] = home
    return env


async def _open_with_chrome_cli(url: str, seconds: float) -> None:
    """用浏览器的命令行无头模式打开页面。

    --virtual-time-budget 让页面里的定时器（自检要等布局、公式渲染）在虚拟时间里很快走完，走完后
    --dump-dom 把页面输出到 stdout（这里丢掉）并退出。自检报告在这期间由页面自己 POST 回服务器。
    每次用一个临时的用户目录，不碰本机浏览器的配置和登录状态。
    """
    chrome = _chrome_path()
    if not chrome:
        return
    async with _cli_slots:
        profile = tempfile.mkdtemp(prefix="ma-headless-")
        proc = None
        try:
            proc = await asyncio.create_subprocess_exec(
                chrome, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
                "--disable-extensions", "--mute-audio", f"--user-data-dir={profile}", "--window-size=900,800",
                f"--virtual-time-budget={int(seconds * 1000)}", "--dump-dom", url,
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL, env=_chrome_env())
            await asyncio.wait_for(proc.wait(), timeout=seconds + 20)
        except Exception as e:  # noqa: BLE001 - 校验器失败不应影响对话
            _state["last_error"] = f"{type(e).__name__}: {str(e)[:300]}"
            if proc is not None and proc.returncode is None:
                proc.kill()
                await proc.wait()
        finally:
            shutil.rmtree(profile, ignore_errors=True)


async def open_page(url: str, seconds: float) -> None:
    """打开页面，等它把自检报告发回服务器。"""
    if mode() == "playwright":
        await _open_with_playwright(url, seconds)
        if not _state["pw_failed"]:
            return
    if mode() == "chrome-cli":
        await _open_with_chrome_cli(url, seconds)


def kick(url: str, seconds: float) -> None:
    """在后台打开页面（不等待结果；结果由页面自己回传）。"""
    if not available():
        return
    task = asyncio.get_running_loop().create_task(open_page(url, seconds))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def shutdown() -> None:
    try:
        if _state["browser"] is not None:
            await _state["browser"].close()
        if _state["pw"] is not None:
            await _state["pw"].stop()
    except Exception:  # noqa: BLE001
        pass
