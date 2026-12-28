import type { ReactNode } from "react";
import type { MonitorState } from "../../utils/monitoring";
import { MonitoringTags } from "./MonitoringTags";

/** Cells shared by Monitoring's Devices and Endpoints tables. */
export function MonitorRowName({ name, state, tags, children }: { name: string; state: MonitorState; tags?: string[]; children?: ReactNode }) {
  return (
    <div className="mon-row-name">
      <span className={`status-dot status-dot--sm ${state.tone}`} title={state.label} />
      <span className="mon-row-name-text">
        <span className="mon-row-name-line">
          <span className="mon-row-title" title={name}>{name}</span>
          {children}
        </span>
        <MonitoringTags tags={tags} />
      </span>
    </div>
  );
}

export function MonitorStatePill({ state }: { state: MonitorState }) {
  return <span className={`status-pill ${state.tone}`} title={state.label}><span className="status-pill-text">{state.label}</span></span>;
}

export function MonitorPercent({ percent, digits = 0 }: { percent: number | null; digits?: number }) {
  if (percent === null) return <>—</>;
  const text = percent.toFixed(digits);
  return <span className={Number(text) < 99 ? "mon-percent mon-percent--low" : "mon-percent"}>{text}%</span>;
}
