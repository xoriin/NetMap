from pydantic import AwareDatetime, BaseModel

from app.schemas.datetimes import UtcDatetime


class AlertSnoozeSet(BaseModel):
    until: AwareDatetime | None  # null: until it recovers


class AlertSnoozeRead(BaseModel):
    until: UtcDatetime | None
    by: str
