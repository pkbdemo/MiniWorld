import { Vector3 } from 'three';
import { MinHeap } from '../core/heap';
import { createRng, hash01 } from '../core/rng';
import { BERTH_OFFSET, PLANET_RADIUS, levelHeight } from '../world/constants';
import { edgeMidpoint, nearestTile } from '../world/hexsphere';
import { RESERVE, townTier } from './types';
import type { World } from './world';

// ───────────────────────── 球面運動 ─────────────────────────

const _t = new Vector3();
const _d = new Vector3();

/** 沿大圓前進 angle 弧度；p 為單位方向，h 為切線方向（一起平行移動） */
export function moveAlong(p: Vector3, h: Vector3, angle: number): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  _t.copy(p).multiplyScalar(c).addScaledVector(h, s);
  h.multiplyScalar(c).addScaledVector(p, -s);
  p.copy(_t).normalize();
  h.addScaledVector(p, -h.dot(p)).normalize();
}

/** 把航向轉向目標（最多 maxTurn 弧度），回傳轉向前的夾角與實際轉了多少（有號） */
export function steer(p: Vector3, h: Vector3, target: Vector3, maxTurn: number): { angle: number; turned: number } {
  _d.copy(target).addScaledVector(p, -target.dot(p));
  if (_d.lengthSq() < 1e-12) return { angle: 0, turned: 0 };
  _d.normalize();
  const angle = Math.acos(Math.max(-1, Math.min(1, h.dot(_d))));
  _t.crossVectors(h, _d);
  const sign = _t.dot(p) >= 0 ? 1 : -1;
  const turn = Math.min(angle, maxTurn) * sign;
  h.applyAxisAngle(p, turn).addScaledVector(p, -h.dot(p)).normalize();
  return { angle, turned: turn };
}

/** 地面高度（相對海平面） */
export function groundHeight(world: World, tile: number): number {
  const t = world.terrain[tile];
  if (t.level < 0) return 0;
  return levelHeight(t.level);
}

// ───────────────────────── 設施資料 ─────────────────────────

export interface Airport {
  id: number;
  town: number;
  tiles: [number, number];
  /** 跑道起點、終點（單位方向） */
  start: Vector3;
  end: Vector3;
  /** 降落前的進場點 */
  approach: Vector3;
  ground: number;
  name: string;
}

export interface Port {
  id: number;
  town: number;
  land: number;
  water: number;
  /** 碼頭停泊點（單位方向） */
  berth: Vector3;
  name: string;
}

export interface Canal {
  /** 依序經過的陸地地塊 */
  tiles: number[];
  /** 兩端的水域地塊 */
  ends: [number, number];
}

export type VehicleKind = 'plane' | 'balloon' | 'airship' | 'ship';
export type ShipKind = 'ferry' | 'cargo' | 'sail';

export interface Vehicle {
  readonly id: number;
  readonly kind: VehicleKind;
  name: string;
  /** 世界座標 */
  readonly position: Vector3;
  /** 機首／船首方向 */
  readonly forward: Vector3;
  /** 機身上方（可含俯仰與側傾） */
  readonly up: Vector3;
  visible: boolean;
  speed: number;
  update(dt: number, world: World): void;
  status(world: World): string;
}

const APPROACH_DIST = 1.5;
const CRUISE_ALT = 1.55;

// ───────────────────────── 飛機 ─────────────────────────

type PlanePhase = 'parked' | 'takeoff' | 'cruise' | 'final' | 'landing' | 'turn' | 'taxi';

export class Plane implements Vehicle {
  readonly kind = 'plane';
  readonly position = new Vector3();
  readonly forward = new Vector3();
  readonly up = new Vector3();
  visible = true;
  speed = 0;
  phase: PlanePhase = 'parked';
  /** 單位方向與航向 */
  private p = new Vector3();
  private h = new Vector3();
  /** 海拔（相對海平面） */
  alt = 0;
  private climb = 0;
  private bank = 0;
  private timer: number;
  private turnLeft = 0;
  private afterTurn: PlanePhase = 'taxi';
  to: Airport | null = null;
  livery: number;

  constructor(
    readonly id: number,
    public name: string,
    public from: Airport,
    rng: () => number
  ) {
    this.livery = Math.floor(rng() * 4);
    this.timer = 1 + rng() * 10;
    this.park(from);
  }

  private park(a: Airport): void {
    this.from = a;
    this.to = null;
    this.p.copy(a.start);
    this.h.copy(a.end).addScaledVector(a.start, -a.end.dot(a.start)).normalize();
    this.alt = a.ground;
    this.speed = 0;
    this.phase = 'parked';
    this.pose();
  }

