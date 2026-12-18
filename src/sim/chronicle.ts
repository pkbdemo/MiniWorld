import {
  BIOME_LABELS,
  ChronicleEntry,
  ChronicleTone,
  PlanetMetrics,
  RailRouteData,
  TRAIN_SPECS,
  TrainState,
} from '../types';

/**
 * Pure deterministic rule-based Observer Chronicle (zero LLM / zero external API).
 * Translates climate state machine shifts, railway milestones, and live train telemetry
 * into concise, poetic miniature observatory notes.
 */
export class ObserverChronicle {
  private entries: ChronicleEntry[] = [];
  private nextId = 1;
  private achieved = new Set<string>();
  private ambientTimer = 0;
  private lastWarmWarn = false;
  private lastRecovered = false;
  private onChange?: (entries: ChronicleEntry[]) => void;

  constructor(onChange?: (entries: ChronicleEntry[]) => void) {
    this.onChange = onChange;
  }

  reset(seed: string): void {
    this.entries = [];
    this.achieved.clear();
    this.ambientTimer = 6;
    this.lastWarmWarn = false;
    this.lastRecovered = false;
    this.push(
      1,
      `觀測鏡頭已對準微縮星球 #${seed}。鋪下鐵軌，看著聚落與萬家燈火沿著列車緩緩甦醒。`,
      'milestone'
    );
  }

  getEntries(): ChronicleEntry[] {
    return this.entries;
  }

  push(day: number, text: string, tone: ChronicleTone = 'normal'): void {
    this.entries.unshift({
      id: this.nextId++,
      day,
      text,
      tone,
    });
    if (this.entries.length > 28) {
      this.entries.pop();
    }
    this.onChange?.(this.entries);
  }

  recordRouteBuilt(day: number, route: RailRouteData): void {
    const trainLabel = TRAIN_SPECS[route.trainKind].label;
    const km = Math.round(route.length * 120);
    const extras: string[] = [];
    if (route.bridgeCount > 0) extras.push(`${route.bridgeCount} 座跨海石拱橋`);
    if (route.tunnelCount > 0) extras.push(`${route.tunnelCount} 座穿山隧道`);
    const extraText = extras.length > 0 ? `，包含${extras.join('與')}` : '';

    this.push(
      day,
      `「${route.name}」竣工通車（約 ${km} km${extraText}），${trainLabel}已鳴笛出發。`,
      route.trainKind === 'maglev' ? 'eco' : 'milestone'
    );
  }

  recordForestPlanted(day: number, regionName: string): void {
    this.push(
      day,
      `於「${regionName}」栽下微縮復育林帶，新綠正溫柔吸收沿線碳霧並帶來微涼水氣。`,
      'eco'
    );
  }

  recordRouteRemoved(day: number, routeName: string): void {
    this.push(
      day,
      `已收回「${routeName}」軌道，舊工坊與路基將隨著季節慢慢歸還給草原與野花。`,
      'eco'
    );
  }

  update(dt: number, metrics: PlanetMetrics, trains: TrainState[], isNightDominant: boolean): void {
    // 1. Milestone checks
    if (metrics.population >= 120 && !this.achieved.has('pop120')) {
      this.achieved.add('pop120');
      this.push(metrics.dayCount, `鐵道沿線已聚集超過 120 位微縮居民，第一批暖黃屋舍燈火點亮夜幕。`, 'milestone');
    }
    if (metrics.population >= 600 && !this.achieved.has('pop600')) {
      this.achieved.add('pop600');
      this.push(metrics.dayCount, `全球聚落突破 600 人！從軌道視角望去，夜間陸地已浮現金色星網。`, 'milestone');
    }
    if (metrics.population >= 1500 && !this.achieved.has('pop1500')) {
      this.achieved.add('pop1500');
      this.push(metrics.dayCount, `微縮文明欣欣向榮（居民破 1,500），多條幹線交織成發光的星際盆栽。`, 'milestone');
    }
    if (metrics.bridgeCount >= 2 && !this.achieved.has('bridge2')) {
      this.achieved.add('bridge2');
      this.push(metrics.dayCount, `多座跨海拱橋串起孤島與大陸，小火車正倒映在翡翠海面上前行。`, 'milestone');
    }
    if (metrics.tunnelCount >= 1 && !this.achieved.has('tunnel1')) {
      this.achieved.add('tunnel1');
      this.push(metrics.dayCount, `高嶺隧道貫通！微縮列車如今能從容穿過覆雪山脈的岩洞。`, 'milestone');
    }

    // 2. Climate & eco balance gentle feedback (5A: warm, restorative, no Game Over)
    if (metrics.warmingC >= 1.35 && !this.lastWarmWarn) {
      this.lastWarmWarn = true;
      this.lastRecovered = false;
      this.push(
        metrics.dayCount,
        `大氣漸起薄霧（均溫 +${metrics.warmingC.toFixed(1)}°C），極冠微微退縮；試著植林復育或改派電氣／磁浮列車。`,
        'warn'
      );
    } else if (metrics.warmingC <= 0.75 && this.lastWarmWarn && !this.lastRecovered) {
      this.lastRecovered = true;
      this.lastWarmWarn = false;
      this.push(
        metrics.dayCount,
        `清風拂散灰霧！星球生態平衡回升至 ${metrics.ecoBalance}%，冰冠與綠野重新舒展。`,
        'eco'
      );
    }

    // 3. Periodic slice-of-life observation from actual live train telemetry
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0 && trains.length > 0) {
      this.ambientTimer = 18;
      const idx = (metrics.dayCount + trains.length) % trains.length;
      const t = trains[idx];
      const biomeLabel = BIOME_LABELS[t.currentBiome];
      const tempStr = `${t.currentTemp >= 0 ? '+' : ''}${Math.round(t.currentTemp)}°C`;

      let sceneDesc = '';
      if (t.currentKind === 'bridge') {
        sceneDesc = `正緩緩駛過「${t.currentRegion}」的跨海拱橋，輪聲伴著浪花迴盪。`;
      } else if (t.currentKind === 'tunnel') {
        sceneDesc = `正穿過「${t.currentRegion}」的山腹隧道，車頭暖光映亮石拱洞口。`;
      } else if (t.currentBiome === 'desert') {
        sceneDesc = `正掠過「${t.currentRegion}」的金色${biomeLabel}（${tempStr}），綠洲沿線漸漸浮現屋舍。`;
      } else if (t.currentBiome === 'snow' || t.currentBiome === 'alpine') {
        sceneDesc = `正沿「${t.currentRegion}」的${biomeLabel}盤旋前行（${tempStr}），窗燈在冷霧裡格外溫暖。`;
      } else {
        sceneDesc = isNightDominant
          ? `在星夜下穿行於「${t.currentRegion}」${biomeLabel}，車廂微光如移動的螢火。`
          : `悠然滑過「${t.currentRegion}」的${biomeLabel}（${tempStr}），微縮農田與松林在窗外流轉。`;
      }

      this.push(metrics.dayCount, `${t.name}${sceneDesc}`, 'normal');
    }
  }
}
