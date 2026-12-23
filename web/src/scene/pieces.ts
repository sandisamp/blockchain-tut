// Chips and cards as things on the table: instanced chip heaps, individually posed cards.
import * as THREE from 'three';
import type { Mats } from './mats';
import type { Baker } from './bake';
import type { Tier } from './quality';
import { cardGeometry, chipGeometry } from './geo';
import { canvasTexture, drawBack, drawFace } from './cardart';
import { drawChip, drawChipHeight, heightToNormal } from './chipart';
import { DENOMS, UNIT, breakdown, columns } from './chipmath';
import { CARD_H, CARD_T, CHIP_H, CHIP_R } from './layout';
import { REST } from './table';

const rnd = (a: number, b: number, c: number) => { const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return s - Math.floor(s); };
export const easeOut = (t: number) => 1 - (1 - t) ** 3;
export const easeInOut = (t: number) => (t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

interface Col { x: number; z: number; chips: number[] }
export interface HeapStyle { target: number; height: number; byDenom: boolean; floor: bigint; cap: number }
export class Heap {
  cols: Col[] = []; amount = 0n; x = 0; z = 0; yaw = 0; seed: number;
  move: { x0: number; z0: number; x1: number; z1: number; t: number } | null = null;
  constructor(private field: ChipField, public style: HeapStyle, seed: number) { this.seed = seed; field.heaps.add(this); }
  at(x: number, z: number, yaw = this.yaw) { this.x = x; this.z = z; this.yaw = yaw; this.move = null; this.field.dirty = true; return this; }
  set(amount: bigint, x?: number, z?: number) {
    if (x !== undefined) this.at(x, z!);
    if (amount === this.amount && this.cols.length) return this;
    this.amount = amount; const s = this.style, cs = columns(breakdown(amount, s.target, s.floor, s.cap), s.height, s.byDenom);
    // hexagonal nest, tallest in the middle for piles, neat rows for a player's own stacks
    const d = CHIP_R * 2.06;
    this.cols = cs.map((chips, i) => {
      let x: number, z: number;
      if (s.byDenom) { const per = Math.min(3, Math.ceil(cs.length / 2)), row = Math.floor(i / Math.max(per, 1)); x = (i % Math.max(per, 1)) * d + (row % 2) * d * .5; z = -row * d * .87; }
      else if (i === 0) { x = 0; z = 0; } else { const ring = i <= 6 ? 1 : 2, k = i <= 6 ? i - 1 : i - 7, a = k * Math.PI / (3 * ring) + this.seed; x = Math.cos(a) * d * ring; z = Math.sin(a) * d * ring; }
      return { x: x + (rnd(i, this.seed, 1) - .5) * .002, z: z + (rnd(i, this.seed, 2) - .5) * .002, chips };
    });
    if (!s.byDenom && this.cols.length > 1) { const mx = this.cols.reduce((q, c) => q + c.x, 0) / this.cols.length, mz = this.cols.reduce((q, c) => q + c.z, 0) / this.cols.length; for (const c of this.cols) { c.x -= mx; c.z -= mz; } }
    this.field.dirty = true; return this;
  }
  get count() { return this.cols.reduce((s, c) => s + c.chips.length, 0); }
  remove() { this.field.heaps.delete(this); this.field.dirty = true; }
}

export class ChipField {
  heaps = new Set<Heap>(); dirty = true; readonly group = new THREE.Group();
  private meshes: (THREE.InstancedMesh | null)[] = DENOMS.map(() => null); private geo: THREE.BufferGeometry; private nrm: THREE.Texture; private o = new THREE.Object3D();
  constructor(private m: Mats, private tier: Tier) {
    this.geo = chipGeometry(tier.chipSeg); this.nrm = heightToNormal(drawChipHeight(tier.hiTex ? 512 : 256), tier.hiTex ? 2.6 : 1.5, tier.aniso);
  }
  private mesh(d: number): THREE.InstancedMesh {
    const old = this.meshes[d]; if (old) return old;
    const map = canvasTexture(drawChip(d, DENOMS[d].label, this.tier.hiTex ? 768 : 384), this.tier.aniso);
    const mat = new THREE.MeshPhysicalMaterial({ map, normalMap: this.nrm, normalScale: new THREE.Vector2(1.1, 1.1), roughness: .58, roughnessMap: this.m.smudgeR, clearcoat: .12, clearcoatRoughness: .45, sheen: .15, sheenRoughness: .5, envMapIntensity: .8 });
    const k = new THREE.InstancedMesh(this.geo, mat, 700); k.count = 0; k.castShadow = k.receiveShadow = true; k.frustumCulled = false; this.group.add(k); this.meshes[d] = k; return k;
  }
  /** Drops chips caught mid-slide. */
  keep(list: Heap[]) { const s = new Set(list); for (const h of this.heaps) if (!s.has(h)) this.heaps.delete(h); this.dirty = true; }
  prewarm(d: number) { this.mesh(d); }
  /** Returns true if anything was rewritten. */
  sync(): boolean {
    let moving = false; for (const h of this.heaps) if (h.move) moving = true;
    if (!this.dirty && !moving) return false;
    this.dirty = false; const n = this.meshes.map(() => 0), o = this.o;
    for (const h of this.heaps) {
      const c = Math.cos(h.yaw), s = Math.sin(h.yaw);
      h.cols.forEach((col, ci) => col.chips.forEach((d, k) => {
        const m = this.mesh(d); if (n[d] >= 700) return;
        let px = h.x, pz = h.z, lift = 0;
        if (h.move) { const g = h.move, lag = Math.min(.16, k * .010) + ci * .012, t = Math.min(1, Math.max(0, (g.t - lag) / (1 - .3))), e = easeOut(t); px = g.x0 + (g.x1 - g.x0) * e; pz = g.z0 + (g.z1 - g.z0) * e; lift = Math.sin(Math.PI * Math.min(1, t * 1.15)) * .0012 * (k % 2); }
        const jx = (rnd(k, ci, h.seed) - .5) * .0022, jz = (rnd(k, ci + 9, h.seed) - .5) * .0022, x = col.x + jx, z = col.z + jz;
        o.position.set(px + x * c + z * s, k * CHIP_H + .0002 + lift, pz - x * s + z * c); o.rotation.set((rnd(k, ci, h.seed + 3) - .5) * .006, rnd(k, ci, h.seed + 5) * 6.283, 0); o.updateMatrix(); m.setMatrixAt(n[d]++, o.matrix);
      }));
    }
    this.meshes.forEach((m, d) => { if (m) { m.count = n[d]; m.visible = n[d] > 0; m.instanceMatrix.needsUpdate = true; } });
    return true;
  }
  dispose() { this.geo.dispose(); this.nrm.dispose(); for (const m of this.meshes) if (m) { const q = m.material as THREE.MeshPhysicalMaterial; q.map?.dispose(); q.dispose(); m.dispose(); } }
}
export const styles = (bb: bigint) => {
  const floor = bb / 2n > UNIT ? bb / 2n : UNIT;
  return { stack: { target: 26, height: 14, byDenom: true, floor, cap: 72 }, bet: { target: 3, height: 9, byDenom: false, floor, cap: 27 }, pot: { target: 9, height: 9, byDenom: false, floor, cap: 72 } } satisfies Record<string, HeapStyle>;
};

export interface Pose { x: number; y: number; z: number; yaw: number; tilt: number; flip: number; scale: number }
export const flat = (x: number, z: number, yaw: number, up: boolean, y = 0): Pose => ({ x, y, z, yaw, tilt: 0, flip: up ? 0 : 1, scale: 1 });
const BEND = .0012, QX = new THREE.Quaternion(), QY = new THREE.Quaternion(), QZ = new THREE.Quaternion(), AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);

