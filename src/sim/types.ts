import { RAIL_SCALE } from '../world/constants';

export type TrainKind = 'steam' | 'electric' | 'bullet';

export interface TrainSpec {
  label: string;
  /** 世界單位 / 秒 */
  speed: number;
  capacity: number;
  cars: number;
  /** 解鎖所需的累計載客人次 */
  unlockPassengers: number;
  desc: string;
}

export const TRAIN_SPECS: Record<TrainKind, TrainSpec> = {
  steam: {
    label: '蒸汽小火車',
    speed: 0.5,
    capacity: 48,
    cars: 3,
    unlockPassengers: 0,
    desc: '一節車頭拖兩節客車，冒著白煙慢慢走。',
  },
  electric: {
    label: '電聯車',
    speed: 0.82,
    capacity: 110,
    cars: 4,
    unlockPassengers: 1500,
    desc: '安靜、載客量大，適合連結繁忙的城鎮。',
  },
  bullet: {
    label: '子彈列車',
    speed: 1.3,
    capacity: 180,
    cars: 5,
    unlockPassengers: 8000,
    desc: '流線型高速列車，縮短大陸之間的距離。',
  },
};

export const TRAIN_KINDS: TrainKind[] = ['steam', 'electric', 'bullet'];

/** 車廂長度與間距（世界單位；地塊寬約 0.6） */
export const CAR_LENGTH = 0.15 * RAIL_SCALE;
export const CAR_GAP = 0.018 * RAIL_SCALE;

/** 一個星球日的長度（遊戲秒） */
export const DAY_SECONDS = 80;
/** 列車停站時間（遊戲秒） */
export const DWELL_SECONDS = 2.6;
/** 車站服務半徑（地塊步數） */
export const STATION_RADIUS = 2;
/** 一年有幾個星球日（四季循環） */
export const YEAR_DAYS = 8;
export const SEASON_LABEL = ['春', '夏', '秋', '冬'] as const;

export type TownTier = 0 | 1 | 2 | 3;
export const TIER_LABEL = ['村', '鎮', '市', '都會'] as const;
export const TIER_THRESHOLD = [0, 800, 2600, 8000];

export function townTier(pop: number): TownTier {
  if (pop >= TIER_THRESHOLD[3]) return 3;
  if (pop >= TIER_THRESHOLD[2]) return 2;
  if (pop >= TIER_THRESHOLD[1]) return 1;
  return 0;
}

export interface Town {
  id: number;
  name: string;
  center: number;
  tiles: number[];
  pop: number;
  /** 本日旅客進出量（決定成長速度） */
  activity: number;
  /** 前一日的旅客進出量（顯示用） */
  lastActivity: number;
  /** 腹地不足，無法再擴張 */
  crowded?: boolean;
}

export interface Station {
  tile: number;
  name: string;
  waiting: number;
  towns: number[];
  served: number;
}

export type LogTone = 'info' | 'good' | 'milestone' | 'warn';

export interface LogEntry {
  day: number;
  text: string;
  tone: LogTone;
}

/** 地塊保留用途（不可鋪軌、不可蓋房） */
export const RESERVE = { none: 0, facility: 1, airport: 2, port: 3 } as const;
