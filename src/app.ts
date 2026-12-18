import { Vector3 } from 'three';
import { Sound } from './audio';
import { normalizeSeed, randomSeed } from './core/rng';
import { WorldView } from './render/view';
import { HIGHLIGHT } from './render/overlay';
import { clearSave, exportSave, importSave, loadSaved, saveWorld } from './save';
import { planTrack, type TrackPlan } from './sim/pathfind';
import { STATION_COST, TIER_LABEL, TRAIN_SPECS, TREE_COST, townTier, type TrainKind } from './sim/types';
import { World } from './sim/world';
import { fmt, h } from './ui/dom';
import { Hud, TOOLS, type Tool } from './ui/hud';
import { BIOME_LABEL } from './world/terrain';

type Selection = { kind: 'town'; id: number } | { kind: 'station'; id: number } | { kind: 'train'; id: number } | { kind: 'tile'; id: number } | null;

const DRAG_THRESHOLD = 6;

/** 遊戲主控：接收輸入、呼叫模擬、更新畫面與介面。 */
export class App {
  private world: World;
  private view: WorldView;
  private hud: Hud;
  private sound = new Sound();
  private tool: Tool = 'observe';
  private trainKind: TrainKind = 'steam';
  private speed = 1;
  private selection: Selection = null;
  private followId: number | null = null;
  private trackAnchor: number | null = null;
  private plan: TrackPlan | null = null;
  private lastPointer = { x: 0, y: 0 };
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { x: number; y: number; button: number; moved: boolean; pinch?: { dist: number; angle: number } } | null = null;
  private labelEls = new Map<string, HTMLElement>();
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
      onTool: (t) => this.setTool(t),
      onSpeed: (s) => this.setSpeed(s),
      onTrainKind: (k) => this.setTrainKind(k),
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
      onShare: () => this.share(),
      onFocusGoal: () => this.focusGoal(),
      onUiSound: () => this.sound.click(),
    });
    this.view.tiltShift = localStorage.getItem('miniworld.tiltshift') !== '0';
    this.hud.refreshToggles(!this.sound.muted, this.view.tiltShift);
    this.attachWorld();
    this.setTool('observe');
    this.setSpeed(1);
    this.bindInput();
    const welcome = fresh && !localStorage.getItem('miniworld.welcomed');
    this.introCamera(fresh, !welcome);
    if (welcome) {
      this.hud.showWelcome(() => {
        localStorage.setItem('miniworld.welcomed', '1');
        this.sound.unlock();
        this.view.rig.zoomBy(0.45 - this.view.rig.targetZoom);
      });
    }
    requestAnimationFrame(this.loop);
    if (import.meta.env.DEV) (window as unknown as { __mw: unknown }).__mw = { app: this, planTrack };
  }

  // ───────────────────────── 世界切換 ─────────────────────────

  private attachWorld(): void {
    this.unsub.forEach((u) => u());
    const ev = this.world.events;
    this.unsub = [
      ev.on('log', (e) => this.hud.pushLog(e)),
      ev.on('goal', () => this.sound.goal()),
      ev.on('fare', ({ tile, amount }) => this.showFare(tile, amount)),
      ev.on('towns', () => this.refreshInspector()),
      ev.on('day', () => saveWorld(this.world)),
    ];
    this.hud.setJournal(this.world.log);
    this.hud.setTrainKind(this.trainKind, this.world);
    for (const el of this.labelEls.values()) el.remove();
    this.labelEls.clear();
  }

  private newPlanet(seed: string | null): void {
    clearSave();
    this.world = World.create(normalizeSeed(seed ?? randomSeed()));
    this.view.setWorld(this.world);
    this.attachWorld();
    this.select(null);
    this.stopFollow();
    this.setTool('observe');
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
      this.stopFollow();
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

  /** 開場：從太空看向陽面的第一座城鎮 */
  private introCamera(fresh: boolean, autoZoom = true): void {
    const w = this.world;
    const sun = new Vector3(Math.cos(w.dayFraction * Math.PI * 2), 0.28, Math.sin(w.dayFraction * Math.PI * 2)).normalize();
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

  private focusGoal(): void {
    const w = this.world;
    const g = w.currentGoal();
    if (!g) return;
    if (g.id === 'first-track' || g.id === 'two-stations') this.setTool(g.id === 'first-track' ? 'track' : 'station');
    if (g.id === 'first-train') this.setTool('train');
    const town = [...w.towns].sort((a, b) => w.sphere.tiles[a.center].center.dot(this.view.rig.focus) - w.sphere.tiles[b.center].center.dot(this.view.rig.focus)).pop();
    if (town && (g.id === 'first-track' || g.id === 'two-stations')) this.view.rig.flyTo(w.sphere.tiles[town.center].center, Math.max(this.view.rig.targetZoom, 0.5));
  }

  // ───────────────────────── 工具與狀態 ─────────────────────────

  private setTool(tool: Tool): void {
    if (tool !== this.tool) this.sound.click();
    this.tool = tool;
    this.trackAnchor = null;
    this.plan = null;
    this.view.preview.show(null, true);
    this.hud.setTool(tool);
    if (tool === 'train') this.hud.setTrainKind(this.trainKind, this.world);
    this.updateHover();
  }

  private setSpeed(s: number): void {
    this.speed = s;
    this.hud.setSpeed(s);
  }

  private setTrainKind(k: TrainKind): void {
    if (!this.world.isTrainUnlocked(k)) {
      this.hud.toast(`累計載客 ${fmt(TRAIN_SPECS[k].unlockPassengers)} 人次後解鎖${TRAIN_SPECS[k].label}`, 'warn');
      this.sound.error();
      return;
    }
    this.trainKind = k;
    this.hud.setTrainKind(k, this.world);
    this.updateHover();
  }

  private select(sel: Selection): void {
    this.selection = sel;
    this.refreshInspector();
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
      this.hud.showInspector(
        t.name,
        `${TIER_LABEL[townTier(t.pop)]} · ${BIOME_LABEL[w.terrain[t.center].biome]}`,
        [
          ['人口', fmt(t.pop)],
          ['車站', stations.length ? stations.map((x) => x.name).join('、') : '尚無'],
          ['昨日旅客', fmt(t.lastActivity)],
          ['狀態', t.crowded ? '腹地不足，人口已達上限' : served ? '鐵路帶來人潮，持續成長中' : stations.length ? '等待列車停靠' : '在兩格內蓋車站就能通車'],
        ],
        [{ label: '飛過去', onClick: () => this.view.rig.flyTo(w.sphere.tiles[t.center].center, Math.max(0.62, this.view.rig.targetZoom)) }],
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
          ['停靠列車', trains.length ? trains.map((t) => t.name).join('、') : '無'],
        ],
        [
          {
            label: `在此發車（$${fmt(TRAIN_SPECS[this.trainKind].cost)}）`,
            tone: 'primary',
            onClick: () => this.act(w.buyTrain(st.tile, this.trainKind), () => this.sound.whistle()),
          },
          { label: '拆除車站', tone: 'danger', onClick: () => { this.act(w.demolish(st.tile), () => this.sound.build()); this.select(null); } },
        ],
        close
      );
    } else if (s.kind === 'train') {
      const tr = w.trains.find((t) => t.id === s.id);
      if (!tr) return this.select(null);
      const where = (tile: number | null) => (tile !== null ? w.stations.get(tile)?.name ?? '途中' : '—');
      const status = tr.state === 'moving' ? `前往 ${where(tr.destination)}` : tr.state === 'dwell' ? `停靠 ${where(tr.station)}` : '等待可前往的車站';
      this.hud.showInspector(
        tr.name,
        TRAIN_SPECS[tr.kind].label,
        [
          ['狀態', status],
          ['乘客', `${tr.passengers} / ${tr.spec.capacity}`],
          ['時速', `${Math.round(tr.speed * 120)} km/h`],
        ],
        [
          { label: this.followId === tr.id ? '結束跟拍' : '跟拍', tone: 'primary', onClick: () => (this.followId === tr.id ? this.stopFollow() : this.startFollow(tr.id)) },
          { label: '退役', tone: 'danger', onClick: () => { this.act(w.removeTrain(tr.id)); this.stopFollow(); this.select(null); } },
        ],
        close
      );
    } else {
      const terr = w.terrain[s.id];
      const kind = w.geo.kind(s.id);
      const note = kind === 'bridge' ? '鋪軌會自動架橋' : kind === 'tunnel' ? '鋪軌會開鑿隧道' : kind === 'blocked' ? '無法鋪設鐵軌' : '可以鋪設鐵軌';
      this.hud.showInspector(BIOME_LABEL[terr.biome], terr.level >= 0 ? `海拔 ${terr.level * 120 + 20} m` : '海面下', [['鐵路', note], ['樹木', terr.level >= 0 ? `${w.trees[s.id]} 棵` : '—']], [], close);
    }
  }

  /** 執行動作並回饋結果 */
  private act(res: { ok: boolean; message?: string }, onOk?: () => void): boolean {
    if (res.ok) {
      if (res.message) this.hud.toast(res.message, 'info');
      onOk?.();
      this.refreshInspector();
      saveWorld(this.world);
    } else {
      if (res.message) this.hud.toast(res.message, 'bad');
      this.sound.error();
    }
    return res.ok;
  }

  private startFollow(id: number): void {
    this.followId = id;
    this.view.highlight.set(null);
    this.setTool('observe');
    const tr = this.world.trains.find((t) => t.id === id);
    if (tr) this.hud.setFollow(`跟拍中：${tr.name}`, () => this.stopFollow());
    this.refreshInspector();
  }

  private stopFollow(): void {
    if (this.followId === null) return;
    this.followId = null;
    this.hud.setFollow(null);
    this.view.rig.zoomBy(-0.12);
    this.refreshInspector();
  }

  private followNext(): void {
    const trains = this.world.trains;
    if (trains.length === 0) {
      this.hud.toast('還沒有列車可以跟拍', 'info');
      return;
    }
    const idx = trains.findIndex((t) => t.id === this.followId);
    const next = trains[(idx + 1) % trains.length];
    this.startFollow(next.id);
    this.select({ kind: 'train', id: next.id });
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
        this.leaveFollow();
        return;
      }
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_THRESHOLD) d.moved = true;
      if (d.moved) {
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        if (d.button === 2) this.view.rig.rotateHeading(-dx * 0.006);
        else {
          this.view.rig.pan(dx, dy, canvas.clientHeight);
          this.leaveFollow();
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
      if (!this.drag) {
        this.view.highlight.set(null);
      }
    });
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const tile = this.view.pickTile(e.clientX, e.clientY);
        const dir = tile !== null ? this.world.sphere.tiles[tile].center : undefined;
        const delta = -Math.sign(e.deltaY) * Math.min(0.08, Math.abs(e.deltaY) * 0.0009 + 0.02);
        if (delta < 0) this.leaveFollow();
        this.view.rig.zoomBy(delta, this.followId === null ? dir : undefined);
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('.modal-backdrop')) return;
      const k = e.key.toLowerCase();
      const tool = TOOLS.find((t) => t.key === k);
      if (tool) return this.setTool(tool.id);
      const rig = this.view.rig;
      switch (k) {
        case 'escape':
          if (this.followId !== null) this.stopFollow();
          else this.cancel();
          break;
        case ' ':
          e.preventDefault();
          this.setSpeed(this.speed === 0 ? 1 : 0);
          break;
        case 'f':
          this.followNext();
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
          rig.nudge(0, 1);
          this.leaveFollow();
          break;
        case 's':
        case 'arrowdown':
          rig.nudge(0, -1);
          this.leaveFollow();
          break;
        case 'a':
        case 'arrowleft':
          rig.nudge(-1, 0);
          this.leaveFollow();
          break;
        case 'd':
        case 'arrowright':
          rig.nudge(1, 0);
          this.leaveFollow();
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
    if (this.followId !== null) this.stopFollow();
  }

  private cancel(): void {
    if (this.trackAnchor !== null) {
      this.trackAnchor = null;
      this.plan = null;
      this.view.preview.show(null, true);
      this.updateHover();
    } else if (this.tool !== 'observe') this.setTool('observe');
    else this.select(null);
  }

  /** 城鎮地塊無法鋪軌：改用朝向 from 的最近一個可鋪地塊 */
  private trackEndpoint(tile: number, from: number | null): number | null {
    const w = this.world;
    if (!w.isTrackBlocked(tile)) return tile;
    const town = w.towns[w.tileTown[tile]];
    const ref = w.sphere.tiles[from ?? tile].center;
    let best: number | null = null;
    let bestD = Infinity;
    for (const t of town.tiles) {
      for (const nb of w.sphere.tiles[t].neighbors) {
        if (w.isTrackBlocked(nb) || w.geo.kind(nb) !== 'ground') continue;
        const d = w.sphere.tiles[nb].center.distanceTo(ref) + (from === null ? w.sphere.tiles[nb].center.distanceTo(w.sphere.tiles[tile].center) : 0);
        if (d < bestD) {
          bestD = d;
          best = nb;
        }
      }
    }
    return best;
  }

  private updateHover(): void {
    const tile = this.drag?.moved ? null : this.view.pickTile(this.lastPointer.x, this.lastPointer.y);
    const w = this.world;
    const hl = this.view.highlight;
    if (tile === null) {
      hl.set(null);
      this.hud.setHint(this.toolHint(), 'info');
      return;
    }
    switch (this.tool) {
      case 'observe': {
        if (this.followId !== null) hl.set(null);
        else hl.set(tile, HIGHLIGHT.neutral, 0, 0.35);
        this.hud.setHint(null);
        break;
      }
      case 'track': {
        if (this.trackAnchor === null) {
          const ep = this.trackEndpoint(tile, null);
          const ok = ep !== null && w.geo.kind(ep) !== 'blocked';
          hl.set(ep ?? tile, ok ? HIGHLIGHT.ok : HIGHLIGHT.bad);
          this.hud.setHint(ok ? '點一下設定起點' : '這裡無法鋪設鐵軌', ok ? 'info' : 'bad');
          break;
        }
        const ep = this.trackEndpoint(tile, this.trackAnchor);
        this.plan = ep !== null ? planTrack(w.geo, w.net, this.trackAnchor, ep, w.isTrackBlocked) : null;
        if (!this.plan) {
          hl.set(tile, HIGHLIGHT.bad);
          this.view.preview.show(null, false);
          this.hud.setHint(ep === this.trackAnchor ? '再點一次起點可取消' : '找不到可行的路線（坡度太陡或被城鎮擋住）', 'bad');
          break;
        }
        const affordable = this.plan.cost <= w.money;
        hl.set(ep, affordable ? HIGHLIGHT.ok : HIGHLIGHT.bad);
        this.view.preview.show(this.plan.tiles, affordable);
        const extras = [this.plan.bridges ? `橋 ${this.plan.bridges} 格` : '', this.plan.tunnels ? `隧道 ${this.plan.tunnels} 格` : ''].filter(Boolean).join('、');
        this.hud.setHint(
          this.plan.newLinks.length === 0
            ? '這段已經有鐵軌了'
            : `${this.plan.newLinks.length} 段鐵軌${extras ? `（含${extras}）` : ''} · $${fmt(this.plan.cost)}${affordable ? '' : '（資金不足）'} · 右鍵結束`,
          affordable ? 'ok' : 'bad'
        );
        break;
      }
      case 'station': {
        const block = w.stationBlocker(tile);
        hl.set(tile, block ? HIGHLIGHT.bad : HIGHLIGHT.ok);
        if (block) this.hud.setHint(block, 'bad');
        else {
          const towns = this.previewTowns(tile);
          this.hud.setHint(towns.length ? `蓋車站 $${STATION_COST} · 服務 ${towns.join('、')}` : `蓋車站 $${STATION_COST} · 附近沒有城鎮`, towns.length ? 'ok' : 'info');
        }
        break;
      }
      case 'train': {
        const st = w.stations.get(tile);
        hl.set(tile, st ? HIGHLIGHT.ok : HIGHLIGHT.neutral);
        this.hud.setHint(st ? `在「${st.name}」發出${TRAIN_SPECS[this.trainKind].label} · $${fmt(TRAIN_SPECS[this.trainKind].cost)}` : '點選一座車站發車', st ? 'ok' : 'info');
        break;
      }
      case 'trees': {
        const block = w.treeBlocker(tile);
        hl.set(tile, block ? HIGHLIGHT.bad : HIGHLIGHT.ok);
        this.hud.setHint(block ?? `種一片小樹林 · $${TREE_COST * 3}`, block ? 'bad' : 'ok');
        break;
      }
      case 'demolish': {
        const has = w.stations.has(tile) || w.net.hasTrack(tile);
        hl.set(tile, has ? HIGHLIGHT.bad : HIGHLIGHT.neutral);
        this.hud.setHint(has ? (w.stations.has(tile) ? '拆除車站（退回一半費用）' : '拆除這格的鐵軌（退回一半費用）') : '點選有鐵軌或車站的地塊', has ? 'bad' : 'info');
        break;
      }
    }
  }

  private previewTowns(tile: number): string[] {
    const w = this.world;
    const seen = new Set<number>([tile]);
    let frontier = [tile];
    for (let d = 0; d < 2; d++) {
      const next: number[] = [];
      for (const t of frontier) for (const nb of w.sphere.tiles[t].neighbors) if (!seen.has(nb)) { seen.add(nb); next.push(nb); }
      frontier = next;
    }
    const names = new Set<string>();
    for (const t of seen) if (w.tileTown[t] >= 0) names.add(w.towns[w.tileTown[t]].name);
    return [...names];
  }

  private toolHint(): string | null {
    if (this.tool === 'observe') return null;
    return TOOLS.find((t) => t.id === this.tool)!.desc;
  }

  private click(x: number, y: number): void {
    const w = this.world;
    if (this.tool === 'observe') {
      const trainId = this.view.pickTrain(x, y);
      if (trainId !== null) return this.select({ kind: 'train', id: trainId });
    }
    const tile = this.view.pickTile(x, y);
    if (tile === null) return;
    switch (this.tool) {
      case 'observe': {
        if (w.stations.has(tile)) this.select({ kind: 'station', id: tile });
        else if (w.tileTown[tile] >= 0) this.select({ kind: 'town', id: w.tileTown[tile] });
        else this.select({ kind: 'tile', id: tile });
        break;
      }
      case 'track': {
        if (this.trackAnchor === null) {
          const ep = this.trackEndpoint(tile, null);
          if (ep === null || w.geo.kind(ep) === 'blocked') return void this.sound.error();
          this.trackAnchor = ep;
          this.sound.click();
          this.updateHover();
          return;
        }
        const ep = this.trackEndpoint(tile, this.trackAnchor);
        if (ep === this.trackAnchor) return this.cancel();
        if (!this.plan) return void this.sound.error();
        if (this.act(w.buildTrack(this.plan), () => this.sound.build())) {
          this.trackAnchor = this.plan.tiles[this.plan.tiles.length - 1];
          this.plan = null;
          this.view.preview.show(null, true);
          this.updateHover();
        }
        break;
      }
      case 'station':
        if (this.act(w.buildStation(tile), () => this.sound.station())) this.updateHover();
        break;
      case 'train':
        if (!w.stations.has(tile)) return void this.sound.error();
        this.act(w.buyTrain(tile, this.trainKind), () => this.sound.whistle());
        break;
      case 'trees':
        this.act(w.plantTrees(tile), () => this.sound.click());
        break;
      case 'demolish':
        this.act(w.demolish(tile), () => this.sound.build());
        this.updateHover();
        break;
    }
  }

  // ───────────────────────── 畫面迴圈 ─────────────────────────

  private loop = (now: number) => {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.world.tick(dt * this.speed);

    if (this.followId !== null) {
      const tr = this.world.trains.find((t) => t.id === this.followId);
      if (!tr) this.stopFollow();
      else {
        const pose = tr.poses[0];
        this.view.rig.follow(this.view.trains.trainCenter(tr), tr.flipped ? pose.forward.clone().negate() : pose.forward, 0.9);
      }
    }
    this.view.frame(dt);
    this.updateLabels();

    this.hudTimer += dt;
    if (this.hudTimer > 0.2) {
      this.hudTimer = 0;
      this.hud.update(this.world);
      if (this.selection?.kind === 'train' || this.selection?.kind === 'station') this.refreshInspector();
      if (this.tool === 'train') this.hud.setTrainKind(this.trainKind, this.world);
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
      el = h('div', { class: `label ${cls}` });
      this.hud.labels.append(el);
      this.labelEls.set(key, el);
    }
    return el;
  }

  private updateLabels(): void {
    const w = this.world;
    const rig = this.view.rig;
    const showTowns = rig.zoom > 0.22 && rig.zoom < 0.97;
    const showStations = rig.zoom > 0.5;
    const p = new Vector3();
    const used = new Set<string>();
    if (showTowns) {
      for (const t of w.towns) {
        w.tileTop(t.center, p);
        p.addScaledVector(p.clone().normalize(), 0.28);
        const s = this.view.project(p);
        if (!s.visible) continue;
        const key = `town:${t.id}`;
        used.add(key);
        const el = this.label(key, 'town-label');
        const text = `${t.name}<small>${TIER_LABEL[townTier(t.pop)]} · ${fmt(t.pop)}</small>`;
        if (el.dataset.text !== text) {
          el.dataset.text = text;
          el.innerHTML = text;
        }
        el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
      }
    }
    if (showStations) {
      for (const st of w.stations.values()) {
        w.tileTop(st.tile, p);
        p.addScaledVector(p.clone().normalize(), 0.16);
        const s = this.view.project(p);
        if (!s.visible) continue;
        const key = `st:${st.tile}`;
        used.add(key);
        const el = this.label(key, 'station-label');
        const text = `${st.name} · ${Math.floor(st.waiting)} 人候車`;
        if (el.textContent !== text) el.textContent = text;
        el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
      }
    }
    for (const [key, el] of this.labelEls) {
      const hide = !used.has(key);
      if (el.classList.contains('hidden') !== hide) el.classList.toggle('hidden', hide);
    }
  }

  private showFare(tile: number, amount: number): void {
    const p = this.world.tileTop(tile, new Vector3());
    p.addScaledVector(p.clone().normalize(), 0.2);
    const s = this.view.project(p);
    if (!s.visible || this.view.rig.zoom < 0.3) return;
    const el = h('div', { class: 'fare' }, `+$${fmt(amount)}`);
    el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
    this.hud.labels.append(el);
    setTimeout(() => el.remove(), 1400);
    if (this.view.rig.zoom > 0.55 && this.world.sphere.tiles[tile].center.dot(this.view.rig.focus) > 0.97) this.sound.coin();
  }
}
