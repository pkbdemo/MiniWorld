import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  ConeGeometry,
  Group,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { hash01 } from '../core/rng';
import type { World } from '../sim/world';
import { Balloon, Plane, Ship, type Airport, type Port, type Vehicle } from '../sim/traffic';
import { PLANET_RADIUS, VEHICLE_SCALE, levelHeight } from '../world/constants';
import { edgeMidpoint } from '../world/hexsphere';
import { createGlowMaterial } from './materials';
import type { SmokeSystem } from './smoke';
import { ShapeBuilder, surfaceQuaternion } from './util';

const _m = new Matrix4();
const _r = new Vector3();
const _u = new Vector3();
const _v = new Vector3();

/** 以前方與上方向量組出姿態：模型 +X 朝前、+Y 朝上 */
export function orient(forward: Vector3, up: Vector3, out: Quaternion): Quaternion {
  _r.crossVectors(forward, up).normalize();
  _u.crossVectors(_r, forward).normalize();
  _m.makeBasis(forward, _u, _r);
  return out.setFromRotationMatrix(_m);
}

// ───────────────────────── 模型 ─────────────────────────

const LIVERIES = ['#2f6fa8', '#c4553b', '#3a8a5c', '#d49a2a'];

function planeGeometry(livery: number): BufferGeometry {
  const b = new ShapeBuilder();
  const white = '#f4f5f6';
  const accent = LIVERIES[livery % LIVERIES.length];
  b.cylinderX(0, 0, 0, 0.13, 0.011, 8, white);
  b.box(0.072, -0.002, 0, 0.02, 0.016, 0.016, white); // 機首
  b.box(0.08, 0.004, 0, 0.006, 0.006, 0.014, '#2d3038', 1); // 駕駛艙窗
  b.box(0, -0.001, 0, 0.13, 0.004, 0.0225, accent); // 腰線
  b.box(0.0, -0.003, 0, 0.034, 0.003, 0.17, white); // 主翼
  b.box(-0.005, -0.002, 0.084, 0.02, 0.003, 0.004, '#e8483a', 1); // 翼尖燈
  b.box(-0.005, -0.002, -0.084, 0.02, 0.003, 0.004, '#3ad06a', 1);
  b.box(-0.058, 0.002, 0, 0.018, 0.003, 0.06, white); // 水平尾翼
  b.box(-0.058, 0.018, 0, 0.022, 0.03, 0.003, accent); // 垂直尾翼
  for (const z of [0.04, -0.04]) b.cylinderX(0.01, -0.01, z, 0.026, 0.005, 6, '#c9ccd1'); // 引擎
  for (let i = 0; i < 6; i++) {
    const x = -0.04 + i * 0.015;
    b.box(x, 0.004, 0.0112, 0.006, 0.004, 0.0012, '#2d3038', 1);
    b.box(x, 0.004, -0.0112, 0.006, 0.004, 0.0012, '#2d3038', 1);
  }
  return b.build();
}

const BALLOON_PATTERNS = [
  ['#e85a4f', '#f6d55c'],
  ['#3caea3', '#f6f1e9'],
  ['#5b7fd6', '#f2a541'],
  ['#9b5de5', '#fee440'],
  ['#ef476f', '#ffffff'],
];

function balloonEnvelope(pattern: number): BufferGeometry {
  const [a, c] = BALLOON_PATTERNS[pattern % BALLOON_PATTERNS.length];
  const b = new ShapeBuilder();
  const seg = 12;
  const rings = 8;
  // 直條紋球皮，下方收窄成淚滴形
  const p = (i: number, j: number) => {
    const th = (j / rings) * Math.PI;
    const ph = (i / seg) * Math.PI * 2;
    const r = Math.sin(th) * (j > rings / 2 ? 1 - (j - rings / 2) * 0.12 : 1) * 0.06;
    return new Vector3(Math.cos(ph) * r, 0.11 + Math.cos(th) * 0.065, Math.sin(ph) * r);
  };
  const ca = new Color(a);
  const cc = new Color(c);
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < seg; i++) {
      const col = i % 2 === 0 ? ca : cc;
      const v1 = p(i, j);
      const v2 = p(i + 1, j);
      const v3 = p(i, j + 1);
      const v4 = p(i + 1, j + 1);
      if (j > 0) b.tri(v1, v4, v2, col);
      if (j < rings - 1) b.tri(v1, v3, v4, col);
    }
  }
  return b.build();
}

