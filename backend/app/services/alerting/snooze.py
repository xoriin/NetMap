from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.models.alert_snooze import AlertSnooze
from app.models.user import User
from app.schemas.alert_snooze import AlertSnoozeRead
from app.services.audit.service import write_audit

MAX_SNOOZE = timedelta(days=30)
Kind = Literal["device", "monitor"]


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _column(kind: Kind):
    return AlertSnooze.device_id if kind == "device" else AlertSnooze.monitor_id


@dataclass(frozen=True)
class Snooze:
    until: datetime | None
    created_at: datetime

    def ended(self, now: datetime) -> bool:
        return self.until is not None and self.until <= now


def load(db: Session, kind: Kind) -> dict[int, Snooze]:
    column = _column(kind)
    return {
        source_id: Snooze(_utc(until), _utc(created_at))
        for source_id, until, created_at in db.execute(
            select(column, AlertSnooze.until, AlertSnooze.created_at).where(column.is_not(None))
        )
    }


def active(db: Session, kind: Kind, ids: Iterable[int]) -> dict[int, AlertSnoozeRead]:
    now, column = datetime.now(timezone.utc), _column(kind)
    return {
        getattr(row, column.key): AlertSnoozeRead(until=_utc(row.until), by=row.username)
        for row in db.scalars(select(AlertSnooze).where(column.in_(list(ids))))
        if row.until is None or _utc(row.until) > now
    }


def _row(db: Session, device_id: int | None, monitor_id: int | None) -> AlertSnooze | None:
    column, value = (AlertSnooze.device_id, device_id) if device_id is not None else (AlertSnooze.monitor_id, monitor_id)
    return db.scalar(select(AlertSnooze).where(column == value))


def set_snooze(db: Session, *, until: datetime | None, username: str, device_id: int | None = None, monitor_id: int | None = None) -> None:
    row = _row(db, device_id, monitor_id)
    if row is None:
        row = AlertSnooze(device_id=device_id, monitor_id=monitor_id)
        db.add(row)
    row.until, row.username, row.created_at = _utc(until), username, datetime.now(timezone.utc)
    db.flush()


def end_snooze(db: Session, *, device_id: int | None = None, monitor_id: int | None = None) -> bool:
    """End it now; the worker then alerts if the source is still down."""
    row, now = _row(db, device_id, monitor_id), datetime.now(timezone.utc)
    if row is None or (row.until is not None and _utc(row.until) <= now):
        return False
    row.until = now
    db.flush()
    return True


def settle(db: Session, kind: Kind, done: dict[int, Snooze]) -> None:
    """Remove finished snoozes, keeping any that was set again since it was read."""
    if not done:
        return
    column = _column(kind)
    for row in db.scalars(select(AlertSnooze).where(column.in_(list(done)))).all():
        if _utc(row.created_at) == done[getattr(row, column.key)].created_at:
            db.delete(row)


def remove(db: Session, *, device_id: int | None = None, monitor_id: int | None = None) -> None:
    column, value = (AlertSnooze.device_id, device_id) if device_id is not None else (AlertSnooze.monitor_id, monitor_id)
    db.execute(delete(AlertSnooze).where(column == value))


def apply(db: Session, user: User, until: datetime | None, **target: int) -> AlertSnoozeRead:
    now = datetime.now(timezone.utc)
    if until is not None and not now < until <= now + MAX_SNOOZE:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Snooze must end within the next 30 days")
    set_snooze(db, until=until, username=user.username, **target)
    _audit(db, user, "alerts.snoozed", target, until.astimezone(timezone.utc).isoformat() if until else "until it recovers")
    db.commit()
    return AlertSnoozeRead(until=_utc(until), by=user.username)


def cancel(db: Session, user: User, **target: int) -> None:
    if end_snooze(db, **target):
        _audit(db, user, "alerts.snooze_ended", target, None)
    db.commit()


def _audit(db: Session, user: User, action: str, target: dict[str, int], detail: str | None) -> None:
    (name, value), = target.items()
    write_audit(db, action=action, actor_user_id=user.id, target=f"{name.removesuffix('_id')}:{value}", detail=detail)
