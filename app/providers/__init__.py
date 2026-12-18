"""模型接入层。统一成"流式跑一轮模型调用，返回规范格式的助手消息"这一个接口。"""
from __future__ import annotations

import json
from typing import Any

from .base import Provider, ProviderError, TurnResult  # noqa: F401

_cached: tuple[str, Provider] | None = None


def _build(settings: dict[str, Any]) -> Provider:
    name = settings.get("provider", "anthropic")
    if name == "anthropic":
        from .anthropic_provider import AnthropicProvider

        return AnthropicProvider(settings)
    if name == "openai":
        from .openai_provider import OpenAIProvider

        return OpenAIProvider(settings)
    if name == "mock":
        from ..config import PRODUCT_MODE

        if PRODUCT_MODE:  # 正式上线不能用演示模式（启动时已经检查过，这里再挡一次）
            raise ProviderError("还没有配置模型。")
        from .mock_provider import MockProvider

        return MockProvider(settings)
    raise ProviderError(f"未知的模型提供方：{name}（可选 anthropic / openai / mock）")


def make_provider(settings: dict[str, Any]) -> Provider:
    """设置没变就复用上一次的 provider：SDK 客户端自带连接池，每轮新建一个既慢又会留下没关的连接。"""
    global _cached
    key = json.dumps(settings, sort_keys=True, ensure_ascii=False, default=str)
    if _cached is not None and _cached[0] == key:
        return _cached[1]
    provider = _build(settings)
    _cached = (key, provider)
    return provider


def reset_cache() -> None:
    """保存设置时调用：即使设置内容没变，也重新建立 provider（清掉“哪些可选字段被接口拒绝过”的记忆，重新探测）。"""
    global _cached
    _cached = None
