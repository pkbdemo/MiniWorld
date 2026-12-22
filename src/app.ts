import { Vector3 } from 'three';
import { Sound } from './audio';
import { normalizeSeed, randomSeed } from './core/rng';
import { HIGHLIGHT } from './render/overlay';
import { WorldView } from './render/view';
import { clearSave, exportSave, importSave, loadSaved, saveWorld } from './save';
import { FACILITY_LABEL, type Facility } from './sim/facilities';
import { Balloon, Plane, Ship, type Vehicle } from './sim/traffic';
import { SEASON_LABEL, TIER_LABEL, TRAIN_SPECS, townTier } from './sim/types';
import { BEAUFORT, FREEZING, beaufort, seasonIndex, toCelsius, windFrom } from './sim/weather';
import { World } from './sim/world';
import { fmt, h } from './ui/dom';
import { Hud, WATCHES, type InspectorAction, type Watch, type WeatherReadout } from './ui/hud';
import { PLANET_RADIUS } from './world/constants';
import { nearestTile } from './world/hexsphere';
import { BIOME_LABEL } from './world/terrain';

type Selection =
  | { kind: 'town'; id: number }
  | { kind: 'station'; id: number }
  | { kind: 'train'; id: number }
  | { kind: 'vehicle'; id: number }
  | { kind: 'facility'; id: number }
  | { kind: 'tile'; id: number }
  | null;

type Follow = { kind: 'train' | 'vehicle'; id: number; watch: Watch } | null;

const DRAG_THRESHOLD = 6;
const SHIP_LABEL = { ferry: '渡輪', cargo: '貨櫃輪', sail: '帆船' } as const;
const VEHICLE_WATCH = { plane: 'plane', balloon: 'balloon', airship: 'airship', ship: 'ship' } as const;
/** 平穩跟拍的起始縮放；之後可以自己再拉近或拉遠 */
const STEADY_ZOOM = { train: 0.7, plane: 0.68, airship: 0.68, balloon: 0.76, ship: 0.76 } as const;
const STEADY_RANGE = [0.5, 0.9] as const;
/** 目的地超過這個角度（弧度）就用淡出淡入切換，而不是整顆星球甩過去 */
const CUT_ANGLE = 0.3;
const CUT_MS = 240;
const _v = new Vector3();

export function vehicleLabel(v: Vehicle): string {
  if (v instanceof Ship) return SHIP_LABEL[v.shipKind];
  if (v instanceof Plane) return '客機';
  if (v instanceof Balloon) return '熱氣球';
  return '飛船';
}

/** 目前看得到、值得跟拍（熱氣球收起球皮後就不見了） */
function watchable(v: Vehicle): boolean {
  return v.visible && !(v instanceof Balloon && v.phase === 'deflate');
}

/** 觀測站主控：接收輸入（只有鏡頭與點選）、推進模擬、更新畫面與介面。 */
export class App {
  private world: World;
  private view: WorldView;
  private hud: Hud;
  private sound = new Sound();
  private speed = 1;
  private selection: Selection = null;
  private follow: Follow = null;
  /** 平穩跟拍（預設）：鏡頭不隨對象轉彎 */
  private steady = localStorage.getItem('miniworld.steady') !== '0';
  /** 淡出淡入切換中，等畫面全暗才移動鏡頭 */
  private cutTimer = 0;
  /** 每種觀察對象上次看到第幾個 */
  private cursor = new Map<Watch, number>();
  private lastPointer = { x: 0, y: 0 };
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { x: number; y: number; button: number; moved: boolean; pinch?: { dist: number; angle: number } } | null = null;
  private labelEls = new Map<string, HTMLElement>();
  /** 跟拍對象在畫面上佔據的範圍，標籤要避開 */
  private followCircles: { x: number; y: number; r: number }[] = [];
  private unsub: (() => void)[] = [];
  private saveTimer = 0;
  private hudTimer = 0;
  private last = performance.now();

