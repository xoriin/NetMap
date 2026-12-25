import { Fragment, useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { ChevronRight, CircleX, Clock3, OctagonAlert, Pause, Play, ScrollText, Search, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { TableSkeleton } from "../../../components/Skeleton";
import { IconArrowRight } from "@tabler/icons-react";
import { SpaLink } from "../../../components/SpaLink";
import { ToolbarPopover } from "../../../components/ToolbarMenu";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { ApiError, api, type AppLogEntry, type AppLogLevel, type AppLogPage, type AppLogQuery } from "../../../api/client";

const POLL_MS = 3000;
const DEFAULT_LEVELS: AppLogLevel[] = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"];

type Filters = {
  level: string;
  source: string;
  q: string;
  since: string;
  until: string;
};

const emptyFilters: Filters = { level: "", source: "", q: "", since: "", until: "" };

function localInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function formatLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

const LEVEL_PILLS: Record<string, { tone: string; Icon: typeof CircleX }> = {
  WARNING: { tone: "warning", Icon: TriangleAlert },
  ERROR: { tone: "offline", Icon: CircleX },
  CRITICAL: { tone: "offline", Icon: OctagonAlert },
};

function levelLabel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1).toLowerCase();
}

function LevelPill({ level }: { level: string }) {
  const pill = LEVEL_PILLS[level];
  return (
    <span className={`nm-pill nm-pill--${pill?.tone ?? "neutral"}`}>
      {pill && <pill.Icon size={12} aria-hidden="true" />}
      {levelLabel(level)}
    </span>
  );
}

function queryFromFilters(filters: Filters): AppLogQuery {
  return {
    level: filters.level || undefined,
    source: filters.source ? [filters.source] : undefined,
    q: filters.q.trim() || undefined,
    since: localInputToIso(filters.since),
    until: localInputToIso(filters.until),
  };
}

function mergeEntries(current: AppLogEntry[], incoming: AppLogEntry[]): AppLogEntry[] {
  const byId = new Map<number, AppLogEntry>();
  for (const entry of current) byId.set(entry.id, entry);
  for (const entry of incoming) byId.set(entry.id, entry);
  return [...byId.values()].sort((left, right) => right.id - left.id);
}

function formError(err: unknown): string {
  if (err instanceof ApiError && typeof err.detail === "string" && err.detail.trim()) return err.detail;
  if (err instanceof Error && err.message) return err.message;
  return "Unable to load logs.";
}

