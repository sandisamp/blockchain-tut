// Plays the difference between snapshots on a virtual timeline, or snaps straight to a state.
import type * as THREE from 'three';
import { diff, type Step, type View } from './diff';
import { Card, ChipField, Deck, Heap, easeInOut, easeOut, flat, restPose, styles, type Pose } from './pieces';
import { BOARD_GAP, CARD_T, CHIP_H, POT, boardPose, deckPose, muckPose, seatLayout, slotOf, type SeatLayout } from './layout';

export type Sound = 'card' | 'chips' | 'chipsBig' | 'check' | 'fold' | 'win' | 'turn' | 'shuffle';
/** Seconds of untold story we tolerate when news arrives, and the longest frame worth animating. */
const MAX_LAG = 1.2, MAX_FRAME = .25, HURRY = .8;
interface Tween { t0: number; dur: number; f: (k: number) => void; done?: () => void }
interface SeatState { lay: SeatLayout; stack: Heap; bet: Heap; cards: [Card, Card] | null; folded: boolean }

export class Director {
  view: View | null = null; private shown: View | null = null;
  seats: SeatState[] = []; board: Card[] = []; muck: Card[] = []; pot: Heap; active = -1; winner = -1; highlight = false;
  private now = 0; private end = 0; private tweens: Tween[] = []; private cues: { t: number; f: () => void }[] = [];
  private peekTo = 0; private peekV = 0; private buttonSeat = -1; private st = styles(1000000n);
  busy = false; private wall = 0; private deadline = 0; private lastDt = 0; private flying = new Map<Card, number>(); private wasIdle = true; onSettled: () => void = () => undefined;
  constructor(private deck: Deck, private chips: ChipField, private button: THREE.Mesh, private sound: (s: Sound) => void, private relayout: (max: number, mine: boolean) => void) { this.pot = new Heap(chips, this.st.pot, 3).at(POT.x, POT.z); }

  // ---- state changes ----
  update(v: View | null, animate: boolean) {
    if (v === null) { this.view = null; return; }
    const prev = this.view; this.view = v;
    if (!v.hole && prev?.hole && prev.handNo === v.handNo && prev.tableId === v.tableId && prev.mySeat === v.mySeat) v.hole = prev.hole; // once seen, my cards stay seen
    if (!animate || !this.shown) { this.snap(v); return; }
    const steps = diff(prev, v);
    if (!steps) { this.snap(v); this.wasIdle = false; return; }
    if (steps.length) {
      this.wasIdle = false;
      // More than MAX_LAG of older story still untold: skip it and tell only the news.
      if (this.end - this.now > MAX_LAG && prev) this.snap(prev);
      this.end = Math.max(this.end, this.now); for (const s of steps) this.play(s, v);
      this.cue(this.end, () => { if (this.view && this.now >= this.end) this.settle(this.view); });
      // My decision never waits for the show; otherwise a hand may take its natural time, within reason.
      this.deadline = this.wall + (v.active >= 0 && v.active === v.mySeat ? HURRY : 4.5);
    } else if (this.idle) this.settle(v);
    else if (v.active >= 0 && v.active === v.mySeat) this.deadline = Math.min(this.deadline, this.wall + HURRY);
    this.holeFaces(v);
  }

