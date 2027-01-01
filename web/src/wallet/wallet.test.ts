import { describe, expect, it } from 'vitest';
import * as c from './codec';
import { openVault, sealVault, WrongPassword } from './vault';

const seed = new Uint8Array(32).map((_, i) => i);

describe('codec', () => {
  it('round-trips addresses and rejects a bad checksum', () => {
    const a = c.addressOf(seed);
    expect(a).toHaveLength(51);
    expect(c.encodeAddress(c.decodeAddress(a))).toBe(a);
    const flipped = a.slice(0, 10) + (a[10] === '0' ? '1' : '0') + a.slice(11);
    expect(c.isAddress(flipped)).toBe(false);
    expect(c.isAddress(a.toUpperCase())).toBe(false);
  });
  it('round-trips recovery keys and catches typos', () => {
    const k = c.encodeRecoveryKey(seed);
    expect(c.decodeRecoveryKey(k.match(/.{8}/g)!.join(' '))).toEqual(seed);
    expect(() => c.decodeRecoveryKey('f' + k.slice(1))).toThrow(/typo/);
    expect(() => c.decodeRecoveryKey(k.slice(1))).toThrow(/72/);
  });
  it('encodes big-endian integers exactly', () => {
    expect(c.toHex(new c.Writer().u8(7).u32(258).u64(2n ** 63n + 1n).str('hé').done())).toBe('07000001028000000000000001' + '00000003' + '68c3a9');
    expect(() => new c.Writer().u64(1n << 64n)).toThrow();
    expect(() => new c.Writer().u8(-1)).toThrow();
    expect(() => new c.Writer().u64(2 ** 60)).toThrow();
  });
});

describe('vault', () => {
  it('opens with the right password only', async () => {
    const v = await sealVault(seed, 'correct horse', 'Ivy', false, 1000);
    expect(JSON.stringify(v)).not.toContain(c.toHex(seed));
    expect(await openVault(v, 'correct horse')).toEqual(seed);
    await expect(openVault(v, 'wrong')).rejects.toBeInstanceOf(WrongPassword);
    await expect(openVault({ ...v, address: c.addressOf(new Uint8Array(32)) }, 'correct horse')).rejects.toBeInstanceOf(WrongPassword);
  });
});