function balloonBasket(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0.008, 0, 0.018, 0.016, 0.018, '#8a5a3a');
  for (const [x, z] of [
    [0.008, 0.008],
    [-0.008, 0.008],
    [0.008, -0.008],
    [-0.008, -0.008],
  ]) {
    b.box(x, 0.03, z, 0.0012, 0.03, 0.0012, '#5a4030');
  }
  b.box(0, 0.026, 0, 0.006, 0.006, 0.006, '#ffb347', 1); // 火焰
  return b.build();
}

function airshipGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  b.sphere(0, 0, 0, 0.22, 0.055, 0.055, '#e9e4d8', 14, 8);
  b.sphere(0, 0, 0, 0.226, 0.018, 0.0595, '#c4553b', 14, 8); // 貼著船身的紅色腰帶
  b.box(0.02, -0.065, 0, 0.07, 0.022, 0.026, '#5b6170'); // 吊艙
  for (let i = 0; i < 4; i++) b.box(0.0 + i * 0.016, -0.064, 0.0132, 0.008, 0.008, 0.0012, '#fff1c9', 1);
  for (let i = 0; i < 4; i++) b.box(0.0 + i * 0.016, -0.064, -0.0132, 0.008, 0.008, 0.0012, '#fff1c9', 1);
  // 尾翼
  b.box(-0.19, 0.045, 0, 0.05, 0.05, 0.003, '#c4553b');
  b.box(-0.19, -0.045, 0, 0.05, 0.05, 0.003, '#c4553b');
  b.box(-0.19, 0, 0.045, 0.05, 0.003, 0.05, '#c4553b');
  b.box(-0.19, 0, -0.045, 0.05, 0.003, 0.05, '#c4553b');
  return b.build();
}

function ferryGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0.008, 0, 0.17, 0.02, 0.05, '#f4f2ee');
  b.box(0.088, 0.008, 0, 0.012, 0.018, 0.034, '#f4f2ee');
  b.box(0, 0.0, 0, 0.175, 0.006, 0.052, '#2f5d87');
  b.box(-0.01, 0.028, 0, 0.11, 0.02, 0.042, '#ffffff');
  for (let i = 0; i < 7; i++) {
    const x = -0.06 + i * 0.016;
    b.box(x, 0.03, 0.0212, 0.008, 0.008, 0.0012, '#2d3038', 1);
    b.box(x, 0.03, -0.0212, 0.008, 0.008, 0.0012, '#2d3038', 1);
  }
  b.box(0.02, 0.045, 0, 0.04, 0.014, 0.034, '#ffffff');
  b.box(0.038, 0.047, 0, 0.002, 0.006, 0.028, '#2d3038', 1);
  b.cylinderY(-0.03, 0.038, 0, 0.03, 0.008, 0.007, 8, '#c4553b');
  return b.build();
}

function cargoGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0.006, 0, 0.24, 0.018, 0.05, '#7b3b2f');
  b.box(0.125, 0.006, 0, 0.012, 0.016, 0.03, '#7b3b2f');
  b.box(0, -0.002, 0, 0.245, 0.004, 0.051, '#2b2b2e');
  const boxes = ['#2f6fa8', '#d4692a', '#3a8a5c', '#c9a227', '#8b3e5c', '#4d7ea8'];
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 2; j++) {
      b.box(0.065 - i * 0.026, 0.023 + j * 0.0125, 0, 0.024, 0.012, 0.044, boxes[(i * 2 + j) % boxes.length]);
    }
  }
  b.box(-0.1, 0.035, 0, 0.03, 0.04, 0.042, '#f2f0ea');
  b.box(-0.085, 0.045, 0, 0.002, 0.008, 0.036, '#2d3038', 1);
  b.cylinderY(-0.112, 0.055, 0, 0.022, 0.006, 0.006, 8, '#2b2b2e');
  return b.build();
}

