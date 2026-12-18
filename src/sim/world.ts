import { Vector3 } from 'three';
import { Emitter } from '../core/emitter';
import { createRng } from '../core/rng';
import { GRID_FREQUENCY, MAX_TRACK_LEVEL } from '../world/constants';
import { buildHexSphere, type HexSphere } from '../world/hexsphere';
import { RailGeometry, RailNetwork } from '../world/rail';
import { BIOME_LABEL, generateTerrain, isWater, type TileTerrain } from '../world/terrain';
import { GOALS, type Goal } from './goals';
import { makeTownName, makeTrainName } from './names';
import type { TrackPlan } from './pathfind';
import { Train } from './train';
import {
  DAY_SECONDS,
  DWELL_SECONDS,
  REFUND_RATE,
  START_MONEY,
  STATION_COST,
  STATION_RADIUS,
  TIER_LABEL,
  TRAIN_SPECS,
  TREE_COST,
  townTier,
  type LogEntry,
  type LogTone,
  type Station,
  type Town,
  type TrainKind,
} from './types';

export interface WorldEvents extends Record<string, unknown> {
  rail: void;
  stations: void;
  towns: void;
  trees: void;
  trains: void;
  log: LogEntry;
  toast: { text: string; tone: LogTone };
  fare: { tile: number; amount: number };
  goal: Goal;
  day: number;
}

export interface ActionResult {
  ok: boolean;
  message?: string;
}

const SLOTS_PER_TILE = 6;
const POP_PER_BUILDING = [55, 85, 150, 280];

/** 地形與網格只依賴種子，同一顆星球重複載入時共用。 */
const geometryCache = new Map<string, { sphere: HexSphere; terrain: TileTerrain[] }>();
let sharedSphere: HexSphere | null = null;

function terrainFor(seed: string) {
  let entry = geometryCache.get(seed);
  if (!entry) {
    sharedSphere ??= buildHexSphere(GRID_FREQUENCY);
    entry = { sphere: sharedSphere, terrain: generateTerrain(sharedSphere, seed) };
    geometryCache.clear();
    geometryCache.set(seed, entry);
  }
  return entry;
}

export class World {
  readonly events = new Emitter<WorldEvents>();
  readonly sphere: HexSphere;
  readonly terrain: TileTerrain[];
  readonly geo: RailGeometry;
  readonly net = new RailNetwork();
  readonly stations = new Map<number, Station>();
  towns: Town[] = [];
  /** 每格所屬城鎮（-1 表示無） */
  readonly tileTown: Int16Array;
  /** 每格樹木數量 */
  readonly trees: Uint8Array;
  trains: Train[] = [];
  money = START_MONEY;
  /** 遊戲時間（秒） */
  time = DAY_SECONDS * 0.3;
  goalsDone = new Set<string>();
  log: LogEntry[] = [];
  stats = { passengers: 0, earned: 0 };
  private nextTrainIndex = 0;
  private trainIdSeq = 1;
  private passengerClock = 0;

  private constructor(readonly seed: string) {
    const { sphere, terrain } = terrainFor(seed);
    this.sphere = sphere;
    this.terrain = terrain;
    this.geo = new RailGeometry(sphere, terrain);
    this.tileTown = new Int16Array(sphere.tiles.length).fill(-1);
    this.trees = Uint8Array.from(terrain.map((t) => t.trees));
  }

  static create(seed: string): World {
    const w = new World(seed);
    w.seedTowns();
    w.addLog(`新星球「${seed}」誕生了。這裡有 ${w.towns.length} 座小村落等著鐵路到來。`, 'milestone');
    return w;
  }

  get day(): number {
    return Math.floor(this.time / DAY_SECONDS) + 1;
  }

  /** 一天之中的時刻 0~1 */
  get dayFraction(): number {
    return (this.time / DAY_SECONDS) % 1;
  }

  get population(): number {
    let p = 0;
    for (const t of this.towns) p += t.pop;
    return Math.round(p);
  }