export class Card {
  pose: Pose = flat(0, 0, 0, false); face = -1; dim = 0; dimTo = 0; lift = 0; liftTo = 0; readonly mesh: THREE.Mesh; private fm: THREE.MeshPhysicalMaterial;
  constructor(private deck: Deck) { this.fm = deck.faceMat.clone(); this.mesh = new THREE.Mesh(deck.geo, [this.fm, deck.backMat, deck.edgeMat]); this.mesh.castShadow = this.mesh.receiveShadow = true; this.mesh.visible = false; deck.group.add(this.mesh); }
  setFace(c: number) { if (c === this.face) return; this.face = c; this.fm.map = c >= 0 ? this.deck.tex(c) : this.deck.blank; }
  apply() {
    const p = this.pose, m = this.mesh, f = Math.PI * p.flip;
    m.quaternion.copy(QY.setFromAxisAngle(AY, p.yaw)).multiply(QX.setFromAxisAngle(AX, p.tilt)).multiply(QZ.setFromAxisAngle(AZ, f));
    const s = Math.abs(Math.sin(f)) * .046 + (1 - Math.cos(f)) / 2 * (BEND + CARD_T) + .0004 + this.lift * .016;
    m.position.set(p.x, p.y, p.z).addScaledVector(AY.clone().applyQuaternion(QX.setFromAxisAngle(AX, p.tilt)), s); m.scale.setScalar(p.scale);
    this.fm.color.setScalar(1 - .66 * this.dim);
  }
  /** Eases dim and lift. Returns true while changing. */
  tick(dt: number): boolean {
    let ch = false; for (const [k, t] of [['dim', 'dimTo'], ['lift', 'liftTo']] as const) { const d = this[t] - this[k]; if (d) { this[k] = Math.abs(d) < .004 ? this[t] : this[k] + d * (1 - Math.exp(-dt * 7)); ch = true; } }
    if (ch) this.apply(); return ch;
  }
  free() { this.mesh.visible = false; this.dim = this.dimTo = this.lift = this.liftTo = 0; this.fm.color.setScalar(1); this.deck.pool.push(this); }
}

