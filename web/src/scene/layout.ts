// Pure table layout. Metres, felt surface at y = 0, my seat at +z, camera looks towards -z.
// The table is a stadium: two straights of half-length L joined by semicircles of radius R.
export const L = 0.345;
export const R_FELT = 0.47;
export const R_WOOD = 0.565;
export const R_RAIL = 0.675;
export const FLOOR_Y = -0.76;
export const CARD_W = 0.108;
export const CARD_H = 0.1512;
export const CARD_T = 0.0006;
export const CHIP_R = 0.0285;
export const CHIP_H = 0.0050;
export const BOARD_GAP = 0.0085;
export const BOARD_Z = 0.012;

/** The pendant hangs a little to my left so chips and cards throw readable shadows. */
export const LAMP = { x: -0.44, y: 1.2, z: 0.14 };
export interface P2 { x: number; z: number }
export interface OvalPoint extends P2 { nx: number; nz: number }   // n = outward normal

export const ovalPerimeter = (r: number) => 4 * L + 2 * Math.PI * r;

/** Point at arc length s from the near centre, going clockwise seen from above (first towards -x). */
export function ovalAt(s: number, r: number): OvalPoint {
  const P = ovalPerimeter(r), arc = Math.PI * r;
  s = ((s % P) + P) % P;
  if (s < L) return { x: -s, z: r, nx: 0, nz: 1 };
  s -= L;
  if (s < arc) { const a = s / r; return { x: -L - r * Math.sin(a), z: r * Math.cos(a), nx: -Math.sin(a), nz: Math.cos(a) }; }
  s -= arc;
  if (s < 2 * L) return { x: -L + s, z: -r, nx: 0, nz: -1 };
  s -= 2 * L;
  if (s < arc) { const a = s / r; return { x: L + r * Math.sin(a), z: -r * Math.cos(a), nx: Math.sin(a), nz: -Math.cos(a) }; }
  s -= arc;
  return { x: L - s, z: r, nx: 0, nz: 1 };
}

const R_SEAT = 0.55;
/** Seat direction measured on one reference oval so seats are evenly spaced for a human. */
export function ovalFrac(f: number, r: number): OvalPoint {
  const q = ovalAt(f * ovalPerimeter(R_SEAT), R_SEAT);
  return { x: q.x + q.nx * (r - R_SEAT), z: q.z + q.nz * (r - R_SEAT), nx: q.nx, nz: q.nz };
}

/** Visual slot 0 is the near side; seats run clockwise from there. */
export const slotOf = (seat: number, mySeat: number, max: number) => ((seat - Math.max(0, mySeat)) % max + max) % max;

export interface SeatLayout {
  slot: number; frac: number; n: P2; t: P2; yaw: number;
  cards: [Pose2, Pose2]; bet: P2; stacks: P2; edge: P2; chair: P2; anchor: { x: number; y: number; z: number };
  button: P2; light: P2;
}
export interface Pose2 extends P2 { yaw: number }

export function seatLayout(slot: number, max: number): SeatLayout {
  const frac = slot / max;
  const q = ovalFrac(frac, R_FELT);
  const n = { x: q.nx, z: q.nz };
  const t = { x: q.nz, z: -q.nx };                 // the seated player's right hand
  const yaw = Math.atan2(q.nx, q.nz);              // rotates +z onto the outward normal
  const near = slot === 0;
  const cr = R_FELT - 0.098, spread = CARD_W * 0.56;
  const mk = (r: number, side: number): P2 => { const o = ovalFrac(frac, r); return { x: o.x + t.x * side, z: o.z + t.z * side }; };
  const c0 = mk(cr + 0.004, -spread - 0.05), c1 = mk(cr - 0.004, spread - 0.05);
  const e = ovalFrac(frac, R_RAIL + 0.02);
  return {
    slot, frac, n, t, yaw,
    cards: [{ ...c0, yaw: yaw + 0.10 }, { ...c1, yaw: yaw - 0.05 }],
    bet: mk(near ? 0.20 : 0.255, near ? 0.185 : -0.02),
    stacks: mk(near ? R_FELT - 0.075 : cr + 0.004, near ? 0.20 : 0.145),
    button: mk(near ? 0.20 : 0.265, near ? -0.19 : -0.165),
    edge: mk(R_RAIL, 0), chair: mk(R_RAIL + 0.30, 0),
    light: mk(0.40, 0),
    anchor: near ? { x: -0.24, y: 0.03, z: R_FELT - 0.06 } : { x: e.x, y: 0.09, z: e.z },
  };
}

/** Fractions of the oval halfway between seats: cup holders, props and the deck live there. */
export const gapFracs = (max: number) => Array.from({ length: max }, (_, i) => (i + 0.5) / max);

/** The deck tray and the muck flank the board, inside every seat's betting spot. */
export const deckPose = (): Pose2 => ({ x: 0.452, z: -0.012, yaw: -0.05 });
export const muckPose = (): Pose2 => ({ x: -0.45, z: 0.004, yaw: 0.32 });
export const boardPose = (i: number): P2 => ({ x: (i - 2) * (CARD_W + BOARD_GAP), z: BOARD_Z });
export const POT: P2 = { x: 0, z: -0.142 };

/** Dealing starts at the first dealt-in seat left of (after) the button, one card at a time, two rounds. */
export function dealOrder(dealt: number[], button: number, max: number): { seat: number; card: 0 | 1 }[] {
  const key = (s: number) => ((s - button - 1) % max + max) % max;
  const o = [...dealt].sort((a, b) => key(a) - key(b));
  return [...o.map((seat) => ({ seat, card: 0 as const })), ...o.map((seat) => ({ seat, card: 1 as const }))];
}
