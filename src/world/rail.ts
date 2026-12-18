import { Vector3 } from 'three';
import {
  BRIDGE_DECK_HEIGHT,
  MAX_TRACK_LEVEL,
  MOUNTAIN_LEVEL,
  PLANET_RADIUS,
  TILE_INSET,
  TRACK_LIFT,
  levelHeight,
} from './constants';
import { edgeMidpoint, type HexSphere } from './hexsphere';
import type { TileTerrain } from './terrain';

/** 軌道在地塊內的端點：鄰格編號，或 CENTER 代表停在地塊中心（盡頭） */
export const CENTER = -1;

export type TrackKind = 'ground' | 'bridge' | 'tunnel' | 'blocked';

/** 一段「穿過某地塊」的軌道：從 from 端進、從 to 端出。 */
export interface Piece {
  key: string;
  tile: number;
  from: number;
  to: number;
  kind: TrackKind;
  /** 世界座標取樣點 */
  points: Vector3[];
  /** 取樣點是否被山體覆蓋（隧道內） */
  covered: boolean[];
  /** 累積長度 */
  cum: number[];
  length: number;
}

const TURN_COS_LIMIT = Math.cos((112 * Math.PI) / 180);
const PIECE_SAMPLES = 14;

/** 鐵道幾何規則：哪裡能鋪、怎麼轉彎、軌道的實際 3D 形狀。只依賴地形，結果可快取。 */
export class RailGeometry {
  private pieceCache = new Map<string, Piece>();
  private midCache = new Map<number, Vector3>();
  /** 地塊中心之間的平均距離（世界單位） */
  readonly tileSpacing: number;
  /** 運河地塊（鐵路以橋樑跨越） */
  canal: Uint8Array | null = null;

  constructor(
    readonly sphere: HexSphere,
    readonly terrain: TileTerrain[]
  ) {
    const t0 = sphere.tiles[0];
    this.tileSpacing = t0.center.distanceTo(sphere.tiles[t0.neighbors[0]].center) * PLANET_RADIUS;
  }

  kind(tile: number): TrackKind {
    if (this.canal?.[tile]) return 'bridge';
    const t = this.terrain[tile];
    if (t.biome === 'ice') return 'blocked';
    if (t.level < 0) return 'bridge';
    if (t.level >= MOUNTAIN_LEVEL) return 'tunnel';
    return 'ground';
  }

  /** 兩個相鄰地塊之間能不能鋪設軌道 */
  canConnect(a: number, b: number): boolean {
    const ka = this.kind(a);
    const kb = this.kind(b);
    if (ka === 'blocked' || kb === 'blocked') return false;
    const la = this.terrain[a].level;
    const lb = this.terrain[b].level;
    if (ka === 'ground' && kb === 'ground') return Math.abs(la - lb) <= 1;
    if (ka === 'bridge' && kb === 'bridge') return true;
    if (ka === 'tunnel' && kb === 'tunnel') return true;
    if ((ka === 'ground' && kb === 'bridge') || (ka === 'bridge' && kb === 'ground')) {
      return (ka === 'ground' ? la : lb) <= 2;
    }
    if ((ka === 'ground' && kb === 'tunnel') || (ka === 'tunnel' && kb === 'ground')) {
      return (ka === 'ground' ? la : lb) >= 1;
    }
    return false;
  }

  /** 在地塊 tile 內，從 a 端到 b 端是否為列車可通過的平順彎道（不能急轉） */
  canTurn(tile: number, a: number, b: number): boolean {
    if (a === CENTER || b === CENTER) return a !== b;
    if (a === b) return false;
    const c = this.sphere.tiles[tile].center;
    const ma = this.mid(tile, a).clone().sub(c);
    const mb = this.mid(tile, b).clone().sub(c);
    return ma.dot(mb) / (ma.length() * mb.length()) <= TURN_COS_LIMIT;
  }

  /** 鋪設進入某地塊的建造費用 */
  tileCost(from: number, to: number): number {
    const k = this.kind(to);
    if (k === 'bridge') return 32;
    if (k === 'tunnel') return 48;
    const slope = this.kind(from) === 'ground' && this.terrain[from].level !== this.terrain[to].level;
    return slope ? 14 : 9;
  }

