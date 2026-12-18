import { Vector3 } from 'three';
import { createNoise3D, type NoiseFunction3D } from 'simplex-noise';
import { createRng } from '../core/rng';
import type { HexSphere } from '../world/hexsphere';
import type { TileTerrain } from '../world/terrain';
import { DAY_SECONDS, YEAR_DAYS } from './types';

/** 一團會移動、成長、消散的雲。storm = 會降雨或降雪。 */
export interface WeatherCell {
  id: number;
  dir: Vector3;
  /** 半徑（弧度） */
  radius: number;
  age: number;
  life: number;
  peak: number;
  storm: boolean;
}

/** 低於此溫度（0~1 尺度）降雪、積雪不融 */
export const FREEZING = 0.3;
const FIELD_INTERVAL = 0.5;
const CELL_DRIFT = 0.0065;
const STORM_COUNT = 9;
const FAIR_COUNT = 9;

const _e = new Vector3();
const _n = new Vector3();

/** 以地表方向求東、北切線（以星球自轉軸為北） */
export function eastNorth(p: Vector3, east: Vector3, north: Vector3): void {
  east.set(-p.z, 0, p.x);
  if (east.lengthSq() < 1e-8) east.set(1, 0, 0);
  east.normalize();
  north.crossVectors(p, east).normalize();
}

/** 太陽方向：隨一天轉一圈，隨一年南北擺動（季節） */
export function sunDirection(time: number, out = new Vector3()): Vector3 {
  const ang = ((time / DAY_SECONDS) % 1) * Math.PI * 2;
  const decl = 0.42 * Math.sin(yearFraction(time) * Math.PI * 2);
  return out.set(Math.cos(ang), decl, Math.sin(ang)).normalize();
}

/** 一年中的位置 0~1；開場在北半球的晚秋，很快就會看到初雪 */
export function yearFraction(time: number): number {
  return (time / DAY_SECONDS / YEAR_DAYS + 0.62) % 1;
}

/** 北半球的季節（0 春 1 夏 2 秋 3 冬）；南半球相反 */
export function seasonIndex(time: number, northern = true): number {
  const s = Math.floor(((yearFraction(time) + 0.125) % 1) * 4) % 4;
  return northern ? s : (s + 2) % 4;
}

/** 0~1 溫度換成攝氏 */
export function toCelsius(t: number): number {
  return Math.round(t * 50 - 15);
}

/**
 * 微型天氣：盛行風帶＋擾動形成風場，雲團隨風飄移；
 * 風暴雲下方依溫度降雨或降雪，地表累積積雪與濕氣，天晴回暖後慢慢融化、蒸發。
 */
export class Weather {
  readonly cells: WeatherCell[] = [];
  /** 每格風向量（世界座標切線，長度約 0~1.8） */
  readonly wind: Float32Array;
  readonly windSpeed: Float32Array;
  readonly precip: Float32Array;
  readonly snow: Float32Array;
  readonly wet: Float32Array;
  readonly temp: Float32Array;
  /** 場資料更新時遞增，給繪圖端判斷是否需要上傳 */
  version = 0;
  private noise: NoiseFunction3D;
  private rng: () => number;
  private clock = 0;
  private cellSeq = 1;
  private lat: Float32Array;

  constructor(
    private sphere: HexSphere,
    private terrain: TileTerrain[],
    seed: string
  ) {
    const N = sphere.tiles.length;
    this.wind = new Float32Array(N * 3);
    this.windSpeed = new Float32Array(N);
    this.precip = new Float32Array(N);
    this.snow = new Float32Array(N);
    this.wet = new Float32Array(N);
    this.temp = new Float32Array(N);
    this.lat = Float32Array.from(sphere.tiles.map((t) => Math.asin(Math.max(-1, Math.min(1, t.center.y)))));
    this.rng = createRng(`${seed}:weather`);
    this.noise = createNoise3D(createRng(`${seed}:wind`));
    for (let i = 0; i < STORM_COUNT; i++) this.spawn(true, true);
    for (let i = 0; i < FAIR_COUNT; i++) this.spawn(false, true);
  }

