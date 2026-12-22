import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { hash01 } from '../core/rng';
import type { World } from '../sim/world';
import { townTier } from '../sim/types';
import { PLANET_RADIUS, RAIL_SCALE, TILE_INSET } from '../world/constants';
import { samplePiece, tilePieces } from '../world/rail';
import { createGlowMaterial, surfaceMaterial } from './materials';
import { AUTUMN_COLORS, LEAF_COLORS, PINE_COLORS, ROOF_COLORS, TOWER_COLORS, WALL_COLORS } from './palette';
import { tileSurfaceHeight } from './planet';
import { ShapeBuilder, surfaceQuaternion } from './util';

const _fwd = new Vector3();

/** 為 instanced 幾何設定每個實例所在的地塊（讀取天氣用） */
function setTiles(mesh: InstancedMesh, tiles: number[]): void {
  const arr = new Float32Array(Math.max(1, tiles.length));
  arr.set(tiles);
  mesh.geometry.setAttribute('aTile', new InstancedBufferAttribute(arr, 1));
}
const _s = new Vector3();
const _m = new Matrix4();

// ───────────────────────── 樹木 ─────────────────────────

function trunkGeometry(): BufferGeometry {
  return new ShapeBuilder().cylinderY(0, 0, 0, 0.034, 0.007, 0.005, 5, 0xffffff).build();
}
function roundCanopy(): BufferGeometry {
  const g = new IcosahedronGeometry(0.03, 0).toNonIndexed();
  g.scale(1, 1.08, 1);
  g.translate(0, 0.05, 0);
  const n = g.attributes.position.count;
  g.setAttribute('color', new BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  return g;
}
function pineCanopy(): BufferGeometry {
  return new ShapeBuilder()
    .cylinderY(0, 0.018, 0, 0.05, 0.03, 0, 6, 0xffffff)
    .cylinderY(0, 0.045, 0, 0.045, 0.022, 0, 6, 0xffffff)
    .build();
}

export class TreeLayer {
  readonly group = new Group();
  private trunkGeo = trunkGeometry();
  private roundGeo = roundCanopy();
  private pineGeo = pineCanopy();
  private mat = surfaceMaterial({ roughness: 0.9, flatShading: true }, { snow: true, sway: 1.5 });

  constructor(private world: World) {}

  rebuild(): void {
    for (const c of [...this.group.children]) {
      this.group.remove(c);
      (c as InstancedMesh).dispose();
      (c as InstancedMesh).geometry.dispose();
    }
    const w = this.world;
    const tiles = w.sphere.tiles;
    type T = { pos: Vector3; q: Quaternion; s: number; pine: boolean; color: Color; tile: number };
    const list: T[] = [];
    for (let i = 0; i < tiles.length; i++) {
      const count = w.trees[i];
      if (count === 0 || w.net.hasTrack(i) || w.tileTown[i] >= 0) continue;
      const terr = w.terrain[i];
      const tile = tiles[i];
      const r = PLANET_RADIUS + tileSurfaceHeight(terr);
      const cold = terr.biome === 'tundra' || terr.biome === 'rock' || terr.level >= 3 || terr.temperature < 0.3;
      const autumn = terr.biome === 'forest' && terr.temperature > 0.32 && terr.temperature < 0.55 && hash01(i, 5) < 0.35;
      for (let k = 0; k < count; k++) {
        const n = tile.corners.length;
        const ck = Math.floor(hash01(i, k, 1) * n) % n;
        let u = hash01(i, k, 2);
        let v = hash01(i, k, 3);
        if (u + v > 1) {
          u = 1 - u;
          v = 1 - v;
        }
        const shrink = TILE_INSET * 0.86;
        const a = tile.corners[ck].clone().sub(tile.center).multiplyScalar(shrink);
        const b = tile.corners[(ck + 1) % n].clone().sub(tile.center).multiplyScalar(shrink);
        const p = tile.center.clone().addScaledVector(a, u).addScaledVector(b, v).normalize().multiplyScalar(r);
        const pine = cold || (terr.biome === 'forest' && hash01(i, k, 4) < 0.35);
        const palette = pine ? PINE_COLORS : autumn && hash01(i, k, 6) < 0.6 ? AUTUMN_COLORS : LEAF_COLORS;
        const color = palette[Math.floor(hash01(i, k, 7) * palette.length) % palette.length];
        _fwd.set(hash01(i, k, 8) - 0.5, hash01(i, k, 9) - 0.5, hash01(i, k, 10) - 0.5);
        list.push({ pos: p, q: surfaceQuaternion(p, _fwd, new Quaternion()), s: 0.8 + hash01(i, k, 11) * 0.5, pine, color, tile: i });
      }
    }
    const trunks = new InstancedMesh(this.trunkGeo.clone(), this.mat, Math.max(1, list.length));
    const pines = list.filter((t) => t.pine);
    const rounds = list.filter((t) => !t.pine);
    const pineMesh = new InstancedMesh(this.pineGeo.clone(), this.mat, Math.max(1, pines.length));
    const roundMesh = new InstancedMesh(this.roundGeo.clone(), this.mat, Math.max(1, rounds.length));
    const trunkColor = new Color('#7a5236');
    list.forEach((t, idx) => {
      _s.setScalar(t.s);
      _m.compose(t.pos, t.q, _s);
      trunks.setMatrixAt(idx, _m);
      trunks.setColorAt(idx, trunkColor);
    });
    pines.forEach((t, idx) => {
      _s.setScalar(t.s);
      pineMesh.setMatrixAt(idx, _m.compose(t.pos, t.q, _s));
      pineMesh.setColorAt(idx, t.color);
    });
    rounds.forEach((t, idx) => {
      _s.setScalar(t.s);
      roundMesh.setMatrixAt(idx, _m.compose(t.pos, t.q, _s));
      roundMesh.setColorAt(idx, t.color);
    });
    trunks.count = list.length;
    pineMesh.count = pines.length;
    roundMesh.count = rounds.length;
    setTiles(trunks, list.map((t) => t.tile));
    setTiles(pineMesh, pines.map((t) => t.tile));
    setTiles(roundMesh, rounds.map((t) => t.tile));
    for (const m of [trunks, pineMesh, roundMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      this.group.add(m);
    }
  }
}

// ───────────────────────── 山峰 ─────────────────────────

/** 山地（等級 4 以上）長出低多邊形山峰，雪線以上加上雪帽 */
export class PeakLayer {
  readonly group = new Group();
  private rockGeo = new ShapeBuilder().cylinderY(0, -0.02, 0, 1, 1, 0, 6, 0xffffff).build();
  private capGeo = new ShapeBuilder().cylinderY(0, 0.62, 0, 0.4, 0.4, 0, 6, 0xffffff).build();
  private mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true });

  constructor(private world: World) {}

  rebuild(): void {
    this.group.clear();
    const w = this.world;
    const tiles = w.sphere.tiles;
    const rocks: { m: Matrix4; c: Color }[] = [];
    const caps: Matrix4[] = [];
    const rock = new Color('#9c9282');
    const rockDark = new Color('#857b6d');
    for (let i = 0; i < tiles.length; i++) {
      const terr = w.terrain[i];
      if (terr.level < 4 || w.net.hasTrack(i)) continue;
      const tile = tiles[i];
      const r = PLANET_RADIUS + tileSurfaceHeight(terr);
      const count = 1 + Math.floor(hash01(i, 61) * 2.2) + (terr.level >= 5 ? 1 : 0);
      for (let k = 0; k < count; k++) {
        const n = tile.corners.length;
        const ck = Math.floor(hash01(i, k, 62) * n) % n;
        const off = k === 0 ? 0.1 * hash01(i, k, 63) : 0.35 + 0.3 * hash01(i, k, 63);
        const p = tile.center.clone().lerp(tile.corners[ck], off * TILE_INSET).normalize().multiplyScalar(r);
        const height = (0.12 + terr.level * 0.035) * (k === 0 ? 1 : 0.55 + hash01(i, k, 64) * 0.35);
        const width = height * (0.75 + hash01(i, k, 65) * 0.35);
        _fwd.set(hash01(i, k, 66) - 0.5, 0.3, hash01(i, k, 67) - 0.5);
        const q = surfaceQuaternion(p, _fwd, new Quaternion());
        const m = new Matrix4().compose(p, q, new Vector3(width, height, width));
        rocks.push({ m, c: hash01(i, k, 68) < 0.5 ? rock : rockDark });
        if (terr.biome === 'snow' || (terr.level >= 4 && terr.temperature < 0.45)) caps.push(m);
      }
    }
    const rockMesh = new InstancedMesh(this.rockGeo, this.mat, Math.max(1, rocks.length));
    rocks.forEach((x, i) => {
      rockMesh.setMatrixAt(i, x.m);
      rockMesh.setColorAt(i, x.c);
    });
    rockMesh.count = rocks.length;
    const capMesh = new InstancedMesh(this.capGeo, this.mat, Math.max(1, caps.length));
    const snow = new Color('#f7f9fb');
    caps.forEach((m, i) => {
      capMesh.setMatrixAt(i, m);
      capMesh.setColorAt(i, snow);
    });
    capMesh.count = caps.length;
    for (const m of [rockMesh, capMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      this.group.add(m);
    }
  }
}

// ───────────────────────── 建築 ─────────────────────────

type BuildingType = 'cottage' | 'townhouse' | 'apartment' | 'tower';
const WINDOW = 0x3c3a3a;

function windows(b: ShapeBuilder, sx: number, sz: number, floors: number, floorH: number, cols: number, y0: number): void {
  for (let f = 0; f < floors; f++) {
    const y = y0 + f * floorH + floorH * 0.55;
    for (let c = 0; c < cols; c++) {
      const x = -sx / 2 + (sx / cols) * (c + 0.5);
      b.box(x, y, sz / 2 + 0.0008, (sx / cols) * 0.45, floorH * 0.42, 0.0016, WINDOW, 1);
      b.box(x, y, -sz / 2 - 0.0008, (sx / cols) * 0.45, floorH * 0.42, 0.0016, WINDOW, 1);
    }
    const zc = Math.max(1, cols - 1);
    for (let c = 0; c < zc; c++) {
      const z = -sz / 2 + (sz / zc) * (c + 0.5);
      b.box(sx / 2 + 0.0008, y, z, 0.0016, floorH * 0.42, (sz / zc) * 0.45, WINDOW, 1);
      b.box(-sx / 2 - 0.0008, y, z, 0.0016, floorH * 0.42, (sz / zc) * 0.45, WINDOW, 1);
    }
  }
}

function buildingGeometry(type: BuildingType): { body: BufferGeometry; roof: BufferGeometry } {
  const body = new ShapeBuilder();
  const roof = new ShapeBuilder();
  switch (type) {
    case 'cottage':
      body.box(0, 0.021, 0, 0.058, 0.042, 0.046, 0xffffff);
      windows(body, 0.058, 0.046, 1, 0.042, 2, 0);
      roof.gable(0, 0.042, 0, 0.058, 0.046, 0.028, 0xffffff);
      roof.box(0.016, 0.07, 0.01, 0.008, 0.018, 0.008, 0xffffff); // 煙囪
      break;
    case 'townhouse':
      body.box(0, 0.04, 0, 0.05, 0.08, 0.05, 0xffffff);
      windows(body, 0.05, 0.05, 2, 0.04, 2, 0);
      roof.gable(0, 0.08, 0, 0.05, 0.05, 0.026, 0xffffff);
      break;
    case 'apartment':
      body.box(0, 0.065, 0, 0.07, 0.13, 0.058, 0xffffff);
      windows(body, 0.07, 0.058, 4, 0.032, 3, 0.002);
      roof.box(0, 0.134, 0, 0.074, 0.008, 0.062, 0xffffff);
      roof.box(0.015, 0.145, -0.01, 0.02, 0.014, 0.018, 0xffffff);
      break;
    case 'tower':
      body.box(0, 0.13, 0, 0.062, 0.26, 0.062, 0xffffff);
      windows(body, 0.062, 0.062, 8, 0.032, 3, 0.002);
      roof.box(0, 0.264, 0, 0.066, 0.008, 0.066, 0xffffff);
      roof.box(0, 0.276, 0, 0.03, 0.016, 0.03, 0xffffff);
      roof.cylinderY(0, 0.284, 0, 0.05, 0.002, 0.001, 4, 0xffffff);
      break;
  }
  const bodyGeo = body.build();
  const roofGeo = roof.build();
  // 建築整體放大，讓城鎮在地塊上更有存在感
  bodyGeo.scale(1.4, 1.4, 1.4);
  roofGeo.scale(1.4, 1.4, 1.4);
  return { body: bodyGeo, roof: roofGeo };
}

const BUILDING_TYPES: BuildingType[] = ['cottage', 'townhouse', 'apartment', 'tower'];
const SLOTS_PER_TILE = 6;

function chooseType(tier: number, tileRank: number, slot: number, h: number): BuildingType {
  if (tier === 0) return h < 0.85 ? 'cottage' : 'townhouse';
  if (tier === 1) return tileRank === 0 && slot === 0 ? 'townhouse' : h < 0.6 ? 'cottage' : 'townhouse';
  if (tier === 2) {
    if (tileRank === 0) return slot <= 2 ? 'apartment' : 'townhouse';
    if (tileRank <= 2) return h < 0.4 ? 'apartment' : 'townhouse';
    return h < 0.5 ? 'townhouse' : 'cottage';
  }
  if (tileRank === 0) return slot <= 1 ? 'tower' : 'apartment';
  if (tileRank <= 3) return h < 0.3 ? 'tower' : 'apartment';
  return h < 0.5 ? 'apartment' : 'townhouse';
}

export class BuildingLayer {
  readonly group = new Group();
  private geos = Object.fromEntries(BUILDING_TYPES.map((t) => [t, buildingGeometry(t)])) as Record<BuildingType, { body: BufferGeometry; roof: BufferGeometry }>;
  private bodyMat = createGlowMaterial({ roughness: 0.8 });
  private roofMat = surfaceMaterial({ roughness: 0.75, flatShading: true }, { snow: true, wet: true });

  constructor(private world: World) {}

  rebuild(): void {
    for (const c of [...this.group.children]) {
      this.group.remove(c);
      (c as InstancedMesh).dispose();
      (c as InstancedMesh).geometry.dispose();
    }
    const w = this.world;
    const tiles = w.sphere.tiles;
    type B = { type: BuildingType; m: Matrix4; wall: Color; roof: Color; tile: number };
    const list: B[] = [];
    for (const town of w.towns) {
      const tier = townTier(town.pop);
      let remaining = w.buildingCount(town);
      town.tiles.forEach((tileId, rank) => {
        if (remaining <= 0) return;
        const tile = tiles[tileId];
        const n = tile.corners.length;
        const r = PLANET_RADIUS + tileSurfaceHeight(w.terrain[tileId]);
        const rot = Math.floor(hash01(tileId, 31) * n);
        const align = tile.corners[rot].clone().sub(tile.center);
        const slotsDirs = [0, 1, 2, 3, 4, 5].slice(0, n);
        for (let slot = 0; slot < SLOTS_PER_TILE && remaining > 0; slot++, remaining--) {
          let p: Vector3;
          if (slot === 0) p = tile.center.clone();
          else {
            const k = (slotsDirs[slot - 1] + rot) % n;
            const dir = tile.corners[k].clone().add(tile.corners[(k + 1) % n]).multiplyScalar(0.5).sub(tile.center);
            p = tile.center.clone().addScaledVector(dir, TILE_INSET * 0.62);
          }
          p.normalize().multiplyScalar(r);
          const h = hash01(tileId, slot, 41);
          const type = chooseType(tier, rank, slot, h);
          const q = surfaceQuaternion(p, align, new Quaternion());
          if (hash01(tileId, slot, 42) < 0.5) q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2));
          const scale = 0.9 + hash01(tileId, slot, 43) * 0.25;
          const wallPalette = type === 'apartment' || type === 'tower' ? TOWER_COLORS : WALL_COLORS;
          list.push({
            type,
            m: new Matrix4().compose(p, q, _s.set(scale, scale * (0.9 + hash01(tileId, slot, 44) * 0.3), scale)),
            wall: wallPalette[Math.floor(hash01(tileId, slot, 45) * wallPalette.length) % wallPalette.length],
            roof: ROOF_COLORS[Math.floor(hash01(tileId, slot, 46) * ROOF_COLORS.length) % ROOF_COLORS.length],
            tile: tileId,
          });
        }
      });
    }
    for (const type of BUILDING_TYPES) {
      const items = list.filter((b) => b.type === type);
      if (items.length === 0) continue;
      const body = new InstancedMesh(this.geos[type].body, this.bodyMat, items.length);
      const roof = new InstancedMesh(this.geos[type].roof.clone(), this.roofMat, items.length);
      setTiles(roof, items.map((b) => b.tile));
      items.forEach((b, i) => {
        body.setMatrixAt(i, b.m);
        roof.setMatrixAt(i, b.m);
        body.setColorAt(i, b.wall);
        roof.setColorAt(i, type === 'apartment' || type === 'tower' ? new Color('#8d9196') : b.roof);
      });
      for (const m of [body, roof]) {
        m.castShadow = true;
        m.receiveShadow = true;
        m.computeBoundingSphere();
        this.group.add(m);
      }
    }
  }
}

