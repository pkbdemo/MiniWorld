import { Color, IcosahedronGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';

const SMOKE_MAX = 900;

interface Puff {
  pos: Vector3;
  vel: Vector3;
  /** 風造成的持續漂移（世界單位／秒） */
  drift: Vector3;
  age: number;
  life: number;
  size: number;
  grow: number;
  color: Color;
}

const _m = new Matrix4();
const _s = new Vector3();
const _q = new Quaternion();

/** 共用的煙霧粒子：蒸汽火車、工廠煙囪、船的煙囪。上升後被風帶走、擴散、淡出。 */
export class SmokeSystem {
  readonly mesh: InstancedMesh;
  private puffs: Puff[] = [];

  constructor() {
    const mat = new MeshStandardMaterial({ color: '#ffffff', roughness: 1, transparent: true, opacity: 0.8, flatShading: true, depthWrite: false });
    this.mesh = new InstancedMesh(new IcosahedronGeometry(1, 0), mat, SMOKE_MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }

  emit(pos: Vector3, vel: Vector3, drift: Vector3, size: number, life: number, color: Color, grow = 1.5): void {
    if (this.puffs.length >= SMOKE_MAX) this.puffs.shift();
    this.puffs.push({ pos: pos.clone(), vel: vel.clone(), drift: drift.clone(), age: 0, life, size, grow, color });
  }

  update(dt: number): void {
    let n = 0;
    this.puffs = this.puffs.filter((p) => (p.age += dt) < p.life);
    for (const p of this.puffs) {
      p.pos.addScaledVector(p.vel, dt).addScaledVector(p.drift, dt * Math.min(1, p.age * 1.5));
      p.vel.multiplyScalar(1 - dt * 0.9);
      const t = p.age / p.life;
      const size = p.size * (1 + t * p.grow) * (t > 0.7 ? (1 - t) / 0.3 : Math.min(1, t * 6 + 0.3));
      _s.setScalar(size);
      _m.compose(p.pos, _q, _s);
      this.mesh.setMatrixAt(n, _m);
      this.mesh.setColorAt(n, p.color);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
