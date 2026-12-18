import { describe, expect, it } from 'vitest';
import { buildHexSphere, edgeMidpoint } from '../src/world/hexsphere';

describe('buildHexSphere', () => {
  it.each([1, 4, 12])('頻率 %i 產生 10n²+2 個地塊，12 個五邊形', (n) => {
    const s = buildHexSphere(n);
    expect(s.tiles.length).toBe(10 * n * n + 2);
    const pent = s.tiles.filter((t) => t.neighbors.length === 5).length;
    const hex = s.tiles.filter((t) => t.neighbors.length === 6).length;
    expect(pent).toBe(12);
    expect(pent + hex).toBe(s.tiles.length);
  });

  it('鄰接關係對稱，且共用邊的中點一致', () => {
    const s = buildHexSphere(8);
    for (const t of s.tiles) {
      for (const nb of t.neighbors) {
        expect(nb).toBeGreaterThanOrEqual(0);
        expect(s.tiles[nb].neighbors).toContain(t.id);
        const a = edgeMidpoint(t, nb);
        const b = edgeMidpoint(s.tiles[nb], t.id);
        expect(a.distanceTo(b)).toBeLessThan(1e-9);
      }
    }
  });

  it('角從外側看為逆時針排列', () => {
    const s = buildHexSphere(6);
    for (const t of s.tiles) {
      const c = t.center;
      for (let i = 0; i < t.corners.length; i++) {
        const a = t.corners[i].clone().sub(c);
        const b = t.corners[(i + 1) % t.corners.length].clone().sub(c);
        expect(a.cross(b).dot(c)).toBeGreaterThan(0);
      }
    }
  });
});