  isTrainUnlocked(kind: TrainKind): boolean {
    return this.stats.passengers >= TRAIN_SPECS[kind].unlockPassengers;
  }

  // ───────────────────────── 城鎮 ─────────────────────────

  private seedTowns(): void {
    const rng = createRng(`${this.seed}:towns`);
    const tiles = this.sphere.tiles;
    const candidates: { id: number; score: number }[] = [];
    let landCount = 0;
    for (let i = 0; i < tiles.length; i++) {
      const t = this.terrain[i];
      if (!isWater(t)) landCount++;
      if (t.level < 0 || t.level > 2) continue;
      if (t.biome === 'snow' || t.biome === 'rock' || t.biome === 'ice') continue;
      const coastal = tiles[i].neighbors.some((nb) => this.terrain[nb].level < 0);
      const flatNeighbors = tiles[i].neighbors.filter((nb) => this.townable(nb)).length;
      if (flatNeighbors < 4) continue;
      const score = rng() + (coastal ? 0.35 : 0) + (t.level <= 1 ? 0.2 : 0) - (t.biome === 'tundra' ? 0.4 : 0) - (t.biome === 'desert' ? 0.15 : 0);
      candidates.push({ id: i, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    const target = Math.max(8, Math.min(16, Math.round(landCount / 100)));
    const minAngle = (this.geo.tileSpacing / 10) * 6.5;
    const chosen: number[] = [];
    for (const c of candidates) {
      if (chosen.length >= target) break;
      const center = tiles[c.id].center;
      if (chosen.some((o) => tiles[o].center.angleTo(center) < minAngle)) continue;
      chosen.push(c.id);
    }
    const used = new Set<string>();
    for (const center of chosen) {
      const town: Town = {
        id: this.towns.length,
        name: makeTownName(rng, used),
        center,
        tiles: [],
        pop: Math.round(150 + rng() * 330),
        activity: 0,
        lastActivity: 0,
      };
      this.towns.push(town);
      this.claimTile(town, center);
      this.ensureTownTiles(town);
    }
  }

  /** 可以蓋房子的地塊 */
  private townable(tile: number): boolean {
    const t = this.terrain[tile];
    if (t.level < 0 || t.level > MAX_TRACK_LEVEL) return false;
    if (t.biome === 'snow' || t.biome === 'rock' || t.biome === 'ice') return false;
    return this.tileTown[tile] < 0 && !this.net.hasTrack(tile) && !this.stations.has(tile);
  }

  private claimTile(town: Town, tile: number): void {
    town.tiles.push(tile);
    this.tileTown[tile] = town.id;
    this.trees[tile] = 0;
  }

  /** 城鎮建築總數 */
  buildingCount(town: Town): number {
    return Math.max(2, Math.ceil(town.pop / POP_PER_BUILDING[townTier(town.pop)]));
  }

  /** 依人口擴張城鎮範圍；回傳是否有擴張。空間不足時人口會被上限壓住。 */
  private ensureTownTiles(town: Town): boolean {
    let grew = false;
    const tiles = this.sphere.tiles;
    while (Math.ceil(this.buildingCount(town) / SLOTS_PER_TILE) > town.tiles.length) {
      const centerLevel = this.terrain[town.center].level;
      const centerPos = tiles[town.center].center;
      let best = -1;
      let bestScore = Infinity;
      // 優先擴張到相鄰地塊；被鐵路或海岸擋住時可以「跨過」一格（城鎮沿著鐵路兩側發展）
      for (const t of town.tiles) {
        for (const nb of tiles[t].neighbors) {
          const hop = [nb, ...(this.tileTown[nb] < 0 && this.net.hasTrack(nb) ? tiles[nb].neighbors : [])];
          for (const cand of hop) {
            if (!this.townable(cand)) continue;
            const score =
              tiles[cand].center.angleTo(centerPos) * 40 +
              Math.abs(this.terrain[cand].level - centerLevel) * 0.8 +
              (cand === nb ? 0 : 1.5);
            if (score < bestScore) {
              bestScore = score;
              best = cand;
            }
          }
        }
      }
      if (best < 0) {
        const cap = town.tiles.length * SLOTS_PER_TILE * POP_PER_BUILDING[townTier(town.pop)];
        town.pop = Math.min(town.pop, cap);
        town.crowded = true;
        break;
      }
      town.crowded = false;
      this.claimTile(town, best);
      grew = true;
    }
    return grew;
  }

  /** 有列車停靠的城鎮數 */
  connectedTownCount(): number {
    const served = new Set<number>();
    const trainStations = new Set<number>();
    for (const tr of this.trains) for (const s of tr.lastVisit.keys()) trainStations.add(s);
    for (const s of this.stations.values()) {
      if (trainStations.has(s.tile)) for (const t of s.towns) served.add(t);
    }
    return served.size;
  }

  private townsNear(tile: number): number[] {
    const seen = new Set<number>([tile]);
    let frontier = [tile];
    for (let d = 0; d < STATION_RADIUS; d++) {
      const next: number[] = [];
      for (const t of frontier) {
        for (const nb of this.sphere.tiles[t].neighbors) {
          if (!seen.has(nb)) {
            seen.add(nb);
            next.push(nb);
          }
        }
      }
      frontier = next;
    }
    const towns = new Set<number>();
    for (const t of seen) if (this.tileTown[t] >= 0) towns.add(this.tileTown[t]);
    return [...towns];
  }

  private refreshStationTowns(): void {
    for (const s of this.stations.values()) s.towns = this.townsNear(s.tile);
  }

  // ───────────────────────── 建造動作 ─────────────────────────

  /** 鋪軌時不可穿越的地塊（城鎮、車站以外的地塊都可） */
  isTrackBlocked = (tile: number): boolean => this.tileTown[tile] >= 0;

  buildTrack(plan: TrackPlan): ActionResult {
    if (plan.newLinks.length === 0) return { ok: false, message: '這段路線已經有鐵軌了' };
    if (plan.tiles.some((t) => this.isTrackBlocked(t))) return { ok: false, message: '鐵軌不能穿過城鎮' };
    if (plan.cost > this.money) return { ok: false, message: `資金不足（需要 $${plan.cost}）` };
    for (const [a, b] of plan.newLinks) {
      this.net.connect(a, b);
      this.trees[a] = 0;
      this.trees[b] = 0;
    }
    this.money -= plan.cost;
    if (plan.bridges > 0 && !this.goalsDone.has('bridge')) this.addLog('跨海大橋完工！小火車可以渡海了。', 'good');
    if (plan.tunnels > 0 && !this.goalsDone.has('tunnel')) this.addLog('山岳隧道貫通，穿山而過的鐵路誕生。', 'good');
    this.events.emit('rail', undefined);
    this.events.emit('trees', undefined);
    this.checkGoals();
    return { ok: true };
  }

  stationBlocker(tile: number): string | null {
    if (this.stations.has(tile)) return '這裡已經有車站了';
    if (!this.net.hasTrack(tile)) return '車站必須蓋在鐵軌上';
    if (this.geo.kind(tile) !== 'ground') return '橋上和隧道裡不能蓋車站';
    for (const nb of this.sphere.tiles[tile].neighbors) {
      if (this.stations.has(nb)) return '離另一座車站太近了';
    }
    if (this.money < STATION_COST) return `資金不足（需要 $${STATION_COST}）`;
    return null;
  }

  buildStation(tile: number): ActionResult {
    const block = this.stationBlocker(tile);
    if (block) return { ok: false, message: block };
    const towns = this.townsNear(tile);
    const station: Station = { tile, name: this.stationName(tile, towns), waiting: 0, towns, served: 0 };
    this.stations.set(tile, station);
    this.money -= STATION_COST;
    this.addLog(
      towns.length > 0
        ? `「${station.name}」啟用，服務 ${towns.map((t) => this.towns[t].name).join('、')}。`
        : `「${station.name}」啟用。附近沒有城鎮，暫時不會有旅客。`,
      'info'
    );
    this.events.emit('stations', undefined);
    this.checkGoals();
    return { ok: true };
  }

  private stationName(tile: number, towns: number[]): string {
    const names = new Set([...this.stations.values()].map((s) => s.name));
    const tiles = this.sphere.tiles;
    if (towns.length > 0) {
      const town = this.towns[
        towns.reduce((a, b) =>
          tiles[this.towns[a].center].center.angleTo(tiles[tile].center) <=
          tiles[this.towns[b].center].center.angleTo(tiles[tile].center)
            ? a
            : b
        )
      ];
      const base = `${town.name}站`;
      if (!names.has(base)) return base;
      const dir = compassDirection(tiles[town.center].center, tiles[tile].center);
      const alt = `${town.name}${dir}站`;
      if (!names.has(alt)) return alt;
    }
    const label = BIOME_LABEL[this.terrain[tile].biome];
    let n = 1;
    while (names.has(`${label}${n}號站`)) n++;
    return `${label}${n}號站`;
  }

  buyTrain(stationTile: number, kind: TrainKind): ActionResult {
    const spec = TRAIN_SPECS[kind];
    const station = this.stations.get(stationTile);
    if (!station) return { ok: false, message: '請點選一座車站' };
    if (!this.isTrainUnlocked(kind)) return { ok: false, message: `累計載客 ${spec.unlockPassengers.toLocaleString()} 人次後解鎖${spec.label}` };
    if (this.money < spec.cost) return { ok: false, message: `資金不足（需要 $${spec.cost}）` };
    if (this.trains.some((t) => t.state !== 'moving' && t.station === stationTile)) {
      return { ok: false, message: '月台上已經有列車，等它出發再加開吧' };
    }
    const train = new Train(this.trainIdSeq++, kind, makeTrainName(this.nextTrainIndex++), stationTile);
    if (!train.placeAt(this.geo, this.net, stationTile)) return { ok: false, message: '這座車站沒有連接鐵軌' };
    this.trains.push(train);
    this.money -= spec.cost;
    train.lastVisit.set(stationTile, this.time);
    this.addLog(`${spec.label}「${train.name}」從${station.name}出發了！`, 'good');
    this.events.emit('trains', undefined);
    this.checkGoals();
    return { ok: true };
  }

  treeBlocker(tile: number): string | null {
    const t = this.terrain[tile];
    if (t.level < 0 || t.level > MAX_TRACK_LEVEL || t.biome === 'snow' || t.biome === 'ice') return '這裡種不了樹';
    if (this.net.hasTrack(tile) || this.tileTown[tile] >= 0) return '這裡已經有建設了';
    if (this.trees[tile] >= 7) return '這裡已經是茂密的森林';
    if (this.money < TREE_COST * 3) return '資金不足';
    return null;
  }

  plantTrees(tile: number): ActionResult {
    const block = this.treeBlocker(tile);
    if (block) return { ok: false, message: block };
    this.trees[tile] = Math.min(7, this.trees[tile] + 3);
    this.money -= TREE_COST * 3;
    this.events.emit('trees', undefined);
    return { ok: true };
  }

  /** 拆除地塊上的車站與鐵軌（退回一半費用） */
  demolish(tile: number): ActionResult {
    const hasStation = this.stations.has(tile);
    const conns = this.net.connections(tile);
    if (!hasStation && conns.length === 0) return { ok: false, message: '這裡沒有可以拆除的設施' };
    let refund = 0;
    if (hasStation) {
      refund += STATION_COST * REFUND_RATE;
      this.stations.delete(tile);
      this.events.emit('stations', undefined);
    }
    // 只有車站時先拆車站；再點一次才拆鐵軌
    if (!hasStation) {
      for (const nb of conns) {
        refund += this.geo.tileCost(nb, tile) * REFUND_RATE;
        this.net.disconnect(tile, nb);
      }
      for (const nb of conns) {
        if (this.stations.has(nb) && !this.net.hasTrack(nb)) this.stations.delete(nb);
      }
      this.events.emit('rail', undefined);
      this.events.emit('stations', undefined);
      // 列車：還在軌道上的重新規劃，壓到被拆軌道的列車收回車庫
      const removed: Train[] = [];
      this.trains = this.trains.filter((tr) => {
        if (!tr.routeValid(this.net)) {
          if (tr.occupies(tile) || conns.some((nb) => tr.occupies(nb) && !this.net.hasTrack(nb))) {
            removed.push(tr);
            return false;
          }
        }
        return true;
      });
      for (const tr of removed) {
        refund += TRAIN_SPECS[tr.kind].cost * REFUND_RATE;
        this.addLog(`「${tr.name}」所在的鐵軌被拆除，列車已收回車庫。`, 'warn');
      }
      for (const tr of this.trains) {
        if (!tr.routeValid(this.net)) this.haltForReplan(tr);
      }
      if (removed.length > 0) this.events.emit('trains', undefined);
    }
    this.money += Math.round(refund);
    return { ok: true, message: `退回 $${Math.round(refund)}` };
  }

  removeTrain(id: number): ActionResult {
    const tr = this.trains.find((t) => t.id === id);
    if (!tr) return { ok: false };
    this.trains = this.trains.filter((t) => t !== tr);
    const refund = Math.round(TRAIN_SPECS[tr.kind].cost * REFUND_RATE);
    this.money += refund;
    this.addLog(`「${tr.name}」退役了。`, 'info');
    this.events.emit('trains', undefined);
    return { ok: true, message: `退回 $${refund}` };
  }

  /** 路線被切斷時：保留車身所在段，讓列車就地停下重新規劃 */
  private haltForReplan(tr: Train): void {
    // 移除車頭之後失效的段
    const keep: typeof tr.pieces = [];
    let acc = 0;
    for (const p of tr.pieces) {
      const valid =
        (p.from === -1 || this.net.isConnected(p.tile, p.from)) && (p.to === -1 || this.net.isConnected(p.tile, p.to));
      if (!valid && acc >= tr.head) break;
      keep.push(p);
      acc += p.length;
    }
    tr.pieces = keep;
    tr.head = Math.min(tr.head, acc);
    tr.stopAt = null;
    tr.speed = 0;
    tr.state = 'idle';
    tr.dwellLeft = 0.5;
    tr.destination = null;
  }

  // ───────────────────────── 模擬 ─────────────────────────

  tick(dt: number): void {
    const prevDay = this.day;
    this.time += dt;
    // 旅客累積
    this.passengerClock += dt;
    if (this.passengerClock >= 0.5) {
      this.generatePassengers(this.passengerClock);
      this.passengerClock = 0;
    }
    // 列車（大時間步拆成小步，避免煞車失準）
    const steps = Math.max(1, Math.ceil(dt / 0.05));
    const sub = dt / steps;
    for (let s = 0; s < steps; s++) {
      for (const tr of this.trains) this.updateTrain(tr, sub);
    }
    if (this.day !== prevDay) this.onNewDay();
  }

  private generatePassengers(dt: number): void {
    const stationsPerTown = new Map<number, number>();
    for (const s of this.stations.values()) for (const t of s.towns) stationsPerTown.set(t, (stationsPerTown.get(t) ?? 0) + 1);
    for (const s of this.stations.values()) {
      let rate = 0;
      for (const t of s.towns) rate += this.towns[t].pop / 380 / (stationsPerTown.get(t) ?? 1);
      s.waiting = Math.min(400, s.waiting + rate * dt);
    }
  }

  private updateTrain(tr: Train, dt: number): void {
    if (tr.state === 'moving') {
      if (tr.advance(dt)) this.arrive(tr);
      return;
    }
    tr.dwellLeft -= dt;
    if (tr.dwellLeft <= 0) this.depart(tr);
  }

  private depart(tr: Train): void {
    const atStation = tr.station !== null && tr.headTile === tr.station && this.stations.has(tr.station);
    const candidates = [...this.stations.keys()]
      .filter((s) => !(atStation && s === tr.station))
      .sort((a, b) => (tr.lastVisit.get(a) ?? -1) - (tr.lastVisit.get(b) ?? -1) || a - b);
    let dest: number | null = null;
    for (const c of candidates) {
      dest = tr.planRoute(this.geo, this.net, new Set([c]));
      if (dest !== null) break;
    }
    if (dest === null) {
      tr.state = 'idle';
      tr.dwellLeft = 3;
      return;
    }
    if (atStation) {
      const origin = this.stations.get(tr.station!)!;
      const take = Math.min(tr.spec.capacity - tr.passengers, Math.floor(origin.waiting));
      origin.waiting -= take;
      tr.passengers += take;
      origin.served += take;
      for (const t of origin.towns) this.towns[t].activity += take;
      tr.tripTiles = 0;
    }
    tr.state = 'moving';
  }

  private arrive(tr: Train): void {
    const tile = tr.destination;
    tr.destination = null;
    const station = tile !== null ? this.stations.get(tile) : undefined;
    tr.state = 'dwell';
    tr.dwellLeft = DWELL_SECONDS;
    if (!station || tile === null) {
      tr.dwellLeft = 0.6;
      return;
    }
    tr.station = tile;
    tr.lastVisit.set(tile, this.time);
    if (tr.passengers > 0) {
      const fare = Math.round(tr.passengers * (1 + tr.tripTiles * 0.22));
      this.money += fare;
      this.stats.passengers += tr.passengers;
      this.stats.earned += fare;
      station.served += tr.passengers;
      for (const t of station.towns) this.towns[t].activity += tr.passengers;
      this.events.emit('fare', { tile, amount: fare });
      for (const kind of ['electric', 'bullet'] as TrainKind[]) {
        const need = TRAIN_SPECS[kind].unlockPassengers;
        if (this.stats.passengers >= need && this.stats.passengers - tr.passengers < need) {
          this.addLog(`累計載客突破 ${need.toLocaleString()} 人次，${TRAIN_SPECS[kind].label}解鎖了！`, 'milestone');
        }
      }
      tr.passengers = 0;
      this.checkGoals();
    }
  }

  private onNewDay(): void {
    let changed = false;
    for (const town of this.towns) {
      const demand = Math.max(25, town.pop * 0.05);
      const service = Math.min(1.5, town.activity / demand);
      const before = townTier(town.pop);
      let rate = 0.002 + 0.09 * service;
      if (service < 0.05 && town.pop > 600) rate = 0;
      town.pop = town.pop * (1 + rate);
      town.lastActivity = town.activity;
      town.activity = 0;
      if (this.ensureTownTiles(town)) changed = true;
      const after = townTier(town.pop);
      if (after > before) {
        changed = true;
        this.addLog(`${town.name}升格為「${TIER_LABEL[after]}」！人口 ${Math.round(town.pop).toLocaleString()}。`, 'milestone');
      }
    }
    if (changed) this.refreshStationTowns();
    this.events.emit('towns', undefined);
    this.events.emit('day', this.day);
    this.checkGoals();
  }

  checkGoals(): void {
    // 任務依序顯示，但任何一項達成都會立即發放獎勵，避免卡關
    for (const g of GOALS) {
      if (this.goalsDone.has(g.id)) continue;
      if (!g.check(this)) continue;
      this.goalsDone.add(g.id);
      this.money += g.reward;
      this.addLog(`任務完成：${g.title}（獎勵 $${g.reward}）`, 'milestone');
      this.events.emit('goal', g);
    }
  }

  currentGoal(): Goal | null {
    return GOALS.find((g) => !this.goalsDone.has(g.id)) ?? null;
  }

  addLog(text: string, tone: LogTone): void {
    const entry = { day: this.day, text, tone };
    this.log.push(entry);
    if (this.log.length > 60) this.log.shift();
    this.events.emit('log', entry);
  }

  // ───────────────────────── 存檔 ─────────────────────────

  serialize(): SaveData {
    return {
      v: 2,
      seed: this.seed,
      time: this.time,
      money: Math.round(this.money),
      edges: this.net.edges(),
      stations: [...this.stations.values()].map((s) => ({ tile: s.tile, name: s.name, waiting: Math.round(s.waiting), served: s.served })),
      towns: this.towns.map((t) => ({ name: t.name, center: t.center, tiles: t.tiles, pop: Math.round(t.pop), activity: Math.round(t.activity) })),
      trees: encodeBytes(this.trees),
      trains: this.trains.map((t) => ({ kind: t.kind, name: t.name, station: t.station ?? t.headTile })),
      goals: [...this.goalsDone],
      log: this.log.slice(-30),
      stats: { ...this.stats },
      trainIndex: this.nextTrainIndex,
    };
  }

  static deserialize(data: SaveData): World {
    if (data.v !== 2) throw new Error('不支援的存檔版本');
    const w = new World(data.seed);
    w.time = data.time;
    w.money = data.money;
    for (const [a, b] of data.edges) {
      if (w.sphere.tiles[a]?.neighbors.includes(b)) w.net.connect(a, b);
    }
    for (const t of data.towns) {
      const town: Town = { id: w.towns.length, name: t.name, center: t.center, tiles: [], pop: t.pop, activity: t.activity, lastActivity: 0 };
      w.towns.push(town);
      for (const tile of t.tiles) {
        if (w.tileTown[tile] < 0) {
          town.tiles.push(tile);
          w.tileTown[tile] = town.id;
        }
      }
    }
    const trees = decodeBytes(data.trees);
    if (trees.length === w.trees.length) w.trees.set(trees);
    for (const s of data.stations) {
      if (!w.net.hasTrack(s.tile)) continue;
      w.stations.set(s.tile, { tile: s.tile, name: s.name, waiting: s.waiting, served: s.served, towns: w.townsNear(s.tile) });
    }
    w.goalsDone = new Set(data.goals);
    w.log = data.log ?? [];
    w.stats = { ...w.stats, ...data.stats };
    w.nextTrainIndex = data.trainIndex ?? data.trains.length;
    for (const t of data.trains) {
      const station = w.stations.has(t.station) ? t.station : [...w.stations.keys()][0];
      if (station === undefined) continue;
      const train = new Train(w.trainIdSeq++, t.kind, t.name, station);
      if (train.placeAt(w.geo, w.net, station)) {
        train.lastVisit.set(station, w.time);
        w.trains.push(train);
      }
    }
    return w;
  }

  /** 地塊中心的世界座標（含高度） */
  tileTop(tile: number, out = new Vector3()): Vector3 {
    return out.copy(this.sphere.tiles[tile].center).multiplyScalar(10 + this.geo.trackHeight(tile));
  }
}

export interface SaveData {
  v: 2;
  seed: string;
  time: number;
  money: number;
  edges: [number, number][];
  stations: { tile: number; name: string; waiting: number; served: number }[];
  towns: { name: string; center: number; tiles: number[]; pop: number; activity: number }[];
  trees: string;
  trains: { kind: TrainKind; name: string; station: number }[];
  goals: string[];
  log: LogEntry[];
  stats: { passengers: number; earned: number };
  trainIndex: number;
}

function encodeBytes(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function decodeBytes(str: string): Uint8Array {
  try {
    const s = atob(str);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

/** 從 a 看 b 位於哪個方位（以星球自轉軸為北） */
function compassDirection(a: Vector3, b: Vector3): string {
  const north = new Vector3(0, 1, 0).projectOnPlane(a).normalize();
  const east = north.clone().cross(a).normalize().negate();
  const d = b.clone().sub(a);
  const n = d.dot(north);
  const e = d.dot(east);
  if (Math.abs(n) > Math.abs(e)) return n > 0 ? '北' : '南';
  return e > 0 ? '東' : '西';
}
