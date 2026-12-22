import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  NormalBlending,
  Points,
  PointsMaterial,
  Quaternion,
  ShaderMaterial,
  Vector3,
} from 'three';
import { hash01 } from '../core/rng';
import type { World } from '../sim/world';
import { FREEZING, eastNorth, type Weather, type WeatherCell } from '../sim/weather';
import { PLANET_RADIUS } from '../world/constants';
import { nearestTile } from '../world/hexsphere';
import { MAX_CELLS, WEATHER_TEX, weatherUniforms } from './materials';

const _e = new Vector3();
const _n = new Vector3();
const _p = new Vector3();
const _m = new Matrix4();
const _q = new Quaternion();
const _s = new Vector3();
const UP = new Vector3(0, 1, 0);

/** 把模擬的天氣場上傳到 GPU，並同步雲團 uniform */
export function syncWeatherUniforms(weather: Weather, lastVersion: number, time: number): number {
  weatherUniforms.uTime.value = time % 2000;
  const cells = weather.cells;
  for (let i = 0; i < MAX_CELLS; i++) {
    const c = cells[i];
    const v = weatherUniforms.uCells.value[i];
    if (!c) {
      weatherUniforms.uCellCover.value[i] = 0;
      weatherUniforms.uCellRain.value[i] = 0;
      continue;
    }
    const k = weather.intensity(c);
    v.set(c.dir.x, c.dir.y, c.dir.z, c.radius);
    weatherUniforms.uCellCover.value[i] = c.storm ? k : k * 0.45;
    weatherUniforms.uCellRain.value[i] = c.storm ? k : 0;
  }
  if (weather.version === lastVersion) return lastVersion;
  const st = weatherUniforms.uWState.value.image.data as Float32Array;
  const wd = weatherUniforms.uWWind.value.image.data as Float32Array;
  const N = Math.min(weather.snow.length, WEATHER_TEX * WEATHER_TEX);
  for (let i = 0; i < N; i++) {
    st[i * 4] = weather.snow[i];
    st[i * 4 + 1] = weather.wet[i];
    st[i * 4 + 2] = weather.precip[i];
    st[i * 4 + 3] = weather.temp[i];
    wd[i * 4] = weather.wind[i * 3];
    wd[i * 4 + 1] = weather.wind[i * 3 + 1];
    wd[i * 4 + 2] = weather.wind[i * 3 + 2];
    wd[i * 4 + 3] = weather.windSpeed[i];
  }
  weatherUniforms.uWState.value.needsUpdate = true;
  weatherUniforms.uWWind.value.needsUpdate = true;
  return weather.version;
}

// ───────────────────────── 雲 ─────────────────────────

const PUFF_MAX = 480;

/** 每個雲團由一群蓬鬆的低多邊形雲朵組成；風暴雲較大、略帶灰藍、較低 */
export class CloudLayer {
  readonly mesh: InstancedMesh;
  private mat: MeshStandardMaterial;
  private uFocus = { value: new Vector3() };
  private uHole = { value: 1 };

  constructor() {
    const geo = new IcosahedronGeometry(1, 1);
    this.mat = new MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true, transparent: true, depthWrite: false, emissive: new Color('#a9b8d6'), emissiveIntensity: 0.3 });
    this.mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFocus = this.uFocus;
      shader.uniforms.uHole = this.uHole;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vCloudPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvCloudPos = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vCloudPos;\nuniform vec3 uFocus;\nuniform float uHole;')
        .replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
