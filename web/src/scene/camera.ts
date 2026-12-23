// Seated view: pure framing maths, plus the slow drift used behind the lobby.
import * as THREE from 'three';
import { CARD_H, R_RAIL, seatLayout } from './layout';
import { REST } from './table';

export interface Framing { pos: THREE.Vector3; look: THREE.Vector3; fov: number; shift: number }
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
/** Attract mode: a slow figure around the lit table, always inside the room. */
export function driftView(t: number, aspect: number): Framing {
  const a = .55 * Math.sin(t * .055) + .35, r = 2.02 + .22 * Math.sin(t * .041 + 1), y = .62 + .16 * Math.sin(t * .067);
  return { pos: new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r * .93), look: new THREE.Vector3(.04 * Math.sin(t * .05), .06, -.10), fov: aspect < 1.2 ? 52 : 36, shift: -.04 };
}
export { CARD_H };
