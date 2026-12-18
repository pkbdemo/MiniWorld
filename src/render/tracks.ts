import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import type { World } from '../sim/world';
import { PLANET_RADIUS, levelHeight } from '../world/constants';
import { CENTER, samplePiece, tilePieces, type Piece } from '../world/rail';
import { COLORS } from './palette';
import { ShapeBuilder, surfaceQuaternion } from './util';

const GAUGE = 0.024;
const BALLAST_TOP = 0.045;
const BALLAST_BOTTOM = 0.07;
const SKIRT = 0.07;
const SLEEPER_SPACING = 0.032;

/** 沿折線擠出斷面的工具：收集頂點與顏色 */
class Strip {
  pos: number[] = [];
  col: number[] = [];

  quad(a: Vector3, b: Vector3, c: Vector3, d: Vector3, color: Color): void {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
    for (let i = 0; i < 6; i++) this.col.push(color.r, color.g, color.b);
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.computeVertexNormals();
    return g;
  }
}

interface Frame {
  p: Vector3;
  up: Vector3;
  side: Vector3;
}

function frames(points: Vector3[]): Frame[] {
  return points.map((p, i) => {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const tan = next.clone().sub(prev).normalize();
    const up = p.clone().normalize();
    const side = tan.clone().cross(up).normalize();
    return { p, up, side };
  });
}

/** 把一段斷面（以 side/up 座標表示）沿 frames 擠出 */
function extrude(strip: Strip, fr: Frame[], profile: [number, number][], color: Color, closed = false): void {
  const at = (f: Frame, [s, u]: [number, number]) => f.p.clone().addScaledVector(f.side, s).addScaledVector(f.up, u);
  for (let i = 0; i < fr.length - 1; i++) {
    const segs = closed ? profile.length : profile.length - 1;
    for (let k = 0; k < segs; k++) {
      const p0 = profile[k];
      const p1 = profile[(k + 1) % profile.length];
      strip.quad(at(fr[i], p0), at(fr[i], p1), at(fr[i + 1], p1), at(fr[i + 1], p0), color);
    }
  }
}

const BALLAST_PROFILE: [number, number][] = [
  [-BALLAST_BOTTOM, -SKIRT],
  [-BALLAST_BOTTOM, -0.006],
  [-BALLAST_TOP, 0],
  [BALLAST_TOP, 0],
  [BALLAST_BOTTOM, -0.006],
  [BALLAST_BOTTOM, -SKIRT],
];
const GIRDER_PROFILE: [number, number][] = [
  [-0.05, -0.04],
  [-0.05, 0],
  [0.05, 0],
  [0.05, -0.04],
];
const RAIL_PROFILE = (o: number): [number, number][] => [
  [o - 0.004, 0.006],
  [o - 0.004, 0.015],
  [o + 0.004, 0.015],
  [o + 0.004, 0.006],
];

function portalGeometry(): BufferGeometry {
  const b = new ShapeBuilder();
  const stone = COLORS.portalStone;
  b.box(0, 0.04, 0, 0.03, 0.08, 0.15, stone); // 正面牆（沿 Z 方向橫跨軌道）
  b.box(0.016, 0.03, 0, 0.004, 0.06, 0.07, COLORS.portalDark);
  b.box(0, 0.083, 0, 0.034, 0.008, 0.16, '#8f8474');
  return b.build();
}

function bufferStopGeometry(): BufferGeometry {
  return new ShapeBuilder()
    .box(0, 0.015, 0, 0.012, 0.03, 0.06, '#c4442f')
    .box(0.008, 0.022, 0, 0.004, 0.012, 0.066, '#f1f1f1')
    .build();
}

function pierGeometry(): BufferGeometry {
  return new ShapeBuilder().cylinderY(0, 0, 0, 1, 0.022, 0.018, 6, COLORS.bridgePier).build();
}

