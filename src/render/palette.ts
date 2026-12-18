import { Color } from 'three';
import type { Biome } from '../world/terrain';

/** 地表配色：偏暖、低飽和的模型漆色調 */
export const BIOME_COLOR: Record<Biome, Color> = {
  deep: new Color('#2b5a7a'),
  shallow: new Color('#6cb9b0'),
  ice: new Color('#eef6fa'),
  beach: new Color('#ecd9a6'),
  grass: new Color('#94c46a'),
  forest: new Color('#6aa857'),
  desert: new Color('#e6bd7c'),
  tundra: new Color('#c9d6c6'),
  rock: new Color('#a59a8a'),
  snow: new Color('#f5f7f9'),
};

export const CLIFF_COLOR = new Color('#b39b7b');
export const TOWN_GROUND = new Color('#d9cba8');

export const COLORS = {
  ballast: new Color('#8f8577'),
  rail: new Color('#c9ced6'),
  sleeper: new Color('#6b4a33'),
  bridgeGirder: new Color('#b5543c'),
  bridgePier: new Color('#cfc3ad'),
  portalStone: new Color('#b9ad98'),
  portalDark: new Color('#2a2622'),
  ghost: new Color('#ffffff'),
  ghostBad: new Color('#ff6a55'),
};

export const WALL_COLORS = ['#f6efe2', '#f3e3c3', '#e9eef0', '#f7dcc7', '#dfe9d7', '#f4e7ef'].map((c) => new Color(c));
export const ROOF_COLORS = ['#c4553b', '#b8433a', '#3f6e8c', '#5c7f4d', '#8a5a44', '#d0773f', '#56607a'].map((c) => new Color(c));
export const TOWER_COLORS = ['#e7e2d8', '#d6dde3', '#ece0cf', '#cfd8d2'].map((c) => new Color(c));
export const LEAF_COLORS = ['#4f8f45', '#5d9c4a', '#6aa84f', '#3f7d48', '#7fae4e'].map((c) => new Color(c));
export const AUTUMN_COLORS = ['#d88b3a', '#c9622f', '#e0b04a'].map((c) => new Color(c));
export const PINE_COLORS = ['#2f6a4a', '#3a7652', '#2b5e45'].map((c) => new Color(c));
