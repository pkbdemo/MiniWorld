import { Vector3 } from 'three';
import { hash01, hashString } from '../core/rng';
import { RESERVE, townTier } from './types';
import type { World } from './world';

export type FacilityKind = 'windmill' | 'turbine' | 'waterwheel' | 'factory';

export const FACILITY_LABEL: Record<FacilityKind, string> = {
  windmill: '風車磨坊',
  turbine: '風力發電機',
  waterwheel: '水車',
  factory: '工廠',
};

export interface Facility {
  id: number;
  kind: FacilityKind;
  tile: number;
  town: number;
  /** 轉子角度（弧度） */
  rotor: number;
  /** 轉速（弧度／秒） */
  spin: number;
  /** 風車機艙朝向（迎風，世界座標切線） */
  facing: Vector3;
  /** 水車：朝向水面的方向；工廠：煙囪位置偏移用 */
  waterDir: Vector3;
  /** 工廠產能 0~1（決定煙量） */
  output: number;
}

const _w = new Vector3();

/**
 * 會動的設施：風車隨風速轉動、轉向迎風；水車隨雨後水量加快；
 * 工廠白天、城鎮繁忙時煙囪冒出更多煙。
 */
export class Facilities {
  list: Facility[] = [];
  private seq = 1;

  constructor(private world: World) {}

  at(tile: number): Facility | undefined {
    return this.list.find((f) => f.tile === tile);
  }

  /** 每座城鎮應有的設施數量 */
  private wanted(townId: number): Record<FacilityKind, number> {
    const w = this.world;
    const tier = townTier(w.towns[townId].pop);
    // 開場時最大的兩座城鎮已經有工廠
    const rank = [...w.towns].sort((a, b) => b.pop - a.pop || a.id - b.id).findIndex((t) => t.id === townId);
    return {
      windmill: tier >= 1 ? 2 : 1,
      turbine: tier >= 3 ? 3 : tier >= 2 ? 2 : 0,
      waterwheel: hash01(townId, hashString(w.seed)) < 0.45 || tier >= 2 ? 1 : 0,
      factory: Math.min(2, Math.max(tier, rank < 2 ? 1 : 0)),
    };
  }

  /** 為城鎮補足設施；回傳是否有新增 */
  expand(initial: boolean): boolean {
    const w = this.world;
    let changed = false;
    for (const town of w.towns) {
      const want = this.wanted(town.id);
      for (const kind of ['factory', 'waterwheel', 'windmill', 'turbine'] as FacilityKind[]) {
        let have = this.list.filter((f) => f.town === town.id && f.kind === kind).length;
        while (have < want[kind]) {
          const tile = this.site(town.id, kind);
          if (tile < 0) break;
          this.add(kind, tile, town.id);
          have++;
          changed = true;
          if (!initial && (kind === 'factory' || kind === 'turbine') && have === 1) {
            w.addLog(kind === 'factory' ? `${town.name}蓋了第一座工廠，煙囪開始冒煙。` : `${town.name}郊外立起了風力發電機。`, 'info');
          }
        }
      }
    }
    return changed;
  }

  add(kind: FacilityKind, tile: number, town: number): Facility {
    const w = this.world;
    const tiles = w.sphere.tiles;
    const c = tiles[tile].center;
    const water = tiles[tile].neighbors.find((nb) => w.traffic.isOpenWater(nb) || w.canal[nb]);
    const waterDir = water !== undefined ? tiles[water].center.clone().sub(c).projectOnPlane(c).normalize() : new Vector3(c.y, -c.x, 0).normalize();
    const f: Facility = {
      id: this.seq++,
      kind,
      tile,
      town,
      rotor: hash01(tile, 7) * Math.PI * 2,
      spin: 0,
      facing: waterDir.clone(),
      waterDir,
      output: 0.5,
    };
    w.reserved[tile] = RESERVE.facility;
    w.trees[tile] = 0;
    this.list.push(f);
    return f;
  }