  snap(v: View) {
    this.tweens = []; this.cues = []; this.end = this.now; this.flying.clear(); this.deck.collect(); for (const s of this.seats) s.cards = null; this.board = []; this.muck = [];
    const layoutChanged = !this.shown || this.shown.max !== v.max || this.shown.mySeat !== v.mySeat;
    this.st = styles(v.bb);
    if (layoutChanged || !this.seats.length) {
      for (const s of this.seats) { s.stack.remove(); s.bet.remove(); }
      this.seats = v.seats.map((_, i) => { const lay = seatLayout(slotOf(i, v.mySeat, v.max), v.max); return { lay, stack: new Heap(this.chips, this.st.stack, i * 7 + 1).at(lay.stacks.x, lay.stacks.z, lay.yaw), bet: new Heap(this.chips, this.st.bet, i * 5 + 2).at(lay.bet.x, lay.bet.z, lay.yaw), cards: null, folded: false }; });
      this.relayout(v.max, v.mySeat >= 0);
    }
    this.pot.style = this.st.pot; this.pot.set(v.pot, POT.x, POT.z);
    this.chips.keep([this.pot, ...this.seats.flatMap((s) => [s.stack, s.bet])]);
    v.seats.forEach((s, i) => {
      const q = this.seats[i]; q.stack.style = this.st.stack; q.bet.style = this.st.bet; q.stack.set(s.stack, q.lay.stacks.x, q.lay.stacks.z); q.bet.set(s.bet, q.lay.bet.x, q.lay.bet.z);
      q.folded = s.folded;
      if (s.dealt && !s.folded) { q.cards = [this.deck.take(), this.deck.take()]; q.cards.forEach((c, k) => { if (s.shown) c.setFace(s.shown[k]); c.pose = this.cardPose(i, k, !!s.shown, v); c.apply(); }); }
      if (s.folded) for (let k = 0; k < 2; k++) this.toMuck(this.deck.take());
    });
    v.board.forEach((c, i) => { const k = this.deck.take(); k.setFace(c); k.pose = this.boardAt(i); k.apply(); this.board.push(k); });
    this.placeButton(v.button); this.active = v.active; this.winner = -1; this.shown = v;
    this.holeFaces(v); this.mark(v); this.busy = true;
  }
  private settle(v: View) {
    v.seats.forEach((s, i) => { const q = this.seats[i]; q.stack.set(s.stack); q.bet.set(s.bet); }); this.pot.set(v.pot);
    this.active = v.active; this.shown = v; this.holeFaces(v); this.mark(v);
  }
  private mark(v: View) {
    const best = new Set(v.wins.flatMap((w) => w.best)); this.winner = v.wins.length ? v.wins[0].seat : -1; this.highlight = best.size > 0;
    const all: Card[] = [...this.board]; this.seats.forEach((s, i) => { if (s.cards && (v.seats[i].shown || (i === v.mySeat && v.hole))) all.push(...s.cards); });
    for (const c of all) { const on = best.has(c.face); c.liftTo = best.size && on ? 1 : 0; c.dimTo = best.size && !on ? 1 : 0; }
  }
  private isMine(i: number, v: View | null) { return !!v && i === v.mySeat; }
  private cardPose(i: number, k: number, up: boolean, v: View): Pose {
    if (this.isMine(i, v)) return restPose(k, !!v.hole || up, this.peekV);
    const p = this.seats[i].lay, c = p.cards[k];
    if (!up) return flat(c.x, c.z, c.yaw, false, k * (CARD_T + .0012));
    // turned over towards the middle, side by side, readable from my chair
    const w = (k ? 1 : -1) * .057, turn = Math.max(-.35, Math.min(.35, Math.sin(p.yaw) * .5)), mx = (p.cards[0].x + p.cards[1].x) / 2 - p.n.x * .012, mz = (p.cards[0].z + p.cards[1].z) / 2 - p.n.z * .012;
    return flat(mx + Math.cos(turn) * w, mz - Math.sin(turn) * w, turn + (k ? -.02 : .025), true, k * CARD_T);
  }
  private boardAt(i: number): Pose { const p = boardPose(i); return flat(p.x + Math.sin(i * 9.1 + 1) * BOARD_GAP * .09, p.z + Math.cos(i * 5.3) * .0011, Math.sin(i * 4.7 + .6) * .011, true); }
  private muckAt(n: number): Pose { const m = muckPose(); return flat(m.x + Math.sin(n * 7.7) * .016, m.z + Math.cos(n * 4.1) * .013, m.yaw + Math.sin(n * 3.3) * .55, false, n * (CARD_T + .0004)); }
  private toMuck(c: Card) { c.setFace(-1); c.pose = this.muckAt(this.muck.length); this.muck.push(c); c.apply(); }
  private holeFaces(v: View) {
    const q = v.mySeat >= 0 ? this.seats[v.mySeat] : null; if (!q?.cards || !v.hole) return;
    q.cards.forEach((c, k) => { c.setFace(v.hole![k]); if (c.mesh.visible && !this.flying.has(c) && c.pose.flip > .5) { if (this.lastDt > MAX_FRAME) { c.pose = restPose(k, true, this.peekV); c.apply(); this.busy = true; } else this.tweenCard(c, restPose(k, true, this.peekV), this.now + k * .09, .42, .03); } });
  }
  private placeButton(seat: number) { this.buttonSeat = seat; const p = this.seats[seat]?.lay.button; this.button.visible = !!p; if (p) { this.button.position.set(p.x, .0002, p.z); this.button.rotation.y = Math.sin(seat * 3) * .25; } }

