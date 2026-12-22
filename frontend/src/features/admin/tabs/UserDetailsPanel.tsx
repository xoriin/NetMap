import { useState, type FormEvent, type ReactNode } from "react";
import { Camera, X } from "lucide-react";
import { IconUsers } from "@tabler/icons-react";
import type { User } from "../../../api/client";
import { userInitials } from "../../../utils/format";

export type UserPatch = { role?: string; is_active?: boolean; email?: string | null; avatar_data?: string | null };

export function UserAvatar({ user }: { user: User }) {
  return (
    <span className={`admin-user-avatar admin-user-avatar--${user.role.toLowerCase()}`} aria-hidden="true">
      {user.avatar_data ? <img src={user.avatar_data} alt="" className="admin-avatar-img" /> : userInitials(user.username)}
    </span>
  );
}

export function UserStatusPill({ user }: { user: User }) {
  return <span className={`nm-pill nm-pill--${user.is_active ? "online" : "neutral"}`}>{user.is_active ? "Active" : "Disabled"}</span>;
}

function signInNote(user: User) {
  if (user.auth_source !== "oidc") return "Signs in with a password";
  return user.has_local_password ? "Signs in with single sign-on or a password" : "Signs in with single sign-on";
}

function ActionRow({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div className="admin-user-action">
      <span><strong>{title}</strong><small>{detail}</small></span>
      {children}
    </div>
  );
}

export function UserDetailsPanel({
  user, roles, busy, readOnly, canResetTotp, canViewAudit,
  onSave, onPhoto, onResetPassword, onResetTotp, onUnlock, onSignOut, onAudit, onClose,
}: {
  user: User;
  roles: string[];
  busy: boolean;
  readOnly: boolean;
  canResetTotp: boolean;
  canViewAudit: boolean;
  onSave: (patch: UserPatch) => Promise<User | null>;
  onPhoto: (file: File) => void;
  onResetPassword: () => void;
  onResetTotp: () => void;
  onUnlock: () => void;
  onSignOut: () => void;
  onAudit: () => void;
  onClose: () => void;
}) {
  const [email, setEmail] = useState(user.email ?? "");
  const [role, setRole] = useState(user.role);
  const locked = busy || readOnly;
  const patch: UserPatch = {};
  if ((email.trim() || null) !== (user.email || null)) patch.email = email.trim() || null;
  if (role !== user.role) patch.role = role;
  const dirty = Object.keys(patch).length > 0;

  function revert(from: User) {
    setEmail(from.email ?? "");
    setRole(from.role);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!dirty) return;
    const updated = await onSave(patch);
    if (updated) revert(updated);
  }

  return (
    <section className="panel admin-panel nm-app-panel admin-user-details" aria-label="User details">
      <div className="admin-panel-header nm-app-panel-header">
        <h2 className="admin-section-title"><IconUsers size={16} />User Details</h2>
        <button type="button" className="nm-btn nm-btn--icon" aria-label="Close user details" onClick={onClose}><X size={16} /></button>
      </div>
      <div className="admin-user-summary">
        <UserAvatar user={user} />
        <span className="admin-user-info">
          <strong>{user.username}</strong>
          <small title={user.sso_last_login_at ? `Last single sign-on: ${new Date(user.sso_last_login_at).toLocaleString()}` : undefined}>{signInNote(user)}</small>
        </span>
        <UserStatusPill user={user} />
      </div>
      <form className="tool-form admin-user-form" onSubmit={(event) => void save(event)}>
        <label>Email
          <input type="email" maxLength={254} placeholder="Add an email address" disabled={locked} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>Role
          <select disabled={locked} value={role} onChange={(e) => setRole(e.target.value)}>
            {[...new Set([user.role, ...roles])].map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <div className="admin-user-form-actions">
          <button type="button" className="nm-btn" disabled={locked || !dirty} onClick={() => revert(user)}>Cancel</button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={locked || !dirty}>Save changes</button>
        </div>
      </form>
      <h3 className="admin-user-subheading">Sign-in and access</h3>
      <ActionRow title="Password" detail={user.has_local_password ? "Set a new password" : "None set. Works alongside single sign-on"}>
        <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" aria-label={user.has_local_password ? "Reset password" : "Set password"} disabled={locked} onClick={onResetPassword}>{user.has_local_password ? "Reset" : "Set"}</button>
      </ActionRow>
      {user.totp_enabled && canResetTotp && (
        <ActionRow title="Two-factor" detail="On. Resetting signs them out">
          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" aria-label="Reset 2FA" disabled={busy} onClick={onResetTotp}>Reset</button>
        </ActionRow>
      )}
      <ActionRow title="Sign-in lock" detail="Clear failed attempts">
        <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" aria-label="Unlock sign-in" disabled={locked} onClick={onUnlock}>Unlock</button>
      </ActionRow>
      <ActionRow title="Sessions" detail="Sign out on every device">
        <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" aria-label="Sign out everywhere" disabled={locked} onClick={onSignOut}>Sign out</button>
      </ActionRow>
      <ActionRow title="Photo" detail="PNG, JPEG or WebP, up to 2 MB">
        <span className="admin-user-photo">
          {user.avatar_data && <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" aria-label="Remove photo" disabled={locked} onClick={() => void onSave({ avatar_data: null })}>Remove</button>}
          <label className={`nm-btn nm-btn--sm nm-btn--secondary${locked ? " is-disabled" : ""}`}>
            <Camera size={14} aria-hidden="true" />{user.avatar_data ? "Change" : "Add"}
            <input type="file" className="admin-user-file" aria-label="Upload photo" accept="image/png,image/jpeg,image/webp" disabled={locked}
              onChange={(e) => { const file = e.target.files?.[0]; if (file) onPhoto(file); e.target.value = ""; }} />
          </label>
        </span>
      </ActionRow>
      {canViewAudit && (
        <ActionRow title="Audit history" detail="What this user has done">
          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" aria-label="View audit history" onClick={onAudit}>View</button>
        </ActionRow>
      )}
      <ActionRow title={user.is_active ? "Disable account" : "Enable account"} detail={user.is_active ? "Blocks sign-in, keeps their history" : "Lets them sign in again"}>
        <button type="button" className={`nm-btn nm-btn--sm ${user.is_active ? "nm-btn--danger" : "nm-btn--secondary"}`} aria-label={user.is_active ? "Disable account" : "Enable account"}
          disabled={locked} onClick={() => void onSave({ is_active: !user.is_active })}>{user.is_active ? "Disable" : "Enable"}</button>
      </ActionRow>
    </section>
  );
}
