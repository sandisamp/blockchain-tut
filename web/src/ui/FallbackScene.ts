// A flat table on a 2D canvas: keeps the game playable without WebGL 2 (?scene=2d forces it).
import type { CreateScene, PokerScene, SceneSnapshot, ScreenAnchor, Table } from '../types';
import { BOARD_GAP, currentPhone, PLATE_W, type PhoneLayout } from '../phone';
import { RANK_CHARS, rankOf, suitOf } from './cards';
import { big } from './format';

const SUIT_PATHS = [
  'M12 3a4.6 4.6 0 0 0-3.9 7.1A4.7 4.7 0 1 0 11 17c-.2 2-1 3.200-2.300 4h6.600c-1.300-.8-2.100-2-2.300-4a4.700 4.700 0 1 0 2.900-6.900A4.600 4.600 0 0 0 12 3Z',
  'M12 2.500 19 12l-7 9.500L5 12Z',
  'M12 21C6 16.200 3 13 3 8.900A4.800 4.800 0 0 1 12 6.600 4.800 4.800 0 0 1 21 8.900C21 13 18 16.200 12 21Z',
  'M12 2.500C15 6.500 21 9.500 21 14a4.400 4.400 0 0 1-8 2.500c.2 2.200 1 3.700 2.300 4.500H8.700c1.300-.8 2.100-2.300 2.300-4.500A4.400 4.400 0 0 1 3 14c0-4.500 6-7.500 9-11.500Z',
];
const CHIP_COLORS = ['#e9e2d2', '#8e2b22', '#2c5a46', '#23262b', '#6b4a86', '#b08a45'];

type Sound = Parameters<Parameters<PokerScene['onSound']>[0]>[0];
interface CardAnim { born: number }