function sailHull(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0.005, 0, 0.08, 0.012, 0.026, '#f7f3ea');
  b.box(0.044, 0.005, 0, 0.012, 0.01, 0.014, '#f7f3ea');
  b.box(0, -0.0015, 0, 0.082, 0.003, 0.027, '#3b6e8f');
  b.box(0.005, 0.07, 0, 0.003, 0.13, 0.003, '#8a6242'); // 桅杆
  return b.build();
}

function sailCloth(): BufferGeometry {
  const b = new ShapeBuilder();
  const w = new Color('#fffdf6');
  // 三角帆，固定在桅杆（局部原點）上，向 −X 展開
  b.tri(new Vector3(0, 0.012, 0), new Vector3(0, 0.125, 0), new Vector3(-0.055, 0.014, 0), w);
  b.tri(new Vector3(0, 0.012, 0), new Vector3(-0.055, 0.014, 0), new Vector3(0, 0.125, 0), w);
  return b.build();
}

// ───────────────────────── 固定設施 ─────────────────────────

function runwayGeometry(len: number): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0.003, 0, len, 0.006, 0.15, '#5a5d63');
  const dashes = Math.floor(len / 0.05);
  for (let i = 0; i < dashes; i++) b.box(-len / 2 + 0.025 + i * 0.05, 0.0062, 0, 0.026, 0.0005, 0.007, '#f2f2f2');
  for (let i = 0; i < 4; i++) {
    for (const s of [-1, 1]) b.box(s * (len / 2 - 0.02), 0.0062, -0.0525 + i * 0.035, 0.03, 0.0005, 0.016, '#f2f2f2');
  }
  // 跑道邊燈
  for (let i = 0; i <= 8; i++) {
    const x = -len / 2 + (len * i) / 8;
    b.box(x, 0.008, 0.08, 0.007, 0.007, 0.007, '#ffd27a', 1);
    b.box(x, 0.008, -0.08, 0.007, 0.007, 0.007, '#ffd27a', 1);
  }
  return b.build();
}

function terminalGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0.006, 0, 0.12, 0.052, 0.045, '#e9eef0'); // 底部往下延伸，避免在斜坡上懸空
  for (let i = 0; i < 8; i++) b.box(-0.05 + i * 0.0145, 0.018, 0.0232, 0.009, 0.014, 0.0015, '#2d3038', 1);
  b.box(0, 0.034, 0, 0.124, 0.004, 0.048, '#9aa1a6');
  // 塔台
  b.box(0.075, 0.03, 0.005, 0.016, 0.1, 0.016, '#e9eef0');
  b.box(0.075, 0.087, 0.005, 0.026, 0.016, 0.026, '#3d4f5c', 1);
  b.box(0.075, 0.097, 0.005, 0.03, 0.004, 0.03, '#9aa1a6');
  return b.build();
}

function windsockPole(): BufferGeometry {
  return new ShapeBuilder().box(0, 0.025, 0, 0.002, 0.05, 0.002, '#cfd3d6').build();
}

function windsock(): BufferGeometry {
  const b = new ShapeBuilder();
  for (let i = 0; i < 4; i++) b.box(-0.006 - i * 0.008, 0, 0, 0.008, 0.008 - i * 0.0012, 0.008 - i * 0.0012, i % 2 ? '#ffffff' : '#ee6a2f');
  return b.build();
}

function pierGeometry(len: number): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(len / 2, 0.012, 0, len, 0.006, 0.035, '#a07a55');
  for (let i = 0; i <= 3; i++) {
    for (const z of [-0.014, 0.014]) b.box((len * i) / 3, -0.01, z, 0.005, 0.04, 0.005, '#6d5038');
  }
  // 小倉庫與吊車
  b.box(-0.03, 0.02, 0.04, 0.05, 0.04, 0.04, '#c9b9a3');
  b.gable(-0.03, 0.04, 0.04, 0.05, 0.04, 0.016, '#5c7f4d');
  b.box(0.0, 0.045, -0.03, 0.006, 0.09, 0.006, '#d4a32a');
  b.box(0.025, 0.088, -0.03, 0.06, 0.005, 0.005, '#d4a32a');
  return b.build();
}

function lighthouseGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  b.cylinderY(0, 0, 0, 0.11, 0.018, 0.012, 8, '#f6f3ec');
  b.cylinderY(0, 0.03, 0, 0.02, 0.0165, 0.015, 8, '#c4453a');
  b.cylinderY(0, 0.07, 0, 0.02, 0.0138, 0.0128, 8, '#c4453a');
  b.box(0, 0.12, 0, 0.018, 0.018, 0.018, '#fff3c4', 1);
  b.cylinderY(0, 0.129, 0, 0.016, 0.014, 0, 8, '#3d3f44');
  return b.build();
}

interface Visual {
  root: Group;
  body: Mesh;
  extra?: Mesh;
  extra2?: Mesh;
}

/** 機場、港口、運河與所有海空交通工具 */
export class TrafficLayer {
  readonly group = new Group();
  private statics = new Group();
  private mat = createGlowMaterial({ roughness: 0.55 }, new Color(1, 0.85, 0.55), 2.6);
  private canalMat = new MeshStandardMaterial({ color: '#4ea7c9', roughness: 0.25, metalness: 0.05, transparent: true, opacity: 0.9 });
  private bankMat = new MeshStandardMaterial({ color: '#b7a98f', roughness: 0.9, side: DoubleSide });
  private beamMat = new MeshBasicMaterial({ color: '#fff3c4', transparent: true, opacity: 0.18, blending: AdditiveBlending, depthWrite: false });
  private visuals = new Map<number, Visual>();
  private geoCache = new Map<string, BufferGeometry>();
  private socks: { mesh: Group; tile: number }[] = [];
  private beams: { mesh: Mesh; phase: number }[] = [];
  private wakeClock = new Map<number, number>();
  /** 鏡頭拉遠程度：0 近景、1 遠景 */
  private farness = 0;

  constructor(
    private world: World,
    private smoke: SmokeSystem
  ) {
    this.group.add(this.statics);
  }

  private geo(key: string, make: () => BufferGeometry): BufferGeometry {
    let g = this.geoCache.get(key);
    if (!g) {
      g = make();
      this.geoCache.set(key, g);
    }
    return g;
  }

  /** 重建固定設施（機場、港口、運河） */
  rebuildStatic(): void {
    this.statics.clear();
    this.socks = [];
    this.beams = [];
    const w = this.world;
    for (const a of w.traffic.airports) this.addAirport(a);
    for (const p of w.traffic.ports) this.addPort(p);
    for (const c of w.traffic.canals) this.addCanal(c.tiles, c.ends);
  }

  private addAirport(a: Airport): void {
    const w = this.world;
    const len = a.start.distanceTo(a.end) * PLANET_RADIUS;
    const mid = a.start.clone().add(a.end).normalize();
    const r = PLANET_RADIUS + a.ground;
    const dir = a.end.clone().sub(a.start);
    const runway = new Mesh(this.geo(`runway${len.toFixed(3)}`, () => runwayGeometry(len)), this.mat);
    runway.position.copy(mid).multiplyScalar(r);
    surfaceQuaternion(runway.position, dir, runway.quaternion);
    runway.receiveShadow = true;
    this.statics.add(runway);
    // 航廈在跑道側邊
    const side = new Vector3().crossVectors(dir, mid).normalize();
    const term = new Mesh(this.geo('terminal', terminalGeometry), this.mat);
    term.position.copy(mid).multiplyScalar(r).addScaledVector(side, 0.205).addScaledVector(dir.clone().normalize(), 0.3);
    term.position.setLength(r);
    surfaceQuaternion(term.position, dir, term.quaternion);
    term.scale.setScalar(1.4);
    term.castShadow = true;
    term.receiveShadow = true;
    this.statics.add(term);
    // 風向袋
    const sockRoot = new Group();
    sockRoot.position.copy(mid).multiplyScalar(r).addScaledVector(side, -0.2).addScaledVector(dir.clone().normalize(), 0.3);
    sockRoot.position.setLength(r);
    sockRoot.scale.setScalar(2);
    surfaceQuaternion(sockRoot.position, dir, sockRoot.quaternion);
    sockRoot.add(new Mesh(this.geo('pole', windsockPole), this.mat));
    const sock = new Mesh(this.geo('sock', windsock), this.mat);
    sock.position.y = 0.046;
    sockRoot.add(sock);
    this.statics.add(sockRoot);
    this.socks.push({ mesh: sockRoot, tile: a.tiles[0] });
    void w;
  }

