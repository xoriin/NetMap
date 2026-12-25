import { useRef } from "react";
import { useHostWidth } from "./ChartPrimitives";
import { textWidth } from "../utils/textWidth";

const CAPTION = 11, SHARE = 12, VALUE_SIZES = [24, 20, 18, 16, 14, 12];

/** Ring readout sized to the round hole. The caption takes the wide middle line, or moves under the ring when it is too long. */
export function RingCentre({ value, share, caption }: { value: string; share?: string; caption: string }) {
  const host = useRef<HTMLDivElement>(null);
  const hole = useHostWidth(host) * .35 - 5;
  const room = (edge: number) => 2 * Math.sqrt(Math.max(0, hole ** 2 - edge ** 2));
  const sizeFor = (inside: boolean) => VALUE_SIZES.find(px => {
    const height = px + (inside ? CAPTION * 1.3 : 0) + (share ? SHARE * 1.3 : 0);
    return textWidth(value, 600, px) <= room(height / 2 - px * .15);
  });
  const captionSize = textWidth(caption.toUpperCase(), 400, CAPTION) <= room(share ? CAPTION : CAPTION * 1.8) ? sizeFor(true) : undefined;
  const captionFits = captionSize !== undefined;
  const size = captionSize ?? sizeFor(false) ?? 12;
  return <>
    <div ref={host} className="nm-personal-ring-centre">
      <strong style={{ fontSize: size }}>{value}</strong>
      {captionFits && <span>{caption}</span>}
      {share && <small>{share}</small>}
    </div>
    {!captionFits && <span className="nm-personal-ring-caption">{caption}</span>}
  </>;
}
