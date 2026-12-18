import * as THREE from 'three';
import { BiomeType, MAX_LAND_HEIGHT, PLANET_RADIUS } from '../types';
import { createRng, SimplexNoise3D } from './noise';

const REGION_ADJ = [
  '晨光', '琥珀', '翡翠', '白霧', '星輝', '微風', '落日', '雲嵐',
  '澄海', '松影', '赤陶', '霜月', '金穗', '蒼翠', '琉璃', '遠航',
];

const REGION_NOUN: Record<BiomeType, string[]> = {
  ocean: ['洋盆', '深海', '航道'],
  coastal: ['海灣', '峽灣', '礁岸'],
  beach: ['沙灣', '白灘', '海角'],
  desert: ['沙丘', '赤漠', '綠洲帶'],
  meadow: ['平原', '牧野', '花谷'],
  forest: ['林海', '松谷', '密林'],
  alpine: ['高嶺', '山脊', '峽谷'],
  snow: ['雪峰', '冰脊', '銀嶺'],
  polar: ['極冠', '冰原', '寒灣'],
};

const BIOME_PALETTE: Record<BiomeType, [number, number, number]> = {
  ocean: [0.09, 0.28, 0.45],
  coastal: [0.16, 0.49, 0.61],
  beach: [0.87, 0.78, 0.56],
  desert: [0.89, 0.72, 0.44],
  meadow: [0.43, 0.72, 0.35],
  forest: [0.22, 0.51, 0.28],
  alpine: [0.52, 0.53, 0.55],
  snow: [0.94, 0.96, 0.99],
  polar: [0.86, 0.94, 0.98],
};

export class PlanetTerrain {
  readonly seed: string;
  private continentNoise: SimplexNoise3D;
  private mountainNoise: SimplexNoise3D;
  private moistureNoise: SimplexNoise3D;
  private detailNoise: SimplexNoise3D;
  private continentBias: THREE.Vector3[];

