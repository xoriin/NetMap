import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { PanelSkeleton } from "../../components/Skeleton";
import { useTheme } from "../../providers/ThemeProvider";
import { StatusPageFrame } from "./StatusPageFrame";
import {
  type StatusFetchResult, type StatusPagePayload, fetchStatusPage, publicStatusUrl, signedInStatusUrl, statusPagePath,
} from "./statusPagesApi";
import "./statusPages.css";

const POLL_MS = 30_000;
const MIN_POLL_MS = 1_000;
const POLL_AFTER_EXPIRY_MS = 500;
const EXPIRY_GRACE_MS = 5_000;
const MAX_RETRY_AFTER_S = 10;
const RETRY_MS = 2_000;
const FAST_RETRIES = 5;

type Phase = "loading" | "ready" | "not-found";

export function StatusPageRoute({ slug }: { slug: string }) {
  const { theme, themeSource } = useTheme();
  const [phase, setPhase] = useState<Phase>("loading");
  const [payload, setPayload] = useState<StatusPagePayload | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | undefined;
    let expiryTimer: number | undefined;
    let etag: string | null = null;
    let signedIn = false;
    let refreshTried = false;
    let failures = 0;
    let heldValidUntil: number | null = null;
    let deadline: number | null = null;
    let expiresAt: number | null = null;

    const schedule = (ms: number) => {
      window.clearTimeout(pollTimer);
      pollTimer = window.setTimeout(() => void poll(), ms);
    };

    const fail = (retryMs: number, quiet = false) => {
      if (!quiet && (expiresAt === null || Date.now() >= expiresAt)) setUnavailable(true);
      failures += 1;
      schedule(failures <= FAST_RETRIES ? retryMs : POLL_MS);
    };

    const accept = (remainingMs: number) => {
      failures = 0;
      refreshTried = false;
      const now = Date.now();
      const expired = remainingMs <= 0;
      deadline = expired && deadline !== null ? Math.min(deadline, now + remainingMs) : now + remainingMs;
      const candidate = deadline + EXPIRY_GRACE_MS;
      expiresAt = expired && expiresAt !== null ? Math.min(expiresAt, candidate) : candidate;
      window.clearTimeout(expiryTimer);
      expiryTimer = window.setTimeout(() => setUnavailable(true), Math.max(0, expiresAt - now));
      if (!expired) setUnavailable(false);
      schedule(Math.max(MIN_POLL_MS, Math.min(POLL_MS, Math.max(0, remainingMs)) + POLL_AFTER_EXPIRY_MS));
    };

    async function poll() {
      let result: StatusFetchResult | null;
      try {
        result = await fetchStatusPage(signedIn ? signedInStatusUrl(slug) : publicStatusUrl(slug), etag, signedIn);
      } catch {
        result = null;
      }
      if (cancelled) return;
      if (!result) return fail(RETRY_MS);

      if (result.kind === "ok") {
        const validUntil = Date.parse(result.payload.valid_until);
        const serverNow = result.serverDate ?? Date.parse(result.payload.generated_at);
        etag = result.etag;
        heldValidUntil = Number.isFinite(validUntil) ? validUntil : null;
        setPayload(result.payload);
        setPhase("ready");
        return accept(heldValidUntil !== null && Number.isFinite(serverNow) ? heldValidUntil - serverNow : 0);
      }
      if (result.kind === "not-modified") {
        if (heldValidUntil !== null && result.serverDate !== null) return accept(heldValidUntil - result.serverDate);
        return accept(deadline !== null ? deadline - Date.now() : 0);
      }
      if (result.kind === "unavailable") {
        return fail(Math.min(result.retryAfterSeconds ?? MAX_RETRY_AFTER_S, MAX_RETRY_AFTER_S) * 1000, failures === 0);
      }
      if (result.status === 404 && !signedIn) {
        signedIn = true;
        etag = null;
        return void poll();
      }
      if (result.status === 401 && signedIn) {
        if (!refreshTried) {
          refreshTried = true;
          try {
            await api.refresh();
          } catch {
            // The retried /view answers 401 again and sends the visitor to sign-in.
          }
          if (!cancelled) void poll();
          return;
        }
        window.location.assign(`/?next=${encodeURIComponent(statusPagePath(slug))}`);
        return;
      }
      if (result.status === 404) {
        window.clearTimeout(expiryTimer);
        deadline = null;
        expiresAt = null;
        setPayload(null);
        setUnavailable(false);
        setPhase("not-found");
        return;
      }
      fail(POLL_MS);
    }

    const onVisible = () => {
      if (document.visibilityState !== "visible" || deadline === null) return;
      const now = Date.now();
      if (now > deadline + EXPIRY_GRACE_MS) setUnavailable(true);
      if (now > deadline) schedule(0);
    };

    document.addEventListener("visibilitychange", onVisible);
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(pollTimer);
      window.clearTimeout(expiryTimer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [slug]);

  useEffect(() => {
    document.title = payload?.title || "Status";
  }, [payload?.title]);

  const generatedAt = payload ? new Date(payload.generated_at) : null;
  const updatedAt = generatedAt && !Number.isNaN(generatedAt.getTime())
    ? generatedAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : null;

  return (
    <main className="status-route">
      {payload && (
        <StatusPageFrame
          payload={payload}
          css={payload.custom_css}
          title={payload.title || "Status page"}
          colorScheme={themeSource === "stored" ? theme : null}
          className={unavailable ? "status-page-frame--hidden" : undefined}
        />
      )}
      {phase === "loading" && !unavailable && (
        <div className="status-route-message">
          <div className="status-route-card"><PanelSkeleton lines={4} /></div>
        </div>
      )}
      {phase === "not-found" && (
        <div className="status-route-message">
          <div className="status-route-card">
            <div className="nm-alert nm-alert--info" role="note">
              <span className="status-route-copy">
                <strong>Status page not found</strong>
                <span>This status page does not exist, or you do not have access to it.</span>
              </span>
            </div>
          </div>
        </div>
      )}
      {unavailable && phase !== "not-found" && (
        <div className="status-route-message">
          <div className="status-route-card">
            <div className="nm-alert nm-alert--warning" role="alert">
              <span className="status-route-copy">
                <strong>Status is temporarily unavailable</strong>
                <span>{updatedAt ? `Last updated ${updatedAt}. Retrying automatically.` : "No status has been received yet. Retrying automatically."}</span>
              </span>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
