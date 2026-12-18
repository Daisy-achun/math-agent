"""math_compute：用 SymPy 做精确计算与验算（在受限子进程里执行）。"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

RUNNER = Path(__file__).with_name("sandbox_runner.py")
TIMEOUT = 12.0


def _limits() -> None:  # 仅 POSIX：在子进程里设资源上限
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
        try:
            resource.setrlimit(resource.RLIMIT_AS, (2 * 1024 ** 3, 2 * 1024 ** 3))
        except (ValueError, OSError):
            pass
        os.setsid()
    except Exception:
        pass


def run_sync(code: str) -> dict[str, Any]:
    env = {"PYTHONIOENCODING": "utf-8", "PYTHONDONTWRITEBYTECODE": "1", "LANG": "C.UTF-8"}
    for keep in ("SYSTEMROOT", "PATH", "TEMP", "TMP"):  # Windows 下缺 SYSTEMROOT 起不来；不传任何密钥类变量
        if keep in os.environ:
            env[keep] = os.environ[keep]
    kwargs: dict[str, Any] = {}
    if os.name == "posix":
        kwargs["preexec_fn"] = _limits
    with tempfile.TemporaryDirectory(prefix="mk-compute-") as cwd:
        try:
            proc = subprocess.run(
                [sys.executable, "-I", "-B", str(RUNNER)], input=code.encode("utf-8"), capture_output=True, timeout=TIMEOUT,
                cwd=cwd, env=env, **kwargs,
            )
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": f"计算超时（超过 {int(TIMEOUT)} 秒）。请简化表达式、缩小规模，或换一种算法。"}
        except OSError as e:
            return {"ok": False, "error": f"无法启动计算进程：{e}"}
    out = proc.stdout.decode("utf-8", "replace")
    marker = out.rfind("\n@@RESULT@@")
    if marker < 0:
        tail = proc.stderr.decode("utf-8", "replace")[-400:]
        if proc.returncode in (-9, -24, 137, 152):
            return {"ok": False, "error": "计算被终止（超出 CPU 或内存限制）。请简化表达式或缩小规模。"}
        return {"ok": False, "error": f"计算进程异常退出（返回码 {proc.returncode}）。{tail}"}
    try:
        res = json.loads(out[marker + len("\n@@RESULT@@"):])
    except ValueError:
        return {"ok": False, "error": "计算结果无法解析。"}
    return res if isinstance(res, dict) else {"ok": False, "error": "计算结果格式不对。"}


async def run(code: str) -> dict[str, Any]:
    return await asyncio.to_thread(run_sync, code)


def format_result(res: dict[str, Any]) -> str:
    if not res.get("ok"):
        return "计算失败：" + str(res.get("error") or "未知错误")
    parts = []
    if res.get("stdout"):
        parts.append(res["stdout"].rstrip())
    if res.get("value") is not None:
        parts.append("结果: " + str(res["value"]))
    return "\n".join(parts) or "（代码执行成功，但没有输出。最后一行写表达式，或用 print 输出。）"
