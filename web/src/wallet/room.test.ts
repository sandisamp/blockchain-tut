import { describe, expect, it } from 'vitest';
import { publicKey, toHex } from './codec';
import { deriveRoomSeed, makeRoom, openRoom, readInvite, roomPassword, suggestPassword } from './room';

describe('private rooms', () => {
  it('opens only with the right password', async () => {
    const room = await makeRoom('open sesame');
    expect(await openRoom(room, 'open sesamf')).toBe(false);
    expect(await openRoom(room, ' open sesame ')).toBe(true);
    expect(roomPassword(room)).toBe('open sesame');
  });
  it('gives different keys for different salts', async () => {
    const [a, b] = await Promise.all(['00', '01'].map((s) => deriveRoomSeed('same words', s.repeat(16), 1000)));
    expect(toHex(publicKey(a!))).not.toBe(toHex(publicKey(b!)));
  });
  it('suggests distinct readable passwords', () => {
    const all = new Set(Array.from({ length: 200 }, suggestPassword));
    expect(all.size).toBe(200);
    for (const p of all) expect(p).toMatch(/^[a-hj-km-np-z2-9]{4}(-[a-hj-km-np-z2-9]{4}){2}$/);
  });
  it('reads invites', () => {
    expect(readInvite('#room=7&key=a%26b%20c')).toEqual({ table: 7, password: 'a&b c' });
    for (const bad of ['', '#', '#room=x', '#room=-1&key=a', '#room=1.5']) expect(readInvite(bad)).toBeNull();
  });
});
