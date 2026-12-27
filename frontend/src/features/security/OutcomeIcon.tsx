import { Ban, Check, Minus } from "lucide-react";
import type { OutcomeKind } from "../../utils/security";

export function OutcomeIcon({ kind, size }: { kind: OutcomeKind; size: number }) {
  const Icon = kind === "blocked" ? Ban : kind === "passed" ? Check : Minus;
  return <Icon size={size} aria-hidden="true" />;
}
