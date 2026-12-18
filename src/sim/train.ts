import { Vector3 } from 'three';
import { CENTER, samplePiece, type Piece, type RailGeometry, type RailNetwork } from '../world/rail';
import { routeOnTrack } from './pathfind';
import { CAR_GAP, CAR_LENGTH, DWELL_SECONDS, TRAIN_SPECS, type TrainKind } from './types';

export type TrainState = 'dwell' | 'moving' | 'idle';

export interface CarPose {
  position: Vector3;
  /** 行進方向 */
  forward: Vector3;
  /** 在隧道內（不顯示） */
  hidden: boolean;
}

const ACCEL = 0.35;
const BRAKE = 0.45;

/**
 * 列車：以「軌道段佇列」描述車身所佔據與即將行駛的軌道。
 * head 是車頭距離佇列起點的長度；車廂依序排在車頭後方。
 * 折返時整個佇列反轉，車尾變成新的車頭，所以任何路網形狀都不會瞬移。
 */
export class Train {
  pieces: Piece[] = [];
  head = 0;
  speed = 0;
  state: TrainState = 'dwell';
  dwellLeft = DWELL_SECONDS;
  stopAt: number | null = null;
  destination: number | null = null;
  /** 目前停靠（或最後離開）的車站 */
  station: number | null;
  passengers = 0;
  tripTiles = 0;
  lastVisit = new Map<number, number>();
  /** 每節車廂的姿態（每次 update 後更新） */
  readonly poses: CarPose[];
  /** 車頭目前所在地塊 */
  headTile = -1;
  /**
   * 折返後為 true：實體車廂順序不變（火車頭留在原地、改為推進運轉），
   * poses[0] 永遠是火車頭。
   */
  flipped = false;

  constructor(
    readonly id: number,
    readonly kind: TrainKind,
    public name: string,
    station: number
  ) {
    this.station = station;
    this.poses = Array.from({ length: TRAIN_SPECS[kind].cars }, () => ({
      position: new Vector3(),
      forward: new Vector3(1, 0, 0),
      hidden: false,
    }));
  }

  get spec() {
    return TRAIN_SPECS[this.kind];
  }

  get bodyLength(): number {
    const n = this.spec.cars;
    return n * CAR_LENGTH + (n - 1) * CAR_GAP;
  }

  totalLength(): number {
    let s = 0;
    for (const p of this.pieces) s += p.length;
    return s;
  }

  /**
   * 把列車放在車站中心，車身沿軌道往後延伸。
   * 回傳 false 表示該車站沒有軌道。
   */
  placeAt(geo: RailGeometry, net: RailNetwork, station: number): boolean {
    const conns = net.connections(station);
    if (conns.length === 0) return false;
    // 選擇後方能容納最長車身的方向
    let best: { back: Piece[]; first: Piece; len: number } | null = null;
    for (const c of conns) {
      const ahead = conns.find((x) => x !== c && geo.canTurn(station, c, x)) ?? CENTER;
      const first = geo.piece(station, c, ahead);
      const back = walkBack(geo, net, station, c, this.bodyLength + 0.3);
      const len = back.reduce((s, p) => s + p.length, 0);
      if (!best || len > best.len) best = { back, first, len };
    }
    if (!best) return false;
    this.pieces = [...best.back, best.first];
    const firstLen = best.first.to === CENTER ? best.first.length : best.first.length / 2;
    this.head = best.len + firstLen;
    this.station = station;
    this.state = 'dwell';
    this.dwellLeft = DWELL_SECONDS * 0.5;
    this.speed = 0;
    this.stopAt = null;
    this.updatePoses();
    return true;
  }

  /** 佇列反轉：車尾成為車頭 */
  reverse(geo: RailGeometry): void {
    const total = this.totalLength();
    const tail = this.head - this.bodyLength;
    this.pieces = this.pieces.reverse().map((p) => geo.piece(p.tile, p.to, p.from));
    this.head = total - tail;
    this.flipped = !this.flipped;
    this.updatePoses();
  }

  /** 丟掉車尾後方已經用不到的軌道段 */
  private trimBehind(): void {
    while (this.pieces.length > 1) {
      const len = this.pieces[0].length;
      if (len >= this.head - this.bodyLength - 0.25) break;
      this.pieces.shift();
      this.head -= len;
      if (this.stopAt !== null) this.stopAt -= len;
    }
  }

  /** 車頭所在的軌道段索引與段內距離 */
  private locate(d: number): [number, number] {
    let acc = 0;
    for (let i = 0; i < this.pieces.length; i++) {
      const len = this.pieces[i].length;
      if (d <= acc + len || i === this.pieces.length - 1) return [i, d - acc];
      acc += len;
    }
    return [0, 0];
  }

  /** 把車頭所在段之後的計畫段全部移除（準備重新規劃） */
  private truncateAhead(): void {
    const [i] = this.locate(this.head);
    this.pieces.length = i + 1;
  }