  update(dt: number, world: World): void {
    const R = PLANET_RADIUS;
    let turnRate = 0;
    const prevAlt = this.alt;
    switch (this.phase) {
      case 'parked': {
        this.timer -= dt;
        if (this.timer > 0) break;
        const dest = world.traffic.pickDestination(this.from, this);
        if (!dest) {
          this.timer = 4;
          break;
        }
        this.to = dest;
        this.phase = 'takeoff';
        break;
      }
      case 'takeoff': {
        const a = this.from;
        this.speed = Math.min(0.95, this.speed + 0.32 * dt);
        steer(this.p, this.h, a.end, 1.5 * dt);
        if (this.speed > 0.42) this.alt += (this.speed - 0.38) * 0.55 * dt;
        moveAlong(this.p, this.h, (this.speed * dt) / (R + this.alt));
        if (this.p.angleTo(a.start) >= a.start.angleTo(a.end)) this.phase = 'cruise';
        break;
      }
      case 'cruise': {
        const to = this.to!;
        const dist = this.p.angleTo(to.approach) * (R + this.alt);
        this.speed += (0.95 - this.speed) * Math.min(1, dt * 0.6);
        const r = steer(this.p, this.h, to.approach, 0.75 * dt);
        turnRate = r.turned / Math.max(dt, 1e-4);
        const target = Math.min(CRUISE_ALT, to.ground + 0.32 + dist * 0.3);
        this.alt += Math.max(-0.2 * dt, Math.min(0.22 * dt, target - this.alt));
        moveAlong(this.p, this.h, (this.speed * dt) / (R + this.alt));
        // 接近進場點，或已經在它附近繞圈時，切換到最後進場
        if (dist < 0.35 || (dist < 1.2 && r.angle > 1.7)) this.phase = 'final';
        break;
      }
      case 'final': {
        const to = this.to!;
        const dist = this.p.angleTo(to.start) * (R + this.alt);
        this.speed += (0.5 - this.speed) * Math.min(1, dt * 0.8);
        const r = steer(this.p, this.h, to.start, 2.4 * dt);
        turnRate = r.turned / Math.max(dt, 1e-4);
        const target = to.ground + 0.3 * Math.min(1, dist / APPROACH_DIST);
        this.alt += Math.max(-0.3 * dt, Math.min(0.3 * dt, target - this.alt));
        moveAlong(this.p, this.h, (this.speed * dt) / (R + this.alt));
        if (dist < Math.max(0.05, this.speed * dt * 1.5)) {
          this.p.copy(to.start);
          this.h.copy(to.end).addScaledVector(to.start, -to.end.dot(to.start)).normalize();
          this.alt = to.ground;
          this.phase = 'landing';
        }
        break;
      }
      case 'landing': {
        const to = this.to!;
        this.speed = Math.max(0.05, this.speed - 0.42 * dt);
        steer(this.p, this.h, to.end, 1.5 * dt);
        moveAlong(this.p, this.h, (this.speed * dt) / (R + this.alt));
        if (this.p.angleTo(to.start) >= to.start.angleTo(to.end) * 0.78) {
          this.speed = 0;
          this.phase = 'turn';
          this.turnLeft = Math.PI;
          this.afterTurn = 'taxi';
        }
        break;
      }
      case 'turn': {
        const step = Math.min(this.turnLeft, 1.4 * dt);
        this.h.applyAxisAngle(this.p, step);
        this.turnLeft -= step;
        if (this.turnLeft <= 1e-4) {
          if (this.afterTurn === 'taxi') this.phase = 'taxi';
          else {
            this.park(this.to ?? this.from);
            this.timer = 4 + hash01(this.id, Math.floor(world.time)) * 8;
          }
        }
        break;
      }
      case 'taxi': {
        const to = this.to!;
        this.speed = 0.06;
        steer(this.p, this.h, to.start, 2 * dt);
        moveAlong(this.p, this.h, (this.speed * dt) / (R + this.alt));
        if (this.p.angleTo(to.start) * R < 0.012) {
          this.p.copy(to.start);
          this.speed = 0;
          this.phase = 'turn';
          this.turnLeft = Math.PI;
          this.afterTurn = 'parked';
        }
        break;
      }
    }
    this.climb += ((this.alt - prevAlt) / Math.max(dt, 1e-4) - this.climb) * Math.min(1, dt * 3);
    this.bank += (Math.max(-0.6, Math.min(0.6, turnRate * 0.9)) - this.bank) * Math.min(1, dt * 3);
    this.pose();
  }

  private pose(): void {
    this.position.copy(this.p).multiplyScalar(PLANET_RADIUS + this.alt + 0.012);
    const pitch = this.speed > 0.05 ? Math.atan2(this.climb, Math.max(0.2, this.speed)) : 0;
    this.forward.copy(this.h).multiplyScalar(Math.cos(pitch)).addScaledVector(this.p, Math.sin(pitch)).normalize();
    this.up.copy(this.p).multiplyScalar(Math.cos(pitch)).addScaledVector(this.h, -Math.sin(pitch));
    // 轉彎時側傾
    this.up.applyAxisAngle(this.forward, -this.bank).normalize();
  }

  status(world: World): string {
    const to = this.to ? world.towns[this.to.town].name : '';
    switch (this.phase) {
      case 'parked':
        return `停在${world.towns[this.from.town].name}機場`;
      case 'takeoff':
        return `從${world.towns[this.from.town].name}起飛`;
      case 'cruise':
        return `飛往${to}`;
      case 'final':
        return `進場降落${to}`;
      default:
        return `在${to}機場滑行`;
    }
  }
}

// ───────────────────────── 熱氣球 ─────────────────────────

type BalloonPhase = 'inflate' | 'ascend' | 'drift' | 'descend' | 'deflate' | 'rest';

export class Balloon implements Vehicle {
  readonly kind = 'balloon';
  readonly position = new Vector3();
  readonly forward = new Vector3();
  readonly up = new Vector3();
  visible = true;
  speed = 0;
  phase: BalloonPhase = 'rest';
  /** 球皮充氣程度 0~1 */
  inflation = 0;
  private p = new Vector3();
  alt = 0;
  private cruise = 0.5;
  private timer = 0;
  private bob = 0;
  readonly velocity = new Vector3();
  pattern: number;

  constructor(
    readonly id: number,
    public name: string,
    rng: () => number,
    world: World
  ) {
    this.pattern = Math.floor(rng() * 5);
    this.bob = rng() * 10;
    this.relaunch(world, rng() * 0.5, rng);
  }

  private relaunch(world: World, progress: number, rng: () => number = Math.random): void {
    const towns = world.towns;
    if (towns.length === 0) return;
    const town = towns[Math.floor(rng() * towns.length) % towns.length];
    const tile = town.tiles[Math.floor(rng() * town.tiles.length) % town.tiles.length];
    const tiles = world.sphere.tiles;
    const nb = tiles[tile].neighbors[Math.floor(rng() * tiles[tile].neighbors.length)];
    this.p.copy(tiles[tile].center).lerp(tiles[nb].center, 0.45).normalize();
    this.alt = groundHeight(world, tile);
    this.cruise = this.alt + 0.42 + rng() * 0.3;
    this.inflation = 0;
    this.phase = 'inflate';
    this.timer = 4;
    // 開場時讓一部分氣球已經在空中
    if (progress > 0.2) {
      this.inflation = 1;
      this.alt = this.cruise;
      this.phase = 'drift';
      this.timer = 40 + rng() * 80;
    }
    this.pose();
  }

