"""Schedule probes with bounded concurrency and publish results as they arrive."""

import logging
import threading
import time
from collections import deque
from collections.abc import Callable, Hashable
from dataclasses import dataclass
from datetime import datetime, timezone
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
    observed_at: datetime | None = None


class ProbeRunner:
    """Keep slow probes from occupying the normal worker slots.

    Timed-out threads still count against the hard limit until they exit. The
    transport owns cancellation; the scheduler deadline is a last resort.
    """

    def __init__(self, name: str) -> None:
        self._name = name
        self._changed = threading.Condition()
        self._running: set[Hashable] = set()
        self._stuck: set[Hashable] = set()

    @property
    def stuck_count(self) -> int:
        with self._changed:
            return len(self._stuck)

    def run(
        self,
        probes: dict[Hashable, Probe],
        workers: int,
        publish: Callable[[dict[Hashable, Outcome]], dict[Hashable, Probe] | None] | None = None,
    ) -> dict[Hashable, Outcome]:
        queue = deque(probes.items())
        active: dict[Hashable, tuple[float, Probe]] = {}
        completed: dict[Hashable, Outcome] = {}
        results: dict[Hashable, Outcome] = {}

        def work(key: Hashable, probe: Probe) -> None:
            value, error = None, None
            try:
                value = probe.run()
            except Exception as exc:  # noqa: BLE001
                error = exc
            finally:
                observed_at = datetime.now(timezone.utc)
                with self._changed:
                    self._running.remove(key)
                    self._stuck.discard(key)
                    if active.pop(key, None) is not None:
                        completed[key] = Outcome(value, error, observed_at=observed_at)
                    self._changed.notify_all()

        try:
            while True:
                with self._changed:
                    if not (queue or active or completed):
                        break
                    now = time.monotonic()
                    for key, (since, probe) in list(active.items()):
                        if now - since < probe.limit_seconds:
                            continue
                        del active[key]
                        self._stuck.add(key)
                        completed[key] = Outcome(timed_out=True, observed_at=datetime.now(timezone.utc))
                        logger.warning("%s did not finish within %g seconds", probe.label or self._name, probe.limit_seconds)

                    fast = sum(now - since < SLOW_AFTER_SECONDS for since, _ in active.values())
                    while queue and fast < workers and len(self._running) < MAX_RUNNING:
                        key, probe = queue.popleft()
                        if key in self._running:
                            completed[key] = Outcome(timed_out=True)
                            continue
                        self._running.add(key)
                        active[key] = (time.monotonic(), probe)
                        try:
                            threading.Thread(target=work, args=(key, probe), name=f"{self._name}-probe", daemon=True).start()
                        except RuntimeError:
                            self._running.remove(key)
                            del active[key]
                            raise
                        fast += 1

                    if queue and not active and len(self._running) >= MAX_RUNNING:
                        logger.error("%s probe capacity exhausted by stalled checks", self._name)
                        completed.update((key, Outcome()) for key, _ in queue)
                        queue.clear()

                    if not completed and active:
                        deadlines = [since + probe.limit_seconds for since, probe in active.values()]
                        if queue and len(self._running) < MAX_RUNNING:
                            deadlines.extend(since + SLOW_AFTER_SECONDS for since, _ in active.values()
                                             if since + SLOW_AFTER_SECONDS > now)
                        self._changed.wait(max(0.0, min(deadlines) - now))
                        continue
                    batch = completed.copy()
                    completed.clear()

                results.update(batch)
                if publish is not None and batch:
                    queue.extend((publish(batch) or {}).items())
        finally:
            with self._changed:
                self._stuck.update(active)
                active.clear()
        return results
