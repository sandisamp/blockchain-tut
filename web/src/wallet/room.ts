// Private rooms. A password becomes an Ed25519 key in the browser; the chain only ever sees the public half,
// and sitting down or watching means signing with the private half. The password itself is never sent.
import { fromHex, publicKey, toHex } from './codec';

export interface RoomInfo { key: string; salt: string }
interface Known { password: string; seed: string }
const TAB_KEY = 'p2pchip.rooms.v1';
const ITERATIONS = 600_000;
export const MIN_ROOM_PASSWORD = 8;

const known = new Map<string, Known>(load());
function load(): [string, Known][] {
  try { return Object.entries(JSON.parse(sessionStorage.getItem(TAB_KEY) ?? '{}') as Record<string, Known>); } catch { return []; }
}
function save(): void { try { sessionStorage.setItem(TAB_KEY, JSON.stringify(Object.fromEntries(known))); } catch { /* private mode */ } }

export async function deriveRoomSeed(password: string, salt: string, iterations = ITERATIONS): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password.trim().normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const full = new Uint8Array([...enc.encode('p2pchip/room/v1'), ...fromHex(salt)]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: full, iterations }, base, 256));
}

export async function makeRoom(password: string): Promise<RoomInfo> {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const seed = await deriveRoomSeed(password, salt);
  known.set(salt, { password: password.trim(), seed: toHex(seed) }); save();
  return { key: toHex(publicKey(seed)), salt };
}
/** Checks a password against the key on the chain and remembers it for this tab. */
export async function openRoom(room: RoomInfo, password: string): Promise<boolean> {
  const seed = await deriveRoomSeed(password, room.salt);
  if (toHex(publicKey(seed)) !== room.key) return false;
  known.set(room.salt, { password: password.trim(), seed: toHex(seed) }); save();
  return true;
}
export const roomSeed = (room: RoomInfo | null | undefined): Uint8Array | null => { const k = room && known.get(room.salt); return k ? fromHex(k.seed) : null; };
export const roomPassword = (room: RoomInfo | null | undefined): string | null => (room && known.get(room.salt)?.password) ?? null;
export function forgetRooms(): void { known.clear(); try { sessionStorage.removeItem(TAB_KEY); } catch { /* private mode */ } }

/** Easy to read out loud, about 59 bits. */
export function suggestPassword(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789'; // 31 characters, none easily confused
  let out = '';
  while (out.length < 12) for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 248 && out.length < 12) out += abc[b % 31];
  return out.match(/.{4}/g)!.join('-');
}

export const inviteLink = (tableId: number, password: string): string => `${location.origin}/#room=${tableId}&key=${encodeURIComponent(password)}`;
/** The part after # never leaves the browser, so the password does not reach any server. */
export function readInvite(hash: string): { table: number; password: string } | null {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const table = Number(q.get('room')), password = q.get('key') ?? '';
  return Number.isSafeInteger(table) && table > 0 ? { table, password } : null;
}