  private addPort(p: Port): void {
    const w = this.world;
    const tiles = w.sphere.tiles;
    const edge = edgeMidpoint(tiles[p.land], p.water);
    const toWater = tiles[p.water].center.clone().sub(edge);
    const landH = levelHeight(Math.max(0, w.terrain[p.land].level));
    const pier = new Mesh(this.geo('pier', () => pierGeometry(0.16)), this.mat);
    pier.position.copy(edge).multiplyScalar(PLANET_RADIUS + Math.min(landH, 0.05) - 0.01);
    surfaceQuaternion(pier.position, toWater, pier.quaternion);
    // 碼頭讓到航道旁邊，船靠在它的側面
    pier.position.addScaledVector(new Vector3().crossVectors(toWater, edge).normalize(), -0.095);
    pier.castShadow = true;
    pier.receiveShadow = true;
    this.statics.add(pier);
    // 一部分港口有燈塔，夜裡光束旋轉
    if (hash01(p.water, 4) < 0.5) {
      const side = new Vector3().crossVectors(toWater, edge).normalize();
      const pos = edge.clone().multiplyScalar(PLANET_RADIUS + landH).addScaledVector(side, 0.12).addScaledVector(toWater.clone().normalize(), -0.05);
      pos.setLength(PLANET_RADIUS + landH);
      const lh = new Mesh(this.geo('lighthouse', lighthouseGeometry), this.mat);
      lh.position.copy(pos);
      surfaceQuaternion(pos, toWater, lh.quaternion);
      lh.castShadow = true;
      this.statics.add(lh);
      const beamGeo = this.geo('beam', () => {
        const g = new ConeGeometry(0.06, 0.5, 12, 1, true);
        g.translate(0, -0.25, 0);
        g.rotateZ(Math.PI / 2);
        return g;
      });
      const beam = new Mesh(beamGeo, this.beamMat);
      beam.position.set(0, 0.12, 0);
      beam.renderOrder = 6;
      lh.add(beam);
      this.beams.push({ mesh: beam, phase: hash01(p.water) * 6 });
    }
  }

  private addCanal(path: number[], ends: [number, number]): void {
    const tiles = this.world.sphere.tiles;
    const last = path[path.length - 1];
    const edge = (t: number, nb: number) => edgeMidpoint(tiles[t], nb).clone().normalize();
    // 中心線：從海面進入、經過每格的入口邊與中心、從另一端出海
    const pts: { p: Vector3; h: number }[] = [];
    const waterH = levelHeight(0) + 0.006;
    pts.push({ p: edge(path[0], ends[0]).lerp(tiles[ends[0]].center, 0.35).normalize(), h: 0 });
    path.forEach((t, i) => {
      pts.push({ p: edge(t, i === 0 ? ends[0] : path[i - 1]), h: waterH });
      pts.push({ p: tiles[t].center.clone(), h: waterH });
    });
    pts.push({ p: edge(last, ends[1]), h: waterH });
    pts.push({ p: edge(last, ends[1]).lerp(tiles[ends[1]].center, 0.35).normalize(), h: 0 });
    const water: number[] = [];
    const bank: number[] = [];
    const half = 0.07;
    const sideAt = (i: number) => {
      const a = pts[Math.max(0, i - 1)].p;
      const b = pts[Math.min(pts.length - 1, i + 1)].p;
      return new Vector3().crossVectors(b.clone().sub(a), pts[i].p).normalize();
    };
    const at = (i: number, off: number, h: number) => pts[i].p.clone().multiplyScalar(PLANET_RADIUS + h).addScaledVector(sideAt(i), off);
    for (let i = 0; i < pts.length - 1; i++) {
      const ha = pts[i].h;
      const hb = pts[i + 1].h;
      quad(water, at(i, -half, ha), at(i, half, ha), at(i + 1, half, hb), at(i + 1, -half, hb));
      // 石砌堤岸只在陸地段
      if (ha > 0 && hb > 0) {
        for (const sgn of [-1, 1]) {
          const o = sgn * (half + 0.008);
          const top = waterH + 0.008;
          quad(bank, at(i, o - 0.008, top), at(i, o + 0.008, top), at(i + 1, o + 0.008, top), at(i + 1, o - 0.008, top));
          quad(bank, at(i, sgn * half, waterH), at(i, o - sgn * 0.008, top), at(i + 1, o - sgn * 0.008, top), at(i + 1, sgn * half, waterH));
        }
      }
    }
    const w = stripMesh(water, this.canalMat);
    w.renderOrder = 3;
    this.statics.add(w, stripMesh(bank, this.bankMat));
  }