  /** 某格的有效溫度（地形氣候＋季節＋日照） */
  tileTemperature(tile: number, time: number, sun: Vector3): number {
    const c = this.sphere.tiles[tile].center;
    const lat = this.lat[tile];
    const decl = Math.sin(yearFraction(time) * Math.PI * 2);
    const seasonal = 0.2 * decl * Math.sign(lat) * Math.min(1, Math.abs(lat) * 2.2);
    const diurnal = 0.05 * (c.x * sun.x + c.y * sun.y + c.z * sun.z);
    return this.terrain[tile].temperature + seasonal + diurnal;
  }

  /** 任意方向的風（不含地形加成），給氣球、雲、煙使用 */
  windAt(p: Vector3, time: number, out: Vector3): Vector3 {
    const lat = Math.asin(Math.max(-1, Math.min(1, p.y)));
    const zonal = -0.7 * Math.cos(3 * lat);
    const merid = 0.12 * Math.sin(6 * lat);
    const t = time * 0.004;
    const nx = this.noise(p.x * 1.3 + t, p.y * 1.3, p.z * 1.3 - t);
    const ny = this.noise(p.x * 1.3 + 17.1, p.y * 1.3 - t, p.z * 1.3 + t);
    const gust = 1 + 0.35 * this.noise(p.x * 3.1 + time * 0.05, p.y * 3.1, p.z * 3.1 + 5.3);
    eastNorth(p, _e, _n);
    out.copy(_e).multiplyScalar((zonal + 0.55 * nx) * gust).addScaledVector(_n, (merid + 0.55 * ny) * gust);
    // 風暴中心附近風勢增強
    let boost = 0;
    for (const c of this.cells) {
      if (!c.storm) continue;
      const d = p.angleTo(c.dir) / c.radius;
      if (d < 1.4) boost += this.intensity(c) * (1 - d / 1.4) * 0.8;
    }
    if (boost > 0) out.multiplyScalar(1 + boost);
    return out;
  }

  intensity(c: WeatherCell): number {
    const x = c.age / c.life;
    if (x <= 0 || x >= 1) return 0;
    return c.peak * Math.min(1, Math.sin(Math.PI * x) * 1.6);
  }

  /** 某方向的降水強度 0~1 */
  precipAt(p: Vector3): number {
    let v = 0;
    for (const c of this.cells) {
      if (!c.storm) continue;
      const d = p.angleTo(c.dir) / c.radius;
      if (d < 1) v = Math.max(v, this.intensity(c) * (1 - d * d));
    }
    return v;
  }

  private spawn(storm: boolean, initial = false): void {
    const tiles = this.sphere.tiles;
    let dir = tiles[0].center;
    // 風暴偏好在潮濕溫暖處形成
    for (let k = 0; k < 12; k++) {
      const t = Math.floor(this.rng() * tiles.length);
      dir = tiles[t].center;
      const terr = this.terrain[t];
      const moist = terr.level < 0 ? 0.75 : terr.moisture;
      if (!storm || this.rng() < moist) break;
    }
    const life = (storm ? 1.1 + this.rng() * 1.4 : 0.8 + this.rng() * 1.2) * DAY_SECONDS;
    this.cells.push({
      id: this.cellSeq++,
      dir: dir.clone(),
      radius: storm ? 0.13 + this.rng() * 0.15 : 0.07 + this.rng() * 0.08,
      age: initial ? this.rng() * life * 0.8 : 0,
      life,
      peak: storm ? 0.55 + this.rng() * 0.45 : 0.5 + this.rng() * 0.4,
      storm,
    });
  }

