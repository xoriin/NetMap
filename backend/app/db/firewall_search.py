"""Search of raw syslog text: FTS5 on SQLite, a GIN-indexed tsvector on PostgreSQL.

Both split text on anything that is not a letter or digit and match every term by prefix.
"""

import re

from sqlalchemy import bindparam, func, select, text
from sqlalchemy.orm import aliased

TERM_RE = re.compile(r"[A-Za-z0-9_]+")
# PostgreSQL's own parser keeps IP addresses, URLs and signed numbers whole, so split them first.
TSVECTOR_SQL = "to_tsvector('simple'::regconfig, regexp_replace({column}, '[^[:alnum:]]+', ' ', 'g'))"


def fts_query(raw_query: str) -> str | None:
    terms = TERM_RE.findall(raw_query)
    return " AND ".join(f'"{term}"*' for term in terms) or None


def tsquery(raw_query: str) -> str | None:
    """``LAN_gu tcp`` becomes ``(LAN <-> gu:*) & (tcp:*)``: underscores join a phrase, as in FTS5."""
    terms = [term.strip("_").replace("__", "_") for term in TERM_RE.findall(raw_query)]
    phrases = [" <-> ".join(part for part in term.split("_") if part) for term in terms]
    return " & ".join(f"({phrase}:*)" for phrase in phrases if phrase) or None


def raw_log_matches(raw_query: str, dialect_name: str):
    """A condition on FirewallEvent, or None when the query has nothing searchable."""
    from app.models.firewall_event import FirewallEvent

    if dialect_name == "postgresql":
        query = tsquery(raw_query)
        if query is None:
            return None
        # A subquery, so the index is used even though the other conditions beside it cannot be.
        row = aliased(FirewallEvent)
        vector = func.to_tsvector(
            text("'simple'::regconfig"),
            func.regexp_replace(row.raw_log, text("'[^[:alnum:]]+'"), text("' '"), text("'g'")),
        )
        matches = vector.op("@@")(func.to_tsquery(text("'simple'::regconfig"), bindparam(None, query)))
        return FirewallEvent.id.in_(select(row.id).where(matches))

    query = fts_query(raw_query)
    if query is None:
        return None
    rows = select(text("rowid")).select_from(text("firewall_events_fts")).where(
        text("firewall_events_fts MATCH :fts_query")
    )
    return FirewallEvent.id.in_(rows.params(fts_query=query))