  trackHeight(tile: number): number {
    const k = this.kind(tile);
    if (k === 'bridge') return BRIDGE_DECK_HEIGHT;
    if (k === 'tunnel') return levelHeight(MAX_TRACK_LEVEL);
    return levelHeight(this.terrain[tile].level);
  }

  edgeHeight(a: number, b: number): number {
    const ka = this.kind(a);
    const kb = this.kind(b);
    if (ka === 'tunnel' && kb === 'ground') return this.trackHeight(b);
    if (kb === 'tunnel' && ka === 'ground') return this.trackHeight(a);
    return (this.trackHeight(a) + this.trackHeight(b)) / 2;
  }

  /** 地表高度（與地形網格一致的近似），用來判斷隧道遮蔽 */
  private groundHeightToward(tile: number, nb: number, d: number): number {
    const ha = levelHeight(Math.max(this.terrain[tile].level, -2));
    if (d <= TILE_INSET) return ha;
    const hb = levelHeight(Math.max(this.terrain[nb].level, -2));
    return ha + ((hb - ha) / 2) * ((d - TILE_INSET) / (1 - TILE_INSET));
  }

  /** 軌道在地塊內朝 nb 方向、距中心比例 d（0~1）處的高度 */
  private trackHeightToward(tile: number, nb: number, d: number): number {
    const k = this.kind(tile);
    const kn = this.kind(nb);
    const h = this.trackHeight(tile);
    const he = this.edgeHeight(tile, nb);
    if (k === 'ground') {
      if (kn === 'tunnel') return h;
      if (kn === 'bridge') return d < 0.25 ? h : h + (he - h) * smooth((d - 0.25) / 0.75);
      return d <= TILE_INSET ? h : h + (he - h) * ((d - TILE_INSET) / (1 - TILE_INSET));
    }
    if (k === 'bridge' && kn === 'bridge') return h;
    return h + (he - h) * d;
  }

  /** 地塊與鄰格的邊中點（單位球，快取） */
  mid(tile: number, nb: number): Vector3 {
    const key = tile * 65536 + nb;
    let m = this.midCache.get(key);
    if (!m) {
      m = edgeMidpoint(this.sphere.tiles[tile], nb);
      this.midCache.set(key, m);
    }
    return m;
  }

  piece(tile: number, from: number, to: number): Piece {
    const key = `${tile}:${from}:${to}`;
    let p = this.pieceCache.get(key);
    if (!p) {
      p = this.buildPiece(tile, from, to, key);
      this.pieceCache.set(key, p);
    }
    return p;
  }

  private buildPiece(tile: number, from: number, to: number, key: string): Piece {
    const c = this.sphere.tiles[tile].center;
    const a = from === CENTER ? c : this.mid(tile, from);
    const b = to === CENTER ? c : this.mid(tile, to);
    const kind = this.kind(tile);
    const points: Vector3[] = [];
    const covered: boolean[] = [];
    const tmp = new Vector3();
    for (let i = 0; i <= PIECE_SAMPLES; i++) {
      const u = i / PIECE_SAMPLES;
      // 二次貝茲曲線，以地塊中心為控制點；盡頭段則是直線
      if (from === CENTER || to === CENTER) tmp.copy(a).lerp(b, u);
      else {
        const w0 = (1 - u) * (1 - u);
        const w1 = 2 * u * (1 - u);
        const w2 = u * u;
        tmp.set(
          a.x * w0 + c.x * w1 + b.x * w2,
          a.y * w0 + c.y * w1 + b.y * w2,
          a.z * w0 + c.z * w1 + b.z * w2
        );
      }
      // 判斷這個取樣點屬於哪一端
      const side = u < 0.5 ? from : to;
      let h: number;
      let ground: number;
      if (side === CENTER) {
        h = this.trackHeight(tile);
        ground = levelHeight(Math.max(this.terrain[tile].level, -2));
      } else {
        const m = this.mid(tile, side);
        const d = Math.min(1, tmp.distanceTo(c) / m.distanceTo(c));
        h = this.trackHeightToward(tile, side, d);
        ground = this.groundHeightToward(tile, side, d);
      }
      const isCovered = kind === 'tunnel' || (kind === 'ground' && side !== CENTER && this.kind(side) === 'tunnel' && ground > h + 0.02);
      covered.push(isCovered);
      points.push(tmp.clone().normalize().multiplyScalar(PLANET_RADIUS + h + TRACK_LIFT));
    }
    const cum = [0];
    for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + points[i].distanceTo(points[i - 1]));
    return { key, tile, from, to, kind, points, covered, cum, length: cum[cum.length - 1] };
  }
}

