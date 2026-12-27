import { useEffect, useState } from "react";
import { Network } from "lucide-react";
import { ApiError, api, type SignInNotice } from "../../api/client";

const inUtc = (value: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(value));

function describe({ device, place, signed_in_at }: SignInNotice) {
  const day = inUtc(signed_in_at, { day: "numeric", month: "short", year: "numeric" });
  const time = inUtc(signed_in_at, { hour: "2-digit", minute: "2-digit" });
  return `${device}, signed in${place ? ` from ${place}` : ""} on ${day} at ${time} UTC.`;
}

export function SignOutDeviceView({ token, onClose }: { token: string; onClose: () => void }) {
  const [notice, setNotice] = useState<SignInNotice | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  function fail(err: unknown) {
    if (err instanceof ApiError && err.status === 400) setInvalid(true);
    else setError(err instanceof Error ? err.message : "Unable to reach NetMap");
  }

  useEffect(() => {
    let current = true;
    window.history.replaceState(null, "", "/");
    setError(null);
    api.signInNotice(token).then((found) => { if (current) setNotice(found); }).catch((err) => { if (current) fail(err); });
    return () => { current = false; };
  }, [token, attempt]);

  async function signOut() {
    setBusy(true);
    setError(null);
    try {
      await api.signOutNoticedDevice(token);
      setDone(true);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  const secure = notice?.has_password === false
    ? "secure your account with your single sign-on provider now."
    : "sign in and change your password now, because whoever used it may know it.";
  let heading = "Sign Out This Device?";
  let message = notice ? `${describe(notice)} Your other devices stay signed in.` : error ? "" : "Checking the link…";
  if (invalid) {
    heading = "Link Not Valid";
    message = "This link has expired or is not valid. If you didn't recognise the sign-in, change your password, which signs out every device, or ask your administrator to sign you out.";
  } else if (notice && done) {
    heading = "Device Signed Out";
    message = `${notice.device} can no longer use your account. If you didn't recognise it, ${secure}`;
  } else if (notice && !notice.active) {
    heading = "Already Signed Out";
    message = `${describe(notice)} It is no longer signed in. If you didn't recognise it, ${secure}`;
  }
  const canSignOut = notice?.active && !done && !invalid;

  return (
    <section className="auth-surface">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-brand-row">
            <div className="auth-brand-icon"><Network size={20} /></div>
            <span className="auth-brand-name">NetMap</span>
          </div>
        </div>
        <h2 className="auth-form-heading">{heading}</h2>
        {message && <p className="auth-reset-info" role="status">{message}</p>}
        {error && <div className="form-error">{error}</div>}
        {canSignOut && <button type="button" disabled={busy} onClick={() => void signOut()}>{busy ? "Signing out…" : "Sign out this device"}</button>}
        {!canSignOut && (notice || invalid) && <button type="button" onClick={onClose}>Go to sign in</button>}
        {!notice && error && <button type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>}
      </div>
    </section>
  );
}