  /**
   * 試著規劃前往 goals 中任一車站的路線。
   * 會比較「直接前進」與「原地折返」兩種方式，取較短者。
   */
  planRoute(geo: RailGeometry, net: RailNetwork, goals: Set<number>): number | null {
    this.truncateAhead();
    const forward = this.searchFrom(geo, net, this.pieces[this.pieces.length - 1], goals, true);
    const backward = this.searchFrom(geo, net, geo.piece(this.pieces[0].tile, this.pieces[0].to, this.pieces[0].from), goals, false);
    let route = forward;
    let reversing = false;
    if (backward && (!forward || backward.cost + 1 < forward.cost)) {
      route = backward;
      reversing = true;
    }
    if (!route) return null;
    if (reversing) this.reverse(geo);
    if (route.replaceLast) this.pieces[this.pieces.length - 1] = route.replaceLast;
    const startOffset = this.totalLength();
    let offset = startOffset;
    const tiles = route.tiles;
    let last = this.pieces[this.pieces.length - 1];
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const from = last.tile;
      let to: number;
      if (i < tiles.length - 1) to = tiles[i + 1];
      else to = net.connections(t).find((x) => x !== from && geo.canTurn(t, from, x)) ?? CENTER;
      const p = geo.piece(t, from, to);
      this.pieces.push(p);
      if (i === tiles.length - 1) this.stopAt = offset + (to === CENTER ? p.length : p.length / 2);
      offset += p.length;
      last = p;
    }
    const dest = tiles[tiles.length - 1];
    this.destination = dest;
    return dest;
  }

  private searchFrom(
    geo: RailGeometry,
    net: RailNetwork,
    last: Piece,
    goals: Set<number>,
    allowRedirect: boolean
  ): { tiles: number[]; cost: number; replaceLast?: Piece } | null {
    let best: { tiles: number[]; cost: number; replaceLast?: Piece } | null = null;
    // 車頭停在路口中心時，允許改走另一條出口（小幅修正最後一段）
    const exits: number[] = [];
    if (allowRedirect && last.from !== CENTER) {
      for (const x of net.connections(last.tile)) {
        if (x !== last.from && geo.canTurn(last.tile, last.from, x)) exits.push(x);
      }
    }
    if (exits.length === 0 && last.to !== CENTER) exits.push(last.to);
    for (const exit of exits) {
      if (!net.isConnected(last.tile, exit)) continue;
      const path = routeOnTrack(geo, net, exit, last.tile, goals);
      if (!path) continue;
      const cost = path.length;
      if (!best || cost < best.cost) {
        best = {
          tiles: path,
          cost,
          replaceLast: exit !== last.to ? geo.piece(last.tile, last.from, exit) : undefined,
        };
      }
    }
    return best;
  }

  /** 推進列車；回傳是否在這一步抵達目的地 */
  advance(dt: number): boolean {
    if (this.state !== 'moving' || this.stopAt === null) return false;
    const vmax = this.spec.speed;
    const remain = this.stopAt - this.head;
    const brakeSpeed = Math.sqrt(Math.max(0, 2 * BRAKE * remain));
    const target = Math.min(vmax, brakeSpeed);
    if (this.speed < target) this.speed = Math.min(target, this.speed + ACCEL * dt);
    else this.speed = target;
    this.speed = Math.max(this.speed, Math.min(0.04, remain / Math.max(dt, 1e-3)));
    const prevTile = this.headTile;
    this.head = Math.min(this.stopAt, this.head + this.speed * dt);
    this.trimBehind();
    this.updatePoses();
    if (this.headTile !== prevTile) this.tripTiles++;
    if (this.stopAt - this.head < 1e-4) {
      this.speed = 0;
      this.head = this.stopAt;
      this.stopAt = null;
      return true;
    }
    return false;
  }

  updatePoses(): void {
    const half = CAR_LENGTH / 2;
    const a = new Vector3();
    const b = new Vector3();
    const n = this.poses.length;
    for (let i = 0; i < n; i++) {
      const center = this.head - half - i * (CAR_LENGTH + CAR_GAP);
      // 用前後轉向架的位置決定車廂朝向，彎道上看起來更自然
      const hidA = this.sampleAt(center + half * 0.7, a);
      const hidB = this.sampleAt(center - half * 0.7, b);
      const pose = this.poses[this.flipped ? n - 1 - i : i];
      pose.position.copy(a).add(b).multiplyScalar(0.5);
      if (this.flipped) pose.forward.copy(b).sub(a);
      else pose.forward.copy(a).sub(b);
      if (pose.forward.lengthSq() < 1e-10) pose.forward.set(1, 0, 0);
      pose.forward.normalize();
      pose.hidden = hidA && hidB;
    }
    const [i] = this.locate(this.head);
    this.headTile = this.pieces[i]?.tile ?? -1;
  }

  private sampleAt(d: number, out: Vector3): boolean {
    const [i, s] = this.locate(Math.max(0, d));
    const p = this.pieces[i];
    if (!p) return false;
    return samplePiece(p, s, out);
  }

  /** 是否佔用某地塊（拆除軌道時判斷） */
  occupies(tile: number): boolean {
    return this.pieces.some((p) => p.tile === tile);
  }

  /** 計畫路線是否仍然存在於路網上 */
  routeValid(net: RailNetwork): boolean {
    for (const p of this.pieces) {
      if (p.from !== -1 && !net.isConnected(p.tile, p.from)) return false;
      if (p.to !== -1 && !net.isConnected(p.tile, p.to)) return false;
    }
    return true;
  }
}

/** 從 station 沿著 via 方向往回走，收集足以容納車身的軌道段（順序為由遠到近） */
function walkBack(geo: RailGeometry, net: RailNetwork, station: number, via: number, need: number): Piece[] {
  const out: Piece[] = [];
  let len = 0;
  let cur = via;
  let towards = station;
  for (let guard = 0; guard < 12 && len < need; guard++) {
    // cur 是要往回走進的地塊；列車在 cur 中是「從某處 → towards」
    const back = net.connections(cur).find((x) => x !== towards && geo.canTurn(cur, x, towards));
    const p = geo.piece(cur, back ?? CENTER, towards);
    out.unshift(p);
    len += p.length;
    if (back === undefined) break;
    towards = cur;
    cur = back;
  }
  return out;
}
