import * as THREE from 'three';
import {
  EcoCell,
  PlanetMetrics,
  PLANET_RADIUS,
  RailRouteData,
  SettlementStage,
  TRAIN_SPECS,
  TrainState,
} from '../types';
import { PlanetTerrain } from './planetGen';

const CELL_COUNT = 680;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export class EcoSimulation {
  readonly terrain: PlanetTerrain;
  readonly cells: EcoCell[] = [];
  dayCount = 1;
  warmingC = 0.0;
  carbonIndex = 6;
  ecoBalance = 94;

  private simClock = 0;

  constructor(terrain: PlanetTerrain) {
    this.terrain = terrain;
    this.initCells();
  }

  private initCells(): void {
    this.cells.length = 0;

    for (let i = 0; i < CELL_COUNT; i++) {
      const y = 1 - (i / (CELL_COUNT - 1)) * 2;
      const radius = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = GOLDEN_ANGLE * i;
      const dir = new THREE.Vector3(Math.cos(theta) * radius, y, Math.sin(theta) * radius).normalize();

      const elevation = this.terrain.sampleElevation(dir);
      const latitude = Math.abs(dir.y);
      const { baseTemp, baseMoisture } = this.terrain.sampleBaseClimate(dir, elevation);
      const biome = this.terrain.classifyBiome(elevation, baseTemp, baseMoisture, latitude, 0);
      const surfacePos = dir.clone().multiplyScalar(PLANET_RADIUS + Math.max(0, elevation));
      const seedOffset = Math.abs(Math.sin(i * 12.9898 + 78.233) * 43758.5453) % 1;

      this.cells.push({
        id: i,
        dir,
        surfacePos,
        elevation,
        latitude,
        baseTemp,
        temperature: baseTemp,
        baseMoisture,
        moisture: baseMoisture,
        sunlight: 0.5,
        carbon: 0.02,
        biome,
        stage: 'wild',
        growth: biome === 'forest' ? 0.65 + seedOffset * 0.35 : 0,
        population: 0,
        railInfluence: 0,
        cleanRailBonus: 0,
        ecoForestPower: 0,
        lightLevel: 0,
        seedOffset,
        regionName: this.terrain.getRegionName(dir, biome),
        neighbors: [],
      });
    }

    // Build spherical neighbor graph (nearest ~6 neighbors per cell)
    const neighborCosThreshold = 0.962;
    for (let i = 0; i < this.cells.length; i++) {
      const a = this.cells[i];
      for (let j = i + 1; j < this.cells.length; j++) {
        const b = this.cells[j];
        if (a.dir.dot(b.dir) > neighborCosThreshold) {
          a.neighbors.push(j);
          b.neighbors.push(i);
        }
      }
    }
  }

  findNearestCell(dir: THREE.Vector3): EcoCell {
    const u = dir.clone().normalize();
    let best = this.cells[0];
    let bestDot = -2;
    for (let i = 0; i < this.cells.length; i++) {
      const d = this.cells[i].dir.dot(u);
      if (d > bestDot) {
        bestDot = d;
        best = this.cells[i];
      }
    }
    return best;
  }

  recomputeRailInfluence(routes: RailRouteData[]): void {
    for (const cell of this.cells) {
      cell.railInfluence = 0;
      cell.cleanRailBonus = 0;
    }
    if (routes.length === 0) return;

    // Angular radius ~0.185 rad (~1.85 units on R=10 sphere)
    const influenceCos = Math.cos(0.19);
    const tmpDir = new THREE.Vector3();

    for (const route of routes) {
      const cleanScore =
        route.trainKind === 'maglev' ? 1.0 : route.trainKind === 'electric' ? 0.72 : 0.15;
      // Subsample every 3rd sample for speed
      const stride = Math.max(1, Math.floor(route.samples.length / 44));
      for (let s = 0; s < route.samples.length; s += stride) {
        const sample = route.samples[s];
        if (sample.kind === 'bridge') continue; // Ocean bridges don't spawn houses in water
        tmpDir.copy(sample.pos).normalize();
        for (let i = 0; i < this.cells.length; i++) {
          const cell = this.cells[i];
          if (cell.elevation <= 0.025) continue;
          const dot = cell.dir.dot(tmpDir);
          if (dot > influenceCos) {
            const strength = (dot - influenceCos) / (1 - influenceCos);
            if (strength > cell.railInfluence) {
              cell.railInfluence = Math.min(1, strength * 1.35);
            }
            cell.cleanRailBonus = Math.max(cell.cleanRailBonus, cleanScore * strength);
          }
        }
      }
    }
  }

  plantEcoForest(dir: THREE.Vector3): number {
    const u = dir.clone().normalize();
    const radiusCos = Math.cos(0.17);
    let planted = 0;

    for (const cell of this.cells) {
      if (cell.elevation <= 0.03 || cell.elevation > 0.74) continue;
      if (cell.dir.dot(u) >= radiusCos) {
        // Reclaim factories or enrich wild land into lush restorative eco_forest
        if (cell.stage === 'wild' || cell.stage === 'factory' || cell.stage === 'eco_forest') {
          cell.stage = 'eco_forest';
          cell.ecoForestPower = 1.0;
          cell.growth = Math.max(cell.growth, 0.35);
          cell.carbon = Math.max(0, cell.carbon - 0.25);
          planted++;
        } else {
          // Near settlements, add green-belt cooling bonus without erasing cozy homes
          cell.ecoForestPower = Math.min(1, cell.ecoForestPower + 0.55);
          cell.carbon = Math.max(0, cell.carbon - 0.18);
          planted++;
        }
      }
    }
    return planted;
  }

  applySavedEcoForests(cellIds: number[]): void {
    for (const id of cellIds) {
      const cell = this.cells[id];
      if (cell && cell.elevation > 0.03) {
        cell.stage = 'eco_forest';
        cell.ecoForestPower = 1.0;
        cell.growth = 0.85;
      }
    }
  }

  getEcoForestCellIds(): number[] {
    return this.cells.filter((c) => c.stage === 'eco_forest').map((c) => c.id);
  }

  step(dt: number, sunDir: THREE.Vector3, routes: RailRouteData[], trains: TrainState[]): void {
    this.simClock += dt;
    this.dayCount = 1 + Math.floor(this.simClock / 14);

    // 1. Train emissions & passage excitement along nearby cells
    let totalTrainEmission = 0;
    const trainDir = new THREE.Vector3();
    for (const train of trains) {
      const spec = TRAIN_SPECS[train.kind];
      totalTrainEmission += spec.carbonPerSec;
      trainDir.copy(train.position).normalize();
      const passCos = Math.cos(0.13);

      for (let i = 0; i < this.cells.length; i++) {
        const cell = this.cells[i];
        if (cell.elevation <= 0.025) continue;
        if (cell.dir.dot(trainDir) > passCos) {
          // Passing train stimulates沿線 settlement growth & emits/purifies carbon
          if (cell.stage !== 'eco_forest') {
            cell.growth = Math.min(1, cell.growth + dt * 0.085 * spec.growthRate);
          }
          if (spec.carbonPerSec > 0) {
            cell.carbon = Math.min(1, cell.carbon + dt * 0.028 * spec.carbonPerSec);
          } else {
            cell.carbon = Math.max(0, cell.carbon + dt * 0.04 * spec.carbonPerSec);
          }
        }
      }
    }

    // 2. Per-cell climate, carbon diffusion, settlement succession & night illumination
    let globalCarbonSum = 0;
    let landCellCount = 0;
    let forestSink = 0;
    let factorySource = 0;

    // Precompute neighbor carbon average for gentle diffusion
    const diffusedCarbon = new Float32Array(this.cells.length);
    for (let i = 0; i < this.cells.length; i++) {
      const c = this.cells[i];
      if (c.neighbors.length === 0) {
        diffusedCarbon[i] = c.carbon;
      } else {
        let sum = c.carbon * 2;
        for (const nId of c.neighbors) sum += this.cells[nId].carbon;
        diffusedCarbon[i] = sum / (c.neighbors.length + 2);
      }
    }

    for (let i = 0; i < this.cells.length; i++) {
      const cell = this.cells[i];

      // Real-time sunlight / phototropism (0 = midnight, 1 = solar noon)
      const rawSun = cell.dir.dot(sunDir);
      cell.sunlight = THREE.MathUtils.clamp((rawSun + 0.18) / 1.18, 0, 1);

      // Diffuse carbon smoothly across globe
      cell.carbon = THREE.MathUtils.lerp(cell.carbon, diffusedCarbon[i], Math.min(1, dt * 0.35));

      if (cell.elevation <= 0.025) {
        // Oceans gently absorb carbon
        cell.carbon = Math.max(0, cell.carbon - dt * 0.022);
        cell.temperature = cell.baseTemp + this.warmingC * 0.7;
        cell.moisture = 1;
        cell.biome = this.terrain.classifyBiome(cell.elevation, cell.temperature, 1, cell.latitude, this.warmingC);
        cell.lightLevel = 0;
        continue;
      }

      landCellCount++;

      // Carbon sources & sinks per cell
      if (cell.stage === 'factory') {
        const cleanFactor = 1 - cell.cleanRailBonus * 0.55;
        cell.carbon = Math.min(1, cell.carbon + dt * 0.045 * cleanFactor);
        factorySource += cleanFactor;
      } else if (cell.stage === 'city') {
        cell.carbon = Math.min(1, cell.carbon + dt * 0.014 * (1 - cell.cleanRailBonus * 0.65));
      } else if (cell.stage === 'eco_forest') {
        // Planted eco-forests photosynthesize strongly in sunlight!
        const photoRate = 0.032 + cell.sunlight * 0.045;
        cell.carbon = Math.max(0, cell.carbon - dt * photoRate);
        cell.growth = Math.min(1, cell.growth + dt * (0.08 + cell.sunlight * 0.06));
        forestSink += 1.45;
      } else if (cell.biome === 'forest') {
        cell.carbon = Math.max(0, cell.carbon - dt * (0.015 + cell.sunlight * 0.015));
        forestSink += 0.45;
      } else {
        // Mild natural atmospheric recovery
        cell.carbon = Math.max(0, cell.carbon - dt * 0.008);
      }

      // Dynamic temperature & moisture from warming + local carbon + eco-forests
      cell.temperature = cell.baseTemp + this.warmingC + cell.carbon * 2.4 - cell.ecoForestPower * 1.6;
      cell.moisture = THREE.MathUtils.clamp(
        cell.baseMoisture - this.warmingC * 0.045 - cell.carbon * 0.14 + cell.ecoForestPower * 0.22,
        0.04,
        0.99
      );
      cell.biome = this.terrain.classifyBiome(
        cell.elevation,
        cell.temperature,
        cell.moisture,
        cell.latitude,
        this.warmingC
      );

      // Settlement State Machine
      this.updateSettlementStage(cell, dt, routes.length > 0);

      // Nighttime golden window lights (phototropism: turn on automatically at dusk/night)
      const nightFactor = THREE.MathUtils.clamp((0.28 - rawSun) / 0.42, 0, 1);
      const hasLights =
        cell.stage === 'farm' ||
        cell.stage === 'village' ||
        cell.stage === 'town' ||
        cell.stage === 'city' ||
        cell.stage === 'factory';
      const targetLight = hasLights ? nightFactor * (0.35 + cell.growth * 0.65) : 0;
      cell.lightLevel = THREE.MathUtils.lerp(cell.lightLevel, targetLight, Math.min(1, dt * 3.0));

      globalCarbonSum += cell.carbon;
    }

    // 3. Global climate balance (gentle, reversible, never harsh Game Over)
    const avgLocalCarbon = landCellCount > 0 ? globalCarbonSum / landCellCount : 0;
    const netIndustrialLoad = Math.max(0, totalTrainEmission * 3.8 + factorySource * 2.8 - forestSink * 0.55);
    const targetCarbonIndex = THREE.MathUtils.clamp(
      avgLocalCarbon * 135 + netIndustrialLoad * 1.45,
      3,
      98
    );
    this.carbonIndex = THREE.MathUtils.lerp(this.carbonIndex, targetCarbonIndex, Math.min(1, dt * 0.45));

    const targetWarming = THREE.MathUtils.clamp((this.carbonIndex - 10) * 0.042, 0, 3.5);
    this.warmingC = THREE.MathUtils.lerp(this.warmingC, targetWarming, Math.min(1, dt * 0.35));

    this.ecoBalance = THREE.MathUtils.clamp(Math.round(100 - this.carbonIndex * 0.88), 10, 100);
  }

  private updateSettlementStage(cell: EcoCell, dt: number, hasAnyRoute: boolean): void {
    if (cell.stage === 'eco_forest') {
      cell.population = 0;
      return;
    }

    const served = hasAnyRoute && cell.railInfluence > 0.24;

    if (served) {
      // Unsuitable extreme peaks stay wild
      if (cell.elevation > 0.78 || cell.biome === 'polar') {
        return;
      }

      // Passive growth along active lines (faster when climate is healthy)
      const ecoRate = 0.6 + (this.ecoBalance / 100) * 0.65;
      cell.growth = Math.min(1, cell.growth + dt * 0.032 * cell.railInfluence * ecoRate);

      // Decide settlement archetype deterministically by terrain & local rail density
      const isIndustrialSpot =
        (cell.elevation > 0.41 || cell.biome === 'alpine' || (cell.biome === 'desert' && cell.seedOffset > 0.62)) &&
        cell.seedOffset > 0.46 &&
        cell.ecoForestPower < 0.3;

      if (cell.stage === 'wild') {
        if (cell.growth > 0.16) {
          cell.stage = isIndustrialSpot ? 'factory' : cell.moisture > 0.36 ? 'farm' : 'village';
        }
      } else if (cell.stage === 'farm') {
        if (cell.growth > 0.44 && cell.railInfluence > 0.45 && cell.seedOffset > 0.32) {
          cell.stage = 'village';
        }
      } else if (cell.stage === 'village') {
        if (cell.growth > 0.68 && cell.railInfluence > 0.62) {
          cell.stage = isIndustrialSpot && cell.seedOffset > 0.7 ? 'factory' : 'town';
        }
      } else if (cell.stage === 'town') {
        if (cell.growth > 0.9 && cell.railInfluence > 0.78 && cell.seedOffset > 0.45) {
          cell.stage = 'city';
        }
      }
    } else {
      // No active railway nearby: factories gently return to nature; villages softly settle
      if (cell.stage === 'factory') {
        cell.growth = Math.max(0, cell.growth - dt * 0.055);
        if (cell.growth < 0.08) {
          cell.stage = 'wild';
        }
      } else if (cell.stage !== 'wild') {
        cell.growth = Math.max(0.18, cell.growth - dt * 0.012);
      }
    }

    // Update miniature population count
    const popScale: Record<SettlementStage, number> = {
      wild: 0,
      eco_forest: 0,
      farm: 18,
      village: 65,
      town: 210,
      city: 540,
      factory: 85,
    };
    cell.population = Math.round(popScale[cell.stage] * (0.45 + cell.growth * 0.55));
  }

  getMetrics(routes: RailRouteData[], trains: TrainState[]): PlanetMetrics {
    let population = 0;
    let litSettlements = 0;
    let farmCount = 0;
    let factoryCount = 0;
    let forestCount = 0;
    let ecoForestCount = 0;

    for (const c of this.cells) {
      population += c.population;
      if (c.stage === 'village' || c.stage === 'town' || c.stage === 'city') litSettlements++;
      if (c.stage === 'farm') farmCount++;
      if (c.stage === 'factory') factoryCount++;
      if (c.biome === 'forest') forestCount++;
      if (c.stage === 'eco_forest') ecoForestCount++;
    }

    let totalLen = 0;
    let bridgeCount = 0;
    let tunnelCount = 0;
    for (const r of routes) {
      totalLen += r.length;
      bridgeCount += r.bridgeCount;
      tunnelCount += r.tunnelCount;
    }

    return {
      seed: this.terrain.seed,
      dayCount: this.dayCount,
      population,
      litSettlements,
      farmCount,
      factoryCount,
      forestCount: forestCount + ecoForestCount,
      ecoForestCount,
      warmingC: this.warmingC,
      carbonIndex: Math.round(this.carbonIndex),
      ecoBalance: this.ecoBalance,
      trackKm: Math.round(totalLen * 120),
      routeCount: routes.length,
      trainCount: trains.length,
      bridgeCount,
      tunnelCount,
    };
  }
}
