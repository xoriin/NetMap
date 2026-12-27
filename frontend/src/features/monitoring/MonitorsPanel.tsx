import { matchesTags, MonitoringTags, TagFilter } from "./MonitoringTags";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Globe, Plus, Search, Star } from "lucide-react";
import { IconGauge, IconPlugConnected, IconWifi, IconWifiOff } from "@tabler/icons-react";
import { api, type AlertSnooze, type HttpMethod, type Monitor, type MonitorCheckHistoryPoint, type MonitorPayload } from "../../api/client";
import { DashStat } from "../../components/DashStat";
import { HeartbeatBar } from "../../components/HeartbeatBar";
import { Modal, ModalFooterActions } from "../../components/Modal";
import { useConfirm } from "../../components/ConfirmDialog";
import { SnoozeAlerts, SnoozeMark } from "../../components/SnoozeAlerts";
import { useToast } from "../../components/Toast";
import { TableSkeleton } from "../../components/Skeleton";
import { MonitorDetails } from "./MonitorDetails";
import { MonitorFormFields, type MonitorFormState } from "./MonitorFormFields";
import {
  MONITORS_PAGE_SIZE_KEY,
  PAGE_SIZE_OPTIONS,
  fmtMonitorRtt,
  fmtMonitorUptime,
  fmtMonitorWhen,
  loadPageSize,
} from "../../utils/monitoring";


function certExpiryDisplay(monitor: Monitor) {
  if (!monitor.last_cert_expires_at) {
    return { text: "—", tone: null as "offline" | "warning" | "online" | null, title: undefined as string | undefined };
  }
  const expires = new Date(monitor.last_cert_expires_at);
  const days = Math.round((expires.getTime() - Date.now()) / 86_400_000);
  const issuer = monitor.last_cert_issuer ? `Issued by ${monitor.last_cert_issuer}` : "Issuer unknown";
  const title = `${expires.toLocaleDateString()} · ${issuer}`;
  if (days < 0) return { text: "Expired", tone: "offline" as const, title };
  return {
    text: `${days} d`,
    tone: (days <= monitor.certificate_expiry_days ? "warning" : "online") as "warning" | "online",
    title,
  };
}

const HTTP_METHODS: HttpMethod[] = ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"];

const INTERVAL_OPTIONS = [
  { value: 20, label: "20 seconds" },
  { value: 30, label: "30 seconds" },
  { value: 60, label: "1 minute" },
  { value: 300, label: "5 minutes" },
  { value: 600, label: "10 minutes" },
  { value: 1800, label: "30 minutes" },
  { value: 3600, label: "1 hour" },
];

function emptyForm(): MonitorFormState {
  return {
    name: "",
    description: "",
    tags_text: "",
    url: "",
    http_method: "GET",
    expected_status_min: 200,
    expected_status_max: 399,
    timeout_seconds: 10,
    verify_tls: true,
    follow_redirects: true,
    max_redirects: 10,
    accepted_status_codes: "200-399",
    request_headers_text: "",
    request_body: "",
    body_encoding: "json",
    auth_type: "none",
    auth_username: "",
    auth_password: "",
    bearer_token: "",
    oauth_token_url: "",
    oauth_client_id: "",
    oauth_client_secret: "",
    oauth_scopes: "",
    oauth_audience: "",
    oauth_auth_method: "client_secret_basic",
    proxy_url: "",
    tls_ca: "",
    tls_cert: "",
    tls_key: "",
    keyword: "",
    keyword_inverted: false,
    json_path: "",
    json_operator: "equals",
    expected_value: "",
    cache_bust: false,
    upside_down: false,
    check_interval_seconds: 60,
    max_retries: 0,
    retry_interval_seconds: 20,
    certificate_expiry_alert: false,
    certificate_expiry_days: 14,
    enabled: true,
  };
}

export type MonitorStats = { total: number; online: number; offline: number; avgRtt: number | null; monitors: Monitor[] };

