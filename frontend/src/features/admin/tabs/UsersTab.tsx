import { useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { ChevronRight, KeyRound, Lock, Plus, RefreshCw, Search, ShieldCheck, Users as UsersIcon } from "lucide-react";
import { IconUsers } from "@tabler/icons-react";
import { api, type User } from "../../../api/client";
import { useApiQuery } from "../../../hooks/useApiQuery";
import { TableSkeleton } from "../../../components/Skeleton";
import { useConfirm } from "../../../components/ConfirmDialog";
import { useToast } from "../../../components/Toast";
import { DashStat } from "../../../components/DashStat";
import { BarList, CountUp, DonutChart } from "../../../components/Charts";
import { Modal, ModalFooterActions } from "../../../components/Modal";
import { AdminCard } from "../AdminCard";
import { UserAvatar, UserDetailsPanel, UserStatusPill, type UserPatch } from "./UserDetailsPanel";

const BUILT_IN_ROLES = ["SuperAdmin", "NetworkAdmin", "SecurityAnalyst", "Viewer"];
const EMPTY_USER = { username: "", password: "", email: "", role: "Viewer", is_active: true };

export function UsersTab({
  accessToken,
  users,
  usersLoading,
  setUsers,
  onReloadUsers,
  onShowUserAudit,
  onError,
  onSuccess,
  canManageSuperAdmins = true,
  canViewAudit = true,
}: {
  accessToken: string;
  users: User[];
  usersLoading: boolean;
  setUsers: Dispatch<SetStateAction<User[] | null>>;
  onReloadUsers: () => void;
  onShowUserAudit: (userId: number) => void;
  onError: (message: string | null) => void;
  onSuccess: (message: string | null) => void;
  canManageSuperAdmins?: boolean;
  canViewAudit?: boolean;
}) {
  const [userSearch, setUserSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [resetPasswordForm, setResetPasswordForm] = useState<{ userId: number | null; password: string }>({ userId: null, password: "" });
  const [createForm, setCreateForm] = useState(EMPTY_USER);
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const sideRef = useRef<HTMLElement>(null);

  const confirmAction = useConfirm();
  const toast = useToast();
  const rolesQuery = useApiQuery(() => api.getRolePermissions(accessToken), [accessToken]);
  const customRoles = Object.keys(rolesQuery.data?.roles ?? {}).filter((r) => !BUILT_IN_ROLES.includes(r)).sort();

  const assignableRoles = [...(canManageSuperAdmins ? BUILT_IN_ROLES : BUILT_IN_ROLES.filter((r) => r !== "SuperAdmin")), ...customRoles];
  const selected = users.find((u) => u.id === selectedId) ?? null;

  useEffect(() => {
    if (selectedId !== null && window.matchMedia("(max-width: 1199px)").matches) sideRef.current?.scrollIntoView({ block: "start" });
  }, [selectedId]);

  function closeDetails() {
    tableRef.current?.querySelector<HTMLElement>(`[data-user-id="${selectedId}"]`)?.focus();
    setSelectedId(null);
  }

  async function updateUser(userId: number, payload: UserPatch) {
    setBusyUserId(userId);
    onError(null); onSuccess(null);
    try {
      const updated = await api.updateUser(accessToken, userId, payload);
      setUsers((current) => (current ?? []).map((u) => (u.id === updated.id ? updated : u)));
      onSuccess(`Updated ${updated.username}`);
      return updated;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Unable to update user");
      return null;
    } finally { setBusyUserId(null); }
  }

  async function saveUser(user: User, patch: UserPatch) {
    if (patch.is_active === false) {
      const confirmed = await confirmAction({
        title: "Disable account",
        message: `Disable ${user.username}? They will not be able to sign in until you enable the account again.`,
        confirmLabel: "Disable account",
      });
      if (!confirmed) return null;
    }
    return updateUser(user.id, patch);
  }

  function handleAdminAvatarUpload(userId: number, file: File) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) { onError("Please select a PNG, JPEG, or WebP image."); return; }
    if (file.size > 2 * 1024 * 1024) { onError("Image must be under 2 MB."); return; }
    const reader = new FileReader();
    reader.onload = (e) => { void updateUser(userId, { avatar_data: e.target?.result as string }); };
    reader.readAsDataURL(file);
  }

  async function resetPassword(event: FormEvent) {
    event.preventDefault();
    const { userId, password } = resetPasswordForm;
    if (userId === null || !password) return;
    const username = users.find((u) => u.id === userId)?.username ?? "user";
    setResetPasswordForm({ userId: null, password: "" });
    setBusyUserId(userId);
    onError(null); onSuccess(null);
    toast.info(`Resetting password for ${username}…`);
    try {
      const { email_status } = await api.resetUserPassword(accessToken, userId, password);
      if (email_status === "sent") {
        toast.success(`Password reset for ${username}`, { detail: "A reset email is on its way to them." });
      } else if (email_status === "failed") {
        toast.error(`Password reset for ${username}, but the email failed`, { detail: "Check the email notification profile, or share the new password another way." });
      } else {
        toast.success(`Password reset for ${username}`, {
          detail: email_status === "no_email" ? "They have no email address, so no email was sent." : "No email was sent. Reset emails need APP_URL and an enabled email notification profile.",
        });
      }
    } catch (err) {
      toast.error(`Could not reset the password for ${username}`, { detail: err instanceof Error ? err.message : undefined });
    } finally { setBusyUserId(null); }
  }

  async function forceLogout(userId: number) {
    setBusyUserId(userId);
    onError(null); onSuccess(null);
    try {
      await api.forceLogoutUser(accessToken, userId);
      const user = users.find((u) => u.id === userId);
      onSuccess(`Logged out all sessions for ${user?.username ?? "user"}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Unable to force logout");
    } finally { setBusyUserId(null); }
  }

  async function unlockLogin(userId: number) {
    setBusyUserId(userId);
    onError(null); onSuccess(null);
    try {
      await api.unlockUserLogin(accessToken, userId);
      const user = users.find((u) => u.id === userId);
      onSuccess(`Login lockout cleared for ${user?.username ?? "user"}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Unable to unlock login");
    } finally { setBusyUserId(null); }
  }

  async function resetTotp(userId: number) {
    const user = users.find((u) => u.id === userId);
    const confirmed = await confirmAction({
      title: "Reset 2FA",
      message: `Turn off two-factor authentication for ${user?.username ?? "this user"}? They will be signed out everywhere and can set it up again at their next sign-in.`,
      confirmLabel: "Reset 2FA",
      danger: true,
    });
    if (!confirmed) return;
    setBusyUserId(userId);
    onError(null); onSuccess(null);
    try {
      await api.resetUserTotp(accessToken, userId);
      setUsers((current) => (current ?? []).map((u) => (u.id === userId ? { ...u, totp_enabled: false } : u)));
      onSuccess(`Two-factor authentication reset for ${user?.username ?? "user"}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Unable to reset two-factor authentication");
    } finally { setBusyUserId(null); }
  }

  function closeCreate() {
    setCreateOpen(false);
    setCreateForm(EMPTY_USER);
    setCreateError(null);
  }

  async function createUser(event: FormEvent) {
    event.preventDefault();
    if (createBusy) return;
    onError(null); onSuccess(null);
    setCreateError(null);
    setCreateBusy(true);
    try {
      const created = await api.createUser(accessToken, createForm);
      setUsers((current) => [...(current ?? []), created].sort((a, b) => a.username.localeCompare(b.username)));
      closeCreate();
      onSuccess(`Created ${created.username}`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Unable to create user");
    } finally { setCreateBusy(false); }
  }

  const filteredUsers = useMemo(() => {
    const term = userSearch.trim().toLowerCase();
    return users.filter((u) =>
      (!term || u.username.toLowerCase().includes(term) || (u.email ?? "").toLowerCase().includes(term))
      && (!roleFilter || u.role === roleFilter)
      && (!statusFilter || (statusFilter === "active") === u.is_active));
  }, [users, userSearch, roleFilter, statusFilter]);

  const twoFactor = users.filter((u) => u.totp_enabled).length;
  const ssoOnly = users.filter((u) => !u.totp_enabled && u.auth_source === "oidc").length;
  const passwordOnly = users.length - twoFactor - ssoOnly;
  const activeCount = users.filter((u) => u.is_active).length;
  const roleCounts = new Map<string, number>();
  for (const u of users) roleCounts.set(u.role, (roleCounts.get(u.role) ?? 0) + 1);
  const roleOrder = [...BUILT_IN_ROLES, ...[...roleCounts.keys()].filter((r) => !BUILT_IN_ROLES.includes(r)).sort()];
  const roleItems = roleOrder.filter((r) => roleCounts.has(r)).map((r) => ({ label: r, value: roleCounts.get(r) ?? 0 }));

  return (
    <div className="admin-tab-content nm-motion">
      <div className="nm-bento nm-bento--four">
        <AdminCard hero title="Sign-In Security" icon={<ShieldCheck size={16} />}>
          {users.length > 0
            ? <DonutChart viewId="admin.users.security" viewNoun="users" label="Sign-In Security" centre={<CountUp value={Math.round((twoFactor / users.length) * 100)} suffix="%" />} sub="2FA" items={[
                { label: "Two-factor", value: twoFactor, color: "--dash-green" },
                { label: "SSO only", value: ssoOnly, color: "--dash-blue" },
                { label: "Password only", value: passwordOnly, color: "--dash-amber" },
              ]} />
            : <p className="tool-note nm-chart-empty">No users yet.</p>}
        </AdminCard>
        <div className="dash-stats nm-bento-stats nm-summary-band">
          <DashStat accent="teal" className="nm-motion-item" icon={<UsersIcon size={20} />} label="Users" value={<CountUp value={users.length} />} sub={`${activeCount} active · ${users.length - activeCount} disabled`} />
          <DashStat accent="green" className="nm-motion-item" icon={<ShieldCheck size={20} />} label="Two-factor" value={<CountUp value={twoFactor} />} sub={users.length ? `${Math.round((twoFactor / users.length) * 100)}% of users` : "No users"} />
          <DashStat accent="blue" className="nm-motion-item" icon={<KeyRound size={20} />} label="SSO accounts" value={<CountUp value={users.filter((u) => u.auth_source === "oidc").length} />} sub="Signed in via OIDC" />
          <DashStat accent="amber" className="nm-motion-item" icon={<Lock size={20} />} label="Password only" value={<CountUp value={passwordOnly} />} sub="No 2FA or SSO" />
        </div>
      </div>
      <div className="nm-console admin-users-console">
        <div className="nm-console-main">
          <section className="panel admin-panel nm-app-panel nm-motion-item" aria-label="Users">
            <div className="admin-panel-header nm-app-panel-header admin-toolbar-header">
              <h2 className="admin-section-title"><IconUsers size={16} />Users
                <span className="admin-task-count">{filteredUsers.length === users.length ? users.length : `${filteredUsers.length} of ${users.length}`}</span>
              </h2>
              <div className="admin-toolbar">
                <div className="nm-search nm-search--toolbar">
                  <Search size={14} className="nm-search-icon" aria-hidden="true" />
                  <input className="nm-input" type="search" aria-label="Search users" placeholder="Search users…" value={userSearch} onChange={(e) => setUserSearch(e.target.value)} />
                </div>
                <select className="nm-select" aria-label="Role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
                  <option value="">All roles</option>
                  {[...new Set([...BUILT_IN_ROLES, ...customRoles, ...roleCounts.keys()])].map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <select className="nm-select" aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="">All statuses</option>
                  <option value="active">Active</option>
                  <option value="disabled">Disabled</option>
                </select>
                <button type="button" className="nm-btn nm-btn--icon" aria-label="Refresh users" title="Refresh" onClick={onReloadUsers}><RefreshCw size={14} /></button>
                <button type="button" className="nm-btn nm-btn--sm nm-btn--primary" onClick={() => setCreateOpen(true)}><Plus size={14} aria-hidden="true" />Add user</button>
              </div>
            </div>
            {usersLoading ? <TableSkeleton rows={7} columns={4} /> : (
              <div className="nm-table-wrap">
                <table className="nm-table nm-table--selectable admin-accounts-table" ref={tableRef}>
                  <thead><tr><th>User</th><th>Role</th><th className="admin-accounts-signin">Sign-in</th><th>Status</th><th className="admin-accounts-open" aria-hidden="true" /></tr></thead>
                  <tbody>
                    {filteredUsers.map((row) => (
                      <tr key={row.id} className={row.id === selectedId ? "is-selected" : undefined} onClick={() => setSelectedId(row.id)}>
                        <td>
                          <button type="button" className="admin-user-open" data-user-id={row.id} aria-pressed={row.id === selectedId}>
                            <UserAvatar user={row} />
                            <span className="admin-user-info"><strong>{row.username}</strong><small>{row.email || "No email"}</small></span>
                          </button>
                        </td>
                        <td>{row.role}</td>
                        <td className="admin-accounts-signin">
                          <span className="admin-user-signin">
                            {row.auth_source === "oidc" ? <span title={row.sso_issuer ?? undefined}>SSO</span> : "Password"}
                            {row.totp_enabled && <span className="nm-pill nm-pill--online" title="Two-factor authentication is on">2FA</span>}
                          </span>
                        </td>
                        <td><UserStatusPill user={row} /></td>
                        <td className="admin-accounts-open"><ChevronRight size={16} aria-hidden="true" /></td>
                      </tr>
                    ))}
                    {filteredUsers.length === 0 && <tr className="admin-table-empty"><td colSpan={5}>{users.length ? "No users match these filters." : "No users yet."}</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
        <aside className="nm-console-side" ref={sideRef}>
          {selected ? (
            <UserDetailsPanel
              key={selected.id}
              user={selected}
              roles={assignableRoles}
              busy={busyUserId === selected.id}
              readOnly={!canManageSuperAdmins && selected.role === "SuperAdmin"}
              canResetTotp={canManageSuperAdmins}
              canViewAudit={canViewAudit}
              onSave={(patch) => saveUser(selected, patch)}
              onPhoto={(file) => handleAdminAvatarUpload(selected.id, file)}
              onResetPassword={() => setResetPasswordForm({ userId: selected.id, password: "" })}
              onResetTotp={() => void resetTotp(selected.id)}
              onUnlock={() => void unlockLogin(selected.id)}
              onSignOut={() => void forceLogout(selected.id)}
              onAudit={() => onShowUserAudit(selected.id)}
              onClose={closeDetails}
            />
          ) : (
            <AdminCard title="Users by Role" icon={<UsersIcon size={16} />}>
              <BarList viewId="admin.users.roles" label="Users per role" items={roleItems} empty="No users yet." />
            </AdminCard>
          )}
        </aside>
      </div>
      {createOpen && (
        <Modal title="Add user" titleIcon={<IconUsers size={18} />} onCancel={closeCreate}
          footer={<ModalFooterActions onCancel={closeCreate} formId="add-user-form" primaryLabel="Add user" primaryDisabled={createBusy} />}>
          <form id="add-user-form" className="modal-form" onSubmit={(event) => void createUser(event)}>
            {createError && <div className="form-error" role="alert">{createError}</div>}
            <div className="modal-form-row">
              <label>Username<input required minLength={3} maxLength={80} autoComplete="off" value={createForm.username} onChange={(e) => setCreateForm((c) => ({ ...c, username: e.target.value }))} /></label>
              <label>Password<input required minLength={12} type="password" autoComplete="new-password" placeholder="At least 12 characters" value={createForm.password} onChange={(e) => setCreateForm((c) => ({ ...c, password: e.target.value }))} /></label>
            </div>
            <div className="modal-form-row">
              <label>Email<input type="email" maxLength={254} placeholder="Optional, for password resets" value={createForm.email} onChange={(e) => setCreateForm((c) => ({ ...c, email: e.target.value }))} /></label>
              <label>Role
                <select value={createForm.role} onChange={(e) => setCreateForm((c) => ({ ...c, role: e.target.value }))}>
                  {assignableRoles.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
            </div>
            <label className="checkbox-label"><input checked={createForm.is_active} type="checkbox" onChange={(e) => setCreateForm((c) => ({ ...c, is_active: e.target.checked }))} />Active straight away</label>
          </form>
        </Modal>
      )}
      {resetPasswordForm.userId !== null && (
        <Modal size="sm" title={`Reset password for ${users.find((u) => u.id === resetPasswordForm.userId)?.username ?? "user"}`} titleIcon={<KeyRound size={18} />}
          onCancel={() => setResetPasswordForm({ userId: null, password: "" })}
          footer={<ModalFooterActions onCancel={() => setResetPasswordForm({ userId: null, password: "" })} formId="reset-password-form" primaryLabel="Reset password" />}>
          <form id="reset-password-form" className="modal-form" onSubmit={(event) => void resetPassword(event)}>
            <label>New password<input required minLength={12} type="password" autoComplete="new-password" placeholder="At least 12 characters" value={resetPasswordForm.password} onChange={(e) => setResetPasswordForm((c) => ({ ...c, password: e.target.value }))} /></label>
          </form>
        </Modal>
      )}
    </div>
  );
}
