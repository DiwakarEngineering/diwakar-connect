import Svg, { Circle, Path, Rect } from "react-native-svg";

export type PresenceKind = "available" | "busy" | "call" | "dnd" | "away" | "offline";

/** Kind for a chosen availability (before calls/meetings or being offline are taken into account). */
export const PRESENCE_KIND = { available: "available", busy: "busy", do_not_disturb: "dnd", away: "away", offline: "offline" } as const;

const FILL: Record<PresenceKind, string> = {
  available: "#15803D",
  busy: "#C42B2B",
  call: "#C42B2B",
  dnd: "#C42B2B",
  away: "#D97706",
  offline: "#FFFFFF",
};

/**
 * Same presence marks as the website: green tick (available), red (busy / in a call /
 * in a meeting), red with a bar (do not disturb), amber clock (away), white circle with
 * a grey cross (offline).
 */
export function PresenceIcon({ kind, size = 12 }: { kind: PresenceKind; size?: number }) {
  const off = kind === "offline";
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      <Circle cx={8} cy={8} r={off ? 6.75 : 8} fill={FILL[kind]} stroke={off ? "#8A919E" : "none"} strokeWidth={off ? 1.5 : 0} />
      {kind === "available" ? <Path d="M4.6 8.3l2.2 2.2 4.6-4.8" fill="none" stroke="#fff" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /> : null}
      {kind === "dnd" ? <Rect x={4} y={7.05} width={8} height={1.9} rx={0.95} fill="#fff" /> : null}
      {kind === "away" ? <Path d="M8 4.4V8.3l2.4 1.5" fill="none" stroke="#fff" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" /> : null}
      {off ? <Path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2" fill="none" stroke="#8A919E" strokeWidth={1.5} strokeLinecap="round" /> : null}
    </Svg>
  );
}