// 鏡頭穿過雲層時淡出，不擋住視線
float camD = distance( cameraPosition, vCloudPos );
gl_FragColor.a *= smoothstep( 0.35, 1.6, camD );
// 視線中央（鏡頭到注視點之間）的雲變透明，像開了一扇窗，邊緣仍看得到雲飄過
vec3 ray = normalize( uFocus - cameraPosition );
vec3 rel = vCloudPos - cameraPosition;
float perp = length( rel - ray * dot( rel, ray ) );
gl_FragColor.a *= mix( 0.12, 1.0, smoothstep( uHole * 0.45, uHole * 1.25, perp ) );`
        );
    };
    this.mesh = new InstancedMesh(geo, this.mat, PUFF_MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.name = 'clouds';
  }

  /** focus：鏡頭注視點（世界座標）；hole：視線中央透明區的半徑 */
  update(weather: Weather, zoom: number, focus: Vector3, hole: number): void {
    this.uFocus.value.copy(focus);
    this.uHole.value = hole * MathUtils.smoothstep(zoom, 0.4, 0.56);
    let n = 0;
    const col = new Color();
    for (const c of weather.cells) {
      const k = weather.intensity(c);
      if (k <= 0.02) continue;
      n = this.addCell(c, k, n, col);
      if (n >= PUFF_MAX) break;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    // 中景時雲略為透明，近景只剩鏡頭附近淡出的效果
    this.mat.opacity = MathUtils.lerp(0.9, 0.42, MathUtils.smoothstep(zoom, 0.25, 0.6));
  }

  private addCell(c: WeatherCell, k: number, n: number, col: Color): number {
    eastNorth(c.dir, _e, _n);
    const count = Math.min(26, Math.max(5, Math.round(c.radius / (c.storm ? 0.012 : 0.014))));
    const base = PLANET_RADIUS + (c.storm ? 0.82 : 1.02);
    const grow = Math.min(1, k * 1.4);
    for (let i = 0; i < count && n < PUFF_MAX; i++) {
      // 以黃金角螺旋分布，外圈較小
      const f = (i + 0.5) / count;
      const r = Math.sqrt(f) * c.radius * 0.78;
      const a = i * 2.39996 + hash01(c.id, i) * 0.6;
      const ox = Math.cos(a) * r;
      const oy = Math.sin(a) * r;
      _p.copy(c.dir).addScaledVector(_e, ox).addScaledVector(_n, oy).normalize();
      const edge = 1 - f * 0.55;
      const size = (c.storm ? 0.24 : 0.19) * (0.7 + hash01(c.id, i, 2) * 0.6) * edge * grow * PLANET_RADIUS * c.radius * 1.6;
      const lift = (hash01(c.id, i, 3) - 0.3) * 0.12 + edge * 0.08;
      _p.multiplyScalar(base + lift);
      _q.setFromUnitVectors(UP, _s.copy(_p).normalize());
      _s.set(size * 1.25, size * (c.storm ? 0.62 : 0.72), size);
      _m.compose(_p, _q, _s);
      this.mesh.setMatrixAt(n, _m);
      if (c.storm) col.setRGB(0.86, 0.89, 0.95).lerp(new Color(0.74, 0.78, 0.86), k * 0.6);
      else col.setRGB(1, 1, 1);
      this.mesh.setColorAt(n, col);
      n++;
    }
    return n;
  }
}

// ───────────────────────── 雨幕（遠景） ─────────────────────────

/** 遠看時風暴雲下方垂落的雨幕或雪幕；拉近後由粒子取代 */
export class RainShafts {
  readonly group = new Group();
  private meshes: Mesh[] = [];
  private geo = new CylinderGeometry(1, 0.85, 1, 24, 1, true);

  constructor() {
    this.geo.translate(0, 0.5, 0);
  }

  private material(): ShaderMaterial {
    return new ShaderMaterial({
      uniforms: { uTime: weatherUniforms.uTime, uAmount: { value: 0 }, uSnow: { value: 0 }, uFade: { value: 1 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uAmount; uniform float uSnow; uniform float uFade;
        varying vec2 vUv;
        float h( float x ) { return fract( sin( x * 91.7 ) * 4375.3 ); }
        void main() {
          float col = floor( vUv.x * 140.0 );
          float speed = mix( 1.6, 0.25, uSnow );
          float y = fract( vUv.y * ( 3.0 + h( col ) * 3.0 ) + uTime * speed * ( 0.7 + h( col + 3.0 ) ) );
          float streak = smoothstep( 0.0, 0.08, y ) * smoothstep( 0.6, 0.3, y ) * step( 0.35, h( col + 7.0 ) );
          float a = streak * uAmount * uFade * smoothstep( 0.0, 0.12, vUv.y ) * smoothstep( 1.0, 0.7, vUv.y );
          vec3 c = mix( vec3( 0.62, 0.7, 0.82 ), vec3( 0.97 ), uSnow );
          gl_FragColor = vec4( c, a * mix( 0.32, 0.45, uSnow ) );
        }`,
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
    });
  }

  update(world: World, zoom: number): void {
    const weather = world.weather;
    const storms = weather.cells.filter((c) => c.storm && weather.intensity(c) > 0.2);
    while (this.meshes.length < storms.length) {
      const m = new Mesh(this.geo, this.material());
      m.renderOrder = 4;
      m.frustumCulled = false;
      this.meshes.push(m);
      this.group.add(m);
    }
    const fade = 1 - MathUtils.smoothstep(zoom, 0.45, 0.65);
    this.meshes.forEach((m, i) => {
      const c = storms[i];
      m.visible = !!c && fade > 0.01;
      if (!c) return;
      const k = weather.intensity(c);
      const tile = nearestTile(world.sphere, c.dir);
      const mat = m.material as ShaderMaterial;
      mat.uniforms.uAmount.value = Math.min(1, (k - 0.2) * 1.6);
      mat.uniforms.uSnow.value = weather.temp[tile] < FREEZING ? 1 : 0;
      mat.uniforms.uFade.value = fade;
      const r = c.radius * PLANET_RADIUS * 0.55;
      m.position.copy(c.dir).multiplyScalar(PLANET_RADIUS - 0.05);
      m.quaternion.setFromUnitVectors(UP, c.dir);
      m.scale.set(r, 0.85, r);
    });
  }
}

