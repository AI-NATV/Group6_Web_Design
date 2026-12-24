"""A small in-memory limiter for the endpoints that are open to anonymous callers.

It counts per client address and per process. Behind several workers or a
proxy, use a shared store (for example Redis) and the forwarded address instead.
"""

from __future__ import annotations

import time
from collections import defaultdict, deque

from fastapi import HTTPException, Request, status

from backend.config import ASSISTANT_DAILY_LIMIT


class RateLimiter:
    def __init__(self, limit: int, seconds: int, shared: bool = False) -> None:
        self.limit, self.seconds, self.shared = limit, seconds, shared  # shared: one count for all callers
        self.calls: dict[str, deque[float]] = defaultdict(deque)

    def reset(self) -> None:
        self.calls.clear()

    def __call__(self, request: Request) -> None:
        now = time.monotonic()
        for address in [key for key, times in self.calls.items() if times and now - times[-1] >= self.seconds]:
            del self.calls[address]  # forget idle callers, so the table cannot grow forever
        recent = self.calls["everyone" if self.shared else request.client.host if request.client else "unknown"]
        while recent and now - recent[0] >= self.seconds:
            recent.popleft()
        if len(recent) >= self.limit:
            wait = max(1, int(self.seconds - (now - recent[0])) + 1)
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many attempts. Please wait a moment and try again.",
                                headers={"Retry-After": str(wait)})
        recent.append(now)


login_limit = RateLimiter(limit=10, seconds=60)
demo_limit = RateLimiter(limit=5, seconds=600)
feedback_limit = RateLimiter(limit=5, seconds=600)
assistant_limit = RateLimiter(limit=15, seconds=600)
assistant_daily_limit = RateLimiter(limit=ASSISTANT_DAILY_LIMIT, seconds=86400, shared=True)
