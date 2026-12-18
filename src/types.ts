import * as THREE from 'three';

export const PLANET_RADIUS = 10.0;
export const SEA_LEVEL = 10.0;
export const MAX_LAND_HEIGHT = 1.42;
export const MOUNTAIN_TUNNEL_ELEV = 0.66;
export const BRIDGE_CLEARANCE = 0.085;
export const TRACK_SURFACE_OFFSET = 0.045;

export type ToolMode = 'observe' | 'track' | 'forest' | 'erase';
export type TrainKind = 'steam' | 'electric' | 'maglev';

export type BiomeType =
  | 'ocean'
  | 'coastal'
  | 'beach'
  | 'desert'
  | 'meadow'
  | 'forest'
  | 'alpine'
  | 'snow'
  | 'polar';

export type SettlementStage =
  | 'wild'
  | 'eco_forest'
  | 'farm'
  | 'village'
  | 'town'
  | 'city'
  | 'factory';

export type SegmentKind = 'ground' | 'bridge' | 'tunnel';

export interface EcoCell {
  id: number;
  dir: THREE.Vector3;
  surfacePos: THREE.Vector3;
  elevation: number; // height relative to sea level
  latitude: number; // 0 (equator) .. 1 (pole)
  baseTemp: number; // Celsius
  temperature: number; // dynamic Celsius
  baseMoisture: number; // 0..1
  moisture: number; // dynamic 0..1
  sunlight: number; // 0..1 real-time insolation
  carbon: number; // 0..1 local pollution
  biome: BiomeType;
  stage: SettlementStage;
  growth: number; // 0..1 visual growth / maturity
  population: number;
  railInfluence: number; // 0..1 proximity to active railway
  cleanRailBonus: number; // 0..1 clean train ratio nearby
  ecoForestPower: number; // 0..1 planted forest restoration strength
  lightLevel: number; // 0..1 glowing window intensity on night side
  seedOffset: number; // 0..1 deterministic variant hash
  regionName: string;
  neighbors: number[];
}

export interface TrackSample {
  pos: THREE.Vector3;
  normal: THREE.Vector3;
  tangent: THREE.Vector3;
  elevation: number;
  kind: SegmentKind;
  t: number; // 0..1 along route
}

export interface RailRouteData {
  id: string;
  name: string;
  controlDirs: THREE.Vector3[]; // unit vectors on sphere
  trainKind: TrainKind;
  closed: boolean;
  samples: TrackSample[];
  length: number;
  bridgeCount: number;
  tunnelCount: number;
  createdAt: number;
}

export interface TrainState {
  id: string;
  routeId: string;
  name: string;
  kind: TrainKind;
  t: number; // normalized arc parameter 0..1
  direction: 1 | -1;
  speed: number; // world units per second
  position: THREE.Vector3;
  normal: THREE.Vector3;
  tangent: THREE.Vector3;
  currentKind: SegmentKind;
  currentBiome: BiomeType;
  currentTemp: number;
  currentRegion: string;
}

export interface PlanetMetrics {
  seed: string;
  dayCount: number;
  population: number;
  litSettlements: number;
  farmCount: number;
  factoryCount: number;
  forestCount: number;
  ecoForestCount: number;
  warmingC: number; // 0.0 .. 3.6
  carbonIndex: number; // 0..100
  ecoBalance: number; // 0..100 (higher = healthier)
  trackKm: number;
  routeCount: number;
  trainCount: number;
  bridgeCount: number;
  tunnelCount: number;
}

export type ChronicleTone = 'normal' | 'eco' | 'warn' | 'milestone';

export interface ChronicleEntry {
  id: number;
  day: number;
  text: string;
  tone: ChronicleTone;
}

export interface SerializedRoute {
  id: string;
  name: string;
  trainKind: TrainKind;
  closed: boolean;
  controlDirs: [number, number, number][];
}

export interface SavePayload {
  version: 1;
  seed: string;
  dayCount: number;
  routes: SerializedRoute[];
  ecoForestCellIds: number[];
}

export const TRAIN_SPECS: Record<
  TrainKind,
  {
    label: string;
    shortLabel: string;
    speed: number;
    carbonPerSec: number;
    growthRate: number;
    color: string;
    desc: string;
  }
> = {
  steam: {
    label: '經典蒸氣號',
    shortLabel: '蒸氣',
    speed: 0.72,
    carbonPerSec: 1.0,
    growthRate: 1.2,
    color: '#d96b43',
    desc: '懷舊白煙、聚落成長快，碳排偏高',
  },
  electric: {
    label: '阿爾卑斯電氣號',
    shortLabel: '電氣',
    speed: 1.05,
    carbonPerSec: 0.24,
    growthRate: 1.0,
    color: '#5ec79d',
    desc: '低排放、車窗暖光，均衡穩健',
  },
  maglev: {
    label: '綠能磁浮號',
    shortLabel: '磁浮',
    speed: 1.48,
    carbonPerSec: -0.1,
    growthRate: 0.9,
    color: '#7cc8ff',
    desc: '近零碳排、微光導軌，可淨化沿線空氣',
  },
};

export const BIOME_LABELS: Record<BiomeType, string> = {
  ocean: '深藍海盆',
  coastal: '翡翠淺海',
  beach: '金沙海岸',
  desert: '暖陽沙丘',
  meadow: '微風草原',
  forest: '常綠針葉林',
  alpine: '阿爾卑斯高嶺',
  snow: '白霧雪峰',
  polar: '極地冰冠',
};

export const STAGE_LABELS: Record<SettlementStage, string> = {
  wild: '自然原野',
  eco_forest: '復育林帶',
  farm: '微縮農莊',
  village: '鐵道村落',
  town: '燈火小鎮',
  city: '繁華星城',
  factory: '蒸汽工坊',
};
