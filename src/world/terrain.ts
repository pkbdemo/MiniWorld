import { createNoise3D } from 'simplex-noise';
import { createRng, hash01 } from '../core/rng';
import { MAX_LEVEL } from './constants';
import type { HexSphere } from './hexsphere';

export type Biome =
  | 'deep'
  | 'shallow'
  | 'ice'
  | 'beach'
  | 'grass'
  | 'forest'
  | 'desert'
  | 'tundra'
  | 'rock'
  | 'snow';

export interface TileTerrain {
  level: number;
  biome: Biome;
  /** 0 寒冷 ~ 1 炎熱 */
  temperature: number;
  /** 0 乾燥 ~ 1 潮濕 */
  moisture: number;
  /** 天然樹木數量 */
  trees: number;
}

export const BIOME_LABEL: Record<Biome, string> = {
  deep: '深海',
  shallow: '淺海',
  ice: '海冰',
  beach: '沙灘',
  grass: '草原',
  forest: '森林',
  desert: '沙漠',
  tundra: '凍原',
  rock: '岩山',
  snow: '雪峰',
};

export function isWater(t: TileTerrain): boolean {
  return t.level < 0 || t.biome === 'ice';
}

/** 陸地等級分布（由低到高的累積比例），讓每顆星球都有平原、丘陵與少量高山。 */
const LAND_LEVEL_SHARE = [0.2, 0.27, 0.2, 0.13, 0.1, 0.06, 0.04];
const LAND_FRACTION = 0.47;

export function generateTerrain(sphere: HexSphere, seed: string): TileTerrain[] {
  const rng = createRng(`${seed}:terrain`);
  const continent = createNoise3D(rng);
  const warp = createNoise3D(rng);
  const ridge = createNoise3D(rng);
  const climate = createNoise3D(rng);
  const fbm = (fn: (x: number, y: number, z: number) => number, x: number, y: number, z: number, oct: number) => {
    let amp = 1;
    let freq = 1;
    let sum = 0;
    let norm = 0;
    for (let o = 0; o < oct; o++) {
      sum += amp * fn(x * freq, y * freq, z * freq);
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return sum / norm;
  };

  const tiles = sphere.tiles;
  const N = tiles.length;
  const elev = new Float64Array(N);
  const mountain = new Float64Array(N);

  for (let i = 0; i < N; i++) {
    const c = tiles[i].center;
    const wx = c.x + 0.35 * warp(c.x * 1.7, c.y * 1.7, c.z * 1.7);
    const wy = c.y + 0.35 * warp(c.y * 1.7 + 4.1, c.z * 1.7, c.x * 1.7);
    const wz = c.z + 0.35 * warp(c.z * 1.7, c.x * 1.7 + 8.3, c.y * 1.7);
    elev[i] = fbm(continent, wx * 1.05, wy * 1.05, wz * 1.05, 5);
    const r = 1 - Math.abs(fbm(ridge, c.x * 2.4, c.y * 2.4, c.z * 2.4, 3));
    mountain[i] = r * r;
  }

  // 以百分位決定海平面，保證陸地比例穩定
  const sortedElev = Array.from(elev).sort((a, b) => a - b);
  const seaThreshold = sortedElev[Math.floor(N * (1 - LAND_FRACTION))];
  const land: number[] = [];
  for (let i = 0; i < N; i++) if (elev[i] >= seaThreshold) land.push(i);

  // 陸地高度 = 內陸程度 + 山脊，再依比例分配等級
  const landRank = new Map<number, number>();
  [...land].sort((a, b) => elev[a] - elev[b]).forEach((id, k) => landRank.set(id, k / Math.max(1, land.length - 1)));
  const landValue = new Map<number, number>();
  for (const id of land) {
    const r = landRank.get(id)!;
    const inland = Math.min(1, r * 1.6);
    landValue.set(id, r * 0.55 + mountain[id] * 0.6 * inland);
  }
  const byValue = [...land].sort((a, b) => landValue.get(a)! - landValue.get(b)!);
  const levels = new Int8Array(N).fill(-2);
  let cursor = 0;
  LAND_LEVEL_SHARE.forEach((share, level) => {
    const count = level === LAND_LEVEL_SHARE.length - 1 ? byValue.length - cursor : Math.round(share * byValue.length);
    for (let k = 0; k < count && cursor < byValue.length; k++) levels[byValue[cursor++]] = Math.min(MAX_LEVEL, level);
  });

  // 海岸附近一律低地，避免海邊直接冒出高山懸崖
  for (const id of land) {
    const coastal = tiles[id].neighbors.some((nb) => elev[nb] < seaThreshold);
    if (coastal && levels[id] > 1) levels[id] = levels[id] >= 4 ? 2 : 1;
  }
  // 平滑：相鄰陸地落差過大時把低的一側抬高（山腳形成丘陵）
  for (let pass = 0; pass < 2; pass++) {
    for (const id of land) {
      const maxNb = Math.max(...tiles[id].neighbors.map((nb) => (levels[nb] >= 0 ? levels[nb] : 0)));
      if (maxNb - levels[id] > 2 && maxNb >= 4) levels[id] = Math.min(3, maxNb - 2);
    }
  }
  // 淺海：鄰近陸地的海
  for (let i = 0; i < N; i++) {
    if (levels[i] >= 0) continue;
    if (tiles[i].neighbors.some((nb) => levels[nb] >= 0)) levels[i] = -1;
  }

  const result: TileTerrain[] = [];
  for (let i = 0; i < N; i++) {
    const c = tiles[i].center;
    const level = levels[i];
    const lat = Math.abs(c.y);
    const tNoise = fbm(climate, c.x * 2 + 11, c.y * 2, c.z * 2, 3);
    const temperature = clamp01(1.08 - Math.pow(lat, 1.4) * 1.15 - Math.max(0, level) * 0.06 + tNoise * 0.12);
    const mNoise = fbm(climate, c.x * 2.3 - 7, c.y * 2.3 + 3, c.z * 2.3, 4);
    const subtropicDry = Math.exp(-Math.pow((lat - 0.32) / 0.14, 2)) * 0.25;
    const moisture = clamp01(0.55 + mNoise * 0.6 - subtropicDry);

    let biome: Biome;
    if (level < 0) {
      biome = temperature < 0.08 ? 'ice' : level === -1 ? 'shallow' : 'deep';
    } else if (level >= 5 || (level === 4 && temperature < 0.35)) {
      biome = 'snow';
    } else if (level === 4) {
      biome = 'rock';
    } else if (temperature < 0.2) {
      biome = 'tundra';
    } else if (level === 0 && temperature > 0.4 && moisture < 0.62 && hash01(i, 3) < 0.55 && tiles[i].neighbors.some((nb) => levels[nb] < 0)) {
      biome = 'beach';
    } else if (temperature > 0.62 && moisture < 0.33) {
      biome = 'desert';
    } else if (moisture > 0.56) {
      biome = 'forest';
    } else {
      biome = 'grass';
    }

    const r = rng();
    let trees = 0;
    if (biome === 'forest') trees = 3 + Math.floor(r * 4);
    else if (biome === 'grass') trees = r < 0.22 ? 1 + Math.floor(r * 9) % 2 : 0;
    else if (biome === 'tundra') trees = r < 0.3 ? 1 : 0;
    else if (biome === 'rock') trees = r < 0.25 ? 1 : 0;

    result.push({ level, biome, temperature, moisture, trees });
  }
  return result;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