  // ---- timeline ----
  private cue(t: number, f: () => void) { this.cues.push({ t, f }); this.cues.sort((a, b) => a.t - b.t); }
  private tween(t0: number, dur: number, f: (k: number) => void, done?: () => void) { this.tweens.push({ t0, dur, f, done }); }
  private tweenCard(c: Card, to: Pose | (() => Pose), t0: number, dur: number, arc: number, spin = 0, done?: () => void) {
    let a: Pose | null = null, b: Pose; this.flying.set(c, (this.flying.get(c) ?? 0) + 1);
    this.tween(t0, dur, (k) => {
      if (!a) { a = { ...c.pose }; b = typeof to === 'function' ? to() : to; }
      const e = arc > .02 ? easeInOut(k) * .35 + easeOut(k) * .65 : easeOut(k), f = Math.min(1, Math.max(0, (k - .12) / .72)), g = f * f * (3 - 2 * f), m = (x: number, y: number) => x + (y - x) * e;
      c.pose = { x: m(a.x, b.x), y: m(a.y, b.y) + arc * 4 * k * (1 - k), z: m(a.z, b.z), yaw: m(a.yaw, b.yaw) + spin * (1 - e) * Math.min(1, k * 6), tilt: m(a.tilt, b.tilt), flip: a.flip + (b.flip - a.flip) * g, scale: m(a.scale, b.scale) }; c.apply();
    }, () => { const n = (this.flying.get(c) ?? 1) - 1; if (n > 0) this.flying.set(c, n); else this.flying.delete(c); done?.(); if (this.view) this.holeFaces(this.view); }); // the hole message may have come mid-flight
  }
  private slide(h: Heap, x1: number, z1: number, t0: number, dur: number, done?: () => void) {
    let x0 = 0, z0 = 0, on = false;
    this.tween(t0, dur, (k) => { if (!on) { on = true; x0 = h.x; z0 = h.z; } h.move = { x0, z0, x1, z1, t: k }; }, () => { h.at(x1, z1); done?.(); });
  }
  private play(s: Step, v: View) {
    const T = this.end, big = (a: bigint) => a >= v.bb * 12n;
    switch (s.t) {
      case 'clear': {
        this.cue(T, () => { // sweep up the old hand
          this.winner = -1; this.highlight = false; this.active = -1; const old = [...this.board, ...this.muck, ...this.seats.flatMap((q) => q.cards ?? [])]; this.board = []; this.muck = []; for (const q of this.seats) { q.cards = null; q.folded = false; }
          const d = deckPose(); old.forEach((c, i) => { c.liftTo = c.dimTo = 0; this.tweenCard(c, { ...flat(d.x, d.z, d.yaw, false, .029), scale: 1 }, this.now + i * .012, .42, .03, 0, () => c.free()); });
          v.seats.forEach((q, i) => { this.seats[i].stack.set(q.stack + q.bet + q.swept); this.seats[i].bet.set(0n); }); this.pot.set(0n);
        }); this.end = T + .5; break;
      }
      case 'button': {
        const p = this.seats[s.seat]?.lay.button; if (!p) break; const b = this.button; let x = 0, z = 0, on = false;
        this.tween(T, .5, (k) => { if (!on) { on = true; if (this.buttonSeat < 0) { x = p.x; z = p.z; b.visible = true; } else { x = b.position.x; z = b.position.z; } this.buttonSeat = s.seat; } const e = easeInOut(k); b.position.set(x + (p.x - x) * e, .0002 + .02 * 4 * k * (1 - k), z + (p.z - z) * e); b.rotation.y = e * .4; });
        this.end = T + .3; break;
      }
      case 'shuffle': {
        this.cue(T, () => this.sound('shuffle')); const d = deckPose(), tr = 5;
        for (let i = 0; i < tr; i++) { let c: Card | null = null; const sx = i % 2 ? 1 : -1; this.tween(T + i * .11, .30, (k) => { if (!c) { c = this.deck.take(); } const a = Math.sin(k * Math.PI); c.pose = { ...flat(d.x + sx * a * .055 * Math.cos(d.yaw), d.z - sx * a * .055 * Math.sin(d.yaw), d.yaw + sx * a * .12, false, .029 + a * .022), scale: 1 }; c.apply(); }, () => c?.free()); }
        this.end = T + .72; break;
      }
      case 'deal': {
        const d = deckPose(), gap = .105;
        s.order.forEach(({ seat, card }, i) => {
          const t = T + i * gap; this.cue(t, () => {
            const c = this.deck.take(); c.pose = flat(d.x, d.z, d.yaw, false, .029); c.apply(); const q = this.seats[seat]; q.cards ??= [c, c]; q.cards[card] = c; const cur = this.view ?? v;
            if (this.isMine(seat, cur) && cur.hole) c.setFace(cur.hole[card]);
            this.sound('card'); this.tweenCard(c, () => this.cardPose(seat, card, false, this.view ?? v), t, this.isMine(seat, v) ? .56 : .44, this.isMine(seat, v) ? .11 : .035, 2.4);
          });
        });
        this.end = T + s.order.length * gap + .42; break;
      }
      case 'bet': case 'refund': {
        const q = this.seats[s.seat]; if (!q) break;
        this.cue(T, () => {
          const add = s.to - q.bet.amount; if (add === 0n) return;
          if (add > 0n) {
            q.stack.set(q.stack.amount > add ? q.stack.amount - add : 0n);
            const h = new Heap(this.chips, { ...this.st.bet, target: 2 }, s.seat * 11 + 4).at(q.lay.stacks.x, q.lay.stacks.z, q.lay.yaw); h.set(add);
            this.slide(h, q.lay.bet.x, q.lay.bet.z, T, .46, () => { h.remove(); q.bet.set(s.to, q.lay.bet.x, q.lay.bet.z); }); this.cue(T + .22, () => this.sound(big(add) ? 'chipsBig' : 'chips'));
          } else { const h = new Heap(this.chips, { ...this.st.bet, target: 2 }, s.seat * 11 + 4).at(q.lay.bet.x, q.lay.bet.z, q.lay.yaw); h.set(-add); q.bet.set(s.to); this.slide(h, q.lay.stacks.x, q.lay.stacks.z, T, .46, () => { h.remove(); q.stack.set(q.stack.amount - add); }); this.sound('chips'); }
        });
        this.end = T + ('blind' in s && s.blind ? .22 : .40); break;
      }
      case 'check': {
        const q = this.seats[s.seat]; this.cue(T, () => this.sound('check')); // a knock: the cards hop
        if (q && !this.isMine(s.seat, v)) this.cue(T, () => q.cards?.forEach((c, k) => { const y = c.pose.y; this.tween(T + k * .02, .24, (t) => { c.pose = { ...c.pose, y: y + .004 * Math.abs(Math.sin(t * Math.PI * 2)) * (1 - t) }; c.apply(); }); }));
        this.end = T + .30; break;
      }
      case 'fold': {
        const q = this.seats[s.seat]; if (!q) break;
        this.cue(T, () => { q.folded = true; const cs = q.cards; q.cards = null; this.sound('fold'); cs?.forEach((c, k) => { const n = this.muck.length; this.muck.push(c); this.tweenCard(c, this.muckAt(n), T + k * .05, .5, .02, -1.3, () => c.setFace(-1)); }); });
        this.end = T + .38; break;
      }
      case 'sweep': {
        this.cue(T + .12, () => {
          const t = T + .12; let n = 0; this.seats.forEach((q) => { if (!q.bet.amount) return; const h = new Heap(this.chips, this.st.bet, q.bet.seed).at(q.lay.bet.x, q.lay.bet.z, q.lay.yaw); h.set(q.bet.amount); q.bet.set(0n); this.slide(h, POT.x + (q.lay.bet.x - POT.x) * .10, POT.z + (q.lay.bet.z - POT.z) * .10, t + n++ * .03, .52, () => h.remove()); });
          this.cue(t + .44, () => { this.pot.set(s.pot, POT.x, POT.z); this.sound('chipsBig'); });
        }); this.end = T + .66; break;
      }
      case 'board': {
        const d = deckPose();
        s.cards.forEach((cd, i) => { const t = T + i * .17; this.cue(t, () => { const c = this.deck.take(); c.setFace(cd); c.pose = flat(d.x, d.z, d.yaw, false, .029); c.apply(); this.board[s.from + i] = c; this.sound('card'); this.tweenCard(c, this.boardAt(s.from + i), t, .56, .045, .5); }); });
        this.end = T + (s.cards.length - 1) * .17 + .60; break;
      }
      case 'show': {
        this.cue(T, () => { this.sound('card'); this.seats[s.seat]?.cards?.forEach((c, k) => { if (this.isMine(s.seat, v) && v.hole) return; c.setFace(s.cards[k]); this.tweenCard(c, this.cardPose(s.seat, k, true, v), T + k * .08, .46, .02); }); });
        this.end = T + .42; break;
      }
      case 'win': {
        const t = T + .25; this.cue(t, () => { this.mark(v); this.sound('win'); });
        this.cue(t + .85, () => {
          let n = 0; this.pot.set(0n);
          for (const w of s.wins) { const q = this.seats[w.seat]; if (!q) continue; const h = new Heap(this.chips, this.st.pot, 3 + n).at(POT.x + n * .05, POT.z); h.set(w.amount); n++; this.sound('chipsBig'); this.slide(h, q.lay.stacks.x - q.lay.n.x * .11, q.lay.stacks.z - q.lay.n.z * .11, t + .85, .75, () => { h.remove(); q.stack.set(q.stack.amount + w.amount); }); }
        }); this.end = t + 1.75; break;
      }
      case 'active': this.cue(T, () => { this.active = s.seat; if (s.seat >= 0 && s.seat === v.mySeat) this.sound('turn'); }); break;
    }
  }

