import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Train } from '../src/sim/train';
import { CAR_LENGTH, DAY_SECONDS } from '../src/sim/types';
import { Plane, Ship } from '../src/sim/traffic';
import { FREEZING } from '../src/sim/weather';
import { World } from '../src/sim/world';
import { CENTER, tilePieces } from '../src/world/rail';
import { nearestTile } from '../src/world/hexsphere';

function run(w: World, seconds: number, step = 1 / 20, each?: () => void): void {
  for (let t = 0; t < seconds; t += step) {
    w.tick(step);
    each?.();
  }
}

describe('自動經營的星球', () => {
  it('同一個種子產生相同的星球與初始路網', () => {
    const a = World.create('TEST01');
    const b = World.create('TEST01');
    expect(a.towns.map((t) => t.name)).toEqual(b.towns.map((t) => t.name));
    expect(a.net.edges()).toEqual(b.net.edges());
    expect([...a.stations.keys()]).toEqual([...b.stations.keys()]);
    expect(a.towns.length).toBeGreaterThanOrEqual(8);
  });

  it('開場就有路網、車站與列車，之後鐵道公司會自己延伸路線', () => {
    const w = World.create('RAIL42');
    expect(w.stations.size).toBeGreaterThanOrEqual(3);
    expect(w.trains.length).toBeGreaterThanOrEqual(1);
    const stations0 = w.stations.size;
    const edges0 = w.net.edges().length;
    run(w, DAY_SECONDS * 3, 0.1);
    expect(w.net.edges().length).toBeGreaterThan(edges0);
    expect(w.stations.size).toBeGreaterThan(stations0);
    expect(w.log.some((e) => e.text.includes('通車'))).toBe(true);
  });

  it('自動鋪設的軌道沒有急轉彎', () => {
    const w = World.create('CURVE1');
    run(w, DAY_SECONDS * 2, 0.1);
    for (const tile of w.net.tiles()) {
      const pieces = tilePieces(w.geo, w.net, tile);
      const deadEnds = pieces.filter(([, b]) => b === CENTER).length;
      if (w.net.connections(tile).length === 2) expect(deadEnds).toBe(0);
    }
  });

  it('列車在車站之間往返載客，車廂不會瞬移', () => {
    const w = World.create('RAIL42');
    for (const st of w.stations.values()) st.waiting = 30;
    const visited = new Map<number, Set<number>>();
    let maxJump = 0;
    let prev = new Map(w.trains.map((t) => [t.id, t.poses.map((p) => p.position.clone())]));
    run(w, 240, 1 / 60, () => {
      for (const tr of w.trains) {
        const before = prev.get(tr.id);
        if (before) tr.poses.forEach((p, k) => (maxJump = Math.max(maxJump, p.position.distanceTo(before[k]))));
        if (tr.state === 'dwell' && tr.station !== null) {
          if (!visited.has(tr.id)) visited.set(tr.id, new Set());
          visited.get(tr.id)!.add(tr.station);
        }
      }
      prev = new Map(w.trains.map((t) => [t.id, t.poses.map((p) => p.position.clone())]));
    });
    expect(w.stats.passengers).toBeGreaterThan(0);
    expect([...visited.values()].some((s) => s.size >= 2)).toBe(true);
    expect(maxJump).toBeLessThan(0.08);
  });

  it('放大後的長編組列車，車廂保持間距、不會疊在一起', () => {
    const w = World.create('RAIL42');
    const station = [...w.stations.keys()][0];
    const tr = new Train(9999, 'bullet', '測試列車', station);
    expect(tr.placeAt(w.geo, w.net, station)).toBe(true);
    w.trains.push(tr);
    let closest = Infinity;
    let moved = 0;
    run(w, 90, 1 / 30, () => {
      if (tr.state === 'moving') moved++;
      for (let i = 1; i < tr.poses.length; i++) closest = Math.min(closest, tr.poses[i].position.distanceTo(tr.poses[i - 1].position));
    });
    expect(moved).toBeGreaterThan(0);
    // 彎道上中心距會略短於車長加間距，但不該小於車長的九成
    expect(closest).toBeGreaterThan(CAR_LENGTH * 0.9);
  });

  it('存檔與讀檔後狀態一致', () => {
    const w = World.create('SAVE77');
    run(w, DAY_SECONDS * 1.5, 0.1);
    const data = JSON.parse(JSON.stringify(w.serialize()));
    const r = World.deserialize(data);
    expect(r.net.edges().length).toBe(w.net.edges().length);
    expect([...r.stations.keys()].sort()).toEqual([...w.stations.keys()].sort());
    expect(r.towns.map((t) => t.pop)).toEqual(w.towns.map((t) => Math.round(t.pop)));
    expect(r.traffic.airports.map((a) => a.tiles)).toEqual(w.traffic.airports.map((a) => a.tiles));
    expect(r.traffic.ports.map((p) => p.water)).toEqual(w.traffic.ports.map((p) => p.water));
    expect(r.traffic.canals.length).toBe(w.traffic.canals.length);
    expect(r.facilities.list.map((f) => f.tile)).toEqual(w.facilities.list.map((f) => f.tile));
    expect(r.trains.length).toBe(w.trains.length);
    // 讀檔後可以繼續運轉
    run(r, 20, 0.1);
  });
});