// ───────────────────────── 車站 ─────────────────────────

function stationGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  // 月台（在軌道側邊 +Z）
  b.box(0, 0.012, 0.062, 0.28, 0.024, 0.05, '#d8d0c2');
  b.box(0, 0.0245, 0.0385, 0.28, 0.002, 0.004, '#f2d34f'); // 黃線
  // 雨棚柱與屋頂
  for (const x of [-0.08, 0, 0.08]) b.box(x, 0.045, 0.072, 0.005, 0.042, 0.005, '#5d5f63');
  b.box(0, 0.068, 0.066, 0.2, 0.006, 0.04, '#9b3b2e');
  b.box(0, 0.064, 0.066, 0.18, 0.002, 0.03, '#fff1c9', 1); // 燈條
  // 站房
  b.box(0.02, 0.045, 0.118, 0.1, 0.045, 0.05, '#f3ead8');
  b.box(0.02, 0.05, 0.0925, 0.06, 0.016, 0.002, WINDOW, 1);
  b.gable(0.02, 0.0675, 0.118, 0.1, 0.05, 0.026, '#9b3b2e');
  // 站名牌
  b.box(-0.105, 0.05, 0.05, 0.004, 0.05, 0.004, '#5d5f63');
  b.box(-0.105, 0.078, 0.05, 0.004, 0.016, 0.034, '#2f6b4f');
  return b.build().scale(RAIL_SCALE, RAIL_SCALE, RAIL_SCALE);
}

