import { useContext, useLayoutEffect, useState } from "react";
import { Cable } from "lucide-react";
import type { TopologyGraph } from "../../api/client";
import { TopbarNoteCtx } from "../../context";
import { SpaLink } from "../../components/SpaLink";
import { deviceHealth } from "../../utils/deviceHealth";
import { deviceLabel, formatLinkSpeed } from "../../utils/format";
import { PhoneDeviceRow, PhoneRow } from "./PhoneRow";
import { comparePhoneDevices } from "./phoneDevices";
import { linksOut, phoneGroups } from "./phoneGroups";
import { openPhonePage, phoneGroupUrl } from "./phoneNavigation";
import { usePhoneFleet } from "./usePhoneFleet";
import "./phone.css";

const LINKS_SHOWN = 5;
const DEVICES_SHOWN = 50;

/** Groups as boxes: the one with links to the most other groups sits on top, joined to its neighbours. */
export function PhoneMap({ accessToken, graph }: { accessToken: string; graph: TopologyGraph }) {
  const { groups } = usePhoneFleet(accessToken);
  if (graph.devices.length === 0) return <div className="phone-page"><p className="phone-empty">No devices yet.</p></div>;

  const boxes = phoneGroups(graph.devices, groups).map((group) => {
    const links = linksOut(group.name, graph.devices, graph.relationships);
    return { ...group, links: links.length, neighbours: new Set(links.map((link) => link.to.topology_group)) };
  });
  const [hub] = boxes.filter((box) => box.links > 0).sort((a, b) => b.neighbours.size - a.neighbours.size || b.links - a.links);
  const joined = (box: (typeof boxes)[number]) => Boolean(hub?.neighbours.has(box.name));
  const rest = boxes.filter((box) => box !== hub).sort((a, b) => Number(joined(b)) - Number(joined(a)));

  const tile = (box: (typeof boxes)[number], kind = "") => (
    <SpaLink key={box.name} href={phoneGroupUrl(box.name)} className={`phone-tile${kind}${box.down ? " phone-tile--down" : ""}`} style={{ borderTopColor: box.color }} onNavigate={() => openPhonePage(phoneGroupUrl(box.name))}>
      <strong>{box.label}</strong>
      <span className={box.down ? "phone-row-value phone-row-value--down" : "phone-row-value"}>{box.value}</span>
      {box.links > 0 && <small>{box.links} link{box.links === 1 ? "" : "s"}</small>}
    </SpaLink>
  );
  return (
    <section className="phone-page phone-map" aria-label="Groups">
      {hub && tile(hub, " phone-tile--hub")}
      <div className="phone-tiles">{rest.map((box) => tile(box, joined(box) ? " phone-tile--joined" : ""))}</div>
    </section>
  );
}

export function PhoneGroupPage({ accessToken, graph, name }: { accessToken: string; graph: TopologyGraph; name: string }) {
  const { summaries, groups } = usePhoneFleet(accessToken);
  const [shown, setShown] = useState(DEVICES_SHOWN);
  const [allLinks, setAllLinks] = useState(false);
  const all = phoneGroups(graph.devices, groups);
  const group = all.find((item) => item.name === name);
  const setTopbarNote = useContext(TopbarNoteCtx);
  const label = group?.label ?? "";
  useLayoutEffect(() => {
    setTopbarNote(label);
    return () => setTopbarNote("");
  }, [label, setTopbarNote]);
  if (!group) return <div className="phone-page">{graph.devices.length > 0 && <p className="phone-empty">This group is no longer here.</p>}</div>;

  const members = [...group.devices].sort(comparePhoneDevices(deviceHealth));
  const links = linksOut(name, graph.devices, graph.relationships)
    .sort((a, b) => comparePhoneDevices(deviceHealth)(a.from, b.from) || deviceLabel(a.to).localeCompare(deviceLabel(b.to), undefined, { numeric: true, sensitivity: "base" }));
  const labels = new Map(all.map((item) => [item.name, item.label]));
  return (
    <div className="phone-page">
      <section className="phone-card" aria-label="Devices">
        <h2>Devices</h2>
        {members.slice(0, shown).map((device) => (
          <PhoneDeviceRow key={device.id} device={device} group={null} health={deviceHealth(device)} summary={summaries.get(device.id)} />
        ))}
      </section>
      {members.length > shown && <button type="button" className="nm-btn nm-btn--secondary phone-more" onClick={() => setShown((current) => current + DEVICES_SHOWN)}>Show more</button>}
      {links.length > 0 && (
        <section className="phone-card" aria-label="Links to other groups">
          <h2>Links to other groups</h2>
          {links.slice(0, allLinks ? links.length : LINKS_SHOWN).map((link) => (
            <PhoneRow key={link.id} href={phoneGroupUrl(link.to.topology_group)} title={deviceLabel(link.from)} detail={`to ${deviceLabel(link.to)} · ${labels.get(link.to.topology_group)}`}
              value={formatLinkSpeed(link.speed)} lead={<Cable className="phone-row-icon" size={18} aria-hidden="true" />} />
          ))}
          {!allLinks && links.length > LINKS_SHOWN && (
            <button type="button" className="phone-row phone-row--short" onClick={() => setAllLinks(true)}><span className="phone-row-text"><strong>Show all {links.length}</strong></span></button>
          )}
        </section>
      )}
    </div>
  );
}
