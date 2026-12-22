import { BufferGeometry, Color, Group, Mesh, Vector3 } from 'three';
import { hash01 } from '../core/rng';
import type { Facility, FacilityKind } from '../sim/facilities';
import type { World } from '../sim/world';
import { FACILITY_SCALE, PLANET_RADIUS, RAIL_SCALE } from '../world/constants';
import { edgeMidpoint } from '../world/hexsphere';
import { createGlowMaterial } from './materials';
import { tileSurfaceHeight } from './planet';
import type { SmokeSystem } from './smoke';
import { ShapeBuilder, surfaceQuaternion } from './util';

const WOOD = '#8a6242';
const STONE = '#e7dccb';
const ROOF = '#b5523b';
const WIN = '#3c3a3a';

/** 傳統風車磨坊：+X 朝向風吹來的方向，轉子在 +X 側 */
function windmillBody(): BufferGeometry {
  const b = new ShapeBuilder();
  b.cylinderY(0, 0, 0, 0.11, 0.042, 0.03, 8, STONE);
  b.cylinderY(0, 0.11, 0, 0.035, 0.034, 0.0, 8, ROOF);
  b.box(0.031, 0.03, 0, 0.002, 0.028, 0.016, WIN, 1);
  b.box(0, 0.075, 0.03, 0.012, 0.014, 0.002, WIN, 1);
  b.box(0.034, 0.118, 0, 0.012, 0.012, 0.012, WOOD); // 軸承
  return b.build();
}

function windmillRotor(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0, 0, 0.008, 0.012, 0.012, WOOD);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const g = new ShapeBuilder();
    g.box(0, 0.045, 0, 0.003, 0.09, 0.004, WOOD);
    g.box(0.001, 0.055, 0.007, 0.002, 0.065, 0.012, '#f3ecdf');
    const geo = g.build();
    geo.rotateX(a);
    b.merge(geo);
  }
  return b.build();
}

/** 現代風力發電機：細長白色塔架、三片葉片 */
function turbineBody(): BufferGeometry {
  const b = new ShapeBuilder();
  b.cylinderY(0, 0, 0, 0.26, 0.009, 0.005, 8, '#f2f4f5');
  b.box(-0.004, 0.265, 0, 0.03, 0.012, 0.012, '#f2f4f5');
  b.box(-0.01, 0.268, 0, 0.004, 0.003, 0.003, '#d23c2c', 1);
  return b.build();
}

function turbineRotor(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0, 0, 0, 0.012, 0.01, 0.01, '#e8eaec');
  for (let i = 0; i < 3; i++) {
    const g = new ShapeBuilder();
    g.box(0, 0.055, 0, 0.002, 0.11, 0.008, '#fafbfb');
    const geo = g.build();
    geo.rotateX((i * Math.PI * 2) / 3);
    b.merge(geo);
  }
  return b.build();
}

/** 水車小屋：+X 朝向水面，水輪的軸沿 Z */
function waterwheelBody(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(-0.01, 0.028, 0, 0.07, 0.056, 0.06, '#e9dcc4');
  b.gable(-0.01, 0.056, 0, 0.07, 0.06, 0.03, '#6f4e37');
  b.box(0.0255, 0.03, 0.012, 0.002, 0.016, 0.012, WIN, 1);
  b.box(0.055, 0.03, 0.035, 0.05, 0.006, 0.006, WOOD); // 支架
  b.box(0.055, 0.03, -0.035, 0.05, 0.006, 0.006, WOOD);
  b.box(0.075, 0.004, 0, 0.05, 0.008, 0.03, '#6c9fb5'); // 水槽
  return b.build();
}

function waterwheelRotor(): BufferGeometry {
  const b = new ShapeBuilder();
  const paddles = 10;
  for (let i = 0; i < paddles; i++) {
    const g = new ShapeBuilder();
    g.box(0, 0.032, 0, 0.004, 0.012, 0.03, WOOD);
    g.box(0, 0.016, 0.0, 0.002, 0.03, 0.002, '#6d4c35');
    const geo = g.build();
    geo.rotateZ((i / paddles) * Math.PI * 2);
    b.merge(geo);
  }
  b.box(0, 0, 0, 0.01, 0.01, 0.04, '#5b4130');
  return b.build();
}