// ───────────────────────── 降水粒子（近景） ─────────────────────────

const RAIN_MAX = 2200;
const SNOW_MAX = 1800;

function flakeTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.8)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  return new CanvasTexture(c);
}

interface Drop {
  dir: Vector3;
  alt: number;
  speed: number;
  active: boolean;
  phase: number;
}

/** 鏡頭附近的雨絲與雪花：只在降水的地方生成，隨風傾斜、飄移 */
export class Precipitation {
  readonly group = new Group();
  private rain: LineSegments;
  private snow: Points;
  private rainPos = new Float32Array(RAIN_MAX * 6);
  private snowPos = new Float32Array(SNOW_MAX * 3);
  private drops: Drop[] = [];
  private flakes: Drop[] = [];
  private wind = new Vector3();
  /** 目前畫面中央的降水量與型態（給音效、介面） */
  intensity = 0;
  snowing = false;

  constructor() {
    const rg = new BufferGeometry();
    rg.setAttribute('position', new BufferAttribute(this.rainPos, 3));
    this.rain = new LineSegments(rg, new LineBasicMaterial({ color: '#b8cde6', transparent: true, opacity: 0.55, depthWrite: false }));
    this.rain.frustumCulled = false;
    const sg = new BufferGeometry();
    sg.setAttribute('position', new BufferAttribute(this.snowPos, 3));
    this.snow = new Points(sg, new PointsMaterial({ color: '#ffffff', size: 0.022, map: flakeTexture(), transparent: true, depthWrite: false, opacity: 0.95, blending: AdditiveBlending }));
    this.snow.frustumCulled = false;
    this.group.add(this.rain, this.snow);
    for (let i = 0; i < RAIN_MAX; i++) this.drops.push({ dir: new Vector3(), alt: -1, speed: 1.6, active: false, phase: 0 });
    for (let i = 0; i < SNOW_MAX; i++) this.flakes.push({ dir: new Vector3(), alt: -1, speed: 0.12, active: false, phase: Math.random() * 10 });
  }