  constructor(sceneEl: HTMLElement, uiEl: HTMLElement) {
    const urlSeed = new URLSearchParams(location.search).get('seed');
    const saved = urlSeed ? null : loadSaved();
    const fresh = !saved;
    this.world = saved ?? World.create(normalizeSeed(urlSeed ?? randomSeed()));
    if (urlSeed) history.replaceState(null, '', location.pathname);
    this.view = new WorldView(sceneEl, this.world);
    this.hud = new Hud(uiEl, {
      onWatch: (w) => this.watch(w),
      onSpeed: (s) => this.setSpeed(s),
      onNewPlanet: (seed) => this.newPlanet(seed),
      onExport: () => exportSave(this.world),
      onImport: (f) => void this.importFile(f),
      onToggleSound: () => {
        this.sound.setMuted(!this.sound.muted);
        return !this.sound.muted;
      },
      onToggleTiltShift: () => {
        this.view.tiltShift = !this.view.tiltShift;
        localStorage.setItem('miniworld.tiltshift', this.view.tiltShift ? '1' : '0');
        return this.view.tiltShift;
      },
      onToggleSteady: () => {
        this.steady = !this.steady;
        localStorage.setItem('miniworld.steady', this.steady ? '1' : '0');
        if (this.follow && this.steady) this.view.rig.targetZoom = this.steadyZoom(this.follow);
        return this.steady;
      },
      onShare: () => this.share(),
      onFocusSite: () => this.focusSite(),
      onUiSound: () => this.sound.click(),
    });
    this.view.tiltShift = localStorage.getItem('miniworld.tiltshift') !== '0';
    this.hud.refreshToggles(!this.sound.muted, this.view.tiltShift, this.steady);
    this.attachWorld();
    this.setSpeed(1);
    this.bindInput();
    const welcome = fresh && !localStorage.getItem('miniworld.welcomed.v3');
    this.introCamera(fresh, !welcome);
    if (welcome) {
      this.hud.showWelcome(() => {
        localStorage.setItem('miniworld.welcomed.v3', '1');
        this.sound.unlock();
        this.view.rig.zoomBy(0.45 - this.view.rig.targetZoom);
      });
    }
    requestAnimationFrame(this.loop);
    if (import.meta.env.DEV) (window as unknown as { __mw: unknown }).__mw = { app: this };
  }

  // ───────────────────────── 世界切換 ─────────────────────────

  private attachWorld(): void {
    this.unsub.forEach((u) => u());
    const ev = this.world.events;
    this.unsub = [
      ev.on('log', (e) => {
        this.hud.pushLog(e);
        if (e.tone === 'milestone') this.sound.goal();
      }),
      ev.on('arrive', ({ tile, count }) => this.showArrival(tile, count)),
      ev.on('towns', () => this.refreshInspector()),
      ev.on('day', () => saveWorld(this.world)),
    ];
    this.hud.setJournal(this.world.log);
    for (const el of this.labelEls.values()) el.remove();
    this.labelEls.clear();
    this.cursor.clear();
  }

  private newPlanet(seed: string | null): void {
    clearSave();
    this.world = World.create(normalizeSeed(seed ?? randomSeed()));
    this.view.setWorld(this.world);
    this.attachWorld();
    this.select(null);
    this.stopFollow(false);
    this.introCamera(true);
    saveWorld(this.world);
    this.hud.toast(`抵達星球 ${this.world.seed}`, 'good');
  }

  private async importFile(file: File): Promise<void> {
    try {
      const w = await importSave(file);
      this.world = w;
      this.view.setWorld(w);
      this.attachWorld();
      this.select(null);
      this.stopFollow(false);
      this.introCamera(false);
      saveWorld(w);
      this.hud.toast('存檔已匯入', 'good');
    } catch {
      this.hud.toast('無法讀取這個檔案', 'bad');
    }
  }

  private share(): void {
    const url = `${location.origin}${location.pathname}?seed=${this.world.seed}`;
    void navigator.clipboard?.writeText(url).then(
      () => this.hud.toast('已複製分享連結：朋友會得到同一顆星球', 'good'),
      () => this.hud.toast(url, 'info')
    );
  }

  /** 開場：從太空看向陽面的車站 */
  private introCamera(fresh: boolean, autoZoom = true): void {
    const w = this.world;
    const sun = w.sunDir;
    let target = w.towns[0]?.center ?? 0;
    let best = -Infinity;
    const tiles = w.sphere.tiles;
    const anchor = w.stations.size > 0 ? [...w.stations.keys()] : w.towns.map((t) => t.center);
    for (const t of anchor) {
      const d = tiles[t].center.dot(sun);
      if (d > best) {
        best = d;
        target = t;
      }
    }
    const rig = this.view.rig;
    rig.flyTo(tiles[target].center, fresh ? 0.08 : 0.45);
    rig.update(10);
    if (fresh && autoZoom) setTimeout(() => rig.zoomBy(0.45 - rig.targetZoom), 700);
  }

  /** 前往某地：近的平移過去，遠的淡出淡入直接切換 */
  private travel(dir: Vector3, zoom: number): void {
    this.cutTo(dir, () => this.view.rig.flyTo(dir, zoom));
  }

  private cutTo(dir: Vector3, move: () => void): void {
    window.clearTimeout(this.cutTimer);
    this.cutTimer = 0;
    if (_v.copy(dir).normalize().angleTo(this.view.rig.focus) < CUT_ANGLE) {
      this.hud.setCurtain(false);
      move();
      return;
    }
    this.hud.setCurtain(true);
    this.cutTimer = window.setTimeout(() => {
      this.cutTimer = 0;
      move();
      this.view.snapCamera();
      this.hud.setCurtain(false);
    }, CUT_MS);
  }

  /** 使用者自己操作鏡頭、或換了星球：放棄還沒完成的切換 */
  private cancelCut(): void {
    window.clearTimeout(this.cutTimer);
    this.cutTimer = 0;
    this.hud.setCurtain(false);
  }

