"""Run network probes side by side without letting a stuck one hold up the rest."""

import logging
import threading
import time
from collections import deque
from collections.abc import Callable, Hashable
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger(__name__)

SLOW_AFTER_SECONDS = 10.0
MAX_RUNNING = 64


@dataclass(frozen=True)
class Probe:
    run: Callable[[], Any]
    limit_seconds: float
    label: str = ""


@dataclass(frozen=True)
class Outcome:
    value: Any = None
    error: Exception | None = None
    timed_out: bool = False


TIMED_OUT = Outcome(timed_out=True)


class ProbeRunner:
    """Each probe gets its own time limit, counted from when it starts.

    A probe still running after SLOW_AFTER_SECONDS gives its place to the next one, so slow probes
    overlap instead of queueing. Python cannot kill a thread, so a probe over its limit is
    abandoned on a daemon thread. It is not started again until that thread ends, so at most one
    thread per probe is ever left behind.
    """

    def __init__(self, name: str) -> None:
        self._name = name
        self._changed = threading.Condition()
        self._stuck: set[Hashable] = set()

    @property
    def stuck_count(self) -> int:
        with self._changed:
            return len(self._stuck)

    def run(self, probes: dict[Hashable, Probe], workers: int) -> dict[Hashable, Outcome]:
        outcomes: dict[Hashable, Outcome] = {}
        started: dict[Hashable, float] = {}
        slow: set[Hashable] = set()

        def work() -> None:
            while True:
                with self._changed:
                    if not queue:
                        return
                    key = queue.popleft()
                    started[key] = time.monotonic()
                    self._changed.notify_all()
                try:
                    outcome = Outcome(value=probes[key].run())
                except Exception as exc:  # noqa: BLE001
                    outcome = Outcome(error=exc)
                with self._changed:
                    if key not in started:
                        self._stuck.discard(key)
                        return
                    del started[key]
                    outcomes[key] = outcome
                    self._changed.notify_all()
                    if key in slow:
                        return

        def spawn() -> None:
            threading.Thread(target=work, name=f"{self._name}-probe", daemon=True).start()

        with self._changed:
            outcomes.update({key: TIMED_OUT for key in probes if key in self._stuck})
            queue = deque(key for key in probes if key not in self._stuck)
            for _ in range(min(max(1, workers), len(queue))):
                spawn()
            while len(outcomes) < len(probes):
                now = time.monotonic()
                overdue = [key for key, since in started.items() if now - since >= probes[key].limit_seconds]
                for key in overdue:
                    del started[key]
                    self._stuck.add(key)
                    outcomes[key] = TIMED_OUT
                    logger.warning(
                        "%s did not finish within %g seconds, so NetMap moved on without it",
                        probes[key].label or f"{self._name} check", probes[key].limit_seconds,
                    )
                    if queue and key not in slow:
                        spawn()
                if overdue:
                    continue
                for key, since in started.items():
                    if queue and key not in slow and now - since >= SLOW_AFTER_SECONDS and len(started) < MAX_RUNNING:
                        slow.add(key)
                        spawn()
                deadlines = [since + probes[key].limit_seconds for key, since in started.items()]
                if queue and len(started) < MAX_RUNNING:
                    deadlines += [since + SLOW_AFTER_SECONDS for key, since in started.items() if key not in slow]
                self._changed.wait(max(0.0, min(deadlines) - now) if deadlines else None)
        return outcomes
