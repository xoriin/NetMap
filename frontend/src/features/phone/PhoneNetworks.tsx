import { useContext, useLayoutEffect, useState } from "react";
import { Binary, ChevronRight, Globe2, Network, Pencil, Plus, Split } from "lucide-react";
import { api, type Device, type SubnetPayload } from "../../api/client";
import { CopyButton } from "../../components/CopyButton";
import { TableSkeleton } from "../../components/Skeleton";
import { SpaLink } from "../../components/SpaLink";
import { UtilizationBar } from "../../components/UtilizationBar";
import { TopbarNoteCtx, TopbarTitleCtx } from "../../context";
import { useApiQuery } from "../../hooks/useApiQuery";
import { SubnetForm } from "../ipam/SubnetForm";
import { saveSubnet } from "../ipam/saveSubnet";
import { PhoneDeviceList } from "./PhoneDeviceList";
import { PhoneRow } from "./PhoneRow";
import { openPhonePage } from "./phoneNavigation";
import { networkDevices, phoneNetworks, type PhoneNetwork } from "./phoneNetworks";
import { usePhoneFleet } from "./usePhoneFleet";
import "./phone.css";

/** The list of networks, or one network when `networkKey` is set. */
export function PhoneNetworks({ accessToken, canWrite, devices, networkKey }: { accessToken: string; canWrite: boolean; devices: Device[]; networkKey: string | null }) {
  const { summaries, groups, groupsLoading, reloadGroups } = usePhoneFleet(accessToken);
  const query = useApiQuery(() => api.listSubnets(accessToken), [accessToken], { rememberAs: "phone.subnets" });
  const [form, setForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setNote = useContext(TopbarNoteCtx);
  const setTitle = useContext(TopbarTitleCtx);

  const networks = phoneNetworks(query.data ?? [], groups);
  const network = networkKey ? networks.find((item) => item.key === networkKey) ?? null : null;
  const name = network?.name ?? "";
  const canEdit = canWrite && (!networkKey || Boolean(network?.subnet));

  useLayoutEffect(() => {
    setTitle(name);
    return () => setTitle("");
  }, [name, setTitle]);
  useLayoutEffect(() => {
    if (!canEdit) return;
    setNote(
      <button type="button" className="nm-btn nm-btn--icon" aria-label={networkKey ? "Edit network" : "Add network"} onClick={() => { setError(null); setForm(true); }}>
        {networkKey ? <Pencil size={18} aria-hidden="true" /> : <Plus size={20} aria-hidden="true" />}
      </button>,
    );
    return () => setNote("");
  }, [canEdit, networkKey, setNote]);

  async function save(payload: SubnetPayload, createVlanGroup: boolean) {
    setBusy(true);
    setError(null);
    try {
      await saveSubnet(accessToken, network?.subnet?.id ?? null, payload, createVlanGroup);
      await Promise.all([query.reload({ silent: true }), reloadGroups({ silent: true })]);
      setForm(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Failed to save subnet");
    } finally { setBusy(false); }
  }

  const loading = (query.isLoading && !query.data) || groupsLoading;
  return (
    <div className="phone-page">
      {query.error && !query.data && (
        <div className="phone-card phone-failed">
          <p>Address ranges could not be loaded.</p>
          <button type="button" className="nm-btn nm-btn--secondary" onClick={() => void query.reload()}>Try again</button>
        </div>
      )}
      {loading ? <TableSkeleton rows={6} columns={2} />
        : !networkKey ? <NetworkList networks={networks} devices={devices} failed={Boolean(query.error)} />
        : network ? <NetworkPage network={network} members={networkDevices(network, devices)} summaries={summaries} canWrite={canWrite} />
        : !query.error && <p className="phone-empty">This network is no longer here.</p>}
      {form && (
        <SubnetForm initial={network?.subnet ?? undefined} busy={busy} error={error} onCancel={() => setForm(false)} onSave={(payload, createVlanGroup) => void save(payload, createVlanGroup)} />
      )}
    </div>
  );
}

function NetworkList({ networks, devices, failed }: { networks: PhoneNetwork[]; devices: Device[]; failed: boolean }) {
  return (
    <>
      {networks.length > 0 ? (
        <section className="phone-card" aria-label="Networks">
          {networks.map((network) => {
            const { key, name, color, vlan, range, subnet, group } = network;
            const count = subnet ? 0 : networkDevices(network, devices).length;
            return (
              <SpaLink key={key} href={`/ipam#network-${key}`} className="phone-row" onNavigate={() => openPhonePage(`/ipam#network-${key}`)}>
                <span className="phone-swatch" style={{ background: color }} aria-hidden="true" />
                <span className="phone-row-text">
                  <strong>{name}</strong>
                  <small>{[vlan && `VLAN ${vlan}`, range, group?.kind === "cloud" && (group.provider || "Cloud")].filter(Boolean).join(" · ")}</small>
                  {subnet && <UtilizationBar value={subnet.utilization} />}
                </span>
                <span className="phone-row-value">{subnet ? <>{subnet.used} of {subnet.total_hosts} <span>used</span></> : `${count} device${count === 1 ? "" : "s"}`}</span>
                <ChevronRight className="phone-row-open" size={18} aria-hidden="true" />
              </SpaLink>
            );
          })}
        </section>
      ) : !failed && <p className="phone-empty">No networks yet.</p>}
      <section className="phone-card" aria-label="More about networks">
        <PhoneRow className="phone-row--short" href="/ipam#internal" title="Addresses and reservations" lead={<Binary className="phone-row-icon" size={18} aria-hidden="true" />} />
        <PhoneRow className="phone-row--short" href="/ipam#external" title="External IPs" lead={<Globe2 className="phone-row-icon" size={18} aria-hidden="true" />} />
        <PhoneRow className="phone-row--short" href="/vlans" title="Groups & VLANs" lead={<Split className="phone-row-icon" size={18} aria-hidden="true" />} />
      </section>
    </>
  );
}

function NetworkPage({ network, members, summaries, canWrite }: {
  network: PhoneNetwork;
  members: Device[];
  summaries: Parameters<typeof PhoneDeviceList>[0]["summaries"];
  canWrite: boolean;
}) {
  const { subnet, group, vlan, range } = network;
  const dhcp = subnet?.dhcp_start && subnet.dhcp_end ? subnet : group;
  const facts = ([
    ["VLAN", vlan],
    ["Range", range, true],
    ["Gateway", subnet?.gateway ?? group?.gateway, true],
    ["DNS", subnet?.dns_servers ?? group?.dns_servers, true],
    ["DHCP", dhcp?.dhcp_start && dhcp.dhcp_end && `${dhcp.dhcp_start} to ${dhcp.dhcp_end}`],
    ["In use", subnet && `${subnet.used} of ${subnet.total_hosts}`],
    ["Provider", group?.provider],
    ["Notes", subnet?.description ?? group?.description],
  ] as [string, string | null | undefined, boolean?][]).filter(([, value]) => value);
  return (
    <>
      {facts.length > 0 && (
        <section className="phone-card" aria-label="Details">
          <h2>Details</h2>
          <dl className="phone-facts">
            {facts.map(([label, value, copy]) => (
              <div key={label}><dt>{label}</dt><dd>{value}</dd>{copy && value && <CopyButton value={value} label={label} />}</div>
            ))}
          </dl>
        </section>
      )}
      {(subnet || canWrite) && (
        <div className="phone-card">
          {subnet
            ? <PhoneRow className="phone-row--short" href={`/ipam?subnet=${encodeURIComponent(subnet.cidr)}#internal`} title="Show every address" lead={<Network className="phone-row-icon" size={18} aria-hidden="true" />} />
            : <PhoneRow className="phone-row--short" href="/vlans" title="Edit in Groups & VLANs" lead={<Split className="phone-row-icon" size={18} aria-hidden="true" />} />}
        </div>
      )}
      {members.length > 0 ? <PhoneDeviceList devices={members} summaries={summaries} /> : <p className="phone-empty">No devices here.</p>}
    </>
  );
}