  sync(): void {
    const w = this.world;
    const ids = new Set(w.traffic.vehicles.map((v) => v.id));
    for (const [id, v] of this.visuals) {
      if (!ids.has(id)) {
        this.group.remove(v.root);
        this.visuals.delete(id);
      }
    }
    for (const v of w.traffic.vehicles) {
      if (this.visuals.has(v.id)) continue;
      this.visuals.set(v.id, this.makeVisual(v));
    }
  }

  private makeVisual(v: Vehicle): Visual {
    const root = new Group();
    let body: Mesh;
    let extra: Mesh | undefined;
    let extra2: Mesh | undefined;
    if (v instanceof Plane) {
      body = new Mesh(this.geo(`plane${v.livery}`, () => planeGeometry(v.livery)), this.mat);
    } else if (v instanceof Balloon) {
      body = new Mesh(this.geo(`balloon${v.pattern}`, () => balloonEnvelope(v.pattern)), this.mat);
      extra = new Mesh(this.geo('basket', balloonBasket), this.mat);
      extra.castShadow = true;
      root.add(extra);
    } else if (v instanceof Ship) {
      const kind = v.shipKind;
      body = new Mesh(this.geo(kind, kind === 'ferry' ? ferryGeometry : kind === 'cargo' ? cargoGeometry : sailHull), this.mat);
      if (kind === 'sail') {
        extra = new Mesh(this.geo('sailcloth', sailCloth), this.mat);
        extra.position.set(0.005, 0, 0);
        root.add(extra);
      }
    } else {
      body = new Mesh(this.geo('airship', airshipGeometry), this.mat);
    }
    body.castShadow = true;
    body.receiveShadow = true;
    root.add(body);
    if (extra2) root.add(extra2);
    root.userData.vehicle = v.id;
    this.group.add(root);
    return { root, body, extra, extra2 };
  }

  update(dt: number, gameDt: number, time: number, zoom: number, night: (p: Vector3) => number): void {
    const w = this.world;
    this.farness = 1 - MathUtils.smoothstep(zoom, 0.25, 0.7);
    for (const v of w.traffic.vehicles) {
      const vis = this.visuals.get(v.id);
      if (!vis) continue;
      vis.root.visible = v.visible;
      if (!v.visible) continue;
      vis.root.position.copy(v.position);
      orient(v.forward, v.up, vis.root.quaternion);
      const size = this.scaleOf(v);
      vis.root.scale.setScalar(size);
      // 模擬位置是原尺寸機腹的高度，放大後往上抬，輪子才不會陷進跑道
      if (v instanceof Plane) vis.root.position.addScaledVector(v.up, (size - 1) * 0.015);
      if (v instanceof Balloon) {
        const s = Math.max(0.05, v.inflation);
        vis.body.scale.set(s, s, s);
        vis.body.position.y = (1 - s) * -0.08;
        vis.body.rotation.y += dt * 0.15;
      } else if (v instanceof Ship) {
        if (v.shipKind === 'sail' && vis.extra) this.trimSail(v, vis);
        if (gameDt > 0) this.wake(v, gameDt);
      } else if (v instanceof Plane && gameDt > 0 && v.alt > 1.15 && v.speed > 0.6) {
        this.contrail(v, gameDt);
      }
    }
    // 風向袋指向下風處
    for (const s of this.socks) {
      const wd = w.weather.wind;
      _v.set(wd[s.tile * 3], wd[s.tile * 3 + 1], wd[s.tile * 3 + 2]);
      const sock = s.mesh.children[1] as Mesh;
      if (_v.lengthSq() < 1e-5) continue;
      // 轉到局部座標
      const local = _v.clone().applyQuaternion(s.mesh.quaternion.clone().invert());
      sock.rotation.y = Math.atan2(local.z, -local.x);
      sock.rotation.z = -0.9 + Math.min(0.9, _v.length() * 0.8);
    }
    for (const b of this.beams) {
      b.mesh.rotation.y = time * 1.4 + b.phase;
      const lh = b.mesh.parent!;
      b.mesh.visible = night(lh.position) > 0.3;
    }
  }