export class StationLayer {
  readonly group = new Group();
  private geo = stationGeometry();
  private mat = createGlowMaterial({ roughness: 0.7 }, new Color(1, 0.86, 0.6), 2.6);

  constructor(private world: World) {}

  rebuild(): void {
    for (const c of [...this.group.children]) this.group.remove(c);
    const w = this.world;
    for (const st of w.stations.values()) {
      const pairs = tilePieces(w.geo, w.net, st.tile);
      if (pairs.length === 0) continue;
      const [a, b] = pairs[0];
      const piece = w.geo.piece(st.tile, a, b);
      const tan = new Vector3();
      const mid = new Vector3();
      samplePiece(piece, b === -1 ? piece.length : piece.length / 2, mid, tan);
      const mesh = new Mesh(this.geo, this.mat);
      mesh.position.copy(mid);
      // 讓月台朝向攝影機較常出現的一側（任意但穩定）
      if (hash01(st.tile, 3) < 0.5) tan.negate();
      surfaceQuaternion(mid, tan, mesh.quaternion);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.station = st.tile;
      this.group.add(mesh);
    }
  }
}

// ───────────────────────── 草叢 ─────────────────────────

function grassTuft(): BufferGeometry {
  const b = new ShapeBuilder();
  const white = new Color(1, 1, 1);
  const blades = 5;
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + 0.4;
    const ox = Math.cos(a) * 0.006;
    const oz = Math.sin(a) * 0.006;
    const h = 0.03 + (i % 2) * 0.012;
    const lean = 0.008;
    const w = 0.0045;
    const sx = -Math.sin(a) * w;
    const sz = Math.cos(a) * w;
    b.tri(new Vector3(ox - sx, 0, oz - sz), new Vector3(ox + sx, 0, oz + sz), new Vector3(ox + Math.cos(a) * lean, h, oz + Math.sin(a) * lean), white);
  }
  return b.build();
}