export function LogsTab({ accessToken, onOpenSecurity }: { accessToken: string; onOpenSecurity?: () => void }) {
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [entries, setEntries] = useState<AppLogEntry[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [levels, setLevels] = useState<AppLogLevel[]>(DEFAULT_LEVELS);
  const [live, setLive] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [gap, setGap] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [openIds, setOpenIds] = useState<ReadonlySet<number>>(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const isPhone = useMediaQuery("(max-width: 760px)");
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pageHidden, setPageHidden] = useState(() => typeof document !== "undefined" && document.hidden);

  const sinceIdRef = useRef<number | null>(null);
  const beforeIdRef = useRef<number | null>(null);
  const loadFailedRef = useRef(false);
  const liveRef = useRef(live);
  const filtersRef = useRef(filters);
  const generationRef = useRef(0);
  const [olderAvailable, setOlderAvailable] = useState(false);

  liveRef.current = live;
  filtersRef.current = filters;

  const applyMeta = useCallback((page: AppLogPage) => {
    if (page.sources.length) setSources((current) => [...new Set([...current, ...page.sources])].sort());
    if (page.levels.length) setLevels(page.levels);
    if (page.gap) setGap(true);
  }, []);

  const applyFirstPage = useCallback((page: AppLogPage) => {
    setEntries(page.entries);
    sinceIdRef.current = page.next_since_id;
    beforeIdRef.current = page.next_before_id;
    setOlderAvailable(page.next_before_id != null);
    applyMeta(page);
  }, [applyMeta]);

  const loadInitial = useCallback(async () => {
    const generation = ++generationRef.current;
    setLoading(true);
    setError(null);
    setRefreshError(null);
    setGap(false);
    setEntries([]);
    loadFailedRef.current = false;
    setOlderAvailable(false);
    sinceIdRef.current = null;
    beforeIdRef.current = null;
    try {
      const page = await api.listAppLogs(accessToken, queryFromFilters(filtersRef.current));
      if (generation !== generationRef.current) return;
      applyFirstPage(page);
    } catch (err) {
      if (generation !== generationRef.current) return;
      if (err instanceof ApiError && err.status === 403) {
        setForbidden(true);
        return;
      }
      loadFailedRef.current = true;
      setRefreshError(formError(err));
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, [accessToken, applyFirstPage]);

  const pollNewer = useCallback(async () => {
    if (!liveRef.current || document.hidden) return;
    const generation = generationRef.current;
    let sinceId = sinceIdRef.current;
    if (sinceId == null && !loadFailedRef.current) return;
    try {
      if (sinceId == null) {
        const page = await api.listAppLogs(accessToken, queryFromFilters(filtersRef.current));
        if (generation !== generationRef.current) return;
        loadFailedRef.current = false;
        applyFirstPage(page);
        setRefreshError(null);
        return;
      }
      let again = true;
      while (again) {
        if (generation !== generationRef.current || !liveRef.current || document.hidden) return;
        const page = await api.listAppLogs(accessToken, {
          ...queryFromFilters(filtersRef.current),
          since_id: sinceId,
        });
        if (generation !== generationRef.current) return;
        if (page.entries.length) setEntries((current) => mergeEntries(current, page.entries));
        sinceId = page.next_since_id;
        sinceIdRef.current = sinceId;
        applyMeta(page);
        again = page.has_more;
      }
      setRefreshError(null);
    } catch (err) {
      if (generation !== generationRef.current) return;
      if (err instanceof ApiError && err.status === 403) {
        setForbidden(true);
        return;
      }
      setRefreshError(formError(err));
    }
  }, [accessToken, applyFirstPage, applyMeta]);

  const loadOlder = useCallback(async () => {
    const beforeId = beforeIdRef.current;
    if (beforeId == null || loadingOlder) return;
    const generation = generationRef.current;
    setLoadingOlder(true);
    setError(null);
    try {
      const page = await api.listAppLogs(accessToken, {
        ...queryFromFilters(filtersRef.current),
        before_id: beforeId,
      });
      if (generation !== generationRef.current) return;
      if (page.entries.length) setEntries((current) => mergeEntries(current, page.entries));
      beforeIdRef.current = page.next_before_id;
      setOlderAvailable(page.next_before_id != null);
      applyMeta(page);
    } catch (err) {
      if (generation !== generationRef.current) return;
      if (err instanceof ApiError && err.status === 403) {
        setForbidden(true);
        return;
      }
      setError(formError(err));
    } finally {
      if (generation === generationRef.current) setLoadingOlder(false);
    }
  }, [accessToken, applyMeta, loadingOlder]);

  useEffect(() => {
    void loadInitial();
  }, [filters, loadInitial]);

  useEffect(() => {
    const onVisibility = () => setPageHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!live || pageHidden || forbidden) return;
    const timer = window.setInterval(() => { void pollNewer(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [live, pageHidden, forbidden, pollNewer, filters]);

  function updateFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function toggleEntry(event: MouseEvent, id: number) {
    const selectingText = !(event.target as Element).closest("button") && !window.getSelection()?.isCollapsed;
    if (selectingText) return;
    setOpenIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const timeSet = Boolean(filters.since || filters.until);
  const activeFilters = [filters.level, filters.source, filters.since, filters.until].filter(Boolean).length;
  const shownError = error ?? refreshError;
  const timeFields = (
    <div className="logs-time-fields">
      <label>
        Since
        <input className="nm-input" type="datetime-local" value={filters.since} onChange={(event) => updateFilter("since", event.target.value)} />
      </label>
      <label>
        Until
        <input className="nm-input" type="datetime-local" value={filters.until} onChange={(event) => updateFilter("until", event.target.value)} />
      </label>
    </div>
  );
  let lastDay = "";

  if (forbidden) {
    return (
      <div className="admin-tab-content">
        <div className="form-error" role="alert">You no longer have permission to view logs.</div>
      </div>
    );
  }

  return (
    <div className="admin-tab-content">
    <section className="panel admin-panel nm-app-panel admin-logs-panel nm-motion-item" aria-label="Logs">
      <div className="nm-app-panel-header">
        <h2 className="admin-section-title"><ScrollText size={16} />Logs</h2>
        <span className="logs-header-actions">
          {onOpenSecurity && (
            <SpaLink href="/security" className="nm-btn nm-btn--sm nm-btn--ghost logs-security-link" title="Events your firewall sends to NetMap are in Security" onNavigate={onOpenSecurity}>
              Firewall events <IconArrowRight size={12} />
            </SpaLink>
          )}
          <span className={`nm-pill nm-pill--${live ? "online" : "neutral"}`}>{live ? "Live" : "Paused"}</span>
          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => setLive((current) => !current)}>
            {live ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            {live ? "Pause" : "Resume"}
          </button>
        </span>
      </div>
      <div className="nm-toolbar logs-toolbar">
        <button
          type="button"
          className={`nm-btn nm-btn--secondary nm-phone-filters-btn${filtersOpen ? " nm-btn--active" : ""}`}
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          Filters
          {activeFilters > 0 && <span className="nm-phone-filters-count">{activeFilters}</span>}
        </button>
        <div className={`nm-phone-filter-group${filtersOpen ? " is-open" : ""}`}>
          <select className="nm-select" aria-label="Level" value={filters.level} onChange={(event) => updateFilter("level", event.target.value)}>
            <option value="">All levels</option>
            {levels.map((level) => (
              <option key={level} value={level}>{level === "CRITICAL" ? "Critical only" : `${levelLabel(level)} and above`}</option>
            ))}
          </select>
          <select className="nm-select" aria-label="Source" value={filters.source} onChange={(event) => updateFilter("source", event.target.value)}>
            <option value="">All sources</option>
            {sources.map((source) => <option key={source} value={source}>{source}</option>)}
          </select>
          {isPhone ? timeFields : (
            <ToolbarPopover
              buttonClassName={`nm-btn nm-btn--secondary${timeSet ? " nm-btn--active" : ""}`}
              label={<><Clock3 size={14} aria-hidden="true" />{timeSet ? "Time range set" : "Any time"}</>}
            >
              {timeFields}
            </ToolbarPopover>
          )}
          {(activeFilters > 0 || filters.q) && (
            <button type="button" className="nm-btn nm-btn--ghost" onClick={() => setFilters(emptyFilters)}>Clear filters</button>
          )}
        </div>
        <div className="nm-search nm-search--toolbar">
          <Search size={14} className="nm-search-icon" aria-hidden="true" />
          <input
            className="nm-input"
            type="search"
            aria-label="Text"
            placeholder="Message, logger or exception"
            value={filters.q}
            onChange={(event) => updateFilter("q", event.target.value)}
          />
        </div>
      </div>
      {shownError && <div className="form-error logs-notice" role="alert">{shownError}</div>}
      {gap && <div className="nm-alert nm-alert--warning logs-notice" role="status">Some entries were dropped</div>}
      {loading && entries.length === 0 && <TableSkeleton rows={6} columns={4} />}
      {!loading && entries.length === 0 && !shownError && <p className="logs-empty">No log entries match the current filters.</p>}
      {entries.length > 0 && (
        <>
          <div className="nm-table-wrap nm-phone-cards logs-table-wrap">
            <table className="nm-table logs-table" aria-label="Application logs">
              <thead>
                <tr>
                  <th className="log-time">Time</th>
                  <th className="log-level">Level</th>
                  <th className="log-source">Source</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const day = formatDay(entry.timestamp);
                  const newDay = day !== lastDay;
                  lastDay = day;
                  const open = openIds.has(entry.id);
                  const clock = formatClock(entry.timestamp);
                  const message = entry.message.trim() ? entry.message : null;
                  return (
                    <Fragment key={entry.id}>
                      {newDay && <tr className="log-day"><td colSpan={4}>{day}</td></tr>}
                      <tr className={`log-row${open ? " is-open" : ""}`} onClick={(event) => toggleEntry(event, entry.id)}>
                        <td className="log-time">
                          <button type="button" className="log-toggle" aria-expanded={open} aria-label={`Details for entry at ${clock}`}>
                            <ChevronRight size={14} aria-hidden="true" />
                            <time dateTime={entry.timestamp}>{clock}</time>
                          </button>
                        </td>
                        <td className="log-level"><LevelPill level={entry.level} /></td>
                        <td className="log-source" title={entry.source}>{entry.source}</td>
                        <td className="log-message">
                          <div>
                            <span className={`log-text${message ? "" : " is-missing"}`}>{message ?? "No message"}</span>
                            {entry.exception && <span className="log-tag">Traceback</span>}
                          </div>
                        </td>
                      </tr>
                      {open && (
                        <tr className="log-detail">
                          <td colSpan={4}>
                            <dl className="log-facts">
                              <dt>Time</dt><dd>{formatLocal(entry.timestamp)}</dd>
                              <dt>Logger</dt><dd className="nm-table-mono">{entry.logger}</dd>
                              <dt>Message</dt><dd>{message ?? "No message"}</dd>
                            </dl>
                            {entry.exception && <pre className="log-trace" tabIndex={0} aria-label="Traceback">{entry.exception}</pre>}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="logs-foot">
            <span>{entries.length.toLocaleString()} {entries.length === 1 ? "entry" : "entries"} shown</span>
            {olderAvailable && (
              <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" disabled={loadingOlder} onClick={() => void loadOlder()}>
                {loadingOlder ? "Loading…" : "Load older"}
              </button>
            )}
          </div>
        </>
      )}
    </section>
    </div>
  );
}