/** 鐵道網的完整 3D 外觀：道床、枕木、鋼軌、鋼梁橋、橋墩、隧道口與車擋。 */
export class TrackLayer {
  readonly group = new Group();
  private mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  private railMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.6 });
  private sleeperGeo = new ShapeBuilder().box(0, 0.003, 0, 0.012, 0.006, 0.068, COLORS.sleeper).build();
  private portalGeo = portalGeometry();
  private bufferGeo = bufferStopGeometry();
  private pierGeo = pierGeometry();

  constructor(private world: World) {}

  rebuild(): void {
    for (const c of [...this.group.children]) {
      this.group.remove(c);
      if (c instanceof InstancedMesh) c.dispose();
      else if (c instanceof Mesh && c.geometry !== this.portalGeo && c.geometry !== this.bufferGeo) c.geometry.dispose();
    }
    const w = this.world;
    const ballast = new Strip();
    const rails = new Strip();
    const sleepers: Matrix4[] = [];
    const piers: Matrix4[] = [];
    const portals: Matrix4[] = [];
    const buffers: Matrix4[] = [];
    const q = new Quaternion();
    const tmp = new Vector3();
    const tan = new Vector3();

    for (const tile of w.net.tiles()) {
      const kind = w.geo.kind(tile);
      for (const [a, b] of tilePieces(w.geo, w.net, tile)) {
        const piece = w.geo.piece(tile, a, b);
        this.addPiece(piece, ballast, rails, sleepers);
        if (b === CENTER && !w.stations.has(tile) && kind !== 'tunnel') {
          samplePiece(piece, piece.length, tmp, tan);
          buffers.push(new Matrix4().compose(tmp.clone(), surfaceQuaternion(tmp, tan, q).clone(), new Vector3(1, 1, 1)));
        }
        // 隧道口：從露天轉為被山體覆蓋的位置
        for (let i = 1; i < piece.points.length; i++) {
          if (piece.covered[i] !== piece.covered[i - 1] && kind !== 'tunnel') {
            const p = piece.points[piece.covered[i] ? i - 1 : i];
            tan.copy(piece.points[i]).sub(piece.points[i - 1]);
            if (!piece.covered[i]) tan.negate();
            portals.push(new Matrix4().compose(p.clone(), surfaceQuaternion(p, tan, q).clone(), new Vector3(1, 1, 1)));
          }
        }
      }
      if (kind === 'bridge') {
        const center = w.sphere.tiles[tile].center;
        const deck = w.geo.trackHeight(tile);
        const floor = levelHeight(w.terrain[tile].level);
        const height = deck - floor - 0.03;
        const pos = center.clone().multiplyScalar(PLANET_RADIUS + floor);
        piers.push(new Matrix4().compose(pos, surfaceQuaternion(pos, new Vector3(1, 0, 0), q).clone(), new Vector3(1, height, 1)));
      }
    }

    const ballastMesh = new Mesh(ballast.geometry(), this.mat);
    ballastMesh.receiveShadow = true;
    ballastMesh.castShadow = true;
    const railMesh = new Mesh(rails.geometry(), this.railMat);
    railMesh.castShadow = true;
    this.group.add(ballastMesh, railMesh);
    const instanced = (geo: BufferGeometry, list: Matrix4[], mat = this.mat) => {
      if (list.length === 0) return;
      const m = new InstancedMesh(geo, mat, list.length);
      list.forEach((x, i) => m.setMatrixAt(i, x));
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      this.group.add(m);
    };
    instanced(this.sleeperGeo, sleepers);
    instanced(this.pierGeo, piers);
    instanced(this.portalGeo, portals);
    instanced(this.bufferGeo, buffers);
  }

  private addPiece(piece: Piece, ballast: Strip, rails: Strip, sleepers: Matrix4[]): void {
    if (piece.kind === 'tunnel') return;
    // 切掉被山體覆蓋的部分
    const pts: Vector3[] = [];
    for (let i = 0; i < piece.points.length; i++) {
      if (!piece.covered[i] || (i > 0 && !piece.covered[i - 1]) || (i < piece.points.length - 1 && !piece.covered[i + 1])) pts.push(piece.points[i]);
    }
    if (pts.length < 2) return;
    const fr = frames(pts);
    if (piece.kind === 'bridge') {
      extrude(ballast, fr, GIRDER_PROFILE, COLORS.bridgeGirder, true);
      // 欄杆
      extrude(ballast, fr, [[-0.05, 0], [-0.05, 0.02], [-0.046, 0.02], [-0.046, 0]], COLORS.bridgeGirder);
      extrude(ballast, fr, [[0.046, 0], [0.046, 0.02], [0.05, 0.02], [0.05, 0]], COLORS.bridgeGirder);
    } else {
      extrude(ballast, fr, BALLAST_PROFILE, COLORS.ballast);
    }
    extrude(rails, fr, RAIL_PROFILE(-GAUGE), COLORS.rail);
    extrude(rails, fr, RAIL_PROFILE(GAUGE), COLORS.rail);

    // 枕木：沿長度等距
    const tmp = new Vector3();
    const tan = new Vector3();
    const q = new Quaternion();
    const len = piece.length;
    const offset = (SLEEPER_SPACING / 2) % SLEEPER_SPACING;
    for (let s = offset; s < len; s += SLEEPER_SPACING) {
      const covered = samplePiece(piece, s, tmp, tan);
      if (covered) continue;
      sleepers.push(new Matrix4().compose(tmp.clone(), surfaceQuaternion(tmp, tan, q).clone(), new Vector3(1, 1, 1)));
    }
  }
}

/** 鋪軌預覽：沿規劃路線的半透明色帶 */
export class TrackPreview {
  readonly mesh: Mesh;
  private mat = new MeshBasicMaterial({ color: COLORS.ghost, transparent: true, opacity: 0.55, depthWrite: false, vertexColors: false });

  constructor(public world: World) {
    this.mesh = new Mesh(new BufferGeometry(), this.mat);
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  show(tiles: number[] | null, ok: boolean): void {
    if (!tiles || tiles.length < 2) {
      this.mesh.visible = false;
      return;
    }
    const w = this.world;
    const strip = new Strip();
    for (let i = 0; i < tiles.length; i++) {
      const from = i > 0 ? tiles[i - 1] : CENTER;
      const to = i < tiles.length - 1 ? tiles[i + 1] : CENTER;
      if (from === CENTER && to === CENTER) continue;
      const piece = w.geo.piece(tiles[i], from, to);
      const fr = frames(piece.points.map((p) => p.clone().multiplyScalar(1 + 0.004 / PLANET_RADIUS)));
      extrude(strip, fr, [[-0.07, 0.02], [0.07, 0.02]], COLORS.ghost);
    }
    this.mesh.geometry.dispose();
    this.mesh.geometry = strip.geometry();
    this.mat.color.copy(ok ? new Color('#fff6d6') : COLORS.ghostBad);
    this.mesh.visible = true;
  }
}