export class Deck {
  readonly group = new THREE.Group(); readonly geo = cardGeometry(BEND); readonly faceMat: THREE.MeshPhysicalMaterial; readonly backMat: THREE.MeshPhysicalMaterial; readonly edgeMat: THREE.Material; readonly backTex: THREE.Texture; blank: THREE.Texture | null = null;
  pool: Card[] = []; private all: Card[] = []; private cache = new Map<number, THREE.Texture>();
  constructor(m: Mats, private tier: Tier, _b: Baker) {
    this.backTex = canvasTexture(drawBack(tier.cardW), tier.aniso);
    this.faceMat = new THREE.MeshPhysicalMaterial({ ...m.cardBase, color: 0xffffff }); this.backMat = new THREE.MeshPhysicalMaterial({ ...m.cardBase, map: this.backTex }); this.edgeMat = m.edge;
    const cv = document.createElement('canvas'); cv.width = cv.height = 4; const c = cv.getContext('2d')!; c.fillStyle = '#f6f2e8'; c.fillRect(0, 0, 4, 4); this.blank = canvasTexture(cv, 1); this.faceMat.map = this.blank;
  }
  tex(c: number): THREE.Texture {
    let t = this.cache.get(c); if (t) { this.cache.delete(c); this.cache.set(c, t); return t; }
    t = canvasTexture(drawFace(c, this.tier.cardW), this.tier.aniso); this.cache.set(c, t);
    if (this.cache.size > 26) { const [k, old] = this.cache.entries().next().value!; this.cache.delete(k); old.dispose(); }
    return t;
  }
  take(): Card { const c = this.pool.pop() ?? this.make(); c.setFace(-1); c.mesh.visible = true; return c; }
  private make() { const c = new Card(this); this.all.push(c); return c; }
  /** Takes every card off the table, including ones caught mid-flight. */
  collect() { this.pool = []; for (const c of this.all) c.free(); }
  dispose() { this.geo.dispose(); this.backTex.dispose(); this.blank?.dispose(); for (const t of this.cache.values()) t.dispose(); }
}

/** My cards on the rest; `lift` 0..1 brings them up to the eye. */
export function restPose(i: number, up: boolean, lift: number): Pose {
  const a = REST.tilt, h = CARD_H / 2 + .0036 + lift * .042, n = .0016 + lift * .055 + i * .0008;
  return { x: (i ? 1 : -1) * (0.0565 + lift * .012), y: Math.sin(a) * h + Math.cos(a) * n, z: REST.z - Math.cos(a) * h + Math.sin(a) * n, yaw: 0, tilt: a, flip: up ? 0 : 1, scale: 1 + lift * .22 };
}