/** 鋸齒屋頂工廠與高煙囪；煙囪頂端在 (−0.04, 0.17, 0.03) */
function factoryGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  b.box(0.01, 0.025, 0, 0.12, 0.05, 0.08, '#c9b9a3');
  for (let i = 0; i < 3; i++) {
    const x = -0.03 + i * 0.04;
    b.box(x, 0.06, 0, 0.038, 0.02, 0.082, '#8c8f93');
    b.box(x + 0.012, 0.062, 0, 0.004, 0.016, 0.07, '#f1e4b5', 1);
  }
  for (let i = 0; i < 4; i++) b.box(-0.03 + i * 0.026, 0.026, 0.0405, 0.016, 0.012, 0.002, WIN, 1);
  b.cylinderY(-0.04, 0.0, 0.03, 0.17, 0.012, 0.009, 8, '#a5543d');
  b.box(-0.04, 0.12, 0.03, 0.02, 0.006, 0.02, '#e8e2d8');
  b.box(0.07, 0.02, -0.02, 0.03, 0.04, 0.035, '#7b8a6f'); // 儲槽
  return b.build();
}

const CHIMNEY_TOP = new Vector3(-0.04, 0.175, 0.03);
const SMOKE_COLOR = new Color('#c9c7c4');

interface Visual {
  root: Group;
  rotor?: Mesh;
  /** 轉子旋轉軸（局部座標） */
  axis: 'x' | 'z';
}

/** 設施的 3D 外觀與動畫 */
export class FacilityLayer {
  readonly group = new Group();
  private mat = createGlowMaterial({ roughness: 0.75 }, new Color(1, 0.8, 0.5), 2.2);
  private geos: Record<FacilityKind, { body: BufferGeometry; rotor?: BufferGeometry }> = {
    windmill: { body: windmillBody(), rotor: windmillRotor() },
    turbine: { body: turbineBody(), rotor: turbineRotor() },
    waterwheel: { body: waterwheelBody(), rotor: waterwheelRotor() },
    factory: { body: factoryGeometry() },
  };
  private visuals = new Map<number, Visual>();
  private smokeClock = new Map<number, number>();
  private site: Group;
  private siteTile = -2;

  constructor(
    private world: World,
    private smoke: SmokeSystem
  ) {
    this.site = this.buildSite();
    this.group.add(this.site);
  }

  rebuild(): void {
    for (const v of this.visuals.values()) this.group.remove(v.root);
    this.visuals.clear();
    const w = this.world;
    for (const f of w.facilities.list) {
      const g = this.geos[f.kind];
      const root = new Group();
      const body = new Mesh(g.body, this.mat);
      body.castShadow = true;
      body.receiveShadow = true;
      root.add(body);
      const v: Visual = { root, axis: f.kind === 'waterwheel' ? 'z' : 'x' };
      if (g.rotor) {
        const rotor = new Mesh(g.rotor, this.mat);
        rotor.castShadow = true;
        if (f.kind === 'windmill') rotor.position.set(0.045, 0.118, 0);
        else if (f.kind === 'turbine') rotor.position.set(0.016, 0.265, 0);
        else rotor.position.set(0.075, 0.03, 0);
        root.add(rotor);
        v.rotor = rotor;
      }
      const tile = w.sphere.tiles[f.tile];
      // 一格放一座；稍微偏離中心避免和路網對齊
      let base = tile.center.clone().add(tile.corners[Math.floor(hash01(f.tile, 5) * tile.corners.length)].clone().sub(tile.center).multiplyScalar(0.18));
      if (f.kind === 'waterwheel') {
        // 水車蓋在岸邊，水輪伸向水面
        let best = tile.neighbors[0];
        for (const nb of tile.neighbors) if (w.sphere.tiles[nb].center.dot(f.waterDir) > w.sphere.tiles[best].center.dot(f.waterDir)) best = nb;
        base = tile.center.clone().lerp(edgeMidpoint(tile, best), 0.68);
      }
      const p = base.normalize().multiplyScalar(PLANET_RADIUS + tileSurfaceHeight(w.terrain[f.tile]));
      root.position.copy(p);
      root.userData.facility = f.id;
      this.place(f, root);
      const vary = f.kind === 'turbine' ? 0.9 + hash01(f.tile, 8) * 0.2 : 1;
      root.scale.setScalar(FACILITY_SCALE[f.kind] * vary);
      this.visuals.set(f.id, v);
      this.group.add(root);
    }
  }

