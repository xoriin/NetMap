import { useState } from "react";
import { Download, HeartPulse } from "lucide-react";
import { api, type DownloadResult, type UptimeReportBy, type UptimeReportParams } from "../../api/client";
import { PanelSkeleton } from "../../components/Skeleton";
import { useApiQuery } from "../../hooks/useApiQuery";
import { ExportPanelHeader } from "./ExportPanelHeader";

const KEPT_DAYS = 30;
const LOW_UPTIME = 0.99;
const ENOUGH_CHECKS = 0.9;
const BY: Record<UptimeReportBy, { label: string; noun: string }> = {
  device: { label: "Device", noun: "device" },
  group: { label: "Group", noun: "group" },
  location: { label: "Location", noun: "location" },
  vlan: { label: "VLAN", noun: "VLAN" },
};
const count = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

function dateValue(daysAgo: number) {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayStart(value: string, addDays = 0) {
  const date = new Date(`${value}T00:00`);
  date.setDate(date.getDate() + addDays);
  return date.toISOString();
}

/** Rounded down, so only a device that was never down shows 100%. */
function uptimeText(uptime: number) {
  return uptime === 1 ? "100%" : `${(Math.floor(uptime * 10_000) / 100).toFixed(2)}%`;
}

function durationText(seconds: number) {
  if (seconds > 0 && seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

const shortDate = (time: number) => new Date(time).toLocaleDateString([], { day: "numeric", month: "short" });

export function UptimeReportPanel({ accessToken, busy, onDownload }: {
  accessToken: string;
  busy: boolean;
  onDownload: (download: () => Promise<DownloadResult>) => void;
}) {
  const [period, setPeriod] = useState("30");
  const [from, setFrom] = useState(() => dateValue(7));
  const [to, setTo] = useState(() => dateValue(0));
  const [by, setBy] = useState<UptimeReportBy>("device");
  const [include, setInclude] = useState("");

  const [kind, value] = [include.slice(0, include.indexOf(":")), include.slice(include.indexOf(":") + 1)];
  const params: UptimeReportParams = {
    by,
    ...(period === "dates" ? { start: from && dayStart(from), end: to && dayStart(to, 1) } : { days: Number(period) }),
    ...(kind ? { [kind]: value } : {}),
  };
  const datesReady = period !== "dates" || Boolean(from && to);
  const report = useApiQuery(
    datesReady ? async () => ({ by, ...await api.getUptimeReport(accessToken, params) }) : null,
    [accessToken, by, period, from, to, include],
  );
  const data = report.data;
  const shown = data && BY[data.by];

  return (
    <section className="exports-panel nm-app-panel uptime-report" aria-busy={report.isRefreshing}>
      <ExportPanelHeader icon={<HeartPulse size={18} />} title="Uptime Report" />
      <div className="exports-panel-body">
        <div className="uptime-fields">
          <label className="nm-field">Period
            <select className="nm-select" value={period} onChange={(event) => setPeriod(event.target.value)}>
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="dates">Choose dates…</option>
            </select>
          </label>
          <label className="nm-field">One row per
            <select className="nm-select" value={by} onChange={(event) => setBy(event.target.value as UptimeReportBy)}>
              {Object.entries(BY).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="nm-field">Include
            <select className="nm-select" value={include} onChange={(event) => setInclude(event.target.value)}>
              <option value="">All monitored devices</option>
              {data?.groups.map((name) => <option key={name} value={`group:${name}`}>Group: {name}</option>)}
              {data?.sites.map((site) => <option key={site.id} value={`site_id:${site.id}`}>Location: {site.name}</option>)}
              {data?.vlans.map((vlan) => <option key={vlan} value={`vlan:${vlan}`}>VLAN {vlan}</option>)}
            </select>
          </label>
          {period === "dates" && <>
            <label className="nm-field">From
              <input className="nm-input" type="date" min={dateValue(KEPT_DAYS)} max={dateValue(0)} value={from} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <label className="nm-field">To
              <input className="nm-input" type="date" min={dateValue(KEPT_DAYS)} max={dateValue(0)} value={to} onChange={(event) => setTo(event.target.value)} />
            </label>
          </>}
        </div>
        {report.error ? <div className="nm-alert nm-alert--error" role="alert">{report.error}</div>
          : !data || !shown ? <PanelSkeleton lines={4} />
          : data.rows.length === 0 ? <p className="exports-panel-copy">No monitored devices to report on.</p>
          : <div className="nm-table-wrap nm-phone-cards uptime-wrap">
            <table className="nm-table uptime-table">
              <thead><tr><th>{shown.label}</th><th>Uptime</th><th>Down for</th><th>Outages</th><th>Longest</th></tr></thead>
              <tbody>
                {data.rows.map((row, index) => {
                  const about = data.by === "device" ? row.group : count(row.devices, "device");
                  const checked = row.coverage < ENOUGH_CHECKS ? `checked ${Math.max(1, Math.floor(row.coverage * 100))}% of the time` : null;
                  const note = row.uptime === null ? "No checks in this period" : [about, checked].filter(Boolean).join(" · ");
                  return (
                    <tr key={`${row.name}-${index}`} className={row.uptime === null ? "uptime-none" : row.outages === 0 ? "uptime-clear" : undefined}>
                      <td><strong>{row.name}</strong>{note && <small>{note}</small>}</td>
                      <td>{row.uptime === null ? "—" : <span className={row.uptime < LOW_UPTIME ? "uptime-low" : "uptime-ok"}>{uptimeText(row.uptime)}</span>}</td>
                      <td>{row.uptime === null ? "—" : durationText(row.down_seconds)}</td>
                      <td data-unit={row.outages === 1 ? " outage" : " outages"}>{row.uptime === null ? "—" : row.outages.toLocaleString()}</td>
                      <td>{row.outages ? durationText(row.longest_seconds) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>}
        <div className="exports-panel-actions exports-panel-actions--split uptime-foot">
          <p className="nm-panel-meta">
            {data && shown && !report.error && `${data.total > data.rows.length ? `Lowest ${data.rows.length} of ` : ""}${count(data.total, shown.noun)} · ${shortDate(Date.parse(data.start))} to ${shortDate(Date.parse(data.end) - 1)}. `}
            Paused time and maintenance are not counted.
          </p>
          <button type="button" className="nm-btn nm-btn--primary" disabled={busy || !data?.total || report.error !== null || !datesReady} onClick={() => onDownload(() => api.downloadUptimeReport(accessToken, params))}>
            <Download size={15} />{busy ? "Preparing…" : "Download CSV"}
          </button>
        </div>
      </div>
    </section>
  );
}
