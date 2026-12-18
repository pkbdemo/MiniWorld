/** 世界尺度常數。所有模型尺寸都以地塊大小為基準，確保比例一致。 */

/** 星球半徑（海平面） */
export const PLANET_RADIUS = 10;
/** 六角格細分頻率：地塊數 = 10n² + 2 */
export const GRID_FREQUENCY = 20;
/** 地塊頂面內縮比例，其餘空間是與鄰格之間的斜坡 */
export const TILE_INSET = 0.74;

export const MIN_LEVEL = -2;
export const MAX_LEVEL = 6;
/** 可鋪設一般鐵軌的最高陸地等級；更高就是山脈，需要隧道 */
export const MAX_TRACK_LEVEL = 3;
/** 隧道山地起算等級 */
export const MOUNTAIN_LEVEL = 4;

/** 地塊等級 → 相對海平面高度 */
export function levelHeight(level: number): number {
  if (level <= -2) return -0.3;
  if (level === -1) return -0.11;
  return 0.04 + level * 0.07 + Math.max(0, level - 3) * 0.11;
}

/** 橋面高度（相對海平面） */
export const BRIDGE_DECK_HEIGHT = 0.13;
/** 鐵軌道床厚度，軌面在地表之上 */
export const TRACK_LIFT = 0.012;