  private site(townId: number, kind: FacilityKind): number {
    const w = this.world;
    const tiles = w.sphere.tiles;
    const town = w.towns[townId];
    const dist = new Map<number, number>();
    for (const t of town.tiles) dist.set(t, 0);
    let frontier = [...town.tiles];
    let best = -1;
    let bestScore = Infinity;
    for (let d = 1; d <= 2; d++) {
      const next: number[] = [];
      for (const t of frontier) {
        for (const nb of tiles[t].neighbors) {
          if (dist.has(nb)) continue;
          dist.set(nb, d);
          next.push(nb);
          const score = this.score(nb, kind, d);
          if (score < bestScore) {
            bestScore = score;
            best = nb;
          }
        }
      }
      frontier = next;
    }
    return Number.isFinite(bestScore) ? best : -1;
  }

  private score(tile: number, kind: FacilityKind, dist: number): number {
    const w = this.world;
    const terr = w.terrain[tile];
    if (terr.level < 0 || terr.level > 3 || terr.biome === 'snow' || terr.biome === 'ice' || terr.biome === 'rock') return Infinity;
    if (w.tileTown[tile] >= 0 || w.reserved[tile] !== RESERVE.none || w.canal[tile] || w.net.hasTrack(tile) || w.stations.has(tile)) return Infinity;
    const nbs = w.sphere.tiles[tile].neighbors;
    const h = hash01(tile, kind.length, 91) * 0.4;
    switch (kind) {
      case 'windmill':
        // 偏好高處與開闊的草地
        return dist * 0.6 - terr.level * 0.5 + (terr.biome === 'forest' ? 0.8 : 0) + h;
      case 'turbine':
        return dist * 0.3 - terr.level * 0.8 + h;
      case 'waterwheel': {
        if (terr.level > 1) return Infinity;
        const nearWater = nbs.some((nb) => (w.traffic.isOpenWater(nb) && w.terrain[nb].level === -1) || w.canal[nb]);
        return nearWater ? dist + h : Infinity;
      }
      case 'factory': {
        if (dist > 1) return Infinity;
        // 工廠蓋在鐵路旁
        const rail = nbs.some((nb) => w.net.hasTrack(nb));
        return (rail ? 0 : 1) + h;
      }
    }
  }

  update(dt: number): void {
    const w = this.world;
    const weather = w.weather;
    const tiles = w.sphere.tiles;
    for (const f of this.list) {
      const c = tiles[f.tile].center;
      let target = 0;
      switch (f.kind) {
        case 'windmill':
        case 'turbine': {
          const ws = weather.windSpeed[f.tile];
          target = f.kind === 'windmill' ? ws * 2.1 : ws < 0.12 ? 0 : Math.min(2.6, ws * 1.7);
          _w.set(weather.wind[f.tile * 3], weather.wind[f.tile * 3 + 1], weather.wind[f.tile * 3 + 2]);
          if (_w.lengthSq() > 1e-4) {
            // 轉子面向風吹來的方向
            _w.negate().projectOnPlane(c).normalize();
            f.facing.lerp(_w, Math.min(1, dt * 0.35)).projectOnPlane(c).normalize();
          }
          break;
        }
        case 'waterwheel': {
          let rain = weather.precip[f.tile];
          for (const nb of tiles[f.tile].neighbors) rain = Math.max(rain, weather.precip[nb]);
          const flow = 0.4 + rain * 1.6 + weather.wet[f.tile] * 0.6;
          target = flow * 0.9;
          break;
        }
        case 'factory': {
          const town = w.towns[f.town];
          const demand = Math.max(30, town.pop * 0.05);
          const busy = Math.min(1, (town.lastActivity + town.activity) / demand);
          const day = c.dot(w.sunDir) > -0.05 ? 1 : 0.35;
          f.output += ((0.3 + busy * 0.7) * day - f.output) * Math.min(1, dt * 0.2);
          target = 0;
          break;
        }
      }
      f.spin += (target - f.spin) * Math.min(1, dt * 0.6);
      f.rotor = (f.rotor + f.spin * dt) % (Math.PI * 2);
    }
  }

  serialize(): { kind: FacilityKind; tile: number; town: number }[] {
    return this.list.map((f) => ({ kind: f.kind, tile: f.tile, town: f.town }));
  }

  restore(data: { kind: FacilityKind; tile: number; town: number }[]): void {
    for (const f of data) {
      if (!this.world.towns[f.town] || this.world.reserved[f.tile] !== RESERVE.none) continue;
      this.add(f.kind, f.tile, f.town);
    }
  }
}
