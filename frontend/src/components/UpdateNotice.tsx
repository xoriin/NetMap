import { useState } from "react";
import { CircleArrowUp } from "lucide-react";
import { api, type User, type VersionInfo } from "../api/client";
import { useToast } from "./Toast";

export function availableUpdate(versionInfo: VersionInfo | null, user: User): string | null {
  return user.role === "SuperAdmin" && versionInfo && !versionInfo.up_to_date ? versionInfo.latest : null;
}

export function UpdateSidebarLink({ version, url, collapsed }: { version: string; url: string; collapsed: boolean }) {
  const label = `v${version} available`;
  return (
    <a className="sidebar-docs-link sidebar-update-link" href={url} target="_blank" rel="noreferrer" aria-label={label} title={collapsed ? label : undefined}>
      <CircleArrowUp size={16} aria-hidden="true" />
      {!collapsed && label}
    </a>
  );
}

/** Shown where the sidebar link is only an icon, or on phones, which have no sidebar. */
export function UpdateBanner({ accessToken, version, versionInfo, onDismissed }: { accessToken: string; version: string; versionInfo: VersionInfo; onDismissed: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function dismiss() {
    setBusy(true);
    try {
      await api.dismissUpdate(accessToken, version);
      onDismissed();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to dismiss the update notice");
      setBusy(false);
    }
  }

  return (
    <div className="nm-alert nm-alert--info workspace-security-alert workspace-notice" role="status" aria-label="Update available">
      <CircleArrowUp size={17} aria-hidden="true" />
      <span>
        <strong>NetMap v{version} is available. </strong>
        You&apos;re on v{versionInfo.current}. <a href={versionInfo.release_url} target="_blank" rel="noreferrer">See what&apos;s new</a>
      </span>
      <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary workspace-notice-action" disabled={busy} onClick={() => void dismiss()}>Dismiss</button>
    </div>
  );
}
