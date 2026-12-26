"""Clear answers for values PostgreSQL refuses that no earlier check caught. SQLite never raises these."""

import logging

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DataError, DBAPIError, IntegrityError

logger = logging.getLogger(__name__)

FOREIGN_KEY_VIOLATION = "23503"


def response_for(exc: DBAPIError) -> JSONResponse | None:
    sqlstate = getattr(exc.orig, "sqlstate", None)
    if isinstance(exc, DataError) and sqlstate:
        return JSONResponse({"detail": "A value is too long or not valid"}, status_code=422)
    if sqlstate == FOREIGN_KEY_VIOLATION:
        return JSONResponse(
            {"detail": "This refers to something that no longer exists, or is still in use"}, status_code=409
        )
    return None


async def _handle(_request: Request, exc: DBAPIError) -> JSONResponse:
    response = response_for(exc)
    if response is None:
        raise exc
    logger.warning("Database refused a value (%s)", exc.orig.sqlstate)
    return response


def install_database_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(DataError, _handle)
    app.add_exception_handler(IntegrityError, _handle)