  private place(f: Facility, root: Group): void {
    const dir = f.kind === 'windmill' || f.kind === 'turbine' ? f.facing : f.waterDir;
    surfaceQuaternion(root.position, dir, root.quaternion);
  }

  update(dt: number, gameDt: number): void {
    const w = this.world;
    for (const f of w.facilities.list) {
      const v = this.visuals.get(f.id);
      if (!v) continue;
      if (v.rotor) {
        if (v.axis === 'x') v.rotor.rotation.x = f.rotor;
        else v.rotor.rotation.z = -f.rotor;
      }
      if (f.kind === 'windmill' || f.kind === 'turbine') this.place(f, v.root);
      if (f.kind === 'factory' && gameDt > 0) this.emitSmoke(f, v.root, gameDt);
    }
    this.updateSite(dt);
  }

  private emitSmoke(f: Facility, root: Group, dt: number): void {
    const interval = 0.5 / Math.max(0.15, f.output);
    const t = (this.smokeClock.get(f.id) ?? hash01(f.id) * interval) + dt;
    if (t < interval) {
      this.smokeClock.set(f.id, t);
      return;
    }
    this.smokeClock.set(f.id, 0);
    const top = CHIMNEY_TOP.clone().multiply(root.scale).applyQuaternion(root.quaternion).add(root.position);
    const up = top.clone().normalize();
    const wd = this.world.weather.wind;
    const drift = new Vector3(wd[f.tile * 3], wd[f.tile * 3 + 1], wd[f.tile * 3 + 2]).multiplyScalar(0.06);
    // 風越大，煙越早被吹斜
    const vel = up.multiplyScalar(0.05 / (1 + drift.length() * 8));
    const jitter = new Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.006);
    this.smoke.emit(top, vel.add(jitter), drift, 0.015 + f.output * 0.009, 2.4 + Math.random() * 1.2, SMOKE_COLOR, 2.2);
  }

  // ───── 施工中的工地 ─────

  private buildSite(): Group {
    const b = new ShapeBuilder();
    // 小吊車與三角錐
    b.box(0, 0.004, 0, 0.06, 0.008, 0.04, '#e0b23c');
    b.box(-0.015, 0.05, 0, 0.008, 0.09, 0.008, '#e0b23c');
    b.box(0.01, 0.094, 0, 0.06, 0.006, 0.006, '#e0b23c');
    b.box(0.038, 0.075, 0, 0.002, 0.035, 0.002, '#333');
    for (const [x, z] of [
      [0.05, 0.03],
      [0.05, -0.03],
      [-0.045, 0.035],
    ]) {
      b.cylinderY(x, 0, z, 0.018, 0.007, 0.0, 6, '#ee6a2f');
    }
    const m = new Mesh(b.build(), this.mat);
    m.castShadow = true;
    const g = new Group();
    g.scale.setScalar(RAIL_SCALE);
    g.add(m);
    g.visible = false;
    return g;
  }

  private updateSite(dt: number): void {
    const tile = this.world.planner.site;
    if (tile === null) {
      this.site.visible = false;
      this.siteTile = -2;
      return;
    }
    const w = this.world;
    const p = w.tileTop(tile, new Vector3());
    const tiles = w.sphere.tiles;
    const side = tiles[tile].corners[0].clone().sub(tiles[tile].center).multiplyScalar(0.35 * PLANET_RADIUS);
    if (tile !== this.siteTile) {
      this.siteTile = tile;
      this.site.position.copy(p).add(side);
      surfaceQuaternion(this.site.position, side, this.site.quaternion);
    } else {
      this.site.position.lerp(p.add(side), Math.min(1, dt * 6));
    }
    this.site.visible = w.geo.kind(tile) !== 'tunnel';
  }

}

