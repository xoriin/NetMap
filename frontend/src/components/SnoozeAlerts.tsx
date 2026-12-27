import { useState } from "react";
import { Bell, BellOff, Check, ChevronDown, CircleCheck, Clock, Sunrise } from "lucide-react";
import type { AlertSnooze } from "../api/client";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { clockTime, currentSnooze, snoozeEnd, tomorrowMorning } from "../utils/alertSnooze";
import { ToolbarMenuItem, ToolbarPopover } from "./ToolbarMenu";

export function SnoozeMark({ snooze }: { snooze: AlertSnooze | null | undefined }) {
  const active = currentSnooze(snooze);
  if (!active) return null;
  const label = `Alerts snoozed ${snoozeEnd(active)} by ${active.by}`;
  return <span className="nm-snooze-mark" role="img" aria-label={label} title={label}><BellOff size={13} aria-hidden="true" /></span>;
}

/** Mutes alerts for one device or endpoint. `down` offers "Until it recovers". */
export function SnoozeAlerts({ snooze, down, iconOnly = false, onSnooze, onEnd }: {
  snooze: AlertSnooze | null | undefined;
  down: boolean;
  iconOnly?: boolean;
  onSnooze: (until: string | null) => Promise<void>;
  onEnd: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const phoneLayout = useMediaQuery("(max-width: 760px)");
  const active = currentSnooze(snooze);
  const Icon = active ? BellOff : Bell;
  const text = !active ? "Snooze alerts" : phoneLayout ? "Snoozed" : `Snoozed ${snoozeEnd(active)}`;
  const run = async (change: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await change(); } finally { setBusy(false); }
  };

  return (
    <ToolbarPopover
      menu
      floating
      className="nm-snooze"
      ariaLabel={iconOnly ? "Snooze alerts" : active ? `Snoozed ${snoozeEnd(active)}` : undefined}
      title={active ? `Alerts snoozed ${snoozeEnd(active)} by ${active.by}` : "Mute alerts for a while"}
      buttonClassName={iconOnly ? "nm-btn nm-btn--icon nm-btn--icon-sm" : "nm-btn nm-btn--sm nm-btn--secondary"}
      panelClassName="nm-menu-panel nm-snooze-menu"
      label={iconOnly ? <Icon size={13} aria-hidden="true" /> : <><Icon size={14} aria-hidden="true" />{text}<ChevronDown size={12} aria-hidden="true" /></>}
    >
      {() => {
        const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);
        const morning = tomorrowMorning();
        const choices = [
          { name: "1 hour", icon: <Clock size={15} aria-hidden="true" />, end: inHours(1) },
          { name: "4 hours", icon: <Clock size={15} aria-hidden="true" />, end: inHours(4) },
          { name: "Until tomorrow", icon: <Sunrise size={15} aria-hidden="true" />, end: morning },
          ...(down || active?.until === null ? [{ name: "Until it recovers", icon: <CircleCheck size={15} aria-hidden="true" />, end: null }] : []),
        ];
        return (
          <>
            {active && (
              <ToolbarMenuItem icon={<Bell size={15} aria-hidden="true" />} onClick={() => void run(onEnd)}>End snooze now</ToolbarMenuItem>
            )}
            {choices.map(({ name, icon, end }) => {
              const checked = active !== null && (end === null ? active.until === null : active.until !== null && Date.parse(active.until) === end.getTime());
              return (
                <ToolbarMenuItem key={name} icon={icon} checked={checked} onClick={() => void run(() => onSnooze(end ? end.toISOString() : null))}>
                  <span className="nm-snooze-name">{name}</span>
                  {end && <small>{clockTime(end)}</small>}
                  <span className="nm-snooze-check">{checked && <Check size={15} aria-hidden="true" />}</span>
                </ToolbarMenuItem>
              );
            })}
            <p>Checks keep running. If it's still down when the snooze ends, you get an alert.</p>
          </>
        );
      }}
    </ToolbarPopover>
  );
}
