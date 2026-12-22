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

// ───── 物件放大倍率：相對於地塊刻意誇大，讓小朋友也看得清楚 ─────

/** 鐵道（軌道、列車、車站）整體倍率；車廂長度也跟著變，所以模擬與畫面共用 */
export const RAIL_SCALE = 1.6;
/** 海空交通工具：scale 為近景倍率，far 為拉遠到看見整顆星球時再額外放大的比例 */
export const VEHICLE_SCALE = {
  plane: { scale: 2, far: 0.9 },
  balloon: { scale: 2.1, far: 0.9 },
  airship: { scale: 1.6, far: 0.6 },
  ship: { scale: 1.7, far: 0.45 },
} as const;
/** 設施（風車、水車、工廠） */
export const FACILITY_SCALE = { windmill: 1.6, turbine: 1.35, waterwheel: 1.9, factory: 1.5 } as const;
/** 船隻停泊點：從岸邊（0）到水域格中心（1）的比例 */
export const BERTH_OFFSET = 0.85;
