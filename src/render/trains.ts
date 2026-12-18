import {
  BufferGeometry,
  Color,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import type { Train } from '../sim/train';
import type { TrainKind } from '../sim/types';
import type { World } from '../sim/world';
import { createGlowMaterial } from './materials';
import { ShapeBuilder, surfaceQuaternion } from './util';

const L = 0.15; // 車廂長
const WIN = '#2d3038';

function bogies(b: ShapeBuilder, color = '#26282b'): void {
  for (const x of [-L * 0.32, L * 0.32]) {
    b.box(x, 0.012, 0.022, 0.034, 0.018, 0.006, color);
    b.box(x, 0.012, -0.022, 0.034, 0.018, 0.006, color);
  }
  b.box(0, 0.022, 0, L * 0.92, 0.008, 0.046, '#303236');
}

function windowRow(b: ShapeBuilder, y: number, h: number, x0: number, x1: number, count: number, z: number): void {
  const step = (x1 - x0) / count;
  for (let i = 0; i < count; i++) {
    const x = x0 + step * (i + 0.5);
    b.box(x, y, z + 0.0008, step * 0.62, h, 0.0016, WIN, 1);
    b.box(x, y, -z - 0.0008, step * 0.62, h, 0.0016, WIN, 1);
  }
}

function steamLoco(): BufferGeometry {
  const b = new ShapeBuilder();
  const green = '#2e5a43';
  b.box(0, 0.02, 0, L, 0.014, 0.05, '#1f1f22');
  for (const x of [-0.035, 0.005, 0.045]) {
    b.box(x, 0.016, 0.026, 0.026, 0.026, 0.004, '#b33a2c');
    b.box(x, 0.016, -0.026, 0.026, 0.026, 0.004, '#b33a2c');
  }
  // 鍋爐與煙箱
  b.cylinderX(0.022, 0.05, 0, 0.08, 0.021, 10, green);
  b.cylinderX(0.066, 0.05, 0, 0.012, 0.022, 10, '#222326');
  b.cylinderY(0.052, 0.068, 0, 0.026, 0.008, 0.011, 8, '#222326'); // 煙囪
  b.cylinderY(0.02, 0.068, 0, 0.012, 0.009, 0.007, 8, '#c9a54a'); // 汽包
  // 駕駛室
  b.box(-0.045, 0.058, 0, 0.05, 0.062, 0.054, green);
  b.box(-0.045, 0.092, 0, 0.058, 0.006, 0.06, '#1f1f22');
  b.box(-0.04, 0.068, 0.0278, 0.022, 0.016, 0.0016, WIN, 1);
  b.box(-0.04, 0.068, -0.0278, 0.022, 0.016, 0.0016, WIN, 1);
  b.box(-0.0195, 0.072, 0, 0.0016, 0.014, 0.036, WIN, 1);
  // 前方車燈與緩衝樑
  b.box(0.076, 0.024, 0, 0.006, 0.012, 0.054, '#b33a2c');
  b.box(0.073, 0.072, 0, 0.006, 0.01, 0.01, '#fff3c4', 1);
  return b.build();
}

function steamCoach(): BufferGeometry {
  const b = new ShapeBuilder();
  bogies(b);
  b.box(0, 0.05, 0, L * 0.96, 0.048, 0.052, '#8a3a30');
  b.box(0, 0.034, 0, L * 0.962, 0.008, 0.053, '#efe2c4');
  windowRow(b, 0.056, 0.016, -L * 0.42, L * 0.42, 5, 0.026);
  b.gable(0, 0.074, 0, L * 0.94, 0.05, 0.012, '#45403b', 0.003);
  return b.build();
}

function electricCar(cab: boolean): BufferGeometry {
  const b = new ShapeBuilder();
  bogies(b);
  const len = L * 0.97;
  b.box(0, 0.052, 0, len, 0.056, 0.054, '#eef1ee');
  b.box(0, 0.034, 0, len + 0.001, 0.01, 0.055, '#2f8f6a');
  b.box(0, 0.078, 0, len, 0.006, 0.05, '#9aa1a6');
  windowRow(b, 0.058, 0.018, -len * 0.4, cab ? len * 0.25 : len * 0.4, cab ? 4 : 5, 0.027);
  if (cab) {
    b.box(len / 2 + 0.0008, 0.06, 0, 0.0016, 0.022, 0.044, WIN, 1);
    b.box(len / 2 + 0.001, 0.036, 0.016, 0.002, 0.006, 0.008, '#fff3c4', 1);
    b.box(len / 2 + 0.001, 0.036, -0.016, 0.002, 0.006, 0.008, '#fff3c4', 1);
    // 集電弓
    b.box(-0.02, 0.09, 0, 0.03, 0.002, 0.03, '#3a3c40');
    b.box(-0.02, 0.1, 0, 0.004, 0.02, 0.002, '#3a3c40');
  }
  return b.build();
}

function bulletCar(cab: boolean): BufferGeometry {
  const b = new ShapeBuilder();
  bogies(b, '#3a3d42');
  const body = '#f6f7f8';
  const stripe = '#2b5fae';
  if (cab) {
    const bodyLen = L * 0.55;
    const x0 = -L / 2;
    const x1 = x0 + bodyLen;
    b.box((x0 + x1) / 2, 0.052, 0, bodyLen, 0.054, 0.054, body);
    b.box((x0 + x1) / 2, 0.036, 0, bodyLen + 0.001, 0.008, 0.055, stripe);
    windowRow(b, 0.06, 0.014, x0 + 0.01, x1 - 0.01, 3, 0.027);
    // 子彈車頭：楔形
    const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const tip = L / 2;
    const c = new Color(body);
    const yb = 0.025;
    const yt = 0.079;
    const z = 0.027;
    b.quad(v(x1, yt, -z), v(x1, yt, z), v(tip, 0.04, 0.008), v(tip, 0.04, -0.008), c); // 頂
    b.quad(v(x1, yb, z), v(tip, yb + 0.004, 0.008), v(tip, 0.04, 0.008), v(x1, yt, z), c); // 側
    b.quad(v(x1, yb, -z), v(x1, yt, -z), v(tip, 0.04, -0.008), v(tip, yb + 0.004, -0.008), c);
    b.quad(v(tip, yb + 0.004, -0.008), v(tip, 0.04, -0.008), v(tip, 0.04, 0.008), v(tip, yb + 0.004, 0.008), c);
    b.tri(v(x1 + 0.012, 0.072, 0.02), v(x1 + 0.03, 0.062, 0.012), v(x1 + 0.012, 0.072, -0.02), new Color(WIN), 1);
    b.box(tip - 0.004, 0.034, 0, 0.006, 0.004, 0.02, '#fff3c4', 1);
  } else {
    const len = L * 0.97;
    b.box(0, 0.052, 0, len, 0.054, 0.054, body);
    b.box(0, 0.036, 0, len + 0.001, 0.008, 0.055, stripe);
    windowRow(b, 0.06, 0.014, -len * 0.42, len * 0.42, 6, 0.027);
  }
  return b.build();
}

interface CarModels {
  head: BufferGeometry;
  middle: BufferGeometry;
  /** 尾車（反向擺放的駕駛車）；沒有則用 middle */
  tail?: BufferGeometry;
}

const SMOKE_MAX = 220;

interface Puff {
  pos: Vector3;
  vel: Vector3;
  age: number;
  life: number;
  size: number;
}

/** 列車模型與蒸汽白煙。每列車一個 Group，每節車廂一個 Mesh。 */
export class TrainLayer {
  readonly group = new Group();
  private models: Record<TrainKind, CarModels>;
  private mat = createGlowMaterial({ roughness: 0.55, metalness: 0.05 }, new Color(1, 0.86, 0.55), 2.4);
  private visuals = new Map<number, Group>();
  private smoke: InstancedMesh;
  private puffs: Puff[] = [];
  private smokeClock = new Map<number, number>();
  private up = new Vector3();
  private q = new Quaternion();
  private flipQ = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

  constructor(private world: World) {
    const cabE = electricCar(true);
    const cabB = bulletCar(true);
    this.models = {
      steam: { head: steamLoco(), middle: steamCoach() },
      electric: { head: cabE, middle: electricCar(false), tail: cabE },
      bullet: { head: cabB, middle: bulletCar(false), tail: cabB },
    };
    const puffGeo = new IcosahedronGeometry(1, 0);
    const puffMat = new MeshStandardMaterial({ color: '#f4f4f2', roughness: 1, transparent: true, opacity: 0.82, flatShading: true, depthWrite: false });
    this.smoke = new InstancedMesh(puffGeo, puffMat, SMOKE_MAX);
    this.smoke.count = 0;
    this.smoke.frustumCulled = false;
    this.group.add(this.smoke);
  }

  sync(): void {
    const ids = new Set(this.world.trains.map((t) => t.id));
    for (const [id, g] of this.visuals) {
      if (!ids.has(id)) {
        this.group.remove(g);
        this.visuals.delete(id);
      }
    }
    for (const tr of this.world.trains) {
      if (this.visuals.has(tr.id)) continue;
      const g = new Group();
      const models = this.models[tr.kind];
      const n = tr.poses.length;
      for (let i = 0; i < n; i++) {
        const geo = i === 0 ? models.head : i === n - 1 && models.tail ? models.tail : models.middle;
        const m = new Mesh(geo, this.mat);
        m.castShadow = true;
        m.userData.flip = i === n - 1 && !!models.tail;
        g.add(m);
      }
      g.userData.trainId = tr.id;
      this.visuals.set(tr.id, g);
      this.group.add(g);
    }
  }

  update(dt: number): void {
    for (const tr of this.world.trains) {
      const g = this.visuals.get(tr.id);
      if (!g) continue;
      tr.poses.forEach((pose, i) => {
        const m = g.children[i] as Mesh;
        this.up.copy(pose.position).normalize();
        m.position.copy(pose.position).addScaledVector(this.up, 0.004);
        surfaceQuaternion(pose.position, pose.forward, m.quaternion);
        if (m.userData.flip) m.quaternion.multiply(this.flipQ);
        m.visible = !pose.hidden;
      });
      if (tr.kind === 'steam') this.emitSmoke(tr, dt);
    }
    this.updateSmoke(dt);
  }

  private emitSmoke(tr: Train, dt: number): void {
    const pose = tr.poses[0];
    if (pose.hidden) return;
    const rate = tr.state === 'moving' ? 0.09 + 0.1 * (1 - tr.speed / tr.spec.speed) : 0.45;
    const t = (this.smokeClock.get(tr.id) ?? 0) + dt;
    if (t < rate) {
      this.smokeClock.set(tr.id, t);
      return;
    }
    this.smokeClock.set(tr.id, 0);
    if (this.puffs.length >= SMOKE_MAX) this.puffs.shift();
    const up = pose.position.clone().normalize();
    const pos = pose.position.clone().addScaledVector(pose.forward, 0.052).addScaledVector(up, 0.1);
    const drift = new Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.02);
    this.puffs.push({
      pos,
      vel: up.multiplyScalar(0.07).add(drift).addScaledVector(pose.forward, -tr.speed * 0.25),
      age: 0,
      life: 1.1 + Math.random() * 0.6,
      size: 0.009 + Math.random() * 0.005,
    });
  }

  private updateSmoke(dt: number): void {
    const m = new Matrix4();
    const s = new Vector3();
    let n = 0;
    this.puffs = this.puffs.filter((p) => (p.age += dt) < p.life);
    for (const p of this.puffs) {
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(1 - dt * 0.8);
      const t = p.age / p.life;
      const size = p.size * (1 + t * 1.5) * (t > 0.75 ? (1 - t) / 0.25 : 1);
      s.setScalar(size);
      m.compose(p.pos, this.q, s);
      this.smoke.setMatrixAt(n++, m);
    }
    this.smoke.count = n;
    this.smoke.instanceMatrix.needsUpdate = true;
  }

  /** 列車中心點（給點選與跟拍用） */
  trainCenter(tr: Train, out = new Vector3()): Vector3 {
    const mid = tr.poses[Math.floor(tr.poses.length / 2)];
    return out.copy(mid.position);
  }
}