function smooth(x: number): number {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}

/** 沿著 piece 取得距離 s 處的位置與切線 */
export function samplePiece(p: Piece, s: number, outPos: Vector3, outTan?: Vector3): boolean {
  const len = p.length;
  const d = s <= 0 ? 0 : s >= len ? len : s;
  const cum = p.cum;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi] - cum[lo] || 1;
  const f = (d - cum[lo]) / seg;
  outPos.copy(p.points[lo]).lerp(p.points[hi], f);
  if (outTan) outTan.copy(p.points[hi]).sub(p.points[lo]).normalize();
  return f < 0.5 ? p.covered[lo] : p.covered[hi];
}

/** 鐵道網路：只記錄相鄰地塊之間的連線，其餘（彎道、橋、隧道）都由幾何規則推導。 */
export class RailNetwork {
  private links = new Map<number, Set<number>>();
  private version = 0;

  get revision(): number {
    return this.version;
  }

  connections(tile: number): number[] {
    const s = this.links.get(tile);
    return s ? [...s] : [];
  }

  hasTrack(tile: number): boolean {
    return (this.links.get(tile)?.size ?? 0) > 0;
  }

  isConnected(a: number, b: number): boolean {
    return this.links.get(a)?.has(b) ?? false;
  }

  connect(a: number, b: number): void {
    if (a === b || this.isConnected(a, b)) return;
    if (!this.links.has(a)) this.links.set(a, new Set());
    if (!this.links.has(b)) this.links.set(b, new Set());
    this.links.get(a)!.add(b);
    this.links.get(b)!.add(a);
    this.version++;
  }

  disconnect(a: number, b: number): void {
    const sa = this.links.get(a);
    const sb = this.links.get(b);
    if (!sa?.has(b)) return;
    sa.delete(b);
    sb?.delete(a);
    if (sa.size === 0) this.links.delete(a);
    if (sb && sb.size === 0) this.links.delete(b);
    this.version++;
  }

  /** 移除某地塊上所有軌道，回傳被移除的連線 */
  clearTile(tile: number): [number, number][] {
    const removed: [number, number][] = [];
    for (const nb of this.connections(tile)) {
      this.disconnect(tile, nb);
      removed.push([tile, nb]);
    }
    return removed;
  }

  tiles(): number[] {
    return [...this.links.keys()];
  }

  edges(): [number, number][] {
    const out: [number, number][] = [];
    for (const [a, set] of this.links) for (const b of set) if (a < b) out.push([a, b]);
    return out;
  }

  clear(): void {
    this.links.clear();
    this.version++;
  }
}

/**
 * 地塊內的軌道段：哪些端點兩兩之間可以平順通過。
 * 沒有任何合法夥伴的端點會畫成通往中心的盡頭段。
 */
export function tilePieces(geo: RailGeometry, net: RailNetwork, tile: number): [number, number][] {
  const conns = net.connections(tile);
  const pairs: [number, number][] = [];
  const paired = new Set<number>();
  for (let i = 0; i < conns.length; i++) {
    for (let j = i + 1; j < conns.length; j++) {
      if (geo.canTurn(tile, conns[i], conns[j])) {
        pairs.push([conns[i], conns[j]]);
        paired.add(conns[i]);
        paired.add(conns[j]);
      }
    }
  }
  for (const c of conns) if (!paired.has(c)) pairs.push([c, CENTER]);
  return pairs;
}
