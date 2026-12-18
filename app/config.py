"""配置：环境变量 / .env 给出默认值，界面里的“设置”保存到 data/settings.json 并覆盖默认值。"""
from __future__ import annotations

import json
import os
import secrets
import threading
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
_DEFAULT_DATA_DIR = Path("/tmp/math-agent-data") if os.environ.get("VERCEL") else (ROOT / "data")
DATA_DIR = Path(os.environ.get("MATH_AGENT_DATA", _DEFAULT_DATA_DIR)).resolve()
WEB_DIR = ROOT / "web"
PROMPTS_DIR = Path(os.environ.get("MATH_AGENT_PROMPTS", ROOT / "prompts")).resolve()  # 测试时指向一份临时拷贝
KB_DIR = ROOT / "kb"

_lock = threading.RLock()


def _load_dotenv() -> None:
    """极简 .env 读取（不覆盖已存在的环境变量），避免多一个依赖。MATH_AGENT_DOTENV=0 时不读（测试用，免得本机的配置影响结果）。"""
    path = ROOT / ".env"
    if os.environ.get("MATH_AGENT_DOTENV") == "0" or not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv()

# 正式产品模式：只提供产品页。调试台（/debug）、挑形象的页面（/pets），以及只给调试台用的接口
# （设置、提示词、工具列表）一律不存在，所以访问者改不了设置、拿不到密钥、也改不了提示词。
# 部署到公网时必须打开：scripts/pack_product.py 打出的产品包里带着 app/_product.py，一律是产品模式；
# 在源码目录里运行时用环境变量 MATH_AGENT_PRODUCT=1 打开。模型等配置这时只从环境变量 / .env 读。
try:
    from ._product import PRODUCT_BUILD  # type: ignore[import-not-found]
except ImportError:
    PRODUCT_BUILD = False
PRODUCT_MODE = bool(PRODUCT_BUILD) or os.environ.get("MATH_AGENT_PRODUCT", "").strip().lower() in ("1", "true", "yes", "on")