  constructor(seed: string) {
    this.seed = seed;
    this.continentNoise = new SimplexNoise3D(`${seed}:continent`);
    this.mountainNoise = new SimplexNoise3D(`${seed}:mountain`);
    this.moistureNoise = new SimplexNoise3D(`${seed}:moisture`);
    this.detailNoise = new SimplexNoise3D(`${seed}:detail`);

    // Guarantee 3 well-distributed landmass anchors so every random planet
    // has appealing continents, straits for bridges, and mountain corridors.
    const rng = createRng(`${seed}:anchors`);
    this.continentBias = [];
    for (let i = 0; i < 3; i++) {
      const theta = (i / 3) * Math.PI * 2 + (rng() - 0.5) * 0.7;
      const y = (rng() - 0.5) * 0.9;
      const r = Math.sqrt(Math.max(0.05, 1 - y * y));
      this.continentBias.push(new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r).normalize());
    }
  }

  sampleElevation(dir: THREE.Vector3): number {
    const x = dir.x;
    const y = dir.y;
    const z = dir.z;

    // Warp coordinates slightly for organic coastline curves
    const wx = x + 0.22 * this.detailNoise.noise3D(x * 1.9, y * 1.9, z * 1.9);
    const wy = y + 0.22 * this.detailNoise.noise3D(y * 1.9 + 5.1, z * 1.9, x * 1.9);
    const wz = z + 0.22 * this.detailNoise.noise3D(z * 1.9, x * 1.9 + 3.7, y * 1.9);

    const macro = this.continentNoise.fbm3D(wx * 1.35, wy * 1.35, wz * 1.35, 4);

    // Subtle anchor pull guarantees ~45-55% land cover with ocean channels
    let anchorBoost = 0;
    for (const anchor of this.continentBias) {
      const d = dir.dot(anchor);
      if (d > 0.35) {
        anchorBoost += (d - 0.35) * 0.42;
      }
    }

    // Polar shelf slight uplift for crisp ice caps
    const lat = Math.abs(y);
    const polarBoost = lat > 0.84 ? (lat - 0.84) * 1.25 : 0;

    let raw = macro + anchorBoost + polarBoost - 0.03;

    if (raw <= 0) {
      // Smooth ocean bathymetry
      return Math.max(-0.62, raw * 0.95);
    }

    // Land elevation: terraced rolling hills + dramatic alpine mountain chains
    const ridgeMask = Math.max(0, this.mountainNoise.fbm3D(x * 1.5 + 8.3, y * 1.5, z * 1.5, 3) + 0.12);
    const ridges = this.mountainNoise.ridged3D(x * 2.55, y * 2.55, z * 2.55, 4);
    const mountainFactor = Math.pow(Math.min(1, raw * 1.9), 1.3) * Math.pow(ridges, 1.55) * (0.4 + ridgeMask * 1.45);

    // Slight stylized miniature terracing on mid-hills
    const baseLand = Math.pow(raw, 0.92) * 0.56;
    const micro = this.detailNoise.fbm3D(x * 5.2, y * 5.2, z * 5.2, 2) * 0.04;
    const elev = baseLand + mountainFactor * 0.95 + micro;

    return Math.min(MAX_LAND_HEIGHT, Math.max(0.015, elev));
  }

  sampleSurfacePoint(dir: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    const elev = this.sampleElevation(dir);
    const r = PLANET_RADIUS + Math.max(0, elev);
    return out.copy(dir).normalize().multiplyScalar(r);
  }

  sampleBaseClimate(dir: THREE.Vector3, elevation: number): { baseTemp: number; baseMoisture: number } {
    const lat = Math.abs(dir.y); // 0..1
    const tempNoise = this.moistureNoise.fbm3D(dir.x * 2.2 + 12, dir.y * 2.2, dir.z * 2.2, 3) * 5.5;
    // Equator ~31°C, mid-latitude ~15°C, pole ~-14°C; lapse rate drops temp on mountains
    const baseTemp = 31 - Math.pow(lat, 1.28) * 45 - Math.max(0, elevation) * 19 + tempNoise;

    const mNoise = this.moistureNoise.fbm3D(dir.x * 2.1 - 7.4, dir.y * 2.1 + 3.2, dir.z * 2.1, 4);
    // Dry subtropical belt around lat ~0.25-0.42 creates scenic Sahara-style deserts
    const desertBelt = Math.exp(-Math.pow((lat - 0.30) / 0.16, 2)) * 0.24;
    const coastalHumidity = elevation <= 0.14 ? 0.18 : 0;
    const baseMoisture = THREE.MathUtils.clamp(0.54 + mNoise * 0.55 - desertBelt + coastalHumidity, 0.04, 0.98);

    return { baseTemp, baseMoisture };
  }

  classifyBiome(
    elevation: number,
    temperature: number,
    moisture: number,
    latitude: number,
    warmingC = 0
  ): BiomeType {
    // Dynamic polar ice line retreats smoothly as planet warms
    const polarThreshold = THREE.MathUtils.clamp(0.845 + warmingC * 0.032, 0.82, 0.96);
    if (latitude >= polarThreshold && temperature < 1.5) {
      return 'polar';
    }
    if (elevation <= -0.14) return 'ocean';
    if (elevation <= 0.0) return 'coastal';
    if (elevation <= 0.055 && temperature > 2) return 'beach';

    // High altitude snow peaks (snowline rises gently with warming)
    const snowElev = 0.72 + warmingC * 0.085;
    if (elevation >= snowElev || (elevation >= 0.56 && temperature < -3)) {
      return 'snow';
    }
    if (elevation >= 0.48) {
      return 'alpine';
    }
    if (temperature > 20 && moisture < 0.38) {
      return 'desert';
    }
    if (moisture >= 0.54 && temperature > 1) {
      return 'forest';
    }
    return 'meadow';
  }

  computeVertexColor(
    dir: THREE.Vector3,
    elevation: number,
    warmingC: number,
    localCarbon: number,
    ecoBoost: number,
    outColor: THREE.Color
  ): THREE.Color {
    const lat = Math.abs(dir.y);
    const { baseTemp, baseMoisture } = this.sampleBaseClimate(dir, elevation);
    const temp = baseTemp + warmingC + localCarbon * 2.2 - ecoBoost * 1.4;
    const moisture = THREE.MathUtils.clamp(
      baseMoisture - warmingC * 0.045 - localCarbon * 0.14 + ecoBoost * 0.22,
      0.03,
      0.99
    );

    const biome = this.classifyBiome(elevation, temp, moisture, lat, warmingC);
    const base = BIOME_PALETTE[biome];
    let r = base[0];
    let g = base[1];
    let b = base[2];

    // Subtle elevation shading & natural tonal variation for miniature tabletop look
    const vNoise = this.detailNoise.noise3D(dir.x * 7.5, dir.y * 7.5, dir.z * 7.5) * 0.035;
    if (biome === 'meadow' || biome === 'forest') {
      // High local carbon gently yellows vegetation; ecoBoost makes it rich lush emerald
      const dryTint = THREE.MathUtils.clamp(localCarbon * 0.65 + Math.max(0, warmingC - 1.2) * 0.12, 0, 0.55);
      r = THREE.MathUtils.lerp(r, 0.76, dryTint);
      g = THREE.MathUtils.lerp(g, 0.68, dryTint);
      b = THREE.MathUtils.lerp(b, 0.36, dryTint);

      if (ecoBoost > 0.05) {
        r = THREE.MathUtils.lerp(r, 0.18, ecoBoost * 0.45);
        g = THREE.MathUtils.lerp(g, 0.58, ecoBoost * 0.45);
        b = THREE.MathUtils.lerp(b, 0.31, ecoBoost * 0.45);
      }
    } else if (biome === 'alpine') {
      const rockShade = THREE.MathUtils.clamp((elevation - 0.46) / 0.35, 0, 1);
      r += rockShade * 0.12;
      g += rockShade * 0.12;
      b += rockShade * 0.14;
    } else if (biome === 'ocean' || biome === 'coastal') {
      const depthT = THREE.MathUtils.clamp((-elevation) / 0.62, 0, 1);
      r = THREE.MathUtils.lerp(0.18, 0.06, depthT);
      g = THREE.MathUtils.lerp(0.56, 0.21, depthT);
      b = THREE.MathUtils.lerp(0.68, 0.39, depthT);
    }

    outColor.setRGB(
      THREE.MathUtils.clamp(r + vNoise, 0.02, 1),
      THREE.MathUtils.clamp(g + vNoise, 0.02, 1),
      THREE.MathUtils.clamp(b + vNoise, 0.02, 1)
    );
    return outColor;
  }

  getRegionName(dir: THREE.Vector3, biome: BiomeType): string {
    const hash = Math.abs(
      Math.floor(dir.x * 97 + dir.y * 193 + dir.z * 389 + this.seed.charCodeAt(0) * 13)
    );
    const adj = REGION_ADJ[hash % REGION_ADJ.length];
    const nouns = REGION_NOUN[biome];
    const noun = nouns[(hash >> 3) % nouns.length];
    return `${adj}${noun}`;
  }
}
