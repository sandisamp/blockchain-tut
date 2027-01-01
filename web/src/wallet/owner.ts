// Claiming the game: the owner's email and the setup code together make a key (crypto/owner.go).
// Neither leaves the browser; only a signature for one address does.
import * as ed from '@noble/ed25519';
import { decodeAddress, publicKey, tagged, toHex, Writer } from './codec';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const normalEmail = (email: string): Uint8Array => utf8(email.trim().toLowerCase());

export const ownerEmailHash = (email: string): string => toHex(tagged('p2pchip/ownermail/v1', normalEmail(email)));
export const ownerClaimSeed = (email: string, code: string): Uint8Array =>
  tagged('p2pchip/ownerkey/v1', normalEmail(email), new Uint8Array(1), utf8(code.toUpperCase().replace(/[^A-Z2-7]/g, '')));
export const opensOwner = (claimSeed: Uint8Array, ownerKey: string): boolean => toHex(publicKey(claimSeed)) === ownerKey;
export const signOwnerClaim = (claimSeed: Uint8Array, chainId: string, address: string): Uint8Array =>
  ed.sign(tagged('p2pchip/ownerclaim/v1', new Writer().str(chainId).raw(decodeAddress(address)).done()), claimSeed);