def _env_bool(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    if v is None or v == "":
        return default
    return v.strip().lower() in ("1", "true", "yes", "on")


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except ValueError:
        return default


# 每一项：默认值来自环境变量；界面上改过的值存在 data/settings.json
DEFAULTS: dict[str, Any] = {
    # ---- 用哪家模型 ----
    "provider": os.environ.get("MATH_AGENT_PROVIDER", "anthropic"),  # anthropic | openai | mock
    # Anthropic（Claude）
    "anthropic_model": os.environ.get("ANTHROPIC_MODEL", "claude-opus-5-5"),
    "anthropic_api_key": "",  # 留空则由 SDK 自己从环境变量 / `ant auth login` 的登录态解析
    "anthropic_base_url": os.environ.get("ANTHROPIC_BASE_URL", ""),
    # 自定义地址默认按“第三方中转”处理：只发最通用的请求形状。如果你的地址是官方接口的透明代理（企业网关等），
    # 打开这一项即可照常使用联网搜索、提示缓存、fallback 等官方能力。
    "anthropic_full_features": _env_bool("MATH_AGENT_ANTHROPIC_FULL", False),
    "effort": os.environ.get("MATH_AGENT_EFFORT", "high"),  # low | medium | high | xhigh | max
    "max_tokens": _env_int("MATH_AGENT_MAX_TOKENS", 64000),
    "show_thinking": _env_bool("MATH_AGENT_SHOW_THINKING", True),
    "web_search": _env_bool("MATH_AGENT_WEB_SEARCH", True),
    # 以下三项是 Anthropic 官方接口的 beta 能力；经第三方中转（自定义 base_url）时默认关闭
    "refusal_fallback": _env_bool("MATH_AGENT_FALLBACK", True),
    "thinking_drop_on_edit": _env_bool("MATH_AGENT_THINKING_DROP", True),
    "eager_tool_streaming": _env_bool("MATH_AGENT_EAGER_STREAMING", True),
    # OpenAI 兼容接口（DeepSeek / 通义千问 / 豆包 / 智谱 / Kimi / 自建网关 …）
    "openai_model": os.environ.get("OPENAI_MODEL", ""),
    "openai_api_key": "",
    "openai_base_url": os.environ.get("OPENAI_BASE_URL", ""),
    "openai_reasoning_field": True,  # 把 reasoning_content 当作“思考过程”展示
    "openai_vision": _env_bool("OPENAI_VISION", False),  # 该模型支持图片输入（拍照提问）时打开
    "openai_max_tokens": _env_int("OPENAI_MAX_TOKENS", 8192),  # 多数兼容接口的单次输出上限在 8k 左右
    # 非 Anthropic 模型的联网搜索（可选）：tavily | bocha | none
    "search_provider": os.environ.get("MATH_AGENT_SEARCH_PROVIDER", "none"),
    "search_api_key": "",
    # ---- Agent 行为 ----
    "max_iterations": _env_int("MATH_AGENT_MAX_ITERATIONS", 24),
    "artifact_check_seconds": _env_int("MATH_AGENT_ARTIFACT_CHECK_SECONDS", 9),
    "artifact_snapshot": _env_bool("MATH_AGENT_ARTIFACT_SNAPSHOT", True),
    "allow_compute": _env_bool("MATH_AGENT_ALLOW_COMPUTE", True),
    "auto_checkin": _env_bool("MATH_AGENT_AUTO_CHECKIN", True),
    "cover_fetch": _env_bool("MATH_AGENT_COVER_FETCH", True),  # 是否联网获取书籍封面（豆瓣 / Open Library）
}

SECRET_KEYS = {"anthropic_api_key", "openai_api_key", "search_api_key"}
_ENV_SECRET = {
    "anthropic_api_key": "ANTHROPIC_API_KEY",
    "openai_api_key": "OPENAI_API_KEY",
    "search_api_key": "MATH_AGENT_SEARCH_API_KEY",
}


def _settings_path() -> Path:
    return DATA_DIR / "settings.json"


def _read_overrides() -> dict[str, Any]:
    p = _settings_path()
    if not p.exists():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def get_settings() -> dict[str, Any]:
    """合并后的完整设置（含密钥，仅供服务端使用）。"""
    with _lock:
        s = dict(DEFAULTS)
        # 产品模式不读 data/settings.json：配置只来自环境变量 / .env，线上没有能改它的地方，也不该有
        for k, v in ({} if PRODUCT_MODE else _read_overrides()).items():
            if k in DEFAULTS:
                s[k] = v
        for k, env in _ENV_SECRET.items():
            if not s.get(k):
                s[k] = os.environ.get(env, "")
        return s


def product_problems(s: dict[str, Any]) -> list[str]:
    """产品模式启动前的检查：真实上线不能用演示模式，模型必须配完整。返回要改的地方（空表示没问题）。"""
    provider = s.get("provider")
    if not os.environ.get("MATH_AGENT_PROVIDER", "").strip():  # 产品模式不读 data/settings.json，提供方只能来自 .env / 环境变量
        return ["没有配置 MATH_AGENT_PROVIDER：程序目录里没有 .env，或者 .env 里没写。把 .env.example 复制成 .env 再填好"]
    if provider == "mock":
        return ["MATH_AGENT_PROVIDER=mock 是离线演示模式（固定脚本，不调用模型），正式上线不能用：改成 openai 并配好模型"]
    if provider == "openai":
        need = {"openai_base_url": "OPENAI_BASE_URL", "openai_model": "OPENAI_MODEL", "openai_api_key": "OPENAI_API_KEY"}
        return [f"没有配置 {env}" for k, env in need.items() if not str(s.get(k) or "").strip()]
    if provider == "anthropic":
        import importlib.util
        return [] if importlib.util.find_spec("anthropic") else ["MATH_AGENT_PROVIDER=anthropic，但没有安装 anthropic 包（pip install -r requirements.txt）"]
    return [f"不认识的 MATH_AGENT_PROVIDER={provider}（可选 openai / anthropic）"]


def product_config_error() -> str | None:
    """产品模式下配置有问题时返回要打印的说明（启动入口和应用启动事件共用）；没问题或不是产品模式返回 None。"""
    if not PRODUCT_MODE:
        return None
    problems = product_problems(get_settings())
    if not problems:
        return None
    return "正式产品模式的配置有问题，没有启动：\n" + "\n".join(f"  - {p}" for p in problems) + "\n请在 .env 里改好后再启动（见 README.md）。"


def public_settings() -> dict[str, Any]:
    """给浏览器看的设置：密钥只返回“是否已配置”和末四位。"""
    s = get_settings()
    out = {k: v for k, v in s.items() if k not in SECRET_KEYS}
    for k in SECRET_KEYS:
        v = s.get(k) or ""
        out[k + "_set"] = bool(v)
        out[k + "_hint"] = ("…" + v[-4:]) if len(v) >= 8 else ""
    out["anthropic_custom_base"] = bool(s.get("anthropic_base_url"))
    return out


def update_settings(patch: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        cur = _read_overrides()
        for k, v in patch.items():
            if k not in DEFAULTS:
                continue
            if k in SECRET_KEYS:
                if v is None:
                    continue  # 没填就不改
                v = str(v).strip()
                if v == "":
                    cur.pop(k, None)
                    continue
            default = DEFAULTS[k]
            if isinstance(default, bool):
                v = bool(v)
            elif isinstance(default, int):
                try:
                    v = int(v)
                except (TypeError, ValueError):
                    continue
            else:
                v = str(v).strip()
            cur[k] = v
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = _settings_path().with_suffix(".tmp")
        tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, _settings_path())
        try:
            os.chmod(_settings_path(), 0o600)
        except OSError:
            pass
    return public_settings()


def server_secret() -> str:
    """用于给交互页面签发访问令牌的本机密钥（首次运行时生成）。"""
    with _lock:
        p = DATA_DIR / ".secret"
        if p.exists():
            return p.read_text(encoding="utf-8").strip()
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        value = secrets.token_hex(32)
        p.write_text(value, encoding="utf-8")
        try:
            os.chmod(p, 0o600)
        except OSError:
            pass
        return value
