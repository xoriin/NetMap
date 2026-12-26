import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Activity } from "lucide-react";
import { api, type HostnameLookup, type MonitorTarget } from "../../api/client";
import { Modal, ModalFooterActions } from "../../components/Modal";
import { blankToNull } from "../../utils/format";

export type MonitorTargetValue = { target: MonitorTarget; hostname: string };

/** "Monitor by" and, for a hostname, the name to check with a Test lookup button. */
export function MonitorTargetFields({ accessToken, value, inventoryHostname, savedIp, onChange }: {
  accessToken: string;
  value: MonitorTargetValue;
  /** Suggested the first time someone switches to Hostname. */
  inventoryHostname: string;
  savedIp: string;
  onChange: (value: MonitorTargetValue) => void;
}) {
  const [lookup, setLookup] = useState<HostnameLookup | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const hostname = value.hostname.trim();
  const ip = savedIp.trim();

  async function testLookup() {
    setLookingUp(true);
    setLookup(null);
    try {
      setLookup(await api.resolveHostname(accessToken, hostname));
    } catch (err) {
      setLookup({ hostname, addresses: [], error: err instanceof Error ? err.message : "Lookup failed" });
    } finally {
      setLookingUp(false);
    }
  }

  return (
    <>
      <label>
        Monitor by
        <select
          value={value.target}
          onChange={(event) => {
            const target = event.target.value as MonitorTarget;
            onChange({ target, hostname: target === "hostname" ? value.hostname || inventoryHostname.trim() : value.hostname });
          }}
        >
          <option value="ip">IP address</option>
          <option value="hostname">Hostname</option>
        </select>
      </label>
      {value.target === "hostname" && (
        <>
          <label>
            Hostname to monitor
            <span className="device-form-lookup">
              <input
                required
                maxLength={253}
                placeholder="nas.home.lan"
                value={value.hostname}
                disabled={lookingUp}
                onChange={(event) => { onChange({ ...value, hostname: event.target.value }); setLookup(null); }}
              />
              <button type="button" className="nm-btn" disabled={lookingUp || !hostname} onClick={() => void testLookup()}>
                {lookingUp ? "Looking up…" : "Test lookup"}
              </button>
            </span>
          </label>
          {lookup && (lookup.error ? (
            <div className="nm-alert nm-alert--error" role="alert">
              {lookup.error} for {lookup.hostname}. Check the name, or try the full name.
            </div>
          ) : (
            <div className="nm-alert nm-alert--info" role="status">
              Found {lookup.addresses.join(", ")}.{ip && !lookup.addresses.includes(ip) ? ` The saved IP address stays ${ip}.` : ""}
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function MonitorTargetModal({ accessToken, initial, inventoryHostname, savedIp, onCancel, onSave }: {
  accessToken: string;
  initial: MonitorTargetValue;
  inventoryHostname: string;
  savedIp: string;
  onCancel: () => void;
  onSave: (payload: { monitor_target: MonitorTarget; monitor_hostname: string | null }) => void;
}) {
  const [value, setValue] = useState(initial);
  const formId = "monitor-target-form";

  function submit(event: FormEvent) {
    event.preventDefault();
    onSave({ monitor_target: value.target, monitor_hostname: blankToNull(value.hostname) });
  }

  // The details panel sits in its own layer, below the page beside it.
  return createPortal(
    <Modal
      title="Edit monitoring"
      titleIcon={<Activity size={18} />}
      onCancel={onCancel}
      footer={<ModalFooterActions onCancel={onCancel} formId={formId} primaryLabel="Save changes" />}
    >
      <form id={formId} className="modal-form" onSubmit={submit}>
        <MonitorTargetFields
          accessToken={accessToken}
          value={value}
          inventoryHostname={inventoryHostname}
          savedIp={savedIp}
          onChange={setValue}
        />
      </form>
    </Modal>,
    document.body,
  );
}