  private focusSite(): void {
    const site = this.world.planner.site;
    if (site === null) return;
    this.stopFollow(false);
    this.travel(this.world.sphere.tiles[site].center, Math.max(this.view.rig.targetZoom, 0.72));
  }

  private setSpeed(s: number): void {
    this.speed = s;
    this.hud.setSpeed(s);
  }

  // ───────────────────────── 觀察對象 ─────────────────────────

  /** 依類別找出可跟拍／飛往的對象 id 清單 */
  private candidates(watch: Watch): number[] {
    const w = this.world;
    switch (watch) {
      case 'train':
        return w.trains.map((t) => t.id);
      case 'plane':
      case 'balloon':
      case 'airship':
      case 'ship': {
        const all = w.traffic.vehicles.filter((v) => v.kind === watch);
        // 收起來的熱氣球看不到，除非沒有別的可選才列入
        const seen = all.filter(watchable);
        return (seen.length > 0 ? seen : all).map((v) => v.id);
      }
      case 'windmill':
        return w.facilities.list.filter((f) => f.kind === 'windmill' || f.kind === 'turbine').map((f) => f.id);
      default:
        return w.facilities.list.filter((f) => f.kind === watch).map((f) => f.id);
    }
  }

  /** 選擇一類觀察對象：交通工具開始跟拍，設施直接飛過去 */
  private watch(watch: Watch, step = 1): void {
    const ids = this.candidates(watch);
    const label = WATCHES.find((x) => x.id === watch)!.label;
    if (ids.length === 0) {
      this.hud.toast(`這顆星球上還沒有${label}`, 'info');
      return;
    }
    this.sound.click();
    // 優先選畫面附近、在向陽面的對象；之後依序輪替
    let idx: number;
    const current = this.follow?.watch === watch ? this.follow.id : this.selection && 'id' in this.selection ? this.selection.id : null;
    const curIdx = current !== null ? ids.indexOf(current) : -1;
    if (curIdx >= 0) idx = (curIdx + step + ids.length) % ids.length;
    else if (this.cursor.has(watch)) idx = (this.cursor.get(watch)! + 1) % ids.length;
    else idx = this.nearestIndex(watch, ids);
    this.cursor.set(watch, idx);
    const id = ids[idx];
    if (watch === 'train') {
      this.startFollow({ kind: 'train', id, watch });
      this.select({ kind: 'train', id });
    } else if (watch in VEHICLE_WATCH) {
      this.startFollow({ kind: 'vehicle', id, watch });
      this.select({ kind: 'vehicle', id });
    } else {
      this.stopFollow(false);
      const f = this.world.facilities.list.find((x) => x.id === id)!;
      this.travel(this.world.sphere.tiles[f.tile].center, 0.8);
      this.select({ kind: 'facility', id });
      this.hud.setWatch(watch);
    }
  }

