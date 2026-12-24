// Seated view: pure framing maths, plus the slow drift used behind the lobby.
import * as THREE from 'three';
import { CARD_H, ovalAt, ovalPerimeter, R_RAIL, seatLayout } from './layout';
import { REST } from './table';

export interface Framing { pos: THREE.Vector3; look: THREE.Vector3; fov: number; shift: number; shiftX?: number }
const DIR = new THREE.Vector3(0, .84, 1.26).normalize();

/** Closest seat view that keeps every seat's edge, and my cards clear of the action bar, in frame. */
export function frameSeat(w: number, h: number, max: number, mine: boolean, bar = 138): Framing {
  const aspect = w / h, fov = 41, cam = new THREE.PerspectiveCamera(fov, aspect, .05, 20), look = new THREE.Vector3(0, .0, -.015), v = new THREE.Vector3();
  const pts = Array.from({ length: max }, (_, s) => seatLayout(s, max)).filter((l) => l.slot !== 0).map((l) => new THREE.Vector3(l.edge.x, .04, l.edge.z));
  const low = mine ? new THREE.Vector3(0, 0, REST.z + .012) : new THREE.Vector3(0, .05, R_RAIL), topPt = new THREE.Vector3(0, .05, -R_RAIL);
  let d = 1.2, shift = 0;
  for (; d < 4; d += .02) {
    cam.position.copy(look).addScaledVector(DIR, d); cam.lookAt(look); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const side = Math.max(...pts.map((p) => Math.abs(v.copy(p).project(cam).x)));
    const yb = v.copy(low).project(cam).y, yt = v.copy(topPt).project(cam).y, want = -1 + 2 * bar / h;
    shift = want - yb; // slide the image so the cards sit just above the bar
    if (side < .965 && yt + shift < .60) break;
  }
  return { pos: cam.position.clone(), look, fov, shift };
}
/** Phones: the whole table, seen more from above in portrait, inside a given part of the screen. */
export function frameRegion(w: number, h: number, box: { l: number; t: number; r: number; b: number }): Framing {
  const fov = 41, cam = new THREE.PerspectiveCamera(fov, w / h, .05, 20), look = new THREE.Vector3(0, 0, 0), v = new THREE.Vector3();
  const dir = (h > w ? new THREE.Vector3(0, 1.3, .62) : new THREE.Vector3(0, .95, 1.1)).normalize();
  const rim = Array.from({ length: 40 }, (_, i) => ovalAt(i / 40 * ovalPerimeter(R_RAIL), R_RAIL)).map((p) => new THREE.Vector3(p.x, .05, p.z));
  let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
  for (let d = 1; d < 9; d += .03) {
    cam.position.copy(look).addScaledVector(dir, d); cam.lookAt(look); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    x0 = y0 = Infinity; x1 = y1 = -Infinity;
    for (const p of rim) { v.copy(p).project(cam); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
    if ((x1 - x0) / 2 * w <= box.r - box.l && (y1 - y0) / 2 * h <= box.b - box.t) break;
  }
  return { pos: cam.position.clone(), look, fov, shift: 1 - (box.t + box.b) / h - (y0 + y1) / 2, shiftX: (box.l + box.r) / w - 1 - (x0 + x1) / 2 };
}
/** Attract mode: a slow figure around the lit table, always inside the room. */
export function driftView(t: number, aspect: number): Framing {
  const a = .55 * Math.sin(t * .055) + .35, r = 2.02 + .22 * Math.sin(t * .041 + 1), y = .62 + .16 * Math.sin(t * .067);
  return { pos: new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r * .93), look: new THREE.Vector3(.04 * Math.sin(t * .05), .06, -.10), fov: aspect < 1.2 ? 52 : 36, shift: -.04 };
}
export { CARD_H };