const GRASS_COLORS = ['#7fb556', '#8cc15e', '#6ea84d', '#9cc768', '#79ad52'].map((c) => new Color(c));
const DRY_GRASS = ['#c2b866', '#b5ae5e', '#cdbf78'].map((c) => new Color(c));

/** 草原上的草叢：風吹過時整片起伏，積雪時被埋住 */
export class GrassLayer {
  readonly group = new Group();
  private geo = grassTuft();
  private mat = surfaceMaterial({ roughness: 0.95, side: DoubleSide }, { sway: 9, wave: true, bury: true });

  constructor(private world: World) {}

  rebuild(): void {
    for (const c of [...this.group.children]) {
      this.group.remove(c);
      (c as InstancedMesh).dispose();
      (c as InstancedMesh).geometry.dispose();
    }
    const w = this.world;
    const tiles = w.sphere.tiles;
    const items: { m: Matrix4; c: Color; tile: number }[] = [];
    for (let i = 0; i < tiles.length; i++) {
      const terr = w.terrain[i];
      if (terr.level < 0 || terr.level > 3) continue;
      if (w.tileTown[i] >= 0 || w.net.hasTrack(i) || w.reserved[i] || w.canal[i]) continue;
      const count = terr.biome === 'grass' ? 15 : terr.biome === 'tundra' ? 6 : terr.biome === 'forest' ? 5 : terr.biome === 'beach' ? 3 : 0;
      if (count === 0) continue;
      const tile = tiles[i];
      const r = PLANET_RADIUS + tileSurfaceHeight(terr);
      const dry = terr.biome === 'beach' || terr.moisture < 0.38;
      const palette = dry ? DRY_GRASS : GRASS_COLORS;
      for (let k = 0; k < count; k++) {
        const n = tile.corners.length;
        const ck = Math.floor(hash01(i, k, 81) * n) % n;
        let u = hash01(i, k, 82);
        let v = hash01(i, k, 83);
        if (u + v > 1) {
          u = 1 - u;
          v = 1 - v;
        }
        const a = tile.corners[ck].clone().sub(tile.center).multiplyScalar(TILE_INSET * 0.9);
        const b = tile.corners[(ck + 1) % n].clone().sub(tile.center).multiplyScalar(TILE_INSET * 0.9);
        const p = tile.center.clone().addScaledVector(a, u).addScaledVector(b, v).normalize().multiplyScalar(r);
        _fwd.set(hash01(i, k, 84) - 0.5, hash01(i, k, 85) - 0.5, hash01(i, k, 86) - 0.5);
        const q = surfaceQuaternion(p, _fwd, new Quaternion());
        const sc = 0.8 + hash01(i, k, 87) * 0.6;
        items.push({ m: new Matrix4().compose(p, q, _s.set(sc, sc * (0.8 + hash01(i, k, 88) * 0.5), sc)), c: palette[Math.floor(hash01(i, k, 89) * palette.length) % palette.length], tile: i });
      }
    }
    const mesh = new InstancedMesh(this.geo.clone(), this.mat, Math.max(1, items.length));
    items.forEach((it, idx) => {
      mesh.setMatrixAt(idx, it.m);
      mesh.setColorAt(idx, it.c);
    });
    mesh.count = items.length;
    setTiles(mesh, items.map((it) => it.tile));
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    this.group.add(mesh);
  }
}