  update(dt: number, world: World): void {
    const w = world.weather.windAt(this.p, world.time, _t);
    const height = this.alt;
    // 越高風越大；地面上不移動
    const k = this.phase === 'drift' || this.phase === 'ascend' || this.phase === 'descend' ? 0.0042 * Math.min(1, height * 2 + 0.3) : 0;
    this.velocity.copy(w).multiplyScalar(k * PLANET_RADIUS);
    const v = w.length() * k;
    if (v > 1e-7) {
      const axis = _d.crossVectors(this.p, w).normalize();
      this.p.applyAxisAngle(axis, v * dt).normalize();
    }
    this.speed = v * PLANET_RADIUS;
    this.bob += dt;
    const under = nearestTile(world.sphere, this.p);
    const ground = groundHeight(world, under);
    switch (this.phase) {
      case 'inflate':
        this.inflation = Math.min(1, this.inflation + dt / 4);
        this.timer -= dt;
        if (this.timer <= 0) this.phase = 'ascend';
        break;
      case 'ascend':
        this.alt += 0.08 * dt;
        if (this.alt >= this.cruise) {
          this.phase = 'drift';
          this.timer = 60 + hash01(this.id, Math.floor(world.time)) * 70;
        }
        break;
      case 'drift': {
        const target = Math.max(this.cruise, ground + 0.4) + Math.sin(this.bob * 0.7) * 0.03;
        this.alt += (target - this.alt) * Math.min(1, dt * 0.5);
        this.timer -= dt;
        const terr = world.terrain[under];
        const landable = terr.level >= 0 && terr.level <= 3 && terr.biome !== 'ice';
        if (this.timer <= 0 && (landable || this.timer < -90)) this.phase = 'descend';
        break;
      }
      case 'descend':
        this.alt -= 0.06 * dt;
        if (this.alt <= ground) {
          this.alt = ground;
          this.phase = 'deflate';
        }
        break;
      case 'deflate':
        this.inflation = Math.max(0, this.inflation - dt / 4);
        if (this.inflation <= 0) {
          this.phase = 'rest';
          this.timer = 8 + hash01(this.id, Math.floor(world.time), 3) * 20;
        }
        break;
      case 'rest':
        this.timer -= dt;
        if (this.timer <= 0) this.relaunch(world, 0);
        break;
    }
    this.visible = this.phase !== 'rest';
    this.pose();
  }

  private pose(): void {
    this.position.copy(this.p).multiplyScalar(PLANET_RADIUS + this.alt);
    this.up.copy(this.p);
    this.forward.set(this.p.y, -this.p.x, 0.3).addScaledVector(this.p, -0.3 * this.p.z).projectOnPlane(this.p).normalize();
  }

  status(world: World): string {
    const town = world.nearestTown(this.p);
    const where = town ? `${town.name}附近` : '';
    switch (this.phase) {
      case 'inflate':
        return `在${where}充氣準備升空`;
      case 'ascend':
        return '緩緩升空';
      case 'drift':
        return `隨風飄過${where}`;
      case 'descend':
        return `在${where}降落`;
      default:
        return '收起球皮';
    }
  }
}

// ───────────────────────── 飛船 ─────────────────────────

export class Airship implements Vehicle {
  readonly kind = 'airship';
  readonly position = new Vector3();
  readonly forward = new Vector3();
  readonly up = new Vector3();
  visible = true;
  speed = 0;
  private p = new Vector3();
  private h = new Vector3();
  private alt: number;
  private leg = 0;
  private hover = 0;
  private bob = 0;
  /** 依序巡航的城鎮 */
  readonly route: number[];

  constructor(
    readonly id: number,
    public name: string,
    route: number[],
    world: World,
    rng: () => number
  ) {
    this.route = route;
    const start = world.sphere.tiles[world.towns[route[0]].center].center;
    this.p.copy(start);
    this.h.set(rng() - 0.5, rng() - 0.5, rng() - 0.5).projectOnPlane(this.p).normalize();
    this.alt = 1.05 + rng() * 0.2;
    this.leg = 1 % route.length;
    this.bob = rng() * 10;
    this.pose();
  }

  get target(): number {
    return this.route[this.leg];
  }

  update(dt: number, world: World): void {
    const town = world.towns[this.target];
    if (!town) return;
    const goal = world.sphere.tiles[town.center].center;
    const dist = this.p.angleTo(goal) * (PLANET_RADIUS + this.alt);
    this.bob += dt;
    if (this.hover > 0) {
      this.hover -= dt;
      this.speed += (0 - this.speed) * Math.min(1, dt);
      this.h.applyAxisAngle(this.p, 0.08 * dt);
      if (this.hover <= 0) this.leg = (this.leg + 1) % this.route.length;
    } else {
      const slow = Math.min(1, dist / 0.8);
      this.speed += (0.14 * Math.max(0.25, slow) - this.speed) * Math.min(1, dt * 0.6);
      steer(this.p, this.h, goal, 0.28 * dt);
      if (dist < 0.12) this.hover = 6;
    }
    moveAlong(this.p, this.h, (this.speed * dt) / (PLANET_RADIUS + this.alt));
    this.pose();
  }

  private pose(): void {
    const a = this.alt + Math.sin(this.bob * 0.6) * 0.02;
    this.position.copy(this.p).multiplyScalar(PLANET_RADIUS + a);
    this.forward.copy(this.h);
    this.up.copy(this.p).addScaledVector(this.h, Math.sin(this.bob * 0.6 + 1) * 0.03).normalize();
  }

