import { BufferAttribute, BufferGeometry, Color, Matrix4, Quaternion, Vector3 } from 'three';

const _m = new Matrix4();
const _f = new Vector3();
const _u = new Vector3();
const _r = new Vector3();

export type ColorLike = Color | number | string;
const toColor = (c: ColorLike) => (c instanceof Color ? c : new Color(c));

/** 在球面上擺放物件：模型 +Y 朝外（地表法線），+X 朝 forward。 */
export function surfaceQuaternion(position: Vector3, forward: Vector3, out: Quaternion): Quaternion {
  _u.copy(position).normalize();
  _f.copy(forward).addScaledVector(_u, -forward.dot(_u));
  if (_f.lengthSq() < 1e-10) _f.set(_u.y, -_u.x, 0).normalize();
  _f.normalize();
  _r.crossVectors(_f, _u);
  _m.makeBasis(_f, _u, _r);
  return out.setFromRotationMatrix(_m);
}

/**
 * 簡易幾何拼裝器：把多個帶顏色的方塊／形狀合併成一個非索引幾何，
 * 用於火車、房屋、車站等小模型（每個模型只需一次 draw call）。
 */
export class ShapeBuilder {
  private pos: number[] = [];
  private col: number[] = [];
  private glow: number[] = [];

  /** 加入一個三角形 */
  tri(a: Vector3, b: Vector3, c: Vector3, color: Color, glow = 0): this {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i++) {
      this.col.push(color.r, color.g, color.b);
      this.glow.push(glow);
    }
    return this;
  }

  quad(a: Vector3, b: Vector3, c: Vector3, d: Vector3, color: Color, glow = 0): this {
    return this.tri(a, b, c, color, glow).tri(a, c, d, color, glow);
  }

  /** 軸對齊方塊：中心 (cx, cy, cz)，尺寸 (sx, sy, sz) */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, color: ColorLike, glow = 0, skipBottom = true): this {
    const c = toColor(color);
    const x0 = cx - sx / 2, x1 = cx + sx / 2;
    const y0 = cy - sy / 2, y1 = cy + sy / 2;
    const z0 = cz - sz / 2, z1 = cz + sz / 2;
    const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
    this.quad(v(x0, y1, z0), v(x0, y1, z1), v(x1, y1, z1), v(x1, y1, z0), c, glow); // top
    this.quad(v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1), c, glow); // +z
    this.quad(v(x1, y0, z0), v(x0, y0, z0), v(x0, y1, z0), v(x1, y1, z0), c, glow); // -z
    this.quad(v(x1, y0, z1), v(x1, y0, z0), v(x1, y1, z0), v(x1, y1, z1), c, glow); // +x
    this.quad(v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1), v(x0, y1, z0), c, glow); // -x
    if (!skipBottom) this.quad(v(x0, y0, z0), v(x1, y0, z0), v(x1, y0, z1), v(x0, y0, z1), c, glow);
    return this;
  }

  /** 人字屋頂（屋脊沿 X 軸） */
  gable(cx: number, baseY: number, cz: number, sx: number, sz: number, h: number, color: ColorLike, overhang = 0.006): this {
    const c = toColor(color);
    const x0 = cx - sx / 2 - overhang, x1 = cx + sx / 2 + overhang;
    const z0 = cz - sz / 2 - overhang, z1 = cz + sz / 2 + overhang;
    const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const top = baseY + h;
    this.quad(v(x0, baseY, z1), v(x1, baseY, z1), v(x1, top, cz), v(x0, top, cz), c);
    this.quad(v(x1, baseY, z0), v(x0, baseY, z0), v(x0, top, cz), v(x1, top, cz), c);
    // 山牆
    const wall = c.clone().multiplyScalar(0.82);
    this.tri(v(x1, baseY, z1), v(x1, baseY, z0), v(x1, top, cz), wall);
    this.tri(v(x0, baseY, z0), v(x0, baseY, z1), v(x0, top, cz), wall);
    return this;
  }

  /** 沿 X 軸的多邊形柱（圓柱近似），用於鍋爐、煙囪 */
  cylinderX(cx: number, cy: number, cz: number, length: number, radius: number, sides: number, color: ColorLike, glow = 0): this {
    const c = toColor(color);
    const x0 = cx - length / 2, x1 = cx + length / 2;
    const ring = (x: number, i: number) =>
      new Vector3(x, cy + Math.cos((i / sides) * Math.PI * 2) * radius, cz + Math.sin((i / sides) * Math.PI * 2) * radius);
    for (let i = 0; i < sides; i++) {
      this.quad(ring(x0, i), ring(x0, i + 1), ring(x1, i + 1), ring(x1, i), c, glow);
      this.tri(new Vector3(x1, cy, cz), ring(x1, i), ring(x1, i + 1), c, glow);
      this.tri(new Vector3(x0, cy, cz), ring(x0, i + 1), ring(x0, i), c, glow);
    }
    return this;
  }

  cylinderY(cx: number, y0: number, cz: number, height: number, r0: number, r1: number, sides: number, color: ColorLike): this {
    const c = toColor(color);
    const p = (y: number, r: number, i: number) =>
      new Vector3(cx + Math.cos((i / sides) * Math.PI * 2) * r, y, cz + Math.sin((i / sides) * Math.PI * 2) * r);
    const y1 = y0 + height;
    for (let i = 0; i < sides; i++) {
      this.quad(p(y0, r0, i + 1), p(y0, r0, i), p(y1, r1, i), p(y1, r1, i + 1), c);
      if (r1 > 0) this.tri(new Vector3(cx, y1, cz), p(y1, r1, i + 1), p(y1, r1, i), c);
    }
    return this;
  }

  /** 併入另一個由 ShapeBuilder 產生的幾何（可先旋轉、平移） */
  merge(g: BufferGeometry): this {
    const pos = g.attributes.position.array as Float32Array;
    const col = g.attributes.color.array as Float32Array;
    const glow = g.attributes.glow?.array as Float32Array | undefined;
    for (let i = 0; i < pos.length; i++) this.pos.push(pos[i]);
    for (let i = 0; i < col.length; i++) this.col.push(col[i]);
    for (let i = 0; i < pos.length / 3; i++) this.glow.push(glow ? glow[i] : 0);
    return this;
  }

  /** 低多邊形球（橢球），用於熱氣球、飛船 */
  sphere(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, color: ColorLike, segments = 8, rings = 6, glow = 0): this {
    const c = toColor(color);
    const p = (i: number, j: number) => {
      const th = (j / rings) * Math.PI;
      const ph = (i / segments) * Math.PI * 2;
      return new Vector3(cx + Math.sin(th) * Math.cos(ph) * rx, cy + Math.cos(th) * ry, cz + Math.sin(th) * Math.sin(ph) * rz);
    };
    const center = new Vector3(cx, cy, cz);
    // 確保三角形朝外
    const out = (a: Vector3, b: Vector3, d: Vector3) => {
      const n = b.clone().sub(a).cross(d.clone().sub(a));
      const m = a.clone().add(b).add(d).multiplyScalar(1 / 3).sub(center);
      if (n.dot(m) < 0) this.tri(a, d, b, c, glow);
      else this.tri(a, b, d, c, glow);
    };
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < segments; i++) {
        const a = p(i, j);
        const b = p(i + 1, j);
        const d = p(i, j + 1);
        const e = p(i + 1, j + 1);
        if (j > 0) out(a, b, e);
        if (j < rings - 1) out(a, e, d);
      }
    }
    return this;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('glow', new BufferAttribute(new Float32Array(this.glow), 1));
    g.computeVertexNormals();
    return g;
  }
}
