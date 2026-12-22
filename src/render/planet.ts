import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import { hash01 } from '../core/rng';
import { PLANET_RADIUS, TILE_INSET, levelHeight } from '../world/constants';
import type { HexSphere } from '../world/hexsphere';
import type { TileTerrain } from '../world/terrain';
import { MAX_CELLS, surfaceMaterial, weatherUniforms } from './materials';
import { BIOME_COLOR, CLIFF_COLOR, TOWN_GROUND } from './palette';

export function tileSurfaceHeight(t: TileTerrain): number {
  if (t.biome === 'ice') return 0.016;
  return levelHeight(t.level);
}

/**
 * 地形網格：每格是一塊內縮的平頂，格與格之間以斜坡相連，
 * 呈現像桌上模型一樣的階梯台地。採非索引幾何＋面法線，維持低多邊形質感。
 */
export class PlanetMesh {
  readonly mesh: Mesh;
  private colorAttr: BufferAttribute;
  /** 每格頂面在頂點陣列中的起點與數量 */
  private topStart: Int32Array;
  private topCount: Int32Array;
  private baseColors: Color[];

  constructor(
    sphere: HexSphere,
    private terrain: TileTerrain[]
  ) {
    const tiles = sphere.tiles;
    const N = tiles.length;
    this.baseColors = tiles.map((_, i) => this.tileColor(i));
    const heights = terrain.map(tileSurfaceHeight);

    // 每格每個角的內縮頂點
    const inset: Vector3[][] = tiles.map((t, i) => {
      const r = PLANET_RADIUS + heights[i];
      return t.corners.map((c) => t.center.clone().lerp(c, TILE_INSET).normalize().multiplyScalar(r));
    });
    const insetAt = (tile: number, cornerId: number) => inset[tile][tiles[tile].cornerIds.indexOf(cornerId)];

    const pos: number[] = [];
    const col: number[] = [];
    const tileIds: number[] = [];
    this.topStart = new Int32Array(N);
    this.topCount = new Int32Array(N);
    const tmpA = new Vector3();
    const tmpB = new Vector3();

    const pushTri = (a: Vector3, b: Vector3, c: Vector3, ca: Color, cb: Color, cc: Color, ta: number, tb: number, tc: number) => {
      // 確保法線朝外
      tmpA.subVectors(b, a);
      tmpB.subVectors(c, a);
      tmpA.cross(tmpB);
      if (tmpA.dot(a) < 0) {
        [b, c] = [c, b];
        [cb, cc] = [cc, cb];
        [tb, tc] = [tc, tb];
      }
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
      tileIds.push(ta, tb, tc);
    };

    // 頂面
    for (let i = 0; i < N; i++) {
      const t = tiles[i];
      const c = t.center.clone().multiplyScalar(PLANET_RADIUS + heights[i]);
      const color = this.baseColors[i];
      this.topStart[i] = pos.length / 3;
      const ring = inset[i];
      for (let k = 0; k < ring.length; k++) pushTri(c, ring[k], ring[(k + 1) % ring.length], color, color, color, i, i, i);
      this.topCount[i] = pos.length / 3 - this.topStart[i];
    }

    // 斜坡顏色：落差大時變成岩壁色
    const sideColor = (self: number, other: number): Color => {
      const base = this.baseColors[self].clone();
      const dh = Math.abs(heights[self] - heights[other]);
      const selfWater = terrain[self].level < 0;
      const otherWater = terrain[other].level < 0;
      if (selfWater !== otherWater) return selfWater ? base : base.lerp(BIOME_COLOR.beach, 0.25);
      if (dh > 0.14) base.lerp(CLIFF_COLOR, Math.min(0.85, (dh - 0.1) * 3));
      return base;
    };

    // 邊坡
    for (let i = 0; i < N; i++) {
      const t = tiles[i];
      const n = t.corners.length;
      for (let k = 0; k < n; k++) {
        const nb = t.neighbors[k];
        if (nb < i) continue;
        const c0 = t.cornerIds[k];
        const c1 = t.cornerIds[(k + 1) % n];
        const a0 = inset[i][k];
        const a1 = inset[i][(k + 1) % n];
        const b0 = insetAt(nb, c0);
        const b1 = insetAt(nb, c1);
        const ca = sideColor(i, nb);
        const cb = sideColor(nb, i);
        pushTri(a0, a1, b1, ca, ca, cb, i, i, nb);
        pushTri(a0, b1, b0, ca, cb, cb, i, nb, nb);
      }
    }

    // 三格交會的角
    sphere.cornerTiles.forEach((trio, cornerId) => {
      const [p, q, r] = trio;
      const cp = sideColor(p, heights[q] > heights[r] ? q : r);
      const cq = sideColor(q, heights[p] > heights[r] ? p : r);
      const cr = sideColor(r, heights[p] > heights[q] ? p : q);
      pushTri(insetAt(p, cornerId), insetAt(q, cornerId), insetAt(r, cornerId), cp, cq, cr, p, q, r);
    });

    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    this.colorAttr = new BufferAttribute(new Float32Array(col), 3);
    geo.setAttribute('color', this.colorAttr);
    geo.setAttribute('aTile', new BufferAttribute(new Float32Array(tileIds), 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    const mat = surfaceMaterial({ roughness: 0.92, flatShading: true }, { snow: true, wet: true, cloudShadow: true });
    this.mesh = new Mesh(geo, mat);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
    this.mesh.name = 'planet';
  }

  private tileColor(i: number): Color {
    const t = this.terrain[i];
    const c = BIOME_COLOR[t.biome].clone();
    const h = hash01(i, 17);
    if (t.biome === 'grass') {
      c.lerp(BIOME_COLOR.forest, Math.max(0, t.moisture - 0.35) * 0.6);
      c.lerp(new Color('#c9c46e'), Math.max(0, 0.45 - t.moisture) * 0.6);
    } else if (t.biome === 'forest') {
      c.lerp(new Color('#4e8f4a'), h * 0.4);
    } else if (t.biome === 'deep') {
      c.lerp(new Color('#1d4566'), Math.min(1, -t.level * 0.3));
    }
    if (t.level >= 0 && t.biome !== 'snow') {
      // 越高越偏冷灰，增加層次
      c.lerp(new Color('#b8b2a2'), Math.max(0, t.level - 2) * 0.08);
    }
    c.multiplyScalar(0.95 + h * 0.1);
    return c;
  }

  /** 城鎮用地改成較淺的鋪面色；傳入 null 還原 */
  setTownTint(tile: number, on: boolean): void {
    const base = this.baseColors[tile];
    const c = on ? base.clone().lerp(TOWN_GROUND, 0.55) : base;
    const arr = this.colorAttr.array as Float32Array;
    const start = this.topStart[tile];
    const end = start + this.topCount[tile];
    for (let v = start; v < end; v++) {
      arr[v * 3] = c.r;
      arr[v * 3 + 1] = c.g;
      arr[v * 3 + 2] = c.b;
    }
    this.colorAttr.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as MeshStandardMaterial).dispose();
  }
}

/** 海面：風吹起細碎波光，下雨的地方出現一圈圈漣漪 */
export function createOcean(): Mesh {
  const geo = new SphereGeometry(PLANET_RADIUS, 180, 120);
  const mat = new MeshStandardMaterial({
    color: new Color('#3f9fc6'),
    transparent: true,
    opacity: 0.72,
    roughness: 0.42,
    metalness: 0.05,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, weatherUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSeaPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSeaPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vSeaPos;
uniform float uTime;
uniform vec4 uCells[ ${MAX_CELLS} ];
uniform float uCellRain[ ${MAX_CELLS} ];
vec3 seaHash( vec3 p ) {
  p = vec3( dot( p, vec3( 127.1, 311.7, 74.7 ) ), dot( p, vec3( 269.5, 183.3, 246.1 ) ), dot( p, vec3( 113.5, 271.9, 124.6 ) ) );
  return fract( sin( p ) * 43758.5453 );
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 up = normalize( vSeaPos );
  float rain = 0.0;
  for ( int i = 0; i < ${MAX_CELLS}; i++ ) {
    float a = acos( clamp( dot( up, uCells[ i ].xyz ), -1.0, 1.0 ) );
    rain = max( rain, uCellRain[ i ] * ( 1.0 - smoothstep( uCells[ i ].w * 0.55, uCells[ i ].w, a ) ) );
  }
  vec3 p = vSeaPos;
  // 細碎風浪
  // 細碎風浪：幾道斜向的波疊加，避免沿座標軸排成格子
  vec3 pert = vec3( 0.0 );
  const vec3 W1 = vec3( 0.62, 0.48, -0.62 );
  const vec3 W2 = vec3( -0.31, 0.83, 0.46 );
  const vec3 W3 = vec3( 0.71, -0.27, 0.65 );
  const vec3 W4 = vec3( -0.55, -0.64, -0.53 );
  pert += W1 * cos( dot( p, W1 ) * 34.0 + uTime * 1.3 ) * 0.03;
  pert += W2 * cos( dot( p, W2 ) * 27.0 - uTime * 1.1 ) * 0.03;
  pert += W3 * cos( dot( p, W3 ) * 41.0 + uTime * 1.7 ) * 0.022;
  pert += W4 * cos( dot( p, W4 ) * 23.0 - uTime * 0.8 ) * 0.03;
  // 雨滴漣漪：每個小格子裡隨機出現一圈擴散的波紋
  for ( int l = 0; l < 3; l++ ) {
    float fl = float( l );
    vec3 q = p * ( 15.0 + fl * 6.0 ) + fl * 13.7;
    vec3 cell = floor( q );
    vec3 h = seaHash( cell );
    vec3 d = q - ( cell + 0.25 + 0.5 * h );
    d -= up * dot( d, up );
    float r = length( d );
    float ph = fract( uTime * 0.85 + h.x * 7.0 + fl * 0.37 );
    float ringR = ph * 0.42;
    float ring = sin( ( r - ringR ) * 48.0 ) * exp( -pow( ( r - ringR ) * 10.0, 2.0 ) ) * ( 1.0 - ph );
    float on = step( h.y, rain * 1.15 );
    pert += ( r > 1e-4 ? d / r : vec3( 0.0 ) ) * ring * on * 0.75;
  }
  pert -= up * dot( pert, up );
  // 遠看時細浪會疊成摩爾紋，隨距離淡出
  pert *= 1.0 - smoothstep( 4.0, 11.0, distance( cameraPosition, vSeaPos ) );
  normal = normalize( normal + ( viewMatrix * vec4( pert, 0.0 ) ).xyz );
  diffuseColor.rgb *= 1.0 - 0.05 * rain;
}`
      );
  };
  const mesh = new Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = 2;
  mesh.name = 'ocean';
  return mesh;
}
