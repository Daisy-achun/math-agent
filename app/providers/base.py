from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Protocol

Emit = Callable[[str, dict[str, Any]], Awaitable[None]]


class ProviderError(Exception):
    """已经整理成给用户看的中文说明的错误。"""

    def __init__(self, message: str, *, hint: str = "", status: int | None = None, retryable: bool = False):
        super().__init__(message)
        self.message = message
        self.hint = hint
        self.status = status
        self.retryable = retryable


@dataclass
class TurnResult:
    """一次模型调用的结果。content 是规范格式（Anthropic Messages 的 content 块），可原样追加进历史。"""

    content: list[dict[str, Any]]
    stop_reason: str  # end_turn | tool_use | max_tokens | pause_turn | refusal | model_context_window_exceeded | stop_sequence
    stop_details: dict[str, Any] | None = None
    usage: dict[str, Any] = field(default_factory=dict)
    model: str = ""
    container_id: str | None = None
    notices: list[str] = field(default_factory=list)


class Provider(Protocol):
    name: str
    supports_images: bool  # 用户消息里的图片能否发给模型
    tool_images: bool  # 工具结果里能否带图片（页面自检的画面快照）

    def label(self) -> str: ...

    async def stream_turn(self, *, system: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]],
                          conv: dict[str, Any], emit: Emit) -> TurnResult: ...
