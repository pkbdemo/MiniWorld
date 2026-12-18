import {
  BIOME_LABELS,
  ChronicleEntry,
  EcoCell,
  PlanetMetrics,
  STAGE_LABELS,
  ToolMode,
  TRAIN_SPECS,
  TrainKind,
  TrainState,
} from '../types';

export type LightingPreset = 'auto' | 'dawn' | 'noon' | 'night';

export interface HudCallbacks {
  onSelectTool: (mode: ToolMode) => void;
  onSelectTrainKind: (kind: TrainKind) => void;
  onCommitDraft: () => void;
  onUndoDraft: () => void;
  onCancelDraft: () => void;
  onCycleFollowTrain: () => void;
  onExitFollow: () => void;
  onRerollPlanet: () => void;
  onSelectLighting: (preset: LightingPreset) => void;
  onChangeTiltShift: (val: number) => void;
  onToggleAudio: () => boolean;
  onExportSave: () => void;
  onImportSaveFile: (file: File) => void;
  onResetView: () => void;
  onCloseInspector: () => void;
}

export class HudController {
  private root: HTMLElement;
  private cb: HudCallbacks;

  private seedBadge!: HTMLElement;
  private dayLabel!: HTMLElement;
  private metricPop!: HTMLElement;
  private metricWarm!: HTMLElement;
  private metricTrack!: HTMLElement;
  private metricTrains!: HTMLElement;
  private ecoPercent!: HTMLElement;
  private ecoFill!: HTMLElement;
  private ecoStatusLabel!: HTMLElement;

  private subToolbar!: HTMLElement;
  private draftActions!: HTMLElement;
  private draftCountText!: HTMLElement;
  private toolButtons = new Map<ToolMode, HTMLButtonElement>();
  private trainPills = new Map<TrainKind, HTMLButtonElement>();
  private lightButtons = new Map<LightingPreset, HTMLButtonElement>();
  private audioBtn!: HTMLButtonElement;

  private chronicleWrap!: HTMLElement;
  private chronicleList!: HTMLElement;
  private chronicleToggle!: HTMLElement;

  private followBanner!: HTMLElement;
  private followBannerText!: HTMLElement;

  private inspectorPanel!: HTMLElement;
  private inspectorTitle!: HTMLElement;
  private inspectorBadge!: HTMLElement;
  private inspectorStats!: HTMLElement;
  private inspectorCaption!: HTMLElement;