  tick(dt: number, time: number, sun: Vector3): void {
    const w = new Vector3();
    const axis = new Vector3();
    for (const c of this.cells) {
      c.age += dt;
      this.windAt(c.dir, time, w);
      const speed = w.length();
      if (speed > 1e-6) {
        axis.crossVectors(c.dir, w).normalize();
        c.dir.applyAxisAngle(axis, speed * CELL_DRIFT * dt).normalize();
      }
    }
    for (let i = this.cells.length - 1; i >= 0; i--) {
      const c = this.cells[i];
      if (c.age >= c.life) {
        this.cells.splice(i, 1);
        this.spawn(c.storm);
      }
    }
    this.clock += dt;
    if (this.clock >= FIELD_INTERVAL) {
      this.updateFields(this.clock, time, sun);
      this.clock = 0;
    }
  }

  /** 逐格更新風、降水、溫度、積雪與濕度 */
  private updateFields(dt: number, time: number, sun: Vector3): void {
    const tiles = this.sphere.tiles;
    const w = new Vector3();
    for (let i = 0; i < tiles.length; i++) {
      const p = tiles[i].center;
      const terr = this.terrain[i];
      this.windAt(p, time, w);
      if (terr.level > 0) w.multiplyScalar(1 + terr.level * 0.07);
      this.wind[i * 3] = w.x;
      this.wind[i * 3 + 1] = w.y;
      this.wind[i * 3 + 2] = w.z;
      this.windSpeed[i] = w.length();
      const pr = this.precipAt(p);
      this.precip[i] = pr;
      const temp = this.tileTemperature(i, time, sun);
      this.temp[i] = temp;
      if (terr.level < 0 || terr.biome === 'ice') {
        this.snow[i] = 0;
        this.wet[i] = 1;
        continue;
      }
      const daylight = p.dot(sun) > 0 ? 1.4 : 0.6;
      if (pr > 0.08 && temp < FREEZING) {
        this.snow[i] = Math.min(1, this.snow[i] + pr * dt * 0.05);
      } else if (temp >= FREEZING) {
        const melt = (0.008 + (temp - FREEZING) * 0.06 + (pr > 0.08 ? 0.02 : 0)) * daylight;
        this.snow[i] = Math.max(0, this.snow[i] - melt * dt);
      }
      if (pr > 0.08 && temp >= FREEZING) this.wet[i] = Math.min(1, this.wet[i] + pr * dt * 0.35);
      else this.wet[i] = Math.max(0, this.wet[i] - dt * 0.012 * daylight * (0.6 + Math.max(0, temp)));
    }
    this.version++;
  }

  /** 讀檔時恢復積雪 */
  restoreSnow(bytes: Uint8Array): void {
    if (bytes.length !== this.snow.length) return;
    for (let i = 0; i < bytes.length; i++) this.snow[i] = bytes[i] / 255;
  }

  snowBytes(): Uint8Array {
    return Uint8Array.from(this.snow, (v) => Math.round(v * 255));
  }

  /** 開場：依目前季節直接鋪上合理的積雪，並算出第一版的風與降水 */
  initialize(time: number): void {
    const sun = sunDirection(time);
    for (let i = 0; i < this.snow.length; i++) {
      const terr = this.terrain[i];
      if (terr.level < 0 || terr.biome === 'ice') continue;
      const t = this.tileTemperature(i, time, sun);
      if (t < FREEZING - 0.02) this.snow[i] = Math.min(1, (FREEZING - t) * 5) * (0.5 + terr.moisture * 0.5);
    }
    this.updateFields(0, time, sun);
  }
}

export const BEAUFORT = ['無風', '軟風', '輕風', '微風', '和風', '清風', '強風', '疾風', '大風', '烈風'];

export function beaufort(speed: number): number {
  return Math.max(0, Math.min(9, Math.round(speed * 5)));
}

/** 風從哪個方向吹來（中文八方位） */
export function windFrom(p: Vector3, wind: Vector3): string {
  eastNorth(p, _e, _n);
  const e = -wind.dot(_e);
  const n = -wind.dot(_n);
  const ang = (Math.atan2(e, n) * 180) / Math.PI;
  const names = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
  return names[((Math.round(ang / 45) % 8) + 8) % 8];
}