  status(world: World): string {
    const name = world.towns[this.target]?.name ?? '';
    return this.hover > 0 ? `在${name}上空盤旋` : `巡航前往${name}`;
  }
}

// ───────────────────────── 船隻 ─────────────────────────

export class Ship implements Vehicle {
  readonly kind = 'ship';
  readonly position = new Vector3();
  readonly forward = new Vector3();
  readonly up = new Vector3();
  visible = true;
  speed = 0;
  path: Vector3[] = [];
  private cum: number[] = [];
  private s = 0;
  private timer: number;
  /** 目前停靠或前往的港口 */
  port: Port | null;
  dest: Port | null = null;
  /** 帆船漫遊的目的地格 */
  private wanderTile = -1;
  /** 目前所在的水域格 */
  tile: number;
  private bob: number;

  constructor(
    readonly id: number,
    public name: string,
    readonly shipKind: ShipKind,
    start: { port: Port | null; tile: number },
    rng: () => number
  ) {
    this.port = start.port;
    this.tile = start.tile;
    this.timer = 1 + rng() * 6;
    this.bob = rng() * 10;
  }

  get maxSpeed(): number {
    return this.shipKind === 'ferry' ? 0.2 : this.shipKind === 'cargo' ? 0.13 : 0.1;
  }

  place(world: World): void {
    const p = this.port ? this.port.berth : world.sphere.tiles[this.tile].center;
    this.position.copy(p).multiplyScalar(PLANET_RADIUS + world.traffic.waterLevel(this.tile));
    const out = world.sphere.tiles[this.tile].center.clone().sub(p);
    this.forward.copy(out.lengthSq() > 1e-10 ? out : new Vector3(1, 0, 0)).projectOnPlane(p).normalize();
    this.up.copy(p).normalize();
  }

  update(dt: number, world: World): void {
    this.bob += dt;
    if (this.path.length < 2) {
      this.timer -= dt;
      if (this.timer > 0) return;
      this.plan(world);
      return;
    }
    const total = this.cum[this.cum.length - 1];
    const remain = total - this.s;
    let vmax = this.maxSpeed;
    if (this.shipKind === 'sail') {
      const ws = world.weather.windSpeed[this.tile] ?? 0.5;
      vmax = 0.05 + 0.07 * Math.min(1.6, ws);
    }
    const target = Math.min(vmax, Math.sqrt(Math.max(0, 2 * 0.05 * remain)) + 0.01);
    this.speed += Math.max(-0.08 * dt, Math.min(0.04 * dt, target - this.speed));
    this.s = Math.min(total, this.s + this.speed * dt);
    this.sample(world);
    if (remain < 1e-3) {
      this.path = [];
      this.speed = 0;
      this.port = this.dest;
      this.dest = null;
      this.timer = this.shipKind === 'sail' ? 3 + hash01(this.id, Math.floor(world.time)) * 6 : 5 + hash01(this.id, Math.floor(world.time)) * 4;
    }
  }

  private sample(world: World): void {
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < this.s) i++;
    const a = this.path[i - 1];
    const b = this.path[i];
    const seg = this.cum[i] - this.cum[i - 1];
    const f = seg > 1e-9 ? (this.s - this.cum[i - 1]) / seg : 0;
    this.position.copy(a).lerp(b, f);
    const up = _t.copy(this.position).normalize();
    const look = this.path[Math.min(this.path.length - 1, i + 1)];
    _d.copy(b).sub(a).lerp(look.clone().sub(b), Math.max(0, f - 0.5));
    if (_d.lengthSq() > 1e-12) this.forward.copy(_d).projectOnPlane(up).normalize();
    // 輕微的浪湧搖晃
    this.up.copy(up).addScaledVector(this.forward, Math.sin(this.bob * 1.3) * 0.03);
    const side = _d.crossVectors(this.forward, up);
    this.up.addScaledVector(side, Math.sin(this.bob * 0.9 + 1) * 0.04).normalize();
    this.tile = world.traffic.waterTileNear(this.position, this.tile);
  }

  private plan(world: World): void {
    const tr = world.traffic;
    let goalTile: number;
    let endPoint: Vector3;
    if (this.shipKind === 'sail') {
      goalTile = tr.randomWaterNear(this.tile, 9, this.id + Math.floor(world.time));
      if (goalTile < 0) {
        this.timer = 6;
        return;
      }
      this.dest = null;
      this.wanderTile = goalTile;
      endPoint = world.sphere.tiles[goalTile].center;
    } else {
      const dest = tr.pickPort(this.port, this.tile, this.id + Math.floor(world.time));
      if (!dest) {
        this.timer = 8;
        return;
      }
      this.dest = dest;
      goalTile = dest.water;
      endPoint = dest.berth;
    }
    const tiles = tr.waterPath(this.tile, goalTile);
    if (!tiles) {
      this.timer = 6;
      return;
    }
    const pts: Vector3[] = [];
    const lvl = (t: number) => PLANET_RADIUS + tr.waterLevel(t);
    pts.push(this.position.clone());
    for (let k = 1; k < tiles.length; k++) pts.push(world.sphere.tiles[tiles[k]].center.clone().multiplyScalar(lvl(tiles[k])));
    pts.push(endPoint.clone().multiplyScalar(lvl(goalTile)));
    this.path = chaikin(pts, 2);
    this.cum = [0];
    for (let k = 1; k < this.path.length; k++) this.cum.push(this.cum[k - 1] + this.path[k].distanceTo(this.path[k - 1]));
    this.s = 0;
    this.port = null;
    if (this.cum[this.cum.length - 1] < 0.02) this.path = [];
  }

  status(world: World): string {
    const label = this.shipKind === 'ferry' ? '渡輪' : this.shipKind === 'cargo' ? '貨船' : '帆船';
    if (this.path.length >= 2) {
      if (this.dest) return `${label}駛向${world.towns[this.dest.town].name}港`;
      return world.traffic.onCanal(this.tile) ? `${label}穿過運河` : `${label}沿岸航行`;
    }
    if (this.port) return `${label}停靠${world.towns[this.port.town].name}港`;
    return `${label}在海上歇息`;
  }

  get wander(): number {
    return this.wanderTile;
  }
}