export function MonitorsPanel({
  accessToken,
  canWrite,
  embedded = false,
  onStatsChange,
  onFavouritesChange,
}: {
  accessToken: string;
  canWrite: boolean;
  /** Renders just the toolbar + table + drilldown, for embedding inside another panel's body. */
  embedded?: boolean;
  onStatsChange?: (stats: MonitorStats) => void;
  /** Fired after a star toggle so Overview's favourites panel can refetch. */
  onFavouritesChange?: () => void;
}) {
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<MonitorFormState>(emptyForm());
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [history, setHistory] = useState<MonitorCheckHistoryPoint[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => loadPageSize(MONITORS_PAGE_SIZE_KEY));
  const confirmAction = useConfirm();
  const toast = useToast();

  async function load() {
    try {
      setMonitors(await api.listMonitors(accessToken));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load endpoints");
    } finally {
      setLoading(false);
    }
  }

  async function toggleFavourite(monitor: Monitor) {
    // Optimistic: the star must feel instant, and the 15s poll reconciles.
    setMonitors((current) => current.map((row) =>
      row.id === monitor.id ? { ...row, is_favourite: !row.is_favourite } : row));
    try {
      const updated = await api.toggleMonitorFavourite(accessToken, monitor.id);
      setMonitors((current) => current.map((row) => (row.id === updated.id ? updated : row)));
      onFavouritesChange?.();
    } catch (err) {
      setMonitors((current) => current.map((row) =>
        row.id === monitor.id ? { ...row, is_favourite: monitor.is_favourite } : row));
      toast.error(err instanceof Error ? err.message : "Could not update favourite");
    }
  }

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  useEffect(() => {
    if (selectedId === null) { setHistory([]); return; }
    setHistory([]);
    setHistoryLoading(true);
    let cancelled = false;
    void api.getMonitorHistory(accessToken, selectedId, 24)
      .then((points) => { if (!cancelled) setHistory(points); })
      .catch(() => { if (!cancelled) setHistory([]); })
      .finally(() => { if (!cancelled) setHistoryLoading(false); });
    // Keep the open popup live: refresh its history silently with the list poll.
    const id = window.setInterval(() => {
      void api.getMonitorHistory(accessToken, selectedId, 24)
        .then((points) => { if (!cancelled) setHistory(points); })
        .catch(() => undefined);
    }, 15_000);
    return () => { cancelled = true; window.clearInterval(id); };
  }, [accessToken, selectedId]);

  const selectedMonitor = useMemo(() => monitors.find((m) => m.id === selectedId) ?? null, [monitors, selectedId]);

  const filteredMonitors = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return monitors.filter((monitor) => {
      const effectiveStatus = !monitor.enabled ? "paused" : monitor.last_status ?? "unknown";
      if (statusFilter !== "all" && effectiveStatus !== statusFilter) return false;
      if (!matchesTags(monitor, selectedTags)) return false;
      return !query || monitor.tags?.some(tag => tag.toLowerCase().includes(query)) || monitor.name.toLowerCase().includes(query) || monitor.url.toLowerCase().includes(query);
    });
  }, [monitors, searchQuery, statusFilter, selectedTags]);

  const paginatedMonitors = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredMonitors.slice(start, start + pageSize);
  }, [filteredMonitors, page, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [filteredMonitors.length, pageSize, searchQuery, statusFilter, selectedTags]);

  useEffect(() => {
    window.localStorage.setItem(MONITORS_PAGE_SIZE_KEY, String(pageSize));
  }, [pageSize]);

  const stats = useMemo(() => {
    const total = monitors.length;
    const online = monitors.filter((m) => m.last_status === "online").length;
    const offline = monitors.filter((m) => m.last_status === "offline").length;
    const withRtt = monitors.filter((m) => m.avg_response_time_24h !== null);
    const avgRtt = withRtt.length > 0
      ? withRtt.reduce((sum, m) => sum + (m.avg_response_time_24h ?? 0), 0) / withRtt.length
      : null;
    return { total, online, offline, avgRtt, monitors };
  }, [monitors]);

  useEffect(() => {
    onStatsChange?.(stats);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stats]);

  function openAddForm() {
    setEditingId(null);
    setForm(emptyForm());
    setFormError(null);
    setShowForm(true);
  }

  function openEditForm(monitor: Monitor) {
    setEditingId(monitor.id);
    setForm({
      name: monitor.name,
      description: monitor.description ?? "",
      tags_text: monitor.tags.join(", "),
      url: monitor.url,
      http_method: monitor.http_method,
      expected_status_min: monitor.expected_status_min,
      expected_status_max: monitor.expected_status_max,
      timeout_seconds: monitor.timeout_seconds,
      verify_tls: monitor.verify_tls,
      follow_redirects: monitor.follow_redirects,
      max_redirects: monitor.max_redirects,
      accepted_status_codes: monitor.accepted_status_codes,
      request_headers_text: "",
      request_body: "",
      body_encoding: monitor.body_encoding,
      auth_type: monitor.auth_type,
      auth_username: monitor.auth_username ?? "",
      auth_password: "",
      bearer_token: "",
      oauth_token_url: monitor.oauth_token_url ?? "",
      oauth_client_id: monitor.oauth_client_id ?? "",
      oauth_client_secret: "",
      oauth_scopes: monitor.oauth_scopes ?? "",
      oauth_audience: monitor.oauth_audience ?? "",
      oauth_auth_method: monitor.oauth_auth_method,
      proxy_url: "",
      tls_ca: "",
      tls_cert: "",
      tls_key: "",
      keyword: monitor.keyword ?? "",
      keyword_inverted: monitor.keyword_inverted,
      json_path: monitor.json_path ?? "",
      json_operator: monitor.json_operator,
      expected_value: monitor.expected_value ?? "",
      cache_bust: monitor.cache_bust,
      upside_down: monitor.upside_down,
      check_interval_seconds: monitor.check_interval_seconds,
      max_retries: monitor.max_retries,
      retry_interval_seconds: monitor.retry_interval_seconds,
      certificate_expiry_alert: monitor.certificate_expiry_alert,
      certificate_expiry_days: monitor.certificate_expiry_days,
      enabled: monitor.enabled,
    });
    setFormError(null);
    setShowForm(true);
  }

  async function saveMonitor(e: FormEvent) {
    e.preventDefault();
    if (!form.name.trim() || !form.url.trim()) { setFormError("Name and URL are required"); return; }
    let requestHeaders: Record<string, string> | undefined;
    if (form.request_headers_text.trim()) {
      try {
        const parsed: unknown = JSON.parse(form.request_headers_text);
        if (!parsed || Array.isArray(parsed) || typeof parsed !== "object" || Object.values(parsed).some((value) => typeof value !== "string")) {
          throw new Error("Headers must be a JSON object whose values are strings");
        }
        requestHeaders = parsed as Record<string, string>;
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Headers must be valid JSON");
        return;
      }
    }
    const payload: MonitorPayload = {
      ...form,
      description: form.description?.trim() || null,
      tags: form.tags_text.split(",").map((tag) => tag.trim()).filter(Boolean),
      keyword: form.keyword?.trim() || null,
      json_path: form.json_path?.trim() || null,
      expected_value: form.expected_value ?? null,
      oauth_token_url: form.oauth_token_url?.trim() || null,
      oauth_client_id: form.oauth_client_id?.trim() || null,
      oauth_scopes: form.oauth_scopes?.trim() || null,
      oauth_audience: form.oauth_audience?.trim() || null,
    };
    delete (payload as MonitorPayload & { tags_text?: string }).tags_text;
    delete (payload as MonitorPayload & { request_headers_text?: string }).request_headers_text;
    if (requestHeaders) payload.request_headers = requestHeaders;
    for (const key of ["request_body", "auth_password", "bearer_token", "oauth_client_secret", "proxy_url", "tls_ca", "tls_cert", "tls_key"] as const) {
      if (!payload[key]) delete payload[key];
    }
    setFormBusy(true);
    setFormError(null);
    try {
      if (editingId !== null) {
        await api.updateMonitor(accessToken, editingId, payload);
        toast.success(`Monitor "${form.name}" updated`);
      } else {
        await api.createMonitor(accessToken, payload);
        toast.success(`Monitor "${form.name}" created`);
      }
      setShowForm(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save endpoint");
    } finally {
      setFormBusy(false);
    }
  }

  async function deleteMonitor(monitor: Monitor) {
    const confirmed = await confirmAction({
      title: "Delete endpoint",
      message: `This permanently deletes "${monitor.name}" and its check history.`,
      confirmLabel: "Delete endpoint",
    });
    if (!confirmed) return;
    try {
      await api.deleteMonitor(accessToken, monitor.id);
      if (selectedId === monitor.id) setSelectedId(null);
      toast.success(`Endpoint "${monitor.name}" deleted`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete endpoint");
    }
  }

  async function changeSnooze(id: number, change: () => Promise<AlertSnooze | null>) {
    try {
      const snooze = await change();
      setMonitors((current) => current.map((row) => row.id === id ? { ...row, alert_snooze: snooze } : row));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the snooze");
    }
  }

  async function toggleEnabled(monitor: Monitor) {
    try {
      await api.updateMonitor(accessToken, monitor.id, { enabled: !monitor.enabled });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update endpoint");
    }
  }

  const body = (
    <div className={embedded ? "monitors-panel-content monitors-panel-content--embedded" : "monitors-panel-content"}>
      {error && <div className="form-error">{error}</div>}

      <div className="dash-panel-header nm-app-panel-header monitors-table-toolbar">
        <div className="monitors-table-toolbar-meta">
          <span className="nm-app-panel-icon" aria-hidden="true"><Globe size={18} /></span>
          <strong>HTTP/HTTPS Endpoints</strong>
          <span className="dash-panel-meta">
            {filteredMonitors.length === monitors.length
              ? `${monitors.length} endpoint${monitors.length === 1 ? "" : "s"}`
              : `${filteredMonitors.length} of ${monitors.length}`}
          </span>
        </div>
        <div className="mon-panel-controls">
          <select className="nm-select monitors-status-select" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter endpoints by status">
            <option value="all">All statuses</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="paused">Paused</option>
            <option value="unknown">Awaiting check</option>
          </select>
          <TagFilter rows={monitors} selected={selectedTags} onChange={setSelectedTags} />
          <div className="mon-search-wrap nm-search monitors-search-wrap">
            <Search size={14} className="nm-search-icon" aria-hidden="true" />
            <input
              className="nm-input"
              placeholder="Search name or URL…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          {canWrite && <button type="button" className="nm-btn nm-btn--primary" onClick={openAddForm}><Plus size={14} aria-hidden="true" />Add endpoint</button>}
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={8} columns={11} />
      ) : monitors.length === 0 ? (
        <p className="dash-empty">No HTTP/HTTPS endpoints yet. Add one to start tracking availability and response time.</p>
      ) : filteredMonitors.length === 0 ? (
        <p className="dash-empty">No endpoints match the current filters.</p>
      ) : (
        <div className="monitors-layout">
          <div className="nm-table-wrap mon-embedded-table monitors-table-wrap nm-phone-cards">
            <table className="nm-table monitors-table">
              <colgroup>
                <col className="monitors-col-fav" />
                <col className="monitors-col-status" />
                <col className="monitors-col-name" />
                <col className="monitors-col-heartbeat" />
                <col className="monitors-col-url" />
                <col className="monitors-col-uptime" />
                <col className="monitors-col-uptime" />
                <col className="monitors-col-rtt" />
                <col className="monitors-col-cert" />
                <col className="monitors-col-checked" />
                <col className="monitors-col-actions" />
              </colgroup>
              <thead>
                <tr>
                  <th></th>
                  <th></th>
                  <th>Name</th>
                  <th>Heartbeat</th>
                  <th>URL</th>
                  <th className="nm-table-num">Uptime 24h</th>
                  <th className="nm-table-num">Uptime 7d</th>
                  <th className="nm-table-num">Avg RTT</th>
                  <th className="nm-table-num">Certificate</th>
                  <th>Last checked</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {paginatedMonitors.map((monitor) => {
                  const cert = certExpiryDisplay(monitor);
                  return (
                  <tr
                    key={monitor.id}
                    className={selectedId === monitor.id ? "is-active" : ""}
                    onClick={() => setSelectedId(monitor.id)}
                    style={{ cursor: "pointer", opacity: monitor.enabled ? 1 : 0.55 }}
                  >
                    <td onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className={`fav-btn${monitor.is_favourite ? " fav-btn--active" : ""}`}
                        title={monitor.is_favourite ? "Remove from favourites" : "Add to favourites"}
                        aria-label={monitor.is_favourite ? "Remove from favourites" : "Add to favourites"}
                        aria-pressed={monitor.is_favourite}
                        onClick={() => void toggleFavourite(monitor)}
                      >
                        <Star size={13} fill={monitor.is_favourite ? "currentColor" : "none"} />
                      </button>
                    </td>
                    <td className="monitors-dot-cell"><span className={`mon-dot mon-dot-${monitor.last_status ?? "unknown"}`} /></td>
                    <td className="monitors-text-cell" title={monitor.name}>{monitor.name}<SnoozeMark snooze={monitor.alert_snooze} /><MonitoringTags tags={monitor.tags} /></td>
                    <td className="monitors-heartbeat-cell">
                      {monitor.heartbeat.length > 0 ? (
                        <HeartbeatBar beats={monitor.heartbeat} size="sm" />
                      ) : (
                        <span className="monitors-heartbeat-empty">Awaiting checks</span>
                      )}
                    </td>
                    <td className="nm-table-mono monitors-text-cell" title={monitor.url}>{monitor.url}</td>
                    <td className="nm-table-num">{fmtMonitorUptime(monitor.uptime_24h)}</td>
                    <td className="nm-table-num">{fmtMonitorUptime(monitor.uptime_7d)}</td>
                    <td className="nm-table-num">{fmtMonitorRtt(monitor.avg_response_time_24h)}</td>
                    <td className="nm-table-num monitors-cert-cell">
                      {cert.tone ? (
                        <span className={`nm-status nm-status--${cert.tone}`} title={cert.title}>{cert.text}</span>
                      ) : (
                        <span className="monitors-cert-empty" title="No TLS certificate seen yet">—</span>
                      )}
                    </td>
                    <td className="monitors-text-cell">{fmtMonitorWhen(monitor.last_checked_at)}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {canWrite && (
                        <div className="nm-table-actions">
                          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => toggleEnabled(monitor)}>
                            {monitor.enabled ? "Pause" : "Resume"}
                          </button>
                          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => openEditForm(monitor)}>Edit</button>
                          <button type="button" className="nm-btn nm-btn--sm nm-btn--danger" onClick={() => void deleteMonitor(monitor)}>Delete</button>
                        </div>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {selectedMonitor && createPortal(
            <div
              className="mon-hero-backdrop monitor-http-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label={`${selectedMonitor.name} monitor overview`}
              onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(null); }}
            >
              <MonitorDetails
                monitor={selectedMonitor}
                history={history}
                historyLoading={historyLoading}
                onClose={() => setSelectedId(null)}
                snoozeControl={canWrite && selectedMonitor.enabled && (
                  <SnoozeAlerts
                    snooze={selectedMonitor.alert_snooze}
                    down={selectedMonitor.last_status === "offline"}
                    onSnooze={(until) => changeSnooze(selectedMonitor.id, () => api.snoozeMonitor(accessToken, selectedMonitor.id, until))}
                    onEnd={() => changeSnooze(selectedMonitor.id, () => api.endMonitorSnooze(accessToken, selectedMonitor.id).then(() => null))}
                  />
                )}
              />
            </div>,
            document.body,
          )}
        </div>
      )}

      {filteredMonitors.length > 0 && (
        <div className="inv-pagination">
          <span className="inv-pagination-info">
              Showing {Math.min((page - 1) * pageSize + 1, filteredMonitors.length)}–{Math.min(page * pageSize, filteredMonitors.length)} of {filteredMonitors.length} endpoint{filteredMonitors.length !== 1 ? "s" : ""}
          </span>
          <div className="inv-pagination-controls">
            <span className="inv-pagination-label">Per page:</span>
            <select
              className="inv-pagination-select"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
            >
              {PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <button
              type="button"
              className="inv-pagination-btn"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              ‹ Prev
            </button>
            <span className="inv-pagination-page">
              {page} / {Math.max(1, Math.ceil(filteredMonitors.length / pageSize))}
            </span>
            <button
              type="button"
              className="inv-pagination-btn"
              disabled={page >= Math.ceil(filteredMonitors.length / pageSize)}
              onClick={() => setPage((p) => p + 1)}
            >
              Next ›
            </button>
          </div>
        </div>
      )}

      {showForm && (
        <Modal
          title={editingId !== null ? "Edit endpoint" : "Add endpoint"}
          size="lg"
          modalClassName="monitor-form-modal"
          onCancel={() => setShowForm(false)}
          titleIcon={<Globe size={18} />}
          footer={(
            <ModalFooterActions
              onCancel={() => setShowForm(false)}
              formId="monitor-form"
              primaryLabel={formBusy ? "Saving…" : editingId !== null ? "Save changes" : "Add endpoint"}
              primaryDisabled={formBusy}
            />
          )}
        >
          <form id="monitor-form" className="modal-form monitor-form" onSubmit={(e) => void saveMonitor(e)}>
            {formError && <div className="form-error">{formError}</div>}
            <MonitorFormFields
              form={form}
              setForm={setForm}
              editingMonitor={editingId === null ? null : selectedMonitor ?? monitors.find((monitor) => monitor.id === editingId) ?? null}
              httpMethods={HTTP_METHODS}
              intervalOptions={INTERVAL_OPTIONS}
            />
          </form>
        </Modal>
      )}
    </div>
  );

  if (embedded) return body;

  return (
    <div className="monitors-panel">
      <div className="dash-stats">
        <DashStat label="Endpoints" value={stats.total} icon={<IconPlugConnected size={20} />} accent="teal" />
        <DashStat label="Up" value={stats.online} icon={<IconWifi size={20} />} accent="green" />
        <DashStat label="Down" value={stats.offline} icon={<IconWifiOff size={20} />} accent={stats.offline > 0 ? "red" : "green"} />
        <DashStat label="Avg response" value={fmtMonitorRtt(stats.avgRtt)} icon={<IconGauge size={20} />} accent="indigo" />
      </div>
      {body}
    </div>
  );
}
