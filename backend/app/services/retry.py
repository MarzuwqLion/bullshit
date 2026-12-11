from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import TypeVar

import httpx

T = TypeVar("T")


def is_transient_error(exc: Exception) -> bool:
    if isinstance(exc, (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError)):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code == 429 or exc.response.status_code >= 500
    status_code = getattr(exc, "status_code", None)
    if isinstance(status_code, int):
        return status_code == 429 or status_code >= 500
    return False


async def run_with_retries(
    operation: Callable[[], Awaitable[T]],
    max_retries: int = 2,
    base_delay: float = 0.5,
) -> T:
    """Execute an async operation with bounded exponential backoff on transient failures."""
    attempt = 0
    while True:
        try:
            return await operation()
        except Exception as exc:
            if attempt >= max_retries or not is_transient_error(exc):
                raise
            delay = base_delay * (2**attempt)
            attempt += 1
            await asyncio.sleep(delay)
