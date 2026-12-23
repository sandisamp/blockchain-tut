// The seed at rest: PBKDF2-SHA256 -> AES-256-GCM, kept in localStorage. Never leaves the browser.
import { addressOf, fromHex, toHex } from './codec';

const KEY = 'p2pchip.vault.v1';
const TAB_KEY = 'p2pchip.tab.v1';
export const ITERATIONS = 600_000;

export interface Vault { v: 1; address: string; name: string; salt: string; iv: string; ct: string; iterations: number; backedUp: boolean }

export class WrongPassword extends Error { constructor() { super('That password does not open this account'); } }

export const cryptoAvailable = (): boolean => typeof crypto !== 'undefined' && !!crypto.subtle;

function requireCrypto(): void {
  if (!cryptoAvailable()) throw new Error('Secure key storage needs an https:// address or localhost.');
}

const buf = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: buf(salt), iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const aad = (address: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(`p2pchip/vault/v1/${address}`);

export const newSeed = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

export async function sealVault(seed: Uint8Array, password: string, name: string, backedUp: boolean, iterations = ITERATIONS): Promise<Vault> {
  requireCrypto();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const address = addressOf(seed);
  const key = await deriveKey(password, salt, iterations);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(address) }, key, buf(seed));
  return { v: 1, address, name, salt: toHex(salt), iv: toHex(iv), ct: toHex(new Uint8Array(ct)), iterations, backedUp };
}

export async function openVault(vault: Vault, password: string): Promise<Uint8Array> {
  requireCrypto();
  const key = await deriveKey(password, fromHex(vault.salt), vault.iterations);
  let seed: Uint8Array;
  try {
    seed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(fromHex(vault.iv)), additionalData: aad(vault.address) }, key, buf(fromHex(vault.ct))));
  } catch { throw new WrongPassword(); }
  if (addressOf(seed) !== vault.address) throw new Error('The stored account is damaged. Import your recovery key instead.');
  return seed;
}

export function loadVault(): Vault | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Vault | null;
    return v && v.v === 1 && typeof v.ct === 'string' && typeof v.address === 'string' ? v : null;
  } catch { return null; }
}
export const saveVault = (v: Vault): void => localStorage.setItem(KEY, JSON.stringify(v));
export function removeVault(): void { localStorage.removeItem(KEY); forgetTab(); }

// Opt-in: keeps the decrypted seed for this tab only, until it closes.
export const rememberInTab = (seed: Uint8Array): void => sessionStorage.setItem(TAB_KEY, toHex(seed));
export const forgetTab = (): void => sessionStorage.removeItem(TAB_KEY);
export function seedFromTab(vault: Vault): Uint8Array | null {
  try {
    const hex = sessionStorage.getItem(TAB_KEY);
    if (!hex) return null;
    const seed = fromHex(hex);
    return seed.length === 32 && addressOf(seed) === vault.address ? seed : null;
  } catch { return null; }
}