  private nearestIndex(watch: Watch, ids: number[]): number {
    const focus = this.view.rig.focus;
    let best = 0;
    let bestScore = -Infinity;
    ids.forEach((id, i) => {
      const p = this.positionOf(watch, id);
      if (!p) return;
      _v.copy(p).normalize();
      const score = _v.dot(focus) + _v.dot(this.world.sunDir) * 0.3;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    return best;
  }

  private positionOf(watch: Watch, id: number): Vector3 | null {
    const w = this.world;
    if (watch === 'train') {
      const tr = w.trains.find((t) => t.id === id);
      return tr ? this.view.trains.trainCenter(tr) : null;
    }
    if (watch in VEHICLE_WATCH) return this.view.traffic.centerOf(id);
    const f = w.facilities.list.find((x) => x.id === id);
    return f ? w.sphere.tiles[f.tile].center : null;
  }

  private steadyZoom(f: NonNullable<Follow>): number {
    return STEADY_ZOOM[f.watch as keyof typeof STEADY_ZOOM];
  }

  private startFollow(f: NonNullable<Follow>): void {
    // 看同類的下一個時，保留使用者自己調過的遠近
    const keepZoom = this.follow?.watch === f.watch;
    this.follow = f;
    this.view.followAltitude = null;
    const pos = this.positionOf(f.watch, f.id);
    if (pos) this.cutTo(pos, () => this.updateFollow(0));
    if (this.steady && !keepZoom) this.view.rig.targetZoom = this.steadyZoom(f);
    this.view.highlight.set(null);
    this.hud.setWatch(f.watch);
    const name = f.kind === 'train' ? this.world.trains.find((t) => t.id === f.id)?.name : this.world.traffic.vehicle(f.id)?.name;
    this.hud.setFollow(
      `跟拍中：${name ?? ''}`,
      () => this.watch(f.watch),
      () => this.stopFollow()
    );
    this.refreshInspector();
  }

  private stopFollow(zoomOut = true): void {
    this.view.followAltitude = null;
    this.view.calm = false;
    this.view.rig.release();
    this.cancelCut();
    this.hud.setWatch(null);
    if (this.follow === null) return;
    this.follow = null;
    this.hud.setFollow(null);
    if (zoomOut) this.view.rig.zoomBy(-0.12);
    this.refreshInspector();
  }

  private updateFollow(dt: number): void {
    const f = this.follow;
    if (!f || this.cutTimer !== 0) return;
    const rig = this.view.rig;
    let pos: Vector3 | null;
    let heading: Vector3;
    /** 跟著轉彎模式的縮放範圍 */
    let range: [number, number];
    let air = false;
    if (f.kind === 'train') {
      const tr = this.world.trains.find((t) => t.id === f.id);
      if (!tr) return this.stopFollow();
      const pose = tr.poses[0];
      pos = this.view.trains.trainCenter(tr);
      heading = tr.flipped ? pose.forward.clone().negate() : pose.forward;
      range = [0.8, 0.92];
    } else {
      const v = this.world.traffic.vehicle(f.id);
      pos = this.view.traffic.centerOf(f.id);
      if (!v || !pos) return this.stopFollow();
      // 熱氣球降落收起後，換跟下一顆，畫面不會停在空地上
      if (!v.visible && this.world.traffic.vehicles.some((o) => o.kind === v.kind && watchable(o))) return this.watch(f.watch);
      heading = v.forward;
      const zoom = v.kind === 'plane' ? 0.78 : v.kind === 'airship' ? 0.8 : v.kind === 'balloon' ? 0.84 : 0.86;
      range = [zoom - 0.1, zoom + 0.08];
      air = v.kind !== 'ship';
    }
    // 注視高度跟著對象緩慢變化；若改貼地形，每過一格地塊鏡頭就會上下跳一次
    const alt = Math.max(0, pos.length() - PLANET_RADIUS);
    const cur = this.view.followAltitude ?? alt;
    this.view.followAltitude = cur + (alt - cur) * Math.min(1, dt * (air ? 2.5 : 1));
    this.view.calm = this.steady;
    if (this.steady) rig.followSteady(pos, Math.max(STEADY_RANGE[0], Math.min(STEADY_RANGE[1], rig.targetZoom)));
    else rig.follow(pos, heading, Math.max(range[0], Math.min(range[1], rig.targetZoom)));
  }

  // ───────────────────────── 資訊面板 ─────────────────────────

  private select(sel: Selection): void {
    this.selection = sel;
    this.refreshInspector();
  }

  private flyButton(dir: Vector3, zoom = 0.62) {
    return { label: '飛過去', onClick: () => (this.stopFollow(false), this.travel(dir, Math.max(zoom, this.view.rig.targetZoom))) };
  }

  private followActions(following: boolean, target: NonNullable<Follow>): InspectorAction[] {
    if (!following) return [{ label: '跟拍', tone: 'primary', onClick: () => this.startFollow(target) }];
    return [
      { label: '結束跟拍', tone: 'primary', onClick: () => this.stopFollow() },
      { label: '下一個', compactOnly: true, onClick: () => this.watch(target.watch) },
    ];
  }

  private refreshInspector(): void {
    const s = this.selection;
    const w = this.world;
    const close = () => this.select(null);
    if (!s) {
      this.hud.hideInspector();
      return;
    }
    if (s.kind === 'town') {
      const t = w.towns[s.id];
      const stations = [...w.stations.values()].filter((st) => st.towns.includes(t.id));
      const served = stations.some((st) => w.trains.some((tr) => tr.lastVisit.has(st.tile)));
      const airport = w.traffic.airports.find((a) => a.town === t.id);
      const port = w.traffic.ports.find((p) => p.town === t.id);
      const facs = w.facilities.list.filter((f) => f.town === t.id);
      const counts = new Map<string, number>();
      for (const f of facs) counts.set(FACILITY_LABEL[f.kind], (counts.get(FACILITY_LABEL[f.kind]) ?? 0) + 1);
      this.hud.showInspector(
        t.name,
        `${TIER_LABEL[townTier(t.pop)]} · ${BIOME_LABEL[w.terrain[t.center].biome]}`,
        [
          ['人口', fmt(t.pop)],
          ['車站', stations.length ? stations.map((x) => x.name).join('、') : '尚未通車'],
          ['昨日旅客', fmt(t.lastActivity)],
          ['機場／港口', [airport?.name, port?.name].filter(Boolean).join('、') || '無'],
          ['設施', counts.size ? [...counts].map(([k, n]) => `${k} ${n}`).join('、') : '無'],
          ['狀態', t.crowded ? '腹地不足，人口已達上限' : served ? '鐵路帶來人潮，持續成長中' : stations.length ? '等待列車停靠' : '等待鐵道公司延伸路線'],
        ],
        [this.flyButton(w.sphere.tiles[t.center].center)],
        close
      );
    } else if (s.kind === 'station') {
      const st = w.stations.get(s.id);
      if (!st) return this.select(null);
      const trains = w.trains.filter((tr) => tr.destination === st.tile || tr.station === st.tile);
      this.hud.showInspector(
        st.name,
        st.towns.length ? `服務 ${st.towns.map((id) => w.towns[id].name).join('、')}` : '附近沒有城鎮',
        [
          ['候車旅客', fmt(st.waiting)],
          ['累計旅客', fmt(st.served)],
          ['即將停靠', trains.length ? trains.map((t) => t.name).join('、') : '無'],
        ],
        [],
        close
      );
    } else if (s.kind === 'train') {
      const tr = w.trains.find((t) => t.id === s.id);
      if (!tr) return this.select(null);
      const where = (tile: number | null) => (tile !== null ? (w.stations.get(tile)?.name ?? '途中') : '—');
      const status = tr.state === 'moving' ? `前往 ${where(tr.destination)}` : tr.state === 'dwell' ? `停靠 ${where(tr.station)}` : '等待可前往的車站';
      const following = this.follow?.kind === 'train' && this.follow.id === tr.id;
      this.hud.showInspector(
        tr.name,
        TRAIN_SPECS[tr.kind].label,
        [
          ['狀態', status],
          ['乘客', `${tr.passengers} / ${tr.spec.capacity}`],
          ['時速', `${Math.round(tr.speed * 120)} km/h`],
        ],
        this.followActions(following, { kind: 'train', id: tr.id, watch: 'train' }),
        close,
        following
      );
    } else if (s.kind === 'vehicle') {
      const v = w.traffic.vehicle(s.id);
      if (!v) return this.select(null);
      const following = this.follow?.kind === 'vehicle' && this.follow.id === v.id;
      const pos = this.view.traffic.centerOf(v.id) ?? v.position;
      const alt = Math.max(0, pos.length() - PLANET_RADIUS);
      const rows: [string, string][] = [['狀態', v.status(w)]];
      if (v.kind !== 'ship') rows.push(['高度', `${fmt(alt * 600)} m`]);
      rows.push(['速度', `${Math.round(v.speed * (v.kind === 'ship' ? 160 : 420))} km/h`]);
      if (v instanceof Ship) {
        const tile = v.tile;
        rows.push(['海面', w.weather.precip[tile] > 0.15 ? '雨點激起漣漪' : `${BEAUFORT[beaufort(w.weather.windSpeed[tile])]}，${w.weather.windSpeed[tile] > 0.6 ? '浪頭明顯' : '水面平穩'}`]);
      } else {
        const tile = nearestTile(w.sphere, pos);
        _v.set(w.weather.wind[tile * 3], w.weather.wind[tile * 3 + 1], w.weather.wind[tile * 3 + 2]);
        rows.push(['風', `${windFrom(pos, _v)}風 ${beaufort(w.weather.windSpeed[tile])} 級`]);
      }
      this.hud.showInspector(
        v.name,
        vehicleLabel(v),
        rows,
        this.followActions(following, { kind: 'vehicle', id: v.id, watch: VEHICLE_WATCH[v.kind] }),
        close,
        following
      );
    } else if (s.kind === 'facility') {
      const f = w.facilities.list.find((x) => x.id === s.id);
      if (!f) return this.select(null);
      this.hud.showInspector(FACILITY_LABEL[f.kind], `${w.towns[f.town]?.name ?? ''}`, this.facilityRows(f), [this.flyButton(w.sphere.tiles[f.tile].center, 0.86)], close);
    } else {
      const terr = w.terrain[s.id];
      const kind = w.geo.kind(s.id);
      const rows: [string, string][] = [];
      if (w.canal[s.id]) rows.push(['地貌', '運河']);
      else if (w.net.hasTrack(s.id)) rows.push(['鐵路', kind === 'bridge' ? '鐵橋' : kind === 'tunnel' ? '隧道' : '鐵軌']);
      if (terr.level >= 0 && !w.canal[s.id]) rows.push(['樹木', `${w.trees[s.id]} 棵`]);
      rows.push(...this.weatherRows(s.id));
      this.hud.showInspector(BIOME_LABEL[terr.biome], terr.level >= 0 ? `海拔 ${terr.level * 120 + 20} m` : '海面下', rows, [], close);
    }
  }

  private facilityRows(f: Facility): [string, string][] {
    const w = this.world;
    const wx = w.weather;
    const rpm = (f.spin / (Math.PI * 2)) * 60;
    const windRow: [string, string] = ['風', `${windFrom(w.sphere.tiles[f.tile].center, _v.set(wx.wind[f.tile * 3], wx.wind[f.tile * 3 + 1], wx.wind[f.tile * 3 + 2]))}風 ${beaufort(wx.windSpeed[f.tile])} 級（${BEAUFORT[beaufort(wx.windSpeed[f.tile])]}）`];
    switch (f.kind) {
      case 'windmill':
        return [windRow, ['轉速', `${rpm.toFixed(1)} rpm`], ['狀態', rpm < 2 ? '幾乎無風，扇葉緩緩停下' : '扇葉迎風轉動、研磨穀物']];
      case 'turbine':
        return [windRow, ['轉速', `${rpm.toFixed(1)} rpm`], ['發電', wx.windSpeed[f.tile] < 0.12 ? '風速未達切入值，停機' : `${Math.round(Math.min(1, wx.windSpeed[f.tile] / 1.4) * 100)}% 額定出力`]];
      case 'waterwheel': {
        let rain = wx.precip[f.tile];
        for (const nb of w.sphere.tiles[f.tile].neighbors) rain = Math.max(rain, wx.precip[nb]);
        return [
          ['轉速', `${rpm.toFixed(1)} rpm`],
          ['水量', rain > 0.25 ? '雨水匯入，水流湍急' : wx.wet[f.tile] > 0.3 ? '雨後水位偏高' : '平常水位'],
          ['用途', '汲水灌溉田地'],
        ];
      }
      case 'factory': {
        const town = w.towns[f.town];
        return [
          ['產能', `${Math.round(f.output * 100)}%`],
          ['煙囪', f.output > 0.6 ? '濃煙隨風飄散' : f.output > 0.35 ? '冒著淡淡白煙' : this.view.nightAt(w.sphere.tiles[f.tile].center) > 0.5 ? '夜間減產，零星冒煙' : '訂單不多，零星冒煙'],
          ['城鎮活動', `昨日旅客 ${fmt(town?.lastActivity ?? 0)}`],
          windRow,
        ];
      }
    }
  }

  private weatherRows(tile: number): [string, string][] {
    const wx = this.world.weather;
    const p = this.world.sphere.tiles[tile].center;
    _v.set(wx.wind[tile * 3], wx.wind[tile * 3 + 1], wx.wind[tile * 3 + 2]);
    const rows: [string, string][] = [
      ['天氣', this.condition(tile)],
      ['氣溫', `${Math.round(toCelsius(wx.temp[tile]))}°C`],
      ['風', `${windFrom(p, _v)}風 ${beaufort(wx.windSpeed[tile])} 級（${BEAUFORT[beaufort(wx.windSpeed[tile])]}）`],
    ];
    if (wx.snow[tile] > 0.03) rows.push(['積雪', `${Math.round(wx.snow[tile] * 40)} cm${wx.temp[tile] > FREEZING ? '，正在融化' : ''}`]);
    else if (wx.wet[tile] > 0.2) rows.push(['地面', '潮濕']);
    return rows;
  }

  private condition(tile: number): string {
    const wx = this.world.weather;
    const pr = wx.precip[tile];
    const cold = wx.temp[tile] < FREEZING;
    if (pr > 0.55) return cold ? '大雪' : '大雨';
    if (pr > 0.2) return cold ? '下雪' : '下雨';
    if (pr > 0.05) return cold ? '飄雪' : '毛毛雨';
    if (this.cloudCover(tile) > 0.35) return '多雲';
    return this.view.nightAt(this.world.sphere.tiles[tile].center) > 0.5 ? '晴朗夜空' : '晴';
  }

  private cloudCover(tile: number): number {
    const w = this.world;
    const p = w.sphere.tiles[tile].center;
    let cover = 0;
    for (const c of w.weather.cells) {
      const d = p.angleTo(c.dir) / c.radius;
      if (d < 1) cover = Math.max(cover, (1 - d) * w.weather.intensity(c));
    }
    return cover;
  }

  private weatherReadout(): WeatherReadout {
    const w = this.world;
    const focus = this.view.rig.focus;
    const tile = nearestTile(w.sphere, focus);
    const wx = w.weather;
    const terr = w.terrain[tile];
    const town = w.nearestTown(focus);
    const place = town ? `${town.name}附近` : terr.level < 0 ? '海上' : BIOME_LABEL[terr.biome];
    const cond = this.condition(tile);
    const pr = wx.precip[tile];
    const cold = wx.temp[tile] < FREEZING;
    const iconKey = pr > 0.05 ? (cold ? 'snow' : 'rain') : this.cloudCover(tile) > 0.35 ? 'cloud' : this.view.nightAt(focus) > 0.5 ? 'moon' : 'sun';
    _v.set(wx.wind[tile * 3], wx.wind[tile * 3 + 1], wx.wind[tile * 3 + 2]);
    const b = beaufort(wx.windSpeed[tile]);
    let extra = '';
    if (wx.snow[tile] > 0.03) extra = `積雪 ${Math.round(wx.snow[tile] * 40)} cm${wx.temp[tile] > FREEZING ? '，正在融化' : ''}`;
    else if (pr > 0.05 && terr.level < 0) extra = '雨點在海面激起漣漪';
    else if (wx.wet[tile] > 0.25) extra = '地面潮濕，樹梢滴著水';
    const season = SEASON_LABEL[seasonIndex(w.time, focus.y >= 0)];
    // 以注視點的經度換算當地時間
    const local = (Math.atan2(focus.z, focus.x) - Math.atan2(w.sunDir.z, w.sunDir.x)) / (Math.PI * 2);
    const hours = (((12 - local * 24) % 24) + 24) % 24;
    const clock = `${String(Math.floor(hours)).padStart(2, '0')}:${String(Math.floor((hours % 1) * 60)).padStart(2, '0')}`;
    return {
      place,
      condition: cond,
      icon: iconKey,
      temp: `${Math.round(toCelsius(wx.temp[tile]))}°`,
      wind: `${windFrom(focus, _v)}風 ${b} 級 · ${BEAUFORT[b]}`,
      extra,
      season: Math.abs(focus.y) < 0.2 ? '熱帶' : `${season}季`,
      clock,
    };
  }

  // ───────────────────────── 輸入 ─────────────────────────

  private bindInput(): void {
    const canvas = this.view.canvas;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      this.sound.unlock();
      this.hud.toggleMenu(false);
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.drag = { x: e.clientX, y: e.clientY, button: 0, moved: true, pinch: { dist: Math.hypot(a.x - b.x, a.y - b.y), angle: Math.atan2(b.y - a.y, b.x - a.x) } };
      } else {
        this.drag = { x: e.clientX, y: e.clientY, button: e.button, moved: false };
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      this.lastPointer = { x: e.clientX, y: e.clientY };
      if (!this.drag || !prev) {
        this.updateHover();
        return;
      }
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const d = this.drag;
      if (d.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        this.view.rig.zoomBy(Math.log(dist / d.pinch.dist) * 0.55);
        this.view.rig.rotateHeading(angle - d.pinch.angle);
        d.pinch = { dist, angle };
        return;
      }
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_THRESHOLD) d.moved = true;
      if (d.moved) {
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        if (d.button === 2) this.view.rig.rotateHeading(-dx * 0.006);
        else {
          this.leaveFollow();
          this.view.rig.pan(dx, dy, canvas.clientHeight);
        }
        this.view.highlight.set(null);
      }
    });
    const end = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      const d = this.drag;
      if (this.pointers.size === 0) this.drag = null;
      if (!d || d.pinch || d.moved) return;
      if (e.type === 'pointercancel') return;
      if (d.button === 2) this.cancel();
      else if (d.button === 0) this.click(e.clientX, e.clientY);
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', () => {
      if (!this.drag) this.view.highlight.set(null);
    });
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const tile = this.view.pickTile(e.clientX, e.clientY);
        const dir = tile !== null ? this.world.sphere.tiles[tile].center : undefined;
        const delta = -Math.sign(e.deltaY) * Math.min(0.08, Math.abs(e.deltaY) * 0.0009 + 0.02);
        if (this.follow && delta < 0 && this.view.rig.targetZoom < (this.steady ? STEADY_RANGE[0] + 0.02 : 0.62)) this.stopFollow(false);
        this.view.rig.zoomBy(delta, this.follow === null ? dir : undefined);
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('.modal-backdrop')) return;
      const k = e.key.toLowerCase();
      const watch = WATCHES.find((t) => t.key === k);
      if (watch) return this.watch(watch.id);
      const rig = this.view.rig;
      switch (k) {
        case 'escape':
          this.cancel();
          break;
        case ' ':
          e.preventDefault();
          this.setSpeed(this.speed === 0 ? 1 : 0);
          break;
        case 'f':
          this.watch(this.follow?.watch ?? 'train');
          break;
        case 'q':
          rig.rotateHeading(0.25);
          break;
        case 'e':
          rig.rotateHeading(-0.25);
          break;
        case '+':
        case '=':
          rig.zoomBy(0.08);
          break;
        case '-':
          rig.zoomBy(-0.08);
          break;
        case 'w':
        case 'arrowup':
          this.leaveFollow();
          rig.nudge(0, 1);
          break;
        case 's':
        case 'arrowdown':
          this.leaveFollow();
          rig.nudge(0, -1);
          break;
        case 'a':
        case 'arrowleft':
          this.leaveFollow();
          rig.nudge(-1, 0);
          break;
        case 'd':
        case 'arrowright':
          this.leaveFollow();
          rig.nudge(1, 0);
          break;
        case 'h':
        case '?':
          this.hud.showHelp();
          break;
        default:
          return;
      }
    });
    window.addEventListener('resize', () => this.view.resize());
    const persist = () => saveWorld(this.world);
    window.addEventListener('pagehide', persist);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && persist());
  }

  private leaveFollow(): void {
    if (this.follow !== null) this.stopFollow(false);
  }

  private cancel(): void {
    if (this.follow !== null) this.stopFollow();
    else this.select(null);
  }

  private updateHover(): void {
    const hl = this.view.highlight;
    if (this.follow !== null || this.drag?.moved) {
      hl.set(null);
      return;
    }
    const tile = this.view.pickTile(this.lastPointer.x, this.lastPointer.y);
    if (tile === null) hl.set(null);
    else hl.set(tile, HIGHLIGHT.neutral, 0, 0.35);
  }

  private click(x: number, y: number): void {
    const w = this.world;
    const vehicle = this.view.pickVehicle(x, y);
    if (vehicle !== null) return this.select({ kind: 'vehicle', id: vehicle });
    const trainId = this.view.pickTrain(x, y);
    if (trainId !== null) return this.select({ kind: 'train', id: trainId });
    const fac = this.view.pickFacility(x, y);
    if (fac !== null) return this.select({ kind: 'facility', id: fac });
    const tile = this.view.pickTile(x, y);
    if (tile === null) return;
    if (w.stations.has(tile)) this.select({ kind: 'station', id: tile });
    else if (w.tileTown[tile] >= 0) this.select({ kind: 'town', id: w.tileTown[tile] });
    else this.select({ kind: 'tile', id: tile });
  }

  // ───────────────────────── 畫面迴圈 ─────────────────────────

  private loop = (now: number) => {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const gameDt = dt * this.speed;
    this.world.tick(gameDt);
    this.updateFollow(dt);
    const c = this.hud.clearCenter();
    this.view.rig.setCenter(c.x, c.y);
    this.view.frame(dt, gameDt);
    this.updateLabels();

    this.hudTimer += dt;
    if (this.hudTimer > 0.25) {
      this.hudTimer = 0;
      this.hud.update(this.world);
      this.hud.setWeather(this.weatherReadout());
      const k = this.selection?.kind;
      if (k === 'train' || k === 'station' || k === 'vehicle' || k === 'facility' || k === 'tile') this.refreshInspector();
    }
    this.saveTimer += dt;
    if (this.saveTimer > 20) {
      this.saveTimer = 0;
      saveWorld(this.world);
    }
    requestAnimationFrame(this.loop);
  };

  private label(key: string, cls: string): HTMLElement {
    let el = this.labelEls.get(key);
    if (!el) {
      el = h('div', { class: `label ${cls} hidden` });
      this.hud.labels.append(el);
      this.labelEls.set(key, el);
    }
    return el;
  }

  private place(key: string, cls: string, p: Vector3, text: string, html = false): boolean {
    const s = this.view.project(p);
    if (!s.visible) return false;
    const el = this.label(key, cls);
    if (el.dataset.text !== text) {
      el.dataset.text = text;
      if (html) el.innerHTML = text;
      else el.textContent = text;
    }
    el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
    // 蓋到跟拍對象的標籤先淡出，讓開後再出現
    el.classList.toggle('away', this.coversFollowed(s.x, s.y, (html ? 40 : text.length * 5) + 10, cls === 'town-label' ? 38 : 22));
    return true;
  }

  /** 以 (x, y) 為底邊中點的標籤是否會遮到跟拍中的對象 */
  private coversFollowed(x: number, y: number, halfWidth: number, height: number): boolean {
    return this.followCircles.some((c) => {
      const dx = Math.max(0, Math.abs(c.x - x) - halfWidth);
      const dy = Math.max(0, y - height - c.y, c.y - y);
      return Math.hypot(dx, dy) < c.r + 6;
    });
  }

  private updateLabels(): void {
    const w = this.world;
    const rig = this.view.rig;
    const showTowns = rig.zoom > 0.22 && rig.zoom < 0.97;
    const showStations = rig.zoom > 0.5;
    const p = new Vector3();
    const used = new Set<string>();
    this.followCircles = this.follow ? this.view.screenCircles(this.follow.kind, this.follow.id) : [];
    if (showTowns) {
      for (const t of w.towns) {
        w.tileTop(t.center, p);
        p.addScaledVector(p.clone().normalize(), 0.28);
        const key = `town:${t.id}`;
        if (this.place(key, 'town-label', p, `${t.name}<small>${TIER_LABEL[townTier(t.pop)]} · ${fmt(t.pop)}</small>`, true)) used.add(key);
      }
    }
    if (showStations) {
      for (const st of w.stations.values()) {
        w.tileTop(st.tile, p);
        p.addScaledVector(p.clone().normalize(), 0.22);
        const key = `st:${st.tile}`;
        if (this.place(key, 'station-label', p, `${st.name} · ${Math.floor(st.waiting)} 人候車`)) used.add(key);
      }
      for (const a of w.traffic.airports) {
        p.copy(a.start).add(a.end).normalize().multiplyScalar(PLANET_RADIUS + a.ground + 0.12);
        const key = `ap:${a.id}`;
        if (this.place(key, 'place-label', p, `✈ ${a.name}`)) used.add(key);
      }
    }
    for (const [key, el] of this.labelEls) {
      const hide = !used.has(key);
      if (el.classList.contains('hidden') !== hide) el.classList.toggle('hidden', hide);
    }
  }

  private showArrival(tile: number, count: number): void {
    if (count <= 0) return;
    const p = this.world.tileTop(tile, new Vector3());
    p.addScaledVector(p.clone().normalize(), 0.26);
    const s = this.view.project(p);
    if (!s.visible || this.view.rig.zoom < 0.45 || this.coversFollowed(s.x, s.y, 50, 60)) return;
    const el = h('div', { class: 'fare' }, `+${fmt(count)} 位旅客`);
    el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
    this.hud.labels.append(el);
    setTimeout(() => el.remove(), 1400);
    if (this.view.rig.zoom > 0.6 && this.world.sphere.tiles[tile].center.dot(this.view.rig.focus) > 0.985) this.sound.coin();
  }
}

