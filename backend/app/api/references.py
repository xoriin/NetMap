from fastapi import HTTPException
from sqlalchemy.orm import Session


def require_reference(
    db: Session, model, row_id: int | None, label: str, *, current: int | None = None, status_code: int = 422
) -> None:
    """Refuse an id that points at nothing. ``current`` is the stored id: old SQLite data may already hold a
    reference to something deleted, and saving other fields must keep working."""
    if row_id is not None and row_id != current and db.get(model, row_id) is None:
        raise HTTPException(status_code=status_code, detail=f"{label} not found")
