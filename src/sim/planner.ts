import { createRng } from '../core/rng';
import { planTrack, type TrackPlan } from './pathfind';
import { DAY_SECONDS, TRAIN_SPECS, type TrainKind } from './types';
import type { World } from './world';

interface Construction {
  label: string;
  links: [number, number][];
  index: number;
  clock: number;
  /** 完工後要設站的地塊（依序嘗試） */
  stations: number[][];
}

const LINK_SECONDS = 0.32;
const MAX_COST = 1500;

/**
 * 自動經營的鐵道公司：沒有玩家介入。
 * 先在最近的兩座城鎮之間通車，之後每隔半天左右從既有車站延伸一條新線，
 * 鐵軌一格一格鋪過去；完工後設站、派出列車，載客量夠了就汰換成新型列車。
 */
export class RailPlanner {
  construction: Construction | null = null;
  private rng: () => number;
  private nextAction: number;
  /** 暫時連不上的城鎮 → 可以再試的時間 */
  private retryAt = new Map<number, number>();

  constructor(private world: World) {
    this.rng = createRng(`${world.seed}:planner`);
    this.nextAction = world.time + DAY_SECONDS * 0.35;
  }

  /** 施工中的最前端地塊（給畫面放置工地） */
  get site(): number | null {
    const c = this.construction;
    if (!c || c.index >= c.links.length) return null;
    return c.links[c.index][1];
  }

  /** 開場：直接完成前兩條路線 */
  bootstrap(): void {
    for (let i = 0; i < 2; i++) {
      const job = this.nextJob();
      if (!job) break;
      this.construction = job;
      this.finishAll();
    }
  }

  tick(dt: number): void {
    const c = this.construction;
    if (c) {
      c.clock -= dt;
      let added = false;
      while (c.clock <= 0 && c.index < c.links.length) {
        const [a, b] = c.links[c.index++];
        this.world.addTrack(a, b);
        c.clock += LINK_SECONDS;
        added = true;
      }
      if (added) this.world.events.emit('rail', undefined);
      if (c.index >= c.links.length) this.complete(c);
      return;
    }
    if (this.world.time < this.nextAction) return;
    this.nextAction = this.world.time + DAY_SECONDS * (0.4 + this.rng() * 0.35);
    const job = this.nextJob();
    if (job) {
      this.construction = job;
      this.world.addLog(`鐵道公司動工：${job.label}。`, 'info');
    } else {
      this.manageTrains();
    }
  }

  private finishAll(): void {
    const c = this.construction;
    if (!c) return;
    while (c.index < c.links.length) {
      const [a, b] = c.links[c.index++];
      this.world.addTrack(a, b);
    }
    this.world.events.emit('rail', undefined);
    this.complete(c, true);
  }

  private complete(c: Construction, quiet = false): void {
    this.construction = null;
    const w = this.world;
    const built: number[] = [];
    for (const options of c.stations) {
      for (const tile of options) {
        if (w.stationBlocker(tile)) continue;
        if (w.addStation(tile)) {
          built.push(tile);
          break;
        }
      }
    }
    if (!quiet) w.addLog(`${c.label}通車！`, 'milestone');
    // 新路線派一列車
    const at = built[built.length - 1];
    if (at !== undefined && w.trains.length < this.trainCap()) this.dispatch(at, quiet);
  }

  private trainCap(): number {
    return Math.min(18, 2 + Math.round(this.world.stations.size * 0.75));
  }

  private bestKind(): TrainKind {
    const w = this.world;
    const r = this.rng();
    if (w.isTrainUnlocked('bullet') && r < 0.35) return 'bullet';
    if (w.isTrainUnlocked('electric') && r < 0.75) return 'electric';
    return 'steam';
  }

  private dispatch(station: number, quiet = false): void {
    const w = this.world;
    const tr = w.addTrain(station, this.bestKind());
    if (tr && !quiet) w.addLog(`${TRAIN_SPECS[tr.kind].label}「${tr.name}」從${w.stations.get(station)?.name ?? '車站'}出發。`, 'good');
  }

  /** 沒有新路線可蓋時：補車或汰換舊車 */
  private manageTrains(): void {
    const w = this.world;
    if (w.stations.size === 0) return;
    const stations = [...w.stations.values()];
    const waiting = stations.reduce((s, x) => s + x.waiting, 0);
    if (w.trains.length < this.trainCap() && (waiting > 70 * Math.max(1, w.trains.length) || w.trains.length < stations.length / 2)) {
      const busiest = stations.reduce((a, b) => (b.waiting > a.waiting ? b : a));
      if (!w.trains.some((t) => t.state !== 'moving' && t.station === busiest.tile)) this.dispatch(busiest.tile);
      return;
    }
    if (w.isTrainUnlocked('electric')) {
      const old = w.trains.find((t) => t.kind === 'steam' && t.state === 'dwell' && t.passengers === 0);
      if (old && this.rng() < 0.5 && w.trains.filter((t) => t.kind === 'steam').length > 1) {
        const station = old.station!;
        w.retireTrain(old);
        const pick = this.bestKind();
        const tr = w.addTrain(station, pick === 'steam' ? 'electric' : pick);
        if (tr) w.addLog(`「${old.name}」光榮退役，${TRAIN_SPECS[tr.kind].label}「${tr.name}」接手。`, 'info');
      }
    }
  }