  private toastEl!: HTMLElement;
  private toastTimer: number | null = null;
  private fileInput!: HTMLInputElement;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.cb = callbacks;
    this.renderBase();
    this.bindEvents();
  }

  private renderBase(): void {
    this.root.innerHTML = `
      <!-- Top Left: Planet Overview & Eco Telemetry -->
      <section class="hud-panel hud-top-left" aria-label="星球觀測總覽">
        <div class="brand-row">
          <div class="brand-title">
            <div class="brand-orb" aria-hidden="true"></div>
            <div>
              <h1>MiniWorld</h1>
              <div class="brand-subtitle">
                <span id="hud-day">第 1 觀測日</span>
                <span class="seed-badge" id="hud-seed">#TERRA-000</span>
              </div>
            </div>
          </div>
          <button class="mini-btn" id="btn-reroll" title="隨機生成全新微縮星球">
            <span>✦ 重擲星球</span>
          </button>
        </div>

        <div class="metrics-grid">
          <div class="metric-chip">
            <span class="metric-label">微縮居民</span>
            <span class="metric-value" id="m-pop">0</span>
          </div>
          <div class="metric-chip">
            <span class="metric-label">全球溫升</span>
            <span class="metric-value good" id="m-warm">+0.0°C</span>
          </div>
          <div class="metric-chip">
            <span class="metric-label">鐵道總長</span>
            <span class="metric-value" id="m-track">0 km</span>
          </div>
          <div class="metric-chip">
            <span class="metric-label">運行列車</span>
            <span class="metric-value" id="m-trains">0</span>
          </div>
        </div>

        <div class="eco-bar-wrap">
          <div class="eco-bar-header">
            <span id="eco-status-label">生態平衡・清朗蔚藍</span>
            <span class="mono-num" id="eco-percent">94%</span>
          </div>
          <div class="eco-bar-track">
            <div class="eco-bar-fill" id="eco-fill" style="width: 94%;"></div>
          </div>
        </div>
      </section>

      <!-- Top Right: Lighting, Tilt-Shift & Utility Controls -->
      <section class="hud-panel hud-top-right" aria-label="觀測鏡頭控制">
        <div class="control-row">
          <span class="control-label">日夜光影</span>
          <div class="btn-group">
            <button class="mini-btn active" data-light="auto">自動</button>
            <button class="mini-btn" data-light="dawn">晨光</button>
            <button class="mini-btn" data-light="noon">正午</button>
            <button class="mini-btn" data-light="night">星夜</button>
          </div>
        </div>

        <div class="slider-row">
          <span class="control-label">移軸景深</span>
          <input id="slider-tilt" type="range" min="0" max="100" value="72" aria-label="移軸攝影強度" />
          <span class="mono-num control-label" id="tilt-val">72%</span>
        </div>

        <div class="control-row">
          <button class="mini-btn" id="btn-audio" title="開啟或關閉微縮環境音效">🔇 音效</button>
          <div class="btn-group">
            <button class="mini-btn" id="btn-export" title="匯出星球存檔 JSON">匯出</button>
            <button class="mini-btn" id="btn-import" title="匯入星球存檔 JSON">匯入</button>
            <button class="mini-btn" id="btn-reset-view" title="回到太空俯瞰鏡頭">太空</button>
          </div>
        </div>
      </section>

      <!-- Top Center: Follow-Cam Floating Banner -->
      <div class="hud-panel follow-banner hidden" id="follow-banner">
        <span class="follow-pulse"></span>
        <span id="follow-banner-text">正在貼地跟拍列車</span>
        <button class="mini-btn" id="btn-follow-next">下一列</button>
        <button class="mini-btn active" id="btn-follow-exit">回太空 (Esc)</button>
      </div>

      <!-- Toast Message -->
      <div class="hud-toast" id="hud-toast" role="status" aria-live="polite"></div>

      <!-- Bottom Left: Deterministic Observer Chronicle -->
      <aside class="hud-panel hud-chronicle" id="hud-chronicle" aria-label="觀測家日誌">
        <div class="chronicle-header" id="chronicle-header">
          <div class="chronicle-title">
            <span>✦ 軌道觀測誌</span>
          </div>
          <span class="control-label" id="chronicle-toggle">收合</span>
        </div>
        <div class="chronicle-list" id="chronicle-list"></div>
      </aside>

      <!-- Bottom Right: Contextual Cell / Train Inspector -->
      <aside class="hud-panel hud-inspector hidden" id="hud-inspector" aria-label="地塊與列車細節">
        <div class="inspector-header">
          <span class="inspector-title" id="insp-title">區域資訊</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="inspector-badge" id="insp-badge">草原</span>
            <button class="icon-btn" id="btn-close-insp" title="關閉資訊卡" style="height:22px;min-width:22px;padding:0;">✕</button>
          </div>
        </div>
        <div class="inspector-stats" id="insp-stats"></div>
        <div class="inspector-caption" id="insp-caption"></div>
      </aside>

      <!-- Bottom Center: Main Diorama Tool Dock -->
      <div class="hud-dock-wrap">
        <div class="sub-toolbar hidden" id="sub-toolbar">
          <button class="train-pill active" data-train="steam" title="${TRAIN_SPECS.steam.desc}">
            <span class="dot" style="background:${TRAIN_SPECS.steam.color}"></span>蒸氣
          </button>
          <button class="train-pill" data-train="electric" title="${TRAIN_SPECS.electric.desc}">
            <span class="dot" style="background:${TRAIN_SPECS.electric.color}"></span>電氣
          </button>
          <button class="train-pill" data-train="maglev" title="${TRAIN_SPECS.maglev.desc}">
            <span class="dot" style="background:${TRAIN_SPECS.maglev.color}"></span>磁浮
          </button>
          <div id="draft-actions" style="display:none;align-items:center;gap:5px;margin-left:4px;padding-left:8px;border-left:1px solid rgba(255,255,255,0.16);">
            <button class="mini-btn active" id="btn-commit-draft">✓ 通車 (<span id="draft-count">0</span>)</button>
            <button class="mini-btn" id="btn-undo-draft">↩</button>
            <button class="mini-btn" id="btn-cancel-draft">✕</button>
          </div>
        </div>

        <nav class="hud-panel hud-dock" aria-label="主要操作工具列">
          <button class="tool-btn active" data-tool="observe" title="左鍵旋轉星球・點擊火車跟拍或點擊地塊檢視 (1)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M2.5 12h19M12 2.5a15 15 0 0 1 0 19M12 2.5a15 15 0 0 0 0 19"/></svg>
            <span>觀察</span>
          </button>
          <button class="tool-btn" data-tool="track" title="左鍵點擊或拖曳在地球表面鋪設自由曲線鐵軌，右鍵轉地球 (2)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19L19 4M9 21L21 9M8 11l5 5M12 7l5 5M5 14l5 5"/></svg>
            <span>鋪設鐵軌</span>
          </button>
          <button class="tool-btn eco" data-tool="forest" title="在陸地栽種微縮復育林帶，吸收碳排與降溫 (3)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l6 9h-4l5 7H5l5-7H6l6-9zM12 19v3"/></svg>
            <span>植林復育</span>
          </button>
          <button class="tool-btn danger" data-tool="erase" title="點擊拆除冗餘鐵路線，讓自然重新復育 (4)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>
            <span>拆除路線</span>
          </button>
          <div class="dock-divider"></div>
          <button class="tool-btn" id="btn-follow-train" title="立即貼地跟拍運行中的微縮火車 (F)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="13" rx="3"/><path d="M4 11h16M8 17l-2 4M16 17l2 4M9 14h.01M15 14h.01"/></svg>
            <span>跟拍列車</span>
          </button>
        </nav>
      </div>

      <input type="file" id="hidden-file-input" accept="application/json" style="display:none" />
    `;

    this.seedBadge = this.root.querySelector('#hud-seed')!;
    this.dayLabel = this.root.querySelector('#hud-day')!;
    this.metricPop = this.root.querySelector('#m-pop')!;
    this.metricWarm = this.root.querySelector('#m-warm')!;
    this.metricTrack = this.root.querySelector('#m-track')!;
    this.metricTrains = this.root.querySelector('#m-trains')!;
    this.ecoPercent = this.root.querySelector('#eco-percent')!;
    this.ecoFill = this.root.querySelector('#eco-fill')!;
    this.ecoStatusLabel = this.root.querySelector('#eco-status-label')!;

    this.subToolbar = this.root.querySelector('#sub-toolbar')!;
    this.draftActions = this.root.querySelector('#draft-actions')!;
    this.draftCountText = this.root.querySelector('#draft-count')!;
    this.audioBtn = this.root.querySelector('#btn-audio')!;

    this.chronicleWrap = this.root.querySelector('#hud-chronicle')!;
    this.chronicleList = this.root.querySelector('#chronicle-list')!;
    this.chronicleToggle = this.root.querySelector('#chronicle-toggle')!;

    this.followBanner = this.root.querySelector('#follow-banner')!;
    this.followBannerText = this.root.querySelector('#follow-banner-text')!;

    this.inspectorPanel = this.root.querySelector('#hud-inspector')!;
    this.inspectorTitle = this.root.querySelector('#insp-title')!;
    this.inspectorBadge = this.root.querySelector('#insp-badge')!;
    this.inspectorStats = this.root.querySelector('#insp-stats')!;
    this.inspectorCaption = this.root.querySelector('#insp-caption')!;

    this.toastEl = this.root.querySelector('#hud-toast')!;
    this.fileInput = this.root.querySelector('#hidden-file-input')!;

    this.root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      this.toolButtons.set(btn.dataset.tool as ToolMode, btn);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-train]').forEach((btn) => {
      this.trainPills.set(btn.dataset.train as TrainKind, btn);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-light]').forEach((btn) => {
      this.lightButtons.set(btn.dataset.light as LightingPreset, btn);
    });
  }

  private bindEvents(): void {
    this.toolButtons.forEach((btn, mode) => {
      btn.addEventListener('click', () => this.cb.onSelectTool(mode));
    });

    this.trainPills.forEach((btn, kind) => {
      btn.addEventListener('click', () => this.cb.onSelectTrainKind(kind));
    });

    this.lightButtons.forEach((btn, preset) => {
      btn.addEventListener('click', () => this.cb.onSelectLighting(preset));
    });

    this.root.querySelector('#btn-commit-draft')?.addEventListener('click', () => this.cb.onCommitDraft());
    this.root.querySelector('#btn-undo-draft')?.addEventListener('click', () => this.cb.onUndoDraft());
    this.root.querySelector('#btn-cancel-draft')?.addEventListener('click', () => this.cb.onCancelDraft());
    this.root.querySelector('#btn-follow-train')?.addEventListener('click', () => this.cb.onCycleFollowTrain());
    this.root.querySelector('#btn-follow-next')?.addEventListener('click', () => this.cb.onCycleFollowTrain());
    this.root.querySelector('#btn-follow-exit')?.addEventListener('click', () => this.cb.onExitFollow());
    this.root.querySelector('#btn-reroll')?.addEventListener('click', () => this.cb.onRerollPlanet());
    this.root.querySelector('#btn-reset-view')?.addEventListener('click', () => this.cb.onResetView());
    this.root.querySelector('#btn-close-insp')?.addEventListener('click', () => this.cb.onCloseInspector());

    const slider = this.root.querySelector<HTMLInputElement>('#slider-tilt')!;
    const tiltVal = this.root.querySelector<HTMLElement>('#tilt-val')!;
    slider.addEventListener('input', () => {
      const v = Number(slider.value);
      tiltVal.textContent = `${v}%`;
      this.cb.onChangeTiltShift(v / 100);
    });

    this.audioBtn.addEventListener('click', () => {
      const enabled = this.cb.onToggleAudio();
      this.audioBtn.textContent = enabled ? '🔊 音效' : '🔇 音效';
      this.audioBtn.classList.toggle('active', enabled);
    });

    this.root.querySelector('#btn-export')?.addEventListener('click', () => this.cb.onExportSave());
    this.root.querySelector('#btn-import')?.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        this.cb.onImportSaveFile(file);
        this.fileInput.value = '';
      }
    });

    this.root.querySelector('#chronicle-header')?.addEventListener('click', () => {
      const collapsed = this.chronicleWrap.classList.toggle('collapsed');
      this.chronicleToggle.textContent = collapsed ? '展開' : '收合';
    });
  }

  setActiveTool(mode: ToolMode): void {
    this.toolButtons.forEach((btn, m) => btn.classList.toggle('active', m === mode));
    this.subToolbar.classList.toggle('hidden', mode !== 'track');
  }

  setActiveTrainKind(kind: TrainKind): void {
    this.trainPills.forEach((btn, k) => btn.classList.toggle('active', k === kind));
  }

  setLightingPreset(preset: LightingPreset): void {
    this.lightButtons.forEach((btn, p) => btn.classList.toggle('active', p === preset));
  }

  setDraftCount(count: number): void {
    this.draftCountText.textContent = String(count);
    this.draftActions.style.display = count > 0 ? 'flex' : 'none';
  }

  updateMetrics(m: PlanetMetrics): void {
    this.seedBadge.textContent = `#${m.seed}`;
    this.dayLabel.textContent = `第 ${m.dayCount} 觀測日`;
    this.metricPop.textContent = m.population.toLocaleString('zh-Hant');
    this.metricWarm.textContent = `+${m.warmingC.toFixed(1)}°C`;
    this.metricWarm.className = `metric-value ${
      m.warmingC < 1.0 ? 'good' : m.warmingC < 1.8 ? 'warn' : 'alert'
    }`;
    this.metricTrack.textContent = `${m.trackKm.toLocaleString('zh-Hant')} km`;
    this.metricTrains.textContent = `${m.trainCount}`;

    this.ecoPercent.textContent = `${m.ecoBalance}%`;
    this.ecoFill.style.width = `${m.ecoBalance}%`;

    if (m.ecoBalance >= 76) {
      this.ecoStatusLabel.textContent = '生態平衡・清朗蔚藍';
      this.ecoFill.style.background = 'linear-gradient(90deg, #4ec98a, #8be08a)';
    } else if (m.ecoBalance >= 48) {
      this.ecoStatusLabel.textContent = '生態平衡・微暖薄霧（建議植林或電氣化）';
      this.ecoFill.style.background = 'linear-gradient(90deg, #e5b857, #f0955a)';
    } else {
      this.ecoStatusLabel.textContent = '生態平衡・碳霧偏高（多派磁浮與植林復育）';
      this.ecoFill.style.background = 'linear-gradient(90deg, #eb7d5c, #d95b54)';
    }
  }

  updateChronicle(entries: ChronicleEntry[]): void {
    this.chronicleList.innerHTML = entries
      .map(
        (e) =>
          `<div class="chronicle-entry ${e.tone === 'normal' ? '' : e.tone}">
            <span class="chronicle-time">D${e.day}</span>${this.escapeHtml(e.text)}
          </div>`
      )
      .join('');
  }

  showCellInspector(cell: EcoCell): void {
    this.inspectorPanel.classList.remove('hidden');
    this.inspectorTitle.textContent = cell.regionName;
    this.inspectorBadge.textContent = BIOME_LABELS[cell.biome];

    const tempStr = `${cell.temperature >= 0 ? '+' : ''}${Math.round(cell.temperature)}°C`;
    const moistStr = `${Math.round(cell.moisture * 100)}%`;
    const sunStr = cell.sunlight > 0.55 ? '日照充沛' : cell.sunlight > 0.22 ? '晨昏斜陽' : '星夜燈火';
    const carbonStr = `${Math.round(cell.carbon * 100)}%`;

    this.inspectorStats.innerHTML = `
      <div class="stat-row"><span>開發階段</span><span>${STAGE_LABELS[cell.stage]}</span></div>
      <div class="stat-row"><span>局地氣溫</span><span>${tempStr}</span></div>
      <div class="stat-row"><span>濕度</span><span>${moistStr}</span></div>
      <div class="stat-row"><span>光照</span><span>${sunStr}</span></div>
      <div class="stat-row"><span>局地碳濃</span><span>${carbonStr}</span></div>
      <div class="stat-row"><span>聚落居民</span><span>${cell.population}</span></div>
    `;

    this.inspectorCaption.textContent =
      cell.stage === 'eco_forest'
        ? '復育林帶正吸收周邊碳排，為附近聚落帶來涼爽水氣。'
        : cell.railInfluence > 0.25
        ? '鐵道通車帶動了此處的微縮生活圈，夜晚將點亮暖色燈火。'
        : '鋪設鐵軌經過附近即可喚醒農田、村落與燈火聚落。';
  }

  showTrainFollowState(train: TrainState | null): void {
    if (!train) {
      this.followBanner.classList.add('hidden');
      return;
    }

    const segLabel =
      train.currentKind === 'bridge'
        ? '跨海石拱橋'
        : train.currentKind === 'tunnel'
        ? '雪峰穿山隧道'
        : BIOME_LABELS[train.currentBiome];

    this.followBanner.classList.remove('hidden');
    this.followBannerText.textContent = `貼地跟拍：${train.name} · ${train.currentRegion}（${segLabel}）`;

    this.inspectorPanel.classList.remove('hidden');
    this.inspectorTitle.textContent = train.name;
    this.inspectorBadge.textContent = TRAIN_SPECS[train.kind].label;

    const tempStr = `${train.currentTemp >= 0 ? '+' : ''}${Math.round(train.currentTemp)}°C`;
    this.inspectorStats.innerHTML = `
      <div class="stat-row"><span>目前地貌</span><span>${segLabel}</span></div>
      <div class="stat-row"><span>沿途氣溫</span><span>${tempStr}</span></div>
      <div class="stat-row"><span>碳排特性</span><span>${
        train.kind === 'maglev' ? '淨化空氣' : train.kind === 'electric' ? '低排放' : '復古蒸氣'
      }</span></div>
      <div class="stat-row"><span>微縮巡航</span><span>${Math.round(train.speed * 110)} km/h</span></div>
    `;
    this.inspectorCaption.textContent = '拖曳畫面可微調側拍機位，滾輪可縮放移軸微距距離。';
  }

  hideInspector(): void {
    this.inspectorPanel.classList.add('hidden');
  }

  showToast(message: string, durationMs = 2600): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('visible');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('visible');
      this.toastTimer = null;
    }, durationMs);
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