  peek(on: boolean) { this.peekTo = on ? 1 : 0; }
  /** Advances by real elapsed seconds, however long the frame took. Returns true if anything moved. */
  tick(dt: number): boolean {
    this.lastDt = dt; this.wall += dt; if (!this.idle && (dt > MAX_FRAME || this.wall >= this.deadline + .05)) this.finish();
    let moved = this.busy; this.busy = false;
    const left = Math.max(.001, this.deadline - this.wall + dt), lag = this.end - this.now; this.now += dt * Math.max(1, lag / left);
    while (this.cues.length && this.cues[0].t <= this.now) { this.cues.shift()!.f(); moved = true; }
    if (this.tweens.length) { moved = true; const live = this.tweens; this.tweens = []; for (const w of live) { if (this.now < w.t0) { this.tweens.push(w); continue; } const k = Math.min(1, (this.now - w.t0) / w.dur); w.f(k); if (k < 1) this.tweens.push(w); else w.done?.(); } }
    if (this.peekV !== this.peekTo) {
      const d = this.peekTo - this.peekV; this.peekV = Math.abs(d) < .003 ? this.peekTo : this.peekV + d * (1 - Math.exp(-dt * 11)); moved = true;
      const v = this.view, q = v && v.mySeat >= 0 ? this.seats[v.mySeat] : null; if (q?.cards && !this.tweens.length) q.cards.forEach((c, k) => { c.pose = restPose(k, c.pose.flip < .5, this.peekV); c.apply(); });
    }
    for (const c of [...this.board, ...this.seats.flatMap((s) => s.cards ?? [])]) if (c && c.tick(dt)) moved = true;
    if (this.chips.sync()) moved = true;
    const idle = this.idle; if (idle && !this.wasIdle) this.onSettled(); this.wasIdle = idle;
    return moved;
  }
  get idle() { return this.end <= this.now && !this.tweens.length; }
  finish() { if (this.view && !this.idle) this.snap(this.view); }
  chipTop(h: Heap) { return Math.max(0, ...h.cols.map((c) => c.chips.length)) * CHIP_H; }
}