  update(dt: number, world: World, focus: Vector3, zoom: number, extent: number, ground: number): void {
    const visible = zoom > 0.42;
    this.group.visible = visible;
    const tile = nearestTile(world.sphere, focus);
    const w = world.weather;
    this.intensity = w.precip[tile];
    this.snowing = w.temp[tile] < FREEZING;
    if (!visible) return;
    this.wind.set(w.wind[tile * 3], w.wind[tile * 3 + 1], w.wind[tile * 3 + 2]);
    const radius = MathUtils.clamp((extent * 0.75) / PLANET_RADIUS, 0.012, 0.09);
    const top = ground + MathUtils.clamp(extent * 0.35, 0.25, 0.7);
    this.step(this.drops, dt, world, focus, radius, ground, top, !this.snowing, 1.7);
    this.step(this.flakes, dt, world, focus, radius, ground, top, this.snowing, 0.13);
    this.writeRain();
    this.writeSnow(dt);
  }

  private step(list: Drop[], dt: number, world: World, focus: Vector3, radius: number, ground: number, top: number, enabled: boolean, speed: number): void {
    for (const d of list) {
      d.alt -= d.speed * dt;
      d.phase += dt;
      const far = d.dir.angleTo(focus) > radius * 1.4;
      if (d.alt > ground && !far) continue;
      // 重新生成：在焦點附近隨機一點，依降水機率決定是否出現
      eastNorth(focus, _e, _n);
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius;
      d.dir.copy(focus).addScaledVector(_e, Math.cos(a) * r).addScaledVector(_n, Math.sin(a) * r).normalize();
      // 第一次或鏡頭移走時，整個高度範圍都可以生成；平常從頂端落下
      const anywhere = d.alt < -0.5 || far;
      d.alt = anywhere ? ground + Math.random() * (top - ground) : top - Math.random() * 0.1 * (top - ground);
      d.speed = speed * (0.8 + Math.random() * 0.4);
      d.active = enabled && Math.random() < world.weather.precipAt(d.dir) * 1.3;
    }
  }

  private writeRain(): void {
    const arr = this.rainPos;
    const slant = this.wind.clone().multiplyScalar(0.012);
    let k = 0;
    for (const d of this.drops) {
      if (!d.active) {
        arr.fill(0, k * 6, k * 6 + 6);
        k++;
        continue;
      }
      _p.copy(d.dir).multiplyScalar(PLANET_RADIUS + d.alt);
      const len = 0.04;
      arr[k * 6] = _p.x;
      arr[k * 6 + 1] = _p.y;
      arr[k * 6 + 2] = _p.z;
      _s.copy(d.dir).multiplyScalar(len).add(slant);
      arr[k * 6 + 3] = _p.x + _s.x;
      arr[k * 6 + 4] = _p.y + _s.y;
      arr[k * 6 + 5] = _p.z + _s.z;
      k++;
    }
    (this.rain.geometry.attributes.position as BufferAttribute).needsUpdate = true;
  }

  private writeSnow(dt: number): void {
    const arr = this.snowPos;
    let k = 0;
    for (const d of this.flakes) {
      if (!d.active) {
        arr[k * 3] = arr[k * 3 + 1] = arr[k * 3 + 2] = 0;
        k++;
        continue;
      }
      // 雪花隨風飄：方向本身慢慢移動，再加上左右擺盪
      const drift = this.wind.lengthSq() > 1e-6 ? 0.0035 * dt : 0;
      d.dir.addScaledVector(this.wind, drift).normalize();
      eastNorth(d.dir, _e, _n);
      _p.copy(d.dir).multiplyScalar(PLANET_RADIUS + d.alt).addScaledVector(_e, Math.sin(d.phase * 2.1) * 0.01).addScaledVector(_n, Math.cos(d.phase * 1.7) * 0.01);
      arr[k * 3] = _p.x;
      arr[k * 3 + 1] = _p.y;
      arr[k * 3 + 2] = _p.z;
      k++;
    }
    (this.snow.geometry.attributes.position as BufferAttribute).needsUpdate = true;
  }
}
