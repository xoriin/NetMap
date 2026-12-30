"""Notice when a background check loop stops finishing its rounds."""

import logging
import threading
import time
from collections.abc import Callable

logger = logging.getLogger(__name__)

GRACE_SECONDS = 120
_clock = time.monotonic
_loops: list["LoopHealth"] = []


class LoopHealth:
    def __init__(self, what: str, active: Callable[[], bool] = lambda: True) -> None:
        self._what = what
        self._active = active
        self._lock = threading.Lock()
        self._finished_at: float | None = None
        self._due_at: float | None = None
        self._logged = False

    def finished(self, next_within: float) -> None:
        """A round finished; the next one should finish within this many seconds."""
        with self._lock:
            self._finished_at = _clock()
            self._due_at = self._finished_at + next_within + GRACE_SECONDS
            recovered, self._logged = self._logged, False
        if recovered:
            logger.info("%s are running again", self._what)

    def stopped(self) -> None:
        with self._lock:
            self._finished_at = self._due_at = None
            self._logged = False

    def warning(self) -> str | None:
        with self._lock:
            finished_at, due_at = self._finished_at, self._due_at
        now = _clock()
        if due_at is None or now <= due_at or not self._active():
            return None
        minutes = max(1, int((now - finished_at) // 60))
        return (
            f"{self._what} have not finished for {minutes} minute{'' if minutes == 1 else 's'}, so statuses may be "
            "out of date and alerts may not be sent. Check Admin → Logs, then restart NetMap."
        )

    def log_if_stalled(self) -> None:
        message = self.warning()
        if message is None:
            return
        with self._lock:
            already, self._logged = self._logged, True
        if not already:
            logger.error("%s", message)


def register(health: LoopHealth) -> None:
    if health not in _loops:
        _loops.append(health)


def warnings() -> list[str]:
    return [message for health in list(_loops) if (message := health.warning())]


def log_stalled() -> None:
    """Each loop calls this, so a running loop reports one that has stopped."""
    for health in list(_loops):
        health.log_if_stalled()