describe('微型天氣', () => {
  it('寒冷地區在風暴下積雪，回暖後融化', () => {
    const w = World.create('SNOWY1');
    const weather = w.weather;
    let cold = -1;
    let warm = -1;
    for (let i = 0; i < w.terrain.length; i++) {
      if (w.terrain[i].level < 0 || w.terrain[i].level > 3) continue;
      const t = weather.tileTemperature(i, w.time, w.sunDir);
      if (cold < 0 && t < FREEZING - 0.08) cold = i;
      if (warm < 0 && t > FREEZING + 0.3) warm = i;
    }
    expect(cold).toBeGreaterThanOrEqual(0);
    expect(warm).toBeGreaterThanOrEqual(0);
    weather.cells.length = 0;
    weather.cells.push({ id: 999, dir: w.sphere.tiles[cold].center.clone(), radius: 0.3, age: 50, life: 100, peak: 1, storm: true });
    weather.snow[cold] = 0;
    weather.snow[warm] = 1;
    // 讓雲團不要飄走
    const before = weather.snow[cold];
    for (let i = 0; i < 40; i++) {
      weather.cells[0].dir.copy(w.sphere.tiles[cold].center);
      weather.cells[0].age = 50;
      weather.tick(0.5, w.time, w.sunDir);
    }
    expect(weather.precip[cold]).toBeGreaterThan(0.5);
    expect(weather.snow[cold]).toBeGreaterThan(before + 0.3);
    expect(weather.snow[warm]).toBeLessThan(0.9);
  });

  it('風場有方向與強弱，風車跟著轉', () => {
    const w = World.create('WINDY1');
    run(w, 30, 0.1);
    const speeds = Array.from(w.weather.windSpeed);
    expect(Math.max(...speeds)).toBeGreaterThan(0.3);
    expect(Math.min(...speeds)).toBeLessThan(Math.max(...speeds));
    const mills = w.facilities.list.filter((f) => f.kind === 'windmill');
    expect(mills.length).toBeGreaterThan(0);
    for (const m of mills) {
      const target = w.weather.windSpeed[m.tile] * 2.1;
      expect(Math.abs(m.spin - target)).toBeLessThan(0.6);
    }
  });
});

describe('海空交通', () => {
  it('船隻只在水面與運河上航行', () => {
    const w = World.create('HARBOR');
    const ships = w.traffic.vehicles.filter((v): v is Ship => v instanceof Ship);
    expect(w.traffic.ports.length).toBeGreaterThanOrEqual(2);
    expect(ships.length).toBeGreaterThan(0);
    let moved = 0;
    const start = new Map(ships.map((s) => [s.id, s.position.clone()]));
    const dir = new Vector3();
    let offWater = 0;
    run(w, 150, 0.1, () => {
      for (const s of ships) {
        const t = nearestTile(w.sphere, dir.copy(s.position).normalize());
        const ok = w.traffic.isOpenWater(t) || w.canal[t] || w.sphere.tiles[t].neighbors.some((nb) => w.traffic.isOpenWater(nb) || w.canal[nb]);
        if (!ok) offWater++;
      }
    });
    for (const s of ships) if (s.position.distanceTo(start.get(s.id)!) > 0.3) moved++;
    expect(offWater).toBe(0);
    expect(moved).toBeGreaterThan(0);
  });

  it('飛機會起飛、巡航並降落在另一座機場', () => {
    const w = World.create('FLYER9');
    expect(w.traffic.airports.length).toBeGreaterThanOrEqual(2);
    const planes = w.traffic.vehicles.filter((v): v is Plane => v instanceof Plane);
    expect(planes.length).toBeGreaterThan(0);
    const phases = new Set<string>();
    let landedElsewhere = false;
    const homes = new Map(planes.map((p) => [p.id, p.from]));
    let maxAlt = 0;
    run(w, 200, 0.05, () => {
      for (const p of planes) {
        phases.add(p.phase);
        maxAlt = Math.max(maxAlt, p.alt);
        if (p.phase === 'parked' && p.from !== homes.get(p.id)) landedElsewhere = true;
      }
    });
    expect(phases.has('takeoff') && phases.has('cruise') && phases.has('landing')).toBe(true);
    expect(landedElsewhere).toBe(true);
    expect(maxAlt).toBeGreaterThan(1);
  });
});
