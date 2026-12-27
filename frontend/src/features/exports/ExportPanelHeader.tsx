import type { ReactNode } from "react";

export function ExportPanelHeader({ icon, title }: { icon: ReactNode; title: string }) {
  return (
    <div className="exports-panel-header nm-app-panel-header">
      <span className="exports-panel-identity">
        <span className="exports-panel-icon">{icon}</span><h2>{title}</h2>
      </span>
    </div>
  );
}