  /** 帆依風向轉動 */
  private trimSail(v: Ship, vis: Visual): void {
    const wd = this.world.weather.wind;
    _v.set(wd[v.tile * 3], wd[v.tile * 3 + 1], wd[v.tile * 3 + 2]);
    if (_v.lengthSq() < 1e-6) return;
    const local = _v.clone().applyQuaternion(vis.root.quaternion.clone().invert());
    // 帆向下風處張開，但最多偏 80°
    const ang = Math.atan2(local.z, -local.x);
    const clamped = Math.max(-1.4, Math.min(1.4, ang));
    vis.extra!.rotation.y = clamped;
  }

  private wake(v: Ship, dt: number): void {
    if (v.speed < 0.02) return;
    const t = (this.wakeClock.get(v.id) ?? 0) + dt;
    const interval = 0.35 / Math.max(0.3, v.speed * 8);
    if (t < interval) {
      this.wakeClock.set(v.id, t);
      return;
    }
    this.wakeClock.set(v.id, 0);
    const size = this.scaleOf(v);
    const back = SHIP_HALF_LENGTH[v.shipKind] * size;
    const side = _r.crossVectors(v.forward, v.up).normalize();
    for (const s of [-1, 1]) {
      const pos = v.position.clone().addScaledVector(v.forward, -back).addScaledVector(side, s * 0.012 * size);
      const vel = side.clone().multiplyScalar(s * 0.03).addScaledVector(v.forward, -0.01);
      this.smoke.emit(pos, vel, new Vector3(), 0.007 * Math.sqrt(size), 1.6, FOAM, 1.8);
    }
  }

  private contrail(v: Plane, dt: number): void {
    const t = (this.wakeClock.get(v.id) ?? 0) + dt;
    if (t < 0.12) {
      this.wakeClock.set(v.id, t);
      return;
    }
    this.wakeClock.set(v.id, 0);
    const size = this.scaleOf(v);
    const side = _r.crossVectors(v.forward, v.up).normalize();
    for (const s of [-1, 1]) {
      const pos = v.position.clone().addScaledVector(v.forward, -0.02 * size).addScaledVector(side, s * 0.04 * size);
      this.smoke.emit(pos, new Vector3(), new Vector3(), 0.008, 3.2, CONTRAIL, 1.2);
    }
  }

  /** 目前的顯示倍率：基本放大，再依鏡頭拉遠的程度加大 */
  private scaleOf(v: Vehicle): number {
    const { scale, far } = VEHICLE_SCALE[v.kind];
    return scale * (1 + far * this.farness);
  }

  /** 顯示模型的外接半徑（世界單位），給標籤避讓與點選範圍使用 */
  radiusOf(v: Vehicle): number {
    const base = v instanceof Ship ? SHIP_HALF_LENGTH[v.shipKind] : v instanceof Plane ? 0.085 : v instanceof Balloon ? 0.085 : 0.21;
    return base * this.scaleOf(v);
  }

  /** 交通工具中心（給點選與跟拍） */
  centerOf(id: number): Vector3 | null {
    const v = this.world.traffic.vehicle(id);
    if (!v) return null;
    if (v instanceof Balloon) return v.position.clone().addScaledVector(v.up, 0.09 * this.scaleOf(v));
    return v.position.clone();
  }
}

const SHIP_HALF_LENGTH = { cargo: 0.13, ferry: 0.09, sail: 0.045 } as const;
const FOAM = new Color('#f4fbff');
const CONTRAIL = new Color('#ffffff');

function quad(arr: number[], a: Vector3, b: Vector3, c: Vector3, d: Vector3): void {
  // 讓法線朝外
  const n = b.clone().sub(a).cross(c.clone().sub(a));
  if (n.dot(a) < 0) [b, d] = [d, b];
  arr.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
}

function stripMesh(arr: number[], mat: MeshStandardMaterial): Mesh {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(arr), 3));
  g.computeVertexNormals();
  const m = new Mesh(g, mat);
  m.receiveShadow = true;
  return m;
}
