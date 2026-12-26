import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Monitor, Plug, Settings2, ShieldCheck, Terminal } from "lucide-react";
import type { Device, RemoteAccess } from "../../api/client";
import { CopyButton } from "../../components/CopyButton";
import { Modal, ModalFooterActions } from "../../components/Modal";
import { downloadTextFile } from "../../utils/download";
import { deviceLabel } from "../../utils/format";
import {
  RDP_USERNAME_PATTERN, SSH_USERNAME_PATTERN, cleanRemoteAccess, connectHost, rdpFile, remoteAccessFor, sshCommand, sshLink,
} from "../../utils/remoteAccess";

/** The Connect row in device details. Both buttons open a client on the viewer's own computer. */
export function RemoteAccessRow({ device, canEdit, onEdit }: { device: Device; canEdit: boolean; onEdit: () => void }) {
  const access = remoteAccessFor(device);
  const enabled = access.ssh || access.rdp;
  if (!enabled && !canEdit) return null;
  const host = connectHost(device);

  function downloadRdp(address: string) {
    const name = deviceLabel(device).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "device";
    downloadTextFile(rdpFile(address, access), `${name}.rdp`, "application/x-rdp");
  }

  return (
    <>
      <dt><span className="details-field-icon"><Plug size={12} /></span>Connect</dt>
      <dd>
        {!enabled ? (
          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={onEdit}>Set up</button>
        ) : (
          <span className="details-copy-row details-connect">
            {!host && <span className="details-monitor-meta">Needs a valid address</span>}
            {host && access.ssh && (
              <>
                <a className="nm-btn nm-btn--sm nm-btn--secondary" href={sshLink(host, access)} title="Opens your SSH client">
                  <Terminal size={14} aria-hidden="true" />SSH
                </a>
                <CopyButton value={sshCommand(host, access)} label="SSH command" />
              </>
            )}
            {host && access.rdp && (
              <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" title="Downloads a file that opens Remote Desktop" onClick={() => downloadRdp(host)}>
                <Monitor size={14} aria-hidden="true" />RDP
              </button>
            )}
            {canEdit && (
              <button type="button" className="nm-btn nm-btn--icon nm-btn--icon-sm" aria-label="Remote access settings" title="Remote access settings" onClick={onEdit}>
                <Settings2 size={12} aria-hidden="true" />
              </button>
            )}
          </span>
        )}
      </dd>
    </>
  );
}

export function RemoteAccessModal({ device, onCancel, onSave }: { device: Device; onCancel: () => void; onSave: (value: RemoteAccess) => void }) {
  const [value, setValue] = useState(() => remoteAccessFor(device));
  const formId = "remote-access-form";
  const update = (changes: Partial<RemoteAccess>) => setValue((current) => ({ ...current, ...changes }));

  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(cleanRemoteAccess(value));
  }

  // The details panel sits in its own layer, below the page beside it.
  return createPortal(
    <Modal
      title="Remote access"
      titleIcon={<Plug size={18} />}
      onCancel={onCancel}
      footer={<ModalFooterActions onCancel={onCancel} formId={formId} primaryLabel="Save changes" />}
    >
      <form id={formId} className="modal-form" onSubmit={submit}>
        <label className="checkbox-label">
          <input type="checkbox" checked={value.ssh} onChange={(event) => update({ ssh: event.target.checked })} />SSH
        </label>
        {value.ssh && (
          <div className="modal-form-row">
            <label>
              SSH username (optional)
              <input
                autoComplete="off" maxLength={64} pattern={SSH_USERNAME_PATTERN} title="Use letters, numbers, dots, dashes and underscores"
                value={value.ssh_username ?? ""} onChange={(event) => update({ ssh_username: event.target.value })}
              />
            </label>
            <PortField label="SSH port" value={value.ssh_port} onChange={(ssh_port) => update({ ssh_port })} />
          </div>
        )}
        <label className="checkbox-label">
          <input type="checkbox" checked={value.rdp} onChange={(event) => update({ rdp: event.target.checked })} />RDP
        </label>
        {value.rdp && (
          <div className="modal-form-row">
            <label>
              RDP username (optional)
              <input
                autoComplete="off" maxLength={128} pattern={RDP_USERNAME_PATTERN} title="Use letters, numbers, dots, dashes, underscores, @ and \"
                value={value.rdp_username ?? ""} onChange={(event) => update({ rdp_username: event.target.value })}
              />
            </label>
            <PortField label="RDP port" value={value.rdp_port} onChange={(rdp_port) => update({ rdp_port })} />
          </div>
        )}
        <div className="nm-alert nm-alert--info" role="note">
          <ShieldCheck size={17} aria-hidden="true" />
          <span>These open the SSH or RDP client on your own computer. NetMap never asks for or stores the password.</span>
        </div>
      </form>
    </Modal>,
    document.body,
  );
}

function PortField({ label, value, onChange }: { label: string; value: number; onChange: (port: number) => void }) {
  const [text, setText] = useState(String(value));
  return (
    <label>
      {label}
      <input
        type="number" required min={1} max={65535} step={1} value={text}
        onChange={(event) => {
          setText(event.target.value);
          if (event.target.validity.valid) onChange(Number(event.target.value));
        }}
      />
    </label>
  );
}
