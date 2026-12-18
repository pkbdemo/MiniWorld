import { describe, expect, it } from 'vitest';
import { planTrack } from '../src/sim/pathfind';
import { World } from '../src/sim/world';
import { CENTER, tilePieces } from '../src/world/rail';

function freeNeighbor(w: World, town: number): number {
  const t = w.towns[town];
  for (const tile of t.tiles) {
    for (const nb of w.sphere.tiles[tile].neighbors) {
      if (w.tileTown[nb] < 0 && w.geo.kind(nb) === 'ground') return nb;
    }
  }
  throw new Error('no free tile');
}

/** 找一對能用鐵軌相連的城鎮，回傳鋪好軌道的起終點 */
function connectTwoTowns(w: World): [number, number] {
  for (let a = 0; a < w.towns.length; a++) {
    for (let b = a + 1; b < w.towns.length; b++) {
      const s = freeNeighbor(w, a);
      const e = freeNeighbor(w, b);
      const plan = planTrack(w.geo, w.net, s, e, w.isTrackBlocked);
      if (plan && plan.cost < 900 && plan.tiles.length > 6) {
        expect(w.buildTrack(plan).ok).toBe(true);
        return [s, e];
      }
    }
  }
  throw new Error('no connectable towns');
}

describe('World', () => {
  it('同一個種子產生相同的星球', () => {
    const a = World.create('TEST01');
    const b = World.create('TEST01');
    expect(a.towns.map((t) => t.name)).toEqual(b.towns.map((t) => t.name));
    expect(a.terrain.map((t) => t.level)).toEqual(b.terrain.map((t) => t.level));
    expect(a.towns.length).toBeGreaterThanOrEqual(8);
  });

  it('自動尋路的軌道沒有急轉彎', () => {
    const w = World.create('CURVE1');
    connectTwoTowns(w);
    for (const tile of w.net.tiles()) {
      const pieces = tilePieces(w.geo, w.net, tile);
      const deadEnds = pieces.filter(([, b]) => b === CENTER).length;
      // 路線中途的地塊都應該能平順通過
      if (w.net.connections(tile).length === 2) expect(deadEnds).toBe(0);
    }
  });

  it('列車在兩站之間往返、載客並賺錢，車廂不會瞬移', () => {
    const w = World.create('RAIL42');
    const [s, e] = connectTwoTowns(w);
    expect(w.buildStation(s).ok).toBe(true);
    expect(w.buildStation(e).ok).toBe(true);
    for (const st of w.stations.values()) st.waiting = 30;
    expect(w.buyTrain(s, 'steam').ok).toBe(true);
    const train = w.trains[0];
    const moneyAfterBuild = w.money;
    let prev = train.poses.map((p) => p.position.clone());
    let maxJump = 0;
    const visited = new Set<number>();
    for (let i = 0; i < 60 * 240; i++) {
      w.tick(1 / 60);
      train.poses.forEach((p, k) => {
        maxJump = Math.max(maxJump, p.position.distanceTo(prev[k]));
      });
      prev = train.poses.map((p) => p.position.clone());
      if (train.state === 'dwell' && train.station !== null) visited.add(train.station);
    }
    expect(visited.has(s) && visited.has(e)).toBe(true);
    expect(w.stats.passengers).toBeGreaterThan(0);
    expect(w.money).toBeGreaterThan(moneyAfterBuild);
    expect(maxJump).toBeLessThan(0.08);
  });

  it('存檔與讀檔後狀態一致', () => {
    const w = World.create('SAVE77');
    const [s, e] = connectTwoTowns(w);
    w.buildStation(s);
    w.buildStation(e);
    w.buyTrain(s, 'steam');
    for (let i = 0; i < 600; i++) w.tick(1 / 30);
    const data = JSON.parse(JSON.stringify(w.serialize()));
    const r = World.deserialize(data);
    expect(r.net.edges()).toEqual(w.net.edges());
    expect([...r.stations.keys()].sort()).toEqual([...w.stations.keys()].sort());
    expect(r.trains.length).toBe(1);
    expect(r.towns.map((t) => t.tiles)).toEqual(w.towns.map((t) => t.tiles));
    expect(r.money).toBe(Math.round(w.money));
  });

  it('拆除鐵軌會讓壓在上面的列車收回並退款', () => {
    const w = World.create('DEMO99');
    const [s, e] = connectTwoTowns(w);
    w.buildStation(s);
    w.buildStation(e);
    w.buyTrain(s, 'steam');
    const before = w.money;
    expect(w.demolish(s).ok).toBe(true); // 先拆車站
    expect(w.stations.has(s)).toBe(false);
    expect(w.demolish(s).ok).toBe(true); // 再拆軌道，列車壓在上面
    expect(w.trains.length).toBe(0);
    expect(w.money).toBeGreaterThan(before);
  });
});

describe('路網分岔', () => {
  it('Y 字形路網上的多列車能到達每一座車站且不瞬移', () => {
    const w = World.create('JUNC05');
    w.money = 1e6;
    const [s, e] = connectTwoTowns(w);
    // 從主線中段拉一條支線到第三座城鎮
    const main = planTrack(w.geo, w.net, s, e)!.tiles;
    const mid = main[Math.floor(main.length / 2)];
    let third = -1;
    for (let t = 0; t < w.towns.length && third < 0; t++) {
      const cand = freeNeighbor(w, t);
      if (cand === s || cand === e || w.net.hasTrack(cand)) continue;
      const plan = planTrack(w.geo, w.net, mid, cand, w.isTrackBlocked);
      if (plan && plan.tiles.length > 5 && plan.tiles.length < 40) {
        w.buildTrack(plan);
        third = cand;
      }
    }
    expect(third).toBeGreaterThanOrEqual(0);
    for (const t of [s, e, third]) expect(w.buildStation(t).ok).toBe(true);
    expect(w.buyTrain(s, 'steam').ok).toBe(true);
    expect(w.buyTrain(third, 'steam').ok).toBe(true);
    const visited = new Map<number, Set<number>>();
    let prev = w.trains.map((tr) => tr.poses.map((p) => p.position.clone()));
    let maxJump = 0;
    for (let i = 0; i < 60 * 400; i++) {
      w.tick(1 / 60);
      w.trains.forEach((tr, k) => {
        tr.poses.forEach((p, c) => (maxJump = Math.max(maxJump, p.position.distanceTo(prev[k][c]))));
        if (tr.state === 'dwell' && tr.station !== null) {
          if (!visited.has(tr.id)) visited.set(tr.id, new Set());
          visited.get(tr.id)!.add(tr.station);
        }
      });
      prev = w.trains.map((tr) => tr.poses.map((p) => p.position.clone()));
    }
    expect(maxJump).toBeLessThan(0.08);
    // 列車在分岔路網上應該輪流跑遍三座車站（必要時在車站折返）
    expect(visited.size).toBe(2);
    for (const set of visited.values()) expect(set.size).toBe(3);
  });
});