  // ───────────────────────── 選線 ─────────────────────────

  /** 城鎮旁可以設站的地塊，依離 toward 的遠近排序 */
  private stationSites(townId: number, toward: number): number[] {
    const w = this.world;
    const tiles = w.sphere.tiles;
    const ref = tiles[toward].center;
    const out = new Set<number>();
    for (const t of w.towns[townId].tiles) {
      for (const nb of tiles[t].neighbors) {
        if (w.isTrackBlocked(nb) || w.geo.kind(nb) !== 'ground') continue;
        if (w.stations.has(nb) || tiles[nb].neighbors.some((x) => w.stations.has(x))) continue;
        out.add(nb);
      }
    }
    return [...out].sort((a, b) => tiles[a].center.distanceTo(ref) - tiles[b].center.distanceTo(ref)).slice(0, 3);
  }

  private servedTowns(): Set<number> {
    const s = new Set<number>();
    for (const st of this.world.stations.values()) for (const t of st.towns) s.add(t);
    return s;
  }

  private nextJob(): Construction | null {
    const w = this.world;
    const tiles = w.sphere.tiles;
    if (w.towns.length < 2) return null;
    const center = (id: number) => tiles[w.towns[id].center].center;

    if (w.stations.size === 0) {
      // 第一條線：距離最近、而且鋪得通的兩座城鎮
      const pairs: [number, number, number][] = [];
      for (let a = 0; a < w.towns.length; a++) {
        for (let b = a + 1; b < w.towns.length; b++) pairs.push([a, b, center(a).angleTo(center(b))]);
      }
      pairs.sort((x, y) => x[2] - y[2]);
      for (const [a, b] of pairs.slice(0, 14)) {
        const sa = this.stationSites(a, w.towns[b].center);
        const sb = this.stationSites(b, w.towns[a].center);
        for (const s of sa.slice(0, 2)) {
          for (const e of sb.slice(0, 2)) {
            const plan = planTrack(w.geo, w.net, s, e, w.isTrackBlocked);
            if (plan && plan.tiles.length >= 4 && plan.cost <= MAX_COST) {
              return this.job(`${w.towns[a].name}—${w.towns[b].name}線`, plan, [[s], [e, ...plan.tiles.slice(-3, -1).reverse()]]);
            }
          }
        }
      }
      return null;
    }

    const served = this.servedTowns();
    const stations = [...w.stations.values()];
    const candidates = w.towns
      .filter((t) => !served.has(t.id) && (this.retryAt.get(t.id) ?? 0) <= w.time)
      .map((t) => ({ t, d: Math.min(...stations.map((s) => tiles[s.tile].center.angleTo(center(t.id)))) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 5);
    for (const { t } of candidates) {
      // 優先從線路端點延伸，路線比較順
      const sources = [...stations]
        .sort((a, b) => {
          const da = tiles[a.tile].center.angleTo(center(t.id)) * (w.net.connections(a.tile).length === 1 ? 0.85 : 1);
          const db = tiles[b.tile].center.angleTo(center(t.id)) * (w.net.connections(b.tile).length === 1 ? 0.85 : 1);
          return da - db;
        })
        .slice(0, 3);
      let best: { plan: TrackPlan; from: string; site: number } | null = null;
      for (const src of sources) {
        for (const site of this.stationSites(t.id, src.tile)) {
          const plan = planTrack(w.geo, w.net, src.tile, site, w.isTrackBlocked);
          if (!plan || plan.newLinks.length < 2 || plan.cost > MAX_COST) continue;
          if (!best || plan.cost < best.plan.cost) best = { plan, from: src.name.replace(/站$/, ''), site };
        }
        if (best) break;
      }
      if (best) {
        const extras = [best.plan.bridges ? '跨海大橋' : '', best.plan.tunnels ? '山岳隧道' : ''].filter(Boolean).join('與');
        const label = `${best.from}—${t.name}線${extras ? `（含${extras}）` : ''}`;
        return this.job(label, best.plan, [[best.site, ...best.plan.tiles.slice(-3, -1).reverse()]]);
      }
      this.retryAt.set(t.id, w.time + DAY_SECONDS * 4);
    }
    return null;
  }

  private job(label: string, plan: TrackPlan, stations: number[][]): Construction {
    return { label, links: plan.newLinks, index: 0, clock: LINK_SECONDS, stations };
  }
}