export const createFallbackScene: CreateScene = (canvas, opts) => {
  const g = canvas.getContext('2d')!;
  const suits = SUIT_PATHS.map((d) => new Path2D(d));
  let snap: SceneSnapshot = { table: null, mySeat: -1, hole: null };
  let W = 0, H = 0, dpr = 1, dirty = true, peeking = false, alive = true;
  let quality = opts?.quality ?? 'medium';
  const frames = new Set<() => void>();
  const sounds = new Set<(e: Sound) => void>();
  const anims = new Map<string, CardAnim>();
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const emit = (e: Sound) => sounds.forEach((f) => f(e));

  let phone: PhoneLayout | null = null;
  const tall = () => phone?.mode === 'portrait';
  const cx = () => (snap.table ? phone?.table.x ?? W / 2 : tall() ? W / 2 : W * 0.72); // the lobby panel sits on the left
  const cy = () => (snap.table && phone ? phone.table.y : tall() ? H * 0.8 : H * 0.43);
  const rx = () => (snap.table && phone ? phone.table.rx : Math.min(W * (tall() ? 0.5 : 0.36), H * 0.66));
  const ry = () => (snap.table && phone ? phone.table.ry : Math.min(H * 0.235, rx() * 0.48));
  const cardW = () => phone?.board.w ?? Math.max(44, Math.min(H * 0.074, 78));

  const count = () => snap.table?.maxSeats ?? 6;
  const slotOf = (seat: number) => (((seat - Math.max(0, snap.mySeat)) % count()) + count()) % count();
  /** Angle on screen: my seat (or seat 0) at the bottom, the others clockwise. */
  const angle = (seat: number) => Math.PI / 2 + ((seat - Math.max(0, snap.mySeat)) / count()) * Math.PI * 2;
  /** Bets at the far side sit closer to the rail, clear of the pot label. */
  const betAt = (seat: number) => at(seat, Math.sin(angle(seat)) < -0.8 ? 0.8 : 0.6);
  const at = (seat: number, k: number): [number, number] => [cx() + Math.cos(angle(seat)) * rx() * k, cy() + Math.sin(angle(seat)) * ry() * k];
  const anchor = (x: number, y: number): ScreenAnchor => ({ x, y, visible: snap.table !== null, scale: 1 });

  function resize(): void {
    dpr = quality === 'low' ? 1 : Math.min(devicePixelRatio || 1, 2);
    W = canvas.clientWidth || innerWidth; H = canvas.clientHeight || innerHeight;
    phone = currentPhone('2d');
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    dirty = true;
  }

  function round(x: number, y: number, w: number, h: number, r: number): void { g.beginPath(); g.roundRect(x, y, w, h, r); }

  function card(id: string, x: number, y: number, w: number, face: number | null, tilt = 0, dim = false, now = 0): void {
    let a = anims.get(id);
    if (!a) { a = { born: now }; anims.set(id, a); }
    const t = calm.matches ? 1 : Math.min(1, (now - a.born) / 320);
    const e = 1 - Math.pow(1 - t, 3);
    if (t < 1) dirty = true;
    const h = w * 1.4;
    g.save();
    g.globalAlpha = e * (dim ? 0.35 : 1);
    g.translate(x + (cx() - x) * (1 - e) * 0.35, y + (cy() - ry() - y) * (1 - e) * 0.35);
    g.rotate(tilt + (1 - e) * 0.4);
    g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 16 * dpr; g.shadowOffsetY = 5 * dpr;
    round(-w / 2, -h / 2, w, h, w * 0.085);
    g.fillStyle = face === null ? '#5a1f1a' : '#f6f1e6'; g.fill();
    g.shadowColor = 'transparent';
    if (face === null) {
      g.strokeStyle = 'rgba(225,190,130,.55)'; g.lineWidth = 1; round(-w / 2 + 4, -h / 2 + 4, w - 8, h - 8, w * 0.05); g.stroke();
      g.beginPath();
      for (let i = -3; i <= 3; i++) { g.moveTo(-w / 2 + 6, i * w * 0.17); g.lineTo(w / 2 - 6, i * w * 0.17 + w * 0.12); g.moveTo(-w / 2 + 6, i * w * 0.17 + w * 0.12); g.lineTo(w / 2 - 6, i * w * 0.17); }
      g.strokeStyle = 'rgba(225,190,130,.2)'; g.stroke();
    } else {
      const red = suitOf(face) === 1 || suitOf(face) === 2;
      g.fillStyle = red ? '#a8241c' : '#17181b';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const glyph = (size: number, gx: number, gy: number) => { g.save(); g.translate(gx - size / 2, gy - size / 2); g.scale(size / 24, size / 24); g.fill(suits[suitOf(face)]!); g.restore(); };
      if (phone) { // one big rank and one big suit: readable at arm's length
        const ten = rankOf(face) === 8;
        g.font = `640 ${w * (ten ? 0.6 : 0.68)}px "Fraunces Variable", Georgia, serif`;
        g.fillText(RANK_CHARS[rankOf(face)]!, -w * (ten ? 0.13 : 0.2), -h * 0.23, w * 0.68);
        glyph(w * 0.62, w * 0.13, h * 0.22);
        g.restore(); return;
      }
      g.font = `600 ${w * 0.34}px "Fraunces Variable", Georgia, serif`;
      g.fillText(RANK_CHARS[rankOf(face)]!, -w * (rankOf(face) === 8 ? 0.23 : 0.27), -h * 0.34, w * 0.42);
      glyph(w * 0.24, -w * 0.27, -h * 0.14);
      glyph(w * 0.56, w * 0.1, h * 0.14);
    }
    g.restore();
  }

  function chipStack(x: number, y: number, amount: bigint, bb: bigint): void {
    if (amount <= 0n) return;
    const r = Math.max(11, H * 0.0165), k = 0.52, thick = r * 0.3;
    const n = Math.min(8, 1 + Math.floor(Math.log2(1 + Number((amount * 2n) / (bb || 1n)))));
    const oval = (yy: number, s: number) => { g.beginPath(); g.ellipse(x, yy, r * s, r * k * s, 0, 0, 7); };
    g.fillStyle = 'rgba(0,0,0,.4)'; oval(y + thick * 1.4, 1.12); g.fill();
    for (let i = 0; i < n; i++) {
      const yy = y - i * thick, c = CHIP_COLORS[(n - i) % CHIP_COLORS.length]!;
      g.fillStyle = c; oval(yy + thick, 1); g.fill(); g.fillRect(x - r, yy, r * 2, thick);
      g.fillStyle = 'rgba(0,0,0,.32)'; oval(yy + thick, 1); g.fill(); g.fillRect(x - r, yy, r * 2, thick);
      g.fillStyle = 'rgba(255,248,230,.75)'; for (const d of [-0.62, 0, 0.62]) g.fillRect(x + d * r - r * 0.1, yy + k * r * Math.sqrt(1 - d * d) + 0.5, r * 0.2, thick - 1);
      g.fillStyle = c; oval(yy, 1); g.fill();
    }
    const top = y - (n - 1) * thick;
    g.strokeStyle = 'rgba(255,248,230,.55)'; g.lineWidth = 1; oval(top, 0.66); g.stroke();
  }

  function draw(now: number): void {
    dirty = false;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = g.createRadialGradient(cx(), cy() - H * 0.1, 0, cx(), cy(), Math.max(W, H) * 0.75);
    bg.addColorStop(0, '#2a2119'); bg.addColorStop(0.55, '#120e0b'); bg.addColorStop(1, '#070605');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);

    const t = snap.table, X = cx(), Y = cy(), RX = rx(), RY = ry();
    // On a phone the table is a rounded rectangle: an oval that narrow would leave no room for the board.
    const shape = (kx: number, ky: number, dy = 0) => {
      g.beginPath();
      if (t && phone) { const m = (kx - 1) * (kx < 1 ? 90 : 170), a = RX + m, b = RY + m; g.roundRect(X - a, Y + dy - b, a * 2, b * 2, Math.min(a, b) * 0.82); }
      else g.ellipse(X, Y + dy, RX * kx, RY * ky, 0, 0, 7);
    };
    const ring = (kx: number, ky: number, fill: string | CanvasGradient, dy = 0) => { g.fillStyle = fill; shape(kx, ky, dy); g.fill(); };
    g.save(); g.shadowColor = 'rgba(0,0,0,.8)'; g.shadowBlur = 70 * dpr; g.shadowOffsetY = 30 * dpr;
    ring(1.13, 1.2, '#1c1410', 10); g.restore();
    const rail = g.createLinearGradient(0, Y - RY * 1.2, 0, Y + RY * 1.2);
    rail.addColorStop(0, '#5a3b27'); rail.addColorStop(0.5, '#33211a'); rail.addColorStop(1, '#4a3021');
    ring(1.13, 1.2, rail); ring(1.035, 1.055, '#b28a4c'); ring(1.028, 1.043, '#16100c');
    const felt = g.createRadialGradient(X, Y - RY * 0.45, 0, X, Y, RX);
    felt.addColorStop(0, '#2f6b55'); felt.addColorStop(0.6, '#1c4a3b'); felt.addColorStop(1, '#0f2b23');
    ring(1.015, 1.02, felt);
    g.strokeStyle = 'rgba(226,196,140,.2)'; g.lineWidth = 1.5; shape(0.76, 0.72); g.stroke();

    const live = new Set<string>();
    const put = (id: string, ...a: [number, number, number, number | null, number?, boolean?]) => { live.add(id); card(id, a[0], a[1], a[2], a[3], a[4] ?? 0, a[5] ?? false, now); };
    if (t?.hand) {
      const h = t.hand, w = cardW(), bb = big(t.bigBlind);
      h.board.forEach((c, i) => put(`b${h.handNo}:${i}`, phone ? phone.board.x + (i - 2) * (w + BOARD_GAP) : X + (i - 2) * (w + 8), phone ? phone.board.y : Y - RY * 0.12, w, c));
      const middle = h.phase === 'complete' ? 0n : h.players.reduce((s, p) => s + big(p.committed) - big(p.streetBet), 0n);
      if (phone) chipStack(phone.pot.x - 66, phone.pot.y + 2, middle, bb); else chipStack(X + w * 3.5, Y - RY * 0.02, middle, bb);
      for (const p of h.players) {
        if (phone) { // bets and shown cards are written on the name plates; here only the card backs
          if (p.seat === snap.mySeat || p.folded || h.shown[String(p.seat)]) continue;
          const s = 23, a = phone.seat(slotOf(p.seat), t.maxSeats);
          for (const i of [0, 1] as const) put(`h${h.handNo}:${p.seat}:${i}`, a.x + a.inward * (PLATE_W / 2 + 5 + (a.inward > 0 ? i : 1 - i) * 9), a.y, s, null, (i - 0.5) * 0.14);
          continue;
        }
        const [bx, by] = betAt(p.seat);
        chipStack(bx, by, big(p.streetBet), bb);
        if (p.seat === snap.mySeat) continue;
        const shown = h.shown[String(p.seat)];
        if (p.folded) continue;
        const [x, y] = at(p.seat, Math.sin(angle(p.seat)) < -0.8 ? 0.94 : 0.86), s = shown ? w * 0.8 : w * 0.56;
        for (const i of [0, 1] as const) put(`${shown ? 's' : 'h'}${h.handNo}:${p.seat}:${i}`, x + (i - 0.5) * s * 0.82, y, s, shown ? shown[i]! : null, (i - 0.5) * 0.1);
      }
      if (!phone) {
      const r = Math.max(9, H * 0.013), da = angle(h.button) + 0.3;
      const [dx, dy] = [X + Math.cos(da) * RX * 0.72 - r * 3.4, Y + Math.sin(da) * RY * 0.72];
      g.fillStyle = '#efe6d3'; g.beginPath(); g.arc(dx + r * 3.4, dy, r, 0, 7); g.fill();
      g.fillStyle = '#2a1d10'; g.font = `600 ${r * 1.15}px "Fraunces Variable", serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('D', dx + r * 3.4, dy + 1);
      }
      const me = h.players.find((p) => p.seat === snap.mySeat);
      if (me && snap.hole) {
        const s = phone ? phone.hole.w : w * (peeking ? 1.55 : 1.3), y = phone ? phone.hole.y : H - 142 - s * 0.72, mid = phone ? phone.hole.x : X;
        for (const i of [0, 1] as const) put(`m${h.handNo}:${i}`, mid + (i - 0.5) * s * (phone ? 1.02 : 0.94), y, s, snap.hole[i]!, (i - 0.5) * (phone ? 0.04 : 0.09), me.folded);
      }
    }
    for (const k of anims.keys()) if (!live.has(k)) anims.delete(k);
  }

  function hear(a: Table | null, b: Table | null, seat: number): void {
    const n = b?.hand, o = a && b && a.id === b.id ? a.hand : null;
    if (!n || !a) return;
    if (o?.handNo !== n.handNo) { emit('shuffle'); setTimeout(() => emit('card'), 250); return; }
    if (n.board.length > o.board.length) emit('card');
    const put = (h: typeof n) => h.players.reduce((s, p) => s + big(p.committed), 0n);
    const folded = (h: typeof n) => h.players.filter((p) => p.folded).length;
    if (put(n) > put(o)) emit(n.players.some((p) => p.allIn && !o.players.find((q) => q.seat === p.seat)?.allIn) ? 'chipsBig' : 'chips');
    else if (folded(n) > folded(o)) emit('fold');
    else if (n.seq > o.seq && o.toAct >= 0 && n.phase !== 'complete') emit('check');
    if (n.phase === 'complete' && o.phase !== 'complete') setTimeout(() => emit(n.payouts.some((p) => p.seat === seat) ? 'win' : 'chipsBig'), 900);
    if (n.toAct === seat && o.toAct !== seat && seat >= 0) emit('turn');
  }

  let raf = 0;
  const loop = (now: number) => {
    if (!alive) return;
    raf = requestAnimationFrame(loop);
    if (dirty) draw(now);
    frames.forEach((f) => f());
  };
  resize();
  const ready = document.fonts.load('600 20px "Fraunces Variable"').then(() => undefined, () => undefined).then(() => { dirty = true; raf = requestAnimationFrame(loop); });

  return {
    ready,
    onProgress: (cb) => { cb(0.4); void ready.then(() => cb(1)); },
    update: (s) => { const prev = snap; snap = s; dirty = true; hear(prev.table, s.table, s.mySeat); },
    seatAnchor: (seat) => { const [x, y] = at(seat, 1); return anchor(cx() + (x - cx()) * 1.2, cy() + (y - cy()) * 1.42 - H * 0.01); },
    betAnchor: (seat) => { const [x, y] = betAt(seat); return anchor(x, y); },
    potAnchor: () => anchor(cx(), cy() - ry() * 0.12 - cardW() * 0.7 - 20),
    onFrame: (cb) => { frames.add(cb); return () => { frames.delete(cb); }; },
    onSound: (cb) => { sounds.add(cb); },
    peek: (on) => { peeking = on; dirty = true; },
    setQuality: (q) => { quality = q; resize(); }, getQuality: () => quality,
    resize, dispose: () => { alive = false; cancelAnimationFrame(raf); frames.clear(); sounds.clear(); },
  };
};
