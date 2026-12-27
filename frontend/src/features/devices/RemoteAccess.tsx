import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Monitor, Plug, Settings2, ShieldCheck, Terminal } from "lucide-react";
import { api, type Device, type RemoteAccess, type RemotePorts } from "../../api/client";
import { CopyButton } from "../../components/CopyButton";
import { Modal, ModalFooterActions } from "../../components/Modal";
import { downloadTextFile } from "../../utils/download";
import { deviceLabel } from "../../utils/format";
import {
  RDP_USERNAME_PATTERN, SSH_USERNAME_PATTERN, cleanRemoteAccess, connectHost, rdpFile, remoteAccessFor, sshCommand, sshLink, visibleRemoteAccess,
} from "../../utils/remoteAccess";

/** Which of the device's SSH and RDP ports answer. Null while checking. */
export function useRemotePorts(accessToken: string, device: Device): RemotePorts | null {
  const host = connectHost(device);
  const key = host ? JSON.stringify([device.id, host, device.remote_access ?? null]) : null;
  const [found, setFound] = useState<{ key: string; ports: RemotePorts } | null>(null);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const finish = (ports: RemotePorts) => { if (!controller.signal.aborted) setFound({ key, ports }); };
    api.deviceRemotePorts(accessToken, device.id, controller.signal).then(finish, () => finish({ ssh: false, rdp: false }));
    return () => controller.abort();
  }, [accessToken, device.id, key]);
  if (!key) return { ssh: false, rdp: false };
  return found?.key === key ? found.ports : null;
}

export function downloadRdp(device: Device, address: string, access: RemoteAccess) {
  const name = deviceLabel(device).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "device";
  downloadTextFile(rdpFile(address, access), `${name}.rdp`, "application/x-rdp");
}

/** The Connect row in device details, shown only for open ports. The buttons open a client on the viewer's own computer. */
export function RemoteAccessRow({ device, ports, canEdit, onEdit }: { device: Device; ports: RemotePorts | null; canEdit: boolean; onEdit: () => void }) {
  const access = remoteAccessFor(device, ports);
  const visible = visibleRemoteAccess(device, ports);
  const host = connectHost(device);
  if (!host || (!visible.ssh && !visible.rdp)) return null;

  return (
    <>
      <dt><span className="details-field-icon"><Plug size={12} /></span>Connect</dt>
      <dd>
        <span className="details-copy-row details-connect">
          {visible.ssh && (
            <>
              <a className="nm-btn nm-btn--sm nm-btn--secondary" href={sshLink(host, access)} title="Opens your SSH client">
                <Terminal size={14} aria-hidden="true" />SSH
              </a>
              <CopyButton value={sshCommand(host, access)} label="SSH command" />
            </>
          )}
          {visible.rdp && (
            <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" title="Downloads a file that opens Remote Desktop" onClick={() => downloadRdp(device, host, access)}>
              <Monitor size={14} aria-hidden="true" />RDP
            </button>
          )}
          {canEdit && (
            <button type="button" className="nm-btn nm-btn--icon nm-btn--icon-sm" aria-label="Remote access settings" title="Remote access settings" onClick={onEdit}>
              <Settings2 size={12} aria-hidden="true" />
            </button>
          )}
        </span>
      </dd>
    </>
  );
}

export function RemoteAccessModal({ device, ports, onCancel, onSave }: { device: Device; ports: RemotePorts | null; onCancel: () => void; onSave: (value: RemoteAccess) => void }) {
  const [value, setValue] = useState(() => remoteAccessFor(device, ports));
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
