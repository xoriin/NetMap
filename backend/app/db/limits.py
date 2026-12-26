"""Cut values NetMap collects itself to fit their column. PostgreSQL rejects longer ones; SQLite keeps them.

Not for what a person typed: that gets a validation error instead.
"""


def fit(model, name: str, value):
    length = getattr(model.__table__.c[name].type, "length", None)
    return value[:length] if length and isinstance(value, str) else value


def fit_columns(row) -> None:
    for column in type(row).__table__.columns:
        value = getattr(row, column.name)
        fitted = fit(type(row), column.name, value)
        if fitted != value:
            setattr(row, column.name, fitted)
