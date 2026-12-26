import { useState, type FormEvent } from "react";
import { Network } from "lucide-react";
import { type SubnetPayload } from "../../api/client";
import { Modal, ModalFooterActions } from "../../components/Modal";

export function SubnetForm({
  initial, onSave, onCancel, busy, error,
}: {
  initial?: Partial<SubnetPayload>;
  onSave: (p: SubnetPayload, createVlanGroup: boolean) => void;
  onCancel: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [cidr, setCidr] = useState(initial?.cidr ?? "");
  const [gateway, setGateway] = useState(initial?.gateway ?? "");
  const [dhcpStart, setDhcpStart] = useState(initial?.dhcp_start ?? "");
  const [dhcpEnd, setDhcpEnd] = useState(initial?.dhcp_end ?? "");
  const [vlan, setVlan] = useState(initial?.vlan_id ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [createVlanGroup, setCreateVlanGroup] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave({
      name: name.trim(),
      cidr: cidr.trim(),
      gateway: gateway.trim() || null,
      dhcp_start: dhcpStart.trim() || null,
      dhcp_end: dhcpEnd.trim() || null,
      vlan_id: vlan.trim() || null,
      description: description.trim() || null,
    }, createVlanGroup);
  }

  return (
    <Modal
      title={initial ? "Edit subnet" : "Add subnet"}
      titleIcon={<Network size={18} />}
      onCancel={onCancel}
      footer={(
        <ModalFooterActions
          onCancel={onCancel}
          formId="subnet-form"
          primaryLabel={busy ? "Saving…" : initial ? "Save changes" : "Add subnet"}
          primaryDisabled={busy}
        />
      )}
    >
      <form id="subnet-form" className="modal-form" onSubmit={submit}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="modal-form-row">
          <label>Name *
            <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="e.g. Office LAN" />
          </label>
          <label>CIDR *
            <input className="nm-input nm-input--mono" value={cidr} onChange={(e) => setCidr(e.target.value)} required placeholder="e.g. 192.168.1.0/24" />
          </label>
        </div>
        <div className="modal-form-row">
          <label>Gateway
            <input className="nm-input nm-input--mono" value={gateway} onChange={(e) => setGateway(e.target.value)} placeholder="e.g. 192.168.1.1" />
          </label>
          <label>VLAN ID
            <input value={vlan} onChange={(e) => setVlan(e.target.value)} placeholder="e.g. 10" />
          </label>
        </div>
        <div className="modal-form-row">
          <label>DHCP start
            <input className="nm-input nm-input--mono" value={dhcpStart} onChange={(e) => setDhcpStart(e.target.value)} placeholder="e.g. 192.168.1.50" />
          </label>
          <label>DHCP end
            <input className="nm-input nm-input--mono" value={dhcpEnd} onChange={(e) => setDhcpEnd(e.target.value)} placeholder="e.g. 192.168.1.199" />
          </label>
        </div>
        <label>Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" />
        </label>
        {!initial && (
          <label className="checkbox-label">
            <input type="checkbox" checked={createVlanGroup} onChange={(e) => setCreateVlanGroup(e.target.checked)} />
            Also create a matching group in the VLANs tab
          </label>
        )}
      </form>
    </Modal>
  );
}
