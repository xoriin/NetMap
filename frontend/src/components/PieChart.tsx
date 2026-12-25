import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChartLegend, ChartTooltip, useHostWidth, useTip, type LegendShow } from "./ChartPrimitives";
import { useChartPairPlacement } from "./MovableChartPair";
import { PIE_RADIUS, PIE_SIZE, pieSlices, placeCallouts, pointAt, shareText, slicePath, sliceTarget, type PieItem } from "../utils/pieGeometry";
import { textWidth } from "../utils/textWidth";

const MAX_CALLOUTS = 6, MIN_SIDE = 84, MAX_SIDE = 190, KEY_BESIDE = 360;
const fmt = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** True when dark text reads better than white on a resolved CSS colour. */
function takesDarkText(color: string) {
  const srgb = color.startsWith("color(srgb"), parts = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const [r, g, b] = parts.map(part => srgb ? part : part / 255).map(part => part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4);
  const light = .2126 * r + .7152 * g + .0722 * b;
  return (light + .05) ** 2 > 1.05 * .0525;
}

export function PieChart({ items, label, noun, unit = "", values = "value", showValues = true, listed = false, onActive, onSelect }: {
  items: PieItem[];
  label: string;
  noun?: string;
  unit?: string;
  values?: LegendShow;
  showValues?: boolean;
  /** Bars or a legend beside the pie already name the slices. */
  listed?: boolean;
  onActive?: (label: string | null) => void;
  onSelect?: (label: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const marks = useRef<(SVGPathElement | null)[]>([]);
  const width = useHostWidth(host);
  const paired = useChartPairPlacement() !== null;
  const { tip, show, hide } = useTip();
  const [active, setActive] = useState<{ index: number; focused: boolean } | null>(null);
  const [stop, setStop] = useState(0);
  const [dark, setDark] = useState<boolean[]>([]);

  const slices = pieSlices(items);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const colours = slices.map(slice => slice.color).join("|");
  useLayoutEffect(() => {
    const read = () => setDark(marks.current.slice(0, slices.length).map(mark => !!mark && takesDarkText(getComputedStyle(mark).fill)));
    read();
    const theme = new MutationObserver(read);
    theme.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => theme.disconnect();
  }, [colours]);

  const singular = noun && /^[A-Z][a-z]+$/.test(noun) ? noun.toLowerCase() : noun;
  const amount = `${fmt(total)}${unit}`;
  const whole = singular && singular.toLowerCase() !== unit.trim().toLowerCase() ? `${amount} ${singular}` : amount;
  if (!slices.length) return <div ref={host} className="nm-pie">
    <svg width={PIE_SIZE} height={PIE_SIZE} role="img" aria-label={`${label}: no data`}>
      <circle className="nm-pie-empty" cx={PIE_SIZE / 2} cy={PIE_SIZE / 2} r={PIE_SIZE / 2 - 6} />
      <text className="nm-pie-name" x={PIE_SIZE / 2} y={PIE_SIZE / 2 + 4} textAnchor="middle">No data</text>
    </svg>
  </div>;

  const side = Math.min(MAX_SIDE, Math.floor((width - PIE_SIZE) / 2));
  const tall = PIE_SIZE + 12;
  const valueText = (value: number) => values === "percent" ? shareText(value, total) : values === "both" ? `${fmt(value)}${unit} · ${shareText(value, total)}` : `${fmt(value)}${unit}`;
  const room = side - 24;
  const textFits = slices.every(slice => textWidth(slice.label, 400, 12) <= room && (!showValues || textWidth(valueText(slice.value), 600, 13) <= room));
  const callouts = !listed && slices.length <= MAX_CALLOUTS && side >= MIN_SIDE && textFits
    ? placeCallouts(slices, [side + PIE_SIZE / 2, tall / 2], PIE_RADIUS, tall) : null;
  // Beside its partner the pie's slot is only as wide as the pie, and the partner names the slices.
  const key = !listed && !callouts && !(paired && width > 0 && width < PIE_SIZE + 48);
  const w = callouts ? PIE_SIZE + side * 2 : PIE_SIZE, h = callouts ? tall : PIE_SIZE;
  const centre: [number, number] = [w / 2, h / 2];

  const enter = (index: number, focused = false) => {
    const slice = slices[index], mark = marks.current[index];
    if (!mark) return;
    setActive({ index, focused });
    onActive?.(slice.label);
    show(mark, slice.label, slice.parts
      ? slice.parts.map(part => ({ color: slice.color, label: part.label, value: `${fmt(part.value)}${unit}` }))
      : [{ color: slice.color, label: `${shareText(slice.value, total)} of ${whole}`, value: `${fmt(slice.value)}${unit}` }]);
  };
  const leave = () => { setActive(null); onActive?.(null); hide(); };
  const choose = (index: number) => {
    if (onSelect && !slices[index].parts) { leave(); onSelect(slices[index].label); } else enter(index);
  };
  const press = (event: KeyboardEvent, index: number) => {
    const step = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
    if (step) { event.preventDefault(); const next = (index + step + slices.length) % slices.length; setStop(next); marks.current[next]?.focus(); }
    else if (["Enter", " "].includes(event.key)) { event.preventDefault(); choose(index); }
  };
  const roving = Math.min(stop, slices.length - 1);
  const shown = active && active.index < slices.length ? active : null;

  return <div ref={host} className={`nm-pie${key && width >= KEY_BESIDE ? " nm-pie--key" : ""}${shown ? " has-active" : ""}`}>
    <svg width={w} height={h} role="group" aria-label={`${label}. Total ${whole}. ${slices.map(slice => `${slice.label} ${fmt(slice.value)}${unit}, ${shareText(slice.value, total)}`).join(". ")}`}>
      {slices.map((slice, i) => <path
        key={slice.label} ref={node => { marks.current[i] = node; }}
        className={`nm-pie-slice${shown?.index === i ? " is-active" : ""}${slices.length === 1 ? " nm-pie-slice--whole" : ""}`}
        d={slicePath(centre, PIE_RADIUS, slice.start, slice.end)} style={{ fill: slice.color } as CSSProperties}
        tabIndex={i === roving ? 0 : -1} role={onSelect && !slice.parts ? "button" : "img"}
        aria-label={`${slice.label}: ${fmt(slice.value)}${unit}, ${shareText(slice.value, total)}`}
        onPointerEnter={() => enter(i)} onPointerLeave={leave}
        onFocus={event => { setStop(i); enter(i, event.currentTarget.matches(":focus-visible")); }} onBlur={leave}
        onClick={() => choose(i)} onKeyDown={event => press(event, i)}
      />)}
      {slices.length > 1 && slices.map((slice, i) => {
        const target = sliceTarget(centre, PIE_RADIUS, slice);
        return target && <path key={slice.label} className="nm-pie-target" d={target} aria-hidden="true" onPointerEnter={() => enter(i)} onPointerLeave={leave} onClick={() => choose(i)} />;
      })}
      {callouts?.map(({ index, right, x, y, line }) => {
        const slice = slices[index], anchor = right ? "start" : "end";
        return <g key={slice.label} className="nm-pie-callout" aria-hidden="true">
          <path className="nm-pie-leader" d={line} />
          <text className="nm-pie-name" x={x} y={showValues ? y - 3 : y + 4} textAnchor={anchor}>{slice.label}</text>
          {showValues && <text className="nm-pie-value" x={x} y={y + 12} textAnchor={anchor}>{valueText(slice.value)}</text>}
        </g>;
      })}
      {!callouts && showValues && slices.map((slice, i) => {
        const text = shareText(slice.value, total), whole = slices.length === 1, at = whole ? 0 : PIE_RADIUS * .64;
        const room = whole ? PIE_RADIUS : 2 * at * Math.sin(Math.min(Math.PI / 2, (slice.end - slice.start) / 2));
        if (room < textWidth(text, 600, 12) + 10) return null;
        const [x, y] = pointAt(centre, at, slice.mid);
        return <text key={slice.label} className={`nm-pie-share${dark[i] ? " nm-pie-share--dark" : ""}`} x={x} y={y + 4} textAnchor="middle" aria-hidden="true">{text}</text>;
      })}
      {shown?.focused && <path className="nm-pie-focus" d={slicePath(centre, PIE_RADIUS + 3, slices[shown.index].start, slices[shown.index].end)} aria-hidden="true" />}
    </svg>
    {listed && showValues && <p className="nm-pie-total">{whole}</p>}
    {key && <ChartLegend items={items} unit={unit} show={values} hideValues={!showValues} activeLabel={shown ? slices[shown.index].label : null} />}
    <ChartTooltip tip={tip} />
  </div>;
}