/** Chaikin 折線平滑（保留兩端點） */
function chaikin(points: Vector3[], iterations: number): Vector3[] {
  let pts = points;
  for (let it = 0; it < iterations; it++) {
    if (pts.length < 3) return pts;
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (i > 0) out.push(a.clone().lerp(b, 0.25));
      if (i < pts.length - 2) out.push(a.clone().lerp(b, 0.75));
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

// ───────────────────────── 交通總管 ─────────────────────────

const SHIP_NAMES = ['海鷗號', '白浪號', '珊瑚號', '藍帆號', '燈塔號', '潮聲號', '星魚號', '海豚號', '貝殼號', '晨潮號', '浮雲號', '月灣號'];
const PLANE_NAMES = ['銀翼', '雲雀', '藍鵲', '晴空', '流星', '白鷺', '飛燕', '晨星'];
const BALLOON_NAMES = ['蒲公英', '棉花糖', '橘子汽水', '彩虹糖', '薄荷糖', '小紅莓'];
const AIRSHIP_NAMES = ['雲鯨號', '夢想號'];

/** 機場、港口、運河，以及在天空與海上移動的交通工具。 */
export class Traffic {
  airports: Airport[] = [];
  ports: Port[] = [];
  canals: Canal[] = [];
  vehicles: Vehicle[] = [];
  /** 每個水域格所屬的連通水域；非水域為 -1 */
  waterComp: Int32Array;
  private compSize: number[] = [];
  /** 運河地塊的連接 */
  private canalLinks = new Map<number, number[]>();
  private seq = 1;
  private rng: () => number;

  constructor(private world: World) {
    this.rng = createRng(`${world.seed}:traffic`);
    this.waterComp = new Int32Array(world.sphere.tiles.length).fill(-1);
    this.computeWater();
  }

  // ───── 水域 ─────

  isOpenWater(tile: number): boolean {
    const t = this.world.terrain[tile];
    return t.level < 0 && t.biome !== 'ice';
  }

  onCanal(tile: number): boolean {
    return this.world.canal[tile] === 1;
  }

  /** 水面高度（相對海平面） */
  waterLevel(tile: number): number {
    return this.onCanal(tile) ? levelHeight(0) + 0.006 : 0;
  }

  private waterNeighbors(tile: number): number[] {
    const out: number[] = [];
    const links = this.canalLinks.get(tile);
    if (links) out.push(...links);
    if (this.onCanal(tile)) return out;
    for (const nb of this.world.sphere.tiles[tile].neighbors) if (this.isOpenWater(nb)) out.push(nb);
    return out;
  }

  computeWater(): void {
    const N = this.world.sphere.tiles.length;
    this.waterComp.fill(-1);
    this.compSize = [];
    for (let i = 0; i < N; i++) {
      if (this.waterComp[i] >= 0) continue;
      if (!this.isOpenWater(i) && !this.onCanal(i)) continue;
      const id = this.compSize.length;
      let size = 0;
      const stack = [i];
      this.waterComp[i] = id;
      while (stack.length) {
        const t = stack.pop()!;
        size++;
        for (const nb of this.waterNeighbors(t)) {
          if (this.waterComp[nb] < 0) {
            this.waterComp[nb] = id;
            stack.push(nb);
          }
        }
      }
      this.compSize.push(size);
    }
  }

  /** 水上 A*：淺海比深海便宜，船會沿著海岸線走 */
  waterPath(start: number, goal: number): number[] | null {
    if (start === goal) return [start];
    if (this.waterComp[start] < 0 || this.waterComp[start] !== this.waterComp[goal]) return null;
    const tiles = this.world.sphere.tiles;
    const g = new Map<number, number>([[start, 0]]);
    const came = new Map<number, number>();
    const heap = new MinHeap<number>();
    const goalC = tiles[goal].center;
    const spacing = this.world.geo.tileSpacing / PLANET_RADIUS;
    heap.push(start, 0);
    let guard = 0;
    while (heap.size > 0 && guard++ < 20000) {
      const t = heap.pop()!;
      if (t === goal) break;
      const gt = g.get(t)!;
      for (const nb of this.waterNeighbors(t)) {
        const terr = this.world.terrain[nb];
        const cost = this.onCanal(nb) ? 1.05 : terr.level === -1 ? 1 : 1.4;
        const ng = gt + cost;
        if (ng < (g.get(nb) ?? Infinity)) {
          g.set(nb, ng);
          came.set(nb, t);
          heap.push(nb, ng + tiles[nb].center.angleTo(goalC) / spacing);
        }
      }
    }
    if (!came.has(goal)) return null;
    const path = [goal];
    let cur = goal;
    while (cur !== start) {
      cur = came.get(cur)!;
      path.push(cur);
    }
    return path.reverse();
  }

  /** 在 from 附近 BFS 選一個水域格（帆船漫遊用） */
  randomWaterNear(from: number, maxSteps: number, salt: number): number {
    const seen = new Map<number, number>([[from, 0]]);
    const queue = [from];
    const ring: number[] = [];
    for (let h = 0; h < queue.length; h++) {
      const t = queue[h];
      const d = seen.get(t)!;
      if (d >= 4 && this.isOpenWater(t) && this.world.terrain[t].level === -1) ring.push(t);
      if (d >= maxSteps) continue;
      for (const nb of this.waterNeighbors(t)) {
        if (!seen.has(nb)) {
          seen.set(nb, d + 1);
          queue.push(nb);
        }
      }
    }
    if (ring.length === 0) return -1;
    return ring[Math.floor(hash01(salt, from) * ring.length) % ring.length];
  }

  /** 從某位置找最近的水域格（沿目前格往鄰格爬） */
  waterTileNear(pos: Vector3, current: number): number {
    const tiles = this.world.sphere.tiles;
    const dir = _d.copy(pos).normalize();
    let best = current;
    let bestDot = tiles[current].center.dot(dir);
    for (let iter = 0; iter < 4; iter++) {
      let improved = false;
      for (const nb of this.waterNeighbors(best)) {
        const d = tiles[nb].center.dot(dir);
        if (d > bestDot) {
          bestDot = d;
          best = nb;
          improved = true;
        }
      }
      if (!improved) break;
    }
    return best;
  }

  /** 兩水域格之間的航行步數（超過 limit 就回傳 limit） */
  private waterSteps(a: number, b: number, limit: number): number {
    const dist = new Map<number, number>([[a, 0]]);
    const queue = [a];
    for (let h = 0; h < queue.length; h++) {
      const t = queue[h];
      const d = dist.get(t)!;
      if (t === b) return d;
      if (d >= limit) continue;
      for (const nb of this.waterNeighbors(t)) {
        if (!dist.has(nb)) {
          dist.set(nb, d + 1);
          queue.push(nb);
        }
      }
    }
    return limit;
  }

  // ───── 運河 ─────

  /** 在狹窄地峽開鑿運河：連接兩片水域，或大幅縮短航程 */
  buildCanals(max: number): void {
    const w = this.world;
    const tiles = w.sphere.tiles;
    const eligible = (t: number) => {
      const terr = w.terrain[t];
      if (terr.level !== 0 || terr.biome === 'ice' || terr.biome === 'snow') return false;
      if (w.tileTown[t] >= 0 || w.reserved[t] !== RESERVE.none || w.canal[t] || w.net.hasTrack(t)) return false;
      // 不能貼著既有運河
      return !tiles[t].neighbors.some((nb) => w.canal[nb]);
    };
    const coastalTowns = (comp: number) => w.towns.filter((town) => town.tiles.some((t) => tiles[t].neighbors.some((nb) => this.waterComp[nb] === comp))).length;
    for (let n = 0; n < max; n++) {
      let best: { path: number[]; a: number; b: number; score: number } | null = null;
      for (let t = 0; t < tiles.length; t++) {
        if (!eligible(t)) continue;
        const aWater = tiles[t].neighbors.find((nb) => this.isOpenWater(nb) && this.compSize[this.waterComp[nb]] >= 8);
        if (aWater === undefined) continue;
        const compA = this.waterComp[aWater];
        // 地峽 BFS（最多 3 格）
        const parent = new Map<number, number>([[t, -1]]);
        let frontier = [t];
        for (let depth = 0; depth < 3 && frontier.length; depth++) {
          const next: number[] = [];
          for (const u of frontier) {
            const bWater = tiles[u].neighbors.find(
              (nb) => this.isOpenWater(nb) && nb !== aWater && !tiles[aWater].neighbors.includes(nb) && this.compSize[this.waterComp[nb]] >= 8
            );
            if (bWater !== undefined) {
              const compB = this.waterComp[bWater];
              const path: number[] = [];
              for (let x = u; x !== -1; x = parent.get(x)!) path.unshift(x);
              let score: number;
              if (compB !== compA) score = 100 + (coastalTowns(compA) > 0 && coastalTowns(compB) > 0 ? 60 : 0);
              else {
                const gain = this.waterSteps(aWater, bWater, 40) - path.length - 1;
                score = gain >= 14 ? 40 + gain : -1;
              }
              score -= path.length * 6 - hash01(t, u) * 3;
              if (score > 0 && (!best || score > best.score)) best = { path, a: aWater, b: bWater, score };
            }
            for (const nb of tiles[u].neighbors) {
              if (!parent.has(nb) && eligible(nb)) {
                parent.set(nb, u);
                next.push(nb);
              }
            }
          }
          frontier = next;
        }
      }
      if (!best) return;
      this.addCanal(best.path, best.a, best.b);
    }
  }

  addCanal(path: number[], a: number, b: number): void {
    const w = this.world;
    for (const t of path) {
      w.canal[t] = 1;
      w.trees[t] = 0;
    }
    const seq = [a, ...path, b];
    for (let i = 0; i < seq.length; i++) {
      const links: number[] = [];
      if (i > 0) links.push(seq[i - 1]);
      if (i < seq.length - 1) links.push(seq[i + 1]);
      const existing = this.canalLinks.get(seq[i]) ?? [];
      this.canalLinks.set(seq[i], [...new Set([...existing, ...links])]);
    }
    this.canals.push({ tiles: path, ends: [a, b] });
    this.computeWater();
  }

  // ───── 機場與港口 ─────

  /** 城鎮周邊兩格內的空地，依與城鎮的距離排序 */
  private ringAround(townId: number, maxDist: number): { tile: number; dist: number }[] {
    const w = this.world;
    const town = w.towns[townId];
    const seen = new Map<number, number>();
    let frontier = [...town.tiles];
    for (const t of frontier) seen.set(t, 0);
    const out: { tile: number; dist: number }[] = [];
    for (let d = 1; d <= maxDist; d++) {
      const next: number[] = [];
      for (const t of frontier) {
        for (const nb of w.sphere.tiles[t].neighbors) {
          if (seen.has(nb)) continue;
          seen.set(nb, d);
          next.push(nb);
          out.push({ tile: nb, dist: d });
        }
      }
      frontier = next;
    }
    return out;
  }

  private freeGround(t: number): boolean {
    const w = this.world;
    const terr = w.terrain[t];
    return (
      terr.level >= 0 &&
      terr.level <= 2 &&
      terr.biome !== 'ice' &&
      terr.biome !== 'snow' &&
      w.tileTown[t] < 0 &&
      w.reserved[t] === RESERVE.none &&
      !w.canal[t] &&
      !w.net.hasTrack(t) &&
      !w.sphere.tiles[t].neighbors.some((nb) => w.stations.has(nb))
    );
  }

  placeAirport(townId: number): Airport | null {
    const w = this.world;
    if (this.airports.some((a) => a.town === townId)) return null;
    const tiles = w.sphere.tiles;
    let best: { a: number; b: number; score: number } | null = null;
    for (const { tile, dist } of this.ringAround(townId, 2)) {
      if (!this.freeGround(tile)) continue;
      for (const nb of tiles[tile].neighbors) {
        if (!this.freeGround(nb) || w.terrain[nb].level !== w.terrain[tile].level) continue;
        const lvl = w.terrain[tile].level;
        // 跑道周圍不要有高山
        const rough = [...tiles[tile].neighbors, ...tiles[nb].neighbors].reduce((s, x) => s + Math.max(0, w.terrain[x].level - lvl), 0);
        const score = dist * 1.2 + rough * 0.8 + hash01(tile, nb) * 0.3;
        if (!best || score < best.score) best = { a: tile, b: nb, score };
      }
    }
    if (!best) return null;
    return this.placeAirportAt(townId, best.a, best.b);
  }

  placePort(townId: number): Port | null {
    const w = this.world;
    if (this.ports.some((p) => p.town === townId)) return null;
    const town = w.towns[townId];
    const tiles = w.sphere.tiles;
    let best: { land: number; water: number; score: number } | null = null;
    for (const land of town.tiles) {
      for (const nb of tiles[land].neighbors) {
        if (!this.isOpenWater(nb) || w.reserved[nb] !== RESERVE.none || w.net.hasTrack(nb)) continue;
        if (this.compSize[this.waterComp[nb]] < 6) continue;
        const score = (w.terrain[nb].level === -1 ? 0 : 1) + tiles[land].center.angleTo(tiles[town.center].center) * 4 + hash01(land, nb) * 0.2;
        if (!best || score < best.score) best = { land, water: nb, score };
      }
    }
    if (!best) return null;
    w.reserved[best.water] = RESERVE.port;
    const mid = edgeMidpoint(tiles[best.land], best.water);
    const port: Port = {
      id: this.ports.length,
      town: townId,
      land: best.land,
      water: best.water,
      berth: mid.clone().lerp(tiles[best.water].center, BERTH_OFFSET).normalize(),
      name: `${town.name}港`,
    };
    this.ports.push(port);
    return port;
  }

  /** 依城鎮規模開設機場與港口；回傳是否有新設施 */
  expand(initial: boolean): boolean {
    const w = this.world;
    let changed = false;
    // 港口：所有臨海城鎮
    for (const town of w.towns) {
      const port = this.placePort(town.id);
      if (port) {
        changed = true;
        if (!initial) w.addLog(`${port.name}啟用，渡輪開始停靠。`, 'good');
      }
    }
    // 機場：開場時最大的幾座城鎮，之後每座「鎮」以上的城鎮
    const ranked = [...w.towns].sort((a, b) => b.pop - a.pop);
    const initialCount = Math.max(2, Math.min(4, Math.round(w.towns.length / 4)));
    for (const town of ranked) {
      if (this.airports.some((a) => a.town === town.id)) continue;
      const wants = initial ? this.airports.length < initialCount : townTier(town.pop) >= 1;
      if (!wants) continue;
      const ap = this.placeAirport(town.id);
      if (ap) {
        changed = true;
        if (!initial) w.addLog(`${ap.name}開航，天空多了一條航線。`, 'good');
      }
    }
    if (changed) this.populate();
    return changed;
  }

  // ───── 交通工具 ─────

  /** 依設施數量補足交通工具 */
  populate(): void {
    const w = this.world;
    const rng = this.rng;
    const count = (k: VehicleKind) => this.vehicles.filter((v) => v.kind === k).length;
    // 飛機
    const planeTarget = this.airports.length >= 2 ? Math.min(8, this.airports.length + 1) : 0;
    while (count('plane') < planeTarget) {
      const n = count('plane');
      const home = this.airports[n % this.airports.length];
      this.vehicles.push(new Plane(this.seq++, `${PLANE_NAMES[n % PLANE_NAMES.length]} ${101 + n} 班機`, home, rng));
    }
    // 熱氣球
    while (count('balloon') < Math.min(6, Math.max(3, Math.round(w.towns.length / 2.5)))) {
      const n = count('balloon');
      this.vehicles.push(new Balloon(this.seq++, `熱氣球「${BALLOON_NAMES[n % BALLOON_NAMES.length]}」`, rng, w));
    }
    // 飛船：巡迴最大的幾座城鎮
    const shipTarget = w.towns.length >= 4 ? (w.towns.length >= 11 ? 2 : 1) : 0;
    while (count('airship') < shipTarget) {
      const n = count('airship');
      const route = this.spreadTowns(4, n);
      if (route.length < 2) break;
      this.vehicles.push(new Airship(this.seq++, AIRSHIP_NAMES[n % AIRSHIP_NAMES.length], route, w, rng));
    }
    // 船隻：同一水域有兩座以上港口才有渡輪與貨船
    const byComp = new Map<number, Port[]>();
    for (const p of this.ports) {
      const c = this.waterComp[p.water];
      byComp.set(c, [...(byComp.get(c) ?? []), p]);
    }
    const ships = () => this.vehicles.filter((v): v is Ship => v instanceof Ship);
    for (const [comp, ports] of byComp) {
      const inComp = (k: ShipKind) => ships().filter((s) => s.shipKind === k && this.waterComp[s.tile] === comp).length;
      if (ports.length >= 2) {
        while (inComp('ferry') < Math.min(3, ports.length - 1) && ships().length < 14) this.addShip('ferry', ports[inComp('ferry') % ports.length]);
        while (inComp('cargo') < (ports.length >= 3 ? 2 : 1) && ships().length < 14) this.addShip('cargo', ports[(inComp('cargo') + 1) % ports.length]);
      }
      while (inComp('sail') < Math.min(2, ports.length) && ships().length < 16) this.addShip('sail', ports[inComp('sail') % ports.length]);
    }
  }

  private addShip(kind: ShipKind, port: Port): void {
    const n = this.vehicles.filter((v) => v.kind === 'ship').length;
    const ship = new Ship(this.seq++, SHIP_NAMES[n % SHIP_NAMES.length], kind, { port, tile: port.water }, this.rng);
    ship.place(this.world);
    this.vehicles.push(ship);
  }

  /** 挑出彼此分散的 k 座城鎮（飛船航線） */
  private spreadTowns(k: number, salt: number): number[] {
    const w = this.world;
    const tiles = w.sphere.tiles;
    const ranked = [...w.towns].sort((a, b) => b.pop - a.pop || a.id - b.id);
    if (ranked.length === 0) return [];
    const start = ranked[salt % ranked.length];
    const chosen = [start.id];
    while (chosen.length < Math.min(k, ranked.length)) {
      let best = -1;
      let bestScore = -Infinity;
      for (const t of ranked) {
        if (chosen.includes(t.id)) continue;
        const c = tiles[t.center].center;
        // 不要太遠（飛船很慢），也不要太近
        const d = Math.min(...chosen.map((id) => tiles[w.towns[id].center].center.angleTo(c)));
        const score = -Math.abs(d - 0.7) + t.pop / 20000;
        if (score > bestScore) {
          bestScore = score;
          best = t.id;
        }
      }
      if (best < 0) break;
      chosen.push(best);
    }
    // 依最近鄰排成一圈
    const loop = [chosen[0]];
    const rest = chosen.slice(1);
    while (rest.length) {
      const last = tiles[w.towns[loop[loop.length - 1]].center].center;
      rest.sort((a, b) => tiles[w.towns[a].center].center.angleTo(last) - tiles[w.towns[b].center].center.angleTo(last));
      loop.push(rest.shift()!);
    }
    return loop;
  }

  pickDestination(from: Airport, plane: Plane): Airport | null {
    const others = this.airports.filter((a) => a !== from);
    if (others.length === 0) return null;
    // 越大的城市越常有航班；同一架飛機會輪流飛不同航線
    const w = this.world;
    const weights = others.map((a) => Math.sqrt(w.towns[a.town].pop));
    const total = weights.reduce((s, x) => s + x, 0);
    let r = hash01(plane.id, Math.floor(w.time * 10)) * total;
    for (let i = 0; i < others.length; i++) {
      r -= weights[i];
      if (r <= 0) return others[i];
    }
    return others[others.length - 1];
  }

  pickPort(current: Port | null, tile: number, salt: number): Port | null {
    const comp = this.waterComp[tile];
    const options = this.ports.filter((p) => p !== current && this.waterComp[p.water] === comp);
    if (options.length === 0) return null;
    return options[Math.floor(hash01(salt, tile) * options.length) % options.length];
  }

  tick(dt: number): void {
    const steps = Math.max(1, Math.ceil(dt / 0.1));
    const sub = dt / steps;
    for (let s = 0; s < steps; s++) for (const v of this.vehicles) v.update(sub, this.world);
  }

  vehicle(id: number): Vehicle | undefined {
    return this.vehicles.find((v) => v.id === id);
  }

  // ───── 存檔 ─────

  serialize(): TrafficSave {
    return {
      canals: this.canals.map((c) => ({ tiles: c.tiles, ends: c.ends })),
      airports: this.airports.map((a) => ({ town: a.town, tiles: a.tiles })),
      ports: this.ports.map((p) => ({ town: p.town, land: p.land, water: p.water })),
    };
  }

  restore(data: TrafficSave): void {
    const w = this.world;
    for (const c of data.canals) this.addCanal(c.tiles, c.ends[0], c.ends[1]);
    for (const a of data.airports) {
      // 重新以相同地塊建立機場
      for (const t of a.tiles) w.reserved[t] = RESERVE.none;
      this.placeAirportAt(a.town, a.tiles[0], a.tiles[1]);
    }
    for (const p of data.ports) {
      if (!this.isOpenWater(p.water)) continue;
      w.reserved[p.water] = RESERVE.port;
      const mid = edgeMidpoint(w.sphere.tiles[p.land], p.water);
      this.ports.push({
        id: this.ports.length,
        town: p.town,
        land: p.land,
        water: p.water,
        berth: mid.clone().lerp(w.sphere.tiles[p.water].center, BERTH_OFFSET).normalize(),
        name: `${w.towns[p.town]?.name ?? ''}港`,
      });
    }
    this.populate();
  }

  private placeAirportAt(townId: number, a: number, b: number): Airport | null {
    const w = this.world;
    const tiles = w.sphere.tiles;
    if (!tiles[a]?.neighbors.includes(b) || !w.towns[townId]) return null;
    const ca = tiles[a].center;
    const cb = tiles[b].center;
    const dir = cb.clone().sub(ca);
    const start = ca.clone().addScaledVector(dir, -0.32).normalize();
    const end = cb.clone().addScaledVector(dir, 0.32).normalize();
    const back = start.clone().sub(end).projectOnPlane(start).normalize();
    const approach = start.clone();
    moveAlong(approach, back, APPROACH_DIST / PLANET_RADIUS);
    for (const t of [a, b]) {
      w.reserved[t] = RESERVE.airport;
      w.trees[t] = 0;
    }
    const ap: Airport = { id: this.airports.length, town: townId, tiles: [a, b], start, end, approach, ground: levelHeight(w.terrain[a].level), name: `${w.towns[townId].name}機場` };
    this.airports.push(ap);
    return ap;
  }
}

export interface TrafficSave {
  canals: { tiles: number[]; ends: [number, number] }[];
  airports: { town: number; tiles: [number, number] }[];
  ports: { town: number; land: number; water: number }[];
}
