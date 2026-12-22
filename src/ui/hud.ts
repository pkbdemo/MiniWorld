import type { LogEntry, LogTone } from '../sim/types';
import type { World } from '../sim/world';
import { fmt, h, icon } from './dom';
import { ICONS } from './icons';

/** 可以跟拍或飛往的觀察對象 */
export type Watch = 'train' | 'plane' | 'balloon' | 'airship' | 'ship' | 'windmill' | 'waterwheel' | 'factory';

export const WATCHES: { id: Watch; label: string; key: string; icon: keyof typeof ICONS; desc: string }[] = [
  { id: 'train', label: '列車', key: '1', icon: 'train', desc: '跟拍列車，看它在車站間往返' },
  { id: 'plane', label: '飛機', key: '2', icon: 'plane', desc: '跟拍客機：滑行、起飛、巡航、進場降落' },
  { id: 'balloon', label: '熱氣球', key: '3', icon: 'balloon', desc: '跟著熱氣球隨風飄移' },
  { id: 'airship', label: '飛船', key: '4', icon: 'airship', desc: '跟著飛船在城市之間低空巡航' },
  { id: 'ship', label: '船隻', key: '5', icon: 'ship', desc: '跟拍渡輪、貨輪與帆船沿海岸、穿運河進出港口' },
  { id: 'windmill', label: '風車', key: '6', icon: 'windmill', desc: '飛往風車與風力發電機：轉速隨風速變化' },
  { id: 'waterwheel', label: '水車', key: '7', icon: 'waterwheel', desc: '飛往水車：下雨後水量變大、轉得更快' },
  { id: 'factory', label: '工廠', key: '8', icon: 'factory', desc: '飛往工廠：白天、城鎮熱鬧時煙囪冒煙更多，煙隨風飄' },
];

export interface WeatherReadout {
  place: string;
  condition: string;
  icon: keyof typeof ICONS;
  temp: string;
  wind: string;
  extra: string;
  season: string;
  clock: string;
}

export interface HudHandlers {
  onWatch(watch: Watch): void;
  onSpeed(speed: number): void;
  onNewPlanet(seed: string | null): void;
  onExport(): void;
  onImport(file: File): void;
  onToggleSound(): boolean;
  onToggleTiltShift(): boolean;
  onToggleSteady(): boolean;
  onShare(): void;
  onFocusSite(): void;
  onUiSound(): void;
}

/** 手機版面（直式或橫式），須與 styles.css 的「手機」區塊一致 */
const COMPACT = '(max-width: 760px), (max-height: 500px)';

export interface InspectorAction {
  label: string;
  onClick: () => void;
  tone?: 'danger' | 'primary';
  /** 只在手機版面顯示（桌面版已有獨立的跟拍列） */
  compactOnly?: boolean;
}

export class Hud {
  readonly root: HTMLElement;
  readonly labels: HTMLElement;
  private watchButtons = new Map<Watch, HTMLButtonElement>();
  private speedButtons: HTMLButtonElement[] = [];
  private el: Record<string, HTMLElement> = {};
  private journalList!: HTMLElement;
  private journalOpen = true;
  private menuOpen = false;
  private lastStats = '';
  private lastWeather = '';
  private compact = window.matchMedia(COMPACT);
  private inspectorKey = '';
  private inspectorValues: HTMLElement[] = [];
  private inspectorActions: InspectorAction[] = [];
  private inspectorClose: () => void = () => {};

  constructor(root: HTMLElement, private handlers: HudHandlers) {
    this.root = root;
    this.labels = h('div', { class: 'labels' });
    this.el.curtain = h('div', { class: 'curtain', 'aria-hidden': 'true' });
    root.append(this.labels, this.el.curtain, this.buildTop(), this.buildSide(), this.buildJournal(), this.buildBottom(), h('div', { class: 'toasts', id: 'toasts' }));
    this.el.toasts = root.querySelector('#toasts')!;
  }

  // ───────────── 版面 ─────────────

  private buildTop(): HTMLElement {
    const speeds: [number, string, string][] = [
      [0, ICONS.pause, '暫停（空白鍵）'],
      [1, ICONS.play, '正常速度'],
      [2, ICONS.fast, '2 倍速'],
      [4, ICONS.faster, '4 倍速'],
    ];
    const speedGroup = h('div', { class: 'seg', role: 'group', 'aria-label': '時間速度' });
    for (const [s, ic, title] of speeds) {
      const b = h('button', { class: 'seg-btn', title, 'aria-label': title, onclick: () => this.handlers.onSpeed(s) }, icon(ic));
      b.dataset.speed = String(s);
      this.speedButtons.push(b);
      speedGroup.append(b);
    }
    this.el.seed = h('span', { class: 'chip mono', title: '星球種子：分享給朋友可以得到同一顆星球' });
    this.el.day = h('span', { class: 'day' });
    const brand = h(
      'div',
      { class: 'card brand' },
      h('div', { class: 'brand-row' }, h('span', { class: 'logo', html: LOGO }), h('div', {}, h('div', { class: 'title' }, 'MiniWorld'), h('div', { class: 'sub' }, this.el.day, this.el.seed))),
      speedGroup
    );

    const stat = (key: string, ic: string, title: string) => {
      this.el[key] = h('b', {});
      return h('div', { class: 'stat', title }, icon(ic), this.el[key]);
    };
    const menuBtn = h('button', { class: 'icon-btn', title: '選單', 'aria-label': '選單', onclick: () => this.toggleMenu() }, icon(ICONS.menu));
    const stats = h(
      'div',
      { class: 'card stats' },
      stat('pop', ICONS.people, '星球總人口'),
      stat('stations', ICONS.station, '車站'),
      stat('trains', ICONS.train, '營運中的列車'),
      stat('air', ICONS.plane, '空中交通（飛機、熱氣球、飛船）'),
      stat('ships', ICONS.ship, '船隻'),
      menuBtn
    );
    this.el.menu = this.buildMenu();
    return h('div', { class: 'topbar' }, brand, h('div', { class: 'top-right' }, stats, this.el.menu));
  }

  private buildMenu(): HTMLElement {
    const fileInput = h('input', { type: 'file', accept: 'application/json', class: 'hidden' }) as HTMLInputElement;
    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      if (f) this.handlers.onImport(f);
      fileInput.value = '';
      this.toggleMenu(false);
    });
    const soundLabel = h('span', {});
    const tiltLabel = h('span', {});
    const steadyLabel = h('span', {});
    const soundIcon = h('span', {});
    const item = (ic: string | HTMLElement, label: string | HTMLElement, fn: () => void) =>
      h('button', { class: 'menu-item', onclick: fn }, typeof ic === 'string' ? icon(ic) : ic, typeof label === 'string' ? h('span', {}, label) : label);
    const refreshToggles = (sound: boolean, tilt: boolean, steady: boolean) => {
      this.toggles = { sound, tilt, steady };
      steadyLabel.textContent = steady ? '跟拍鏡頭：平穩' : '跟拍鏡頭：跟著轉彎';
      soundLabel.textContent = sound ? '音效：開' : '音效：關';
      soundIcon.innerHTML = '';
      soundIcon.append(icon(sound ? ICONS.sound : ICONS.mute));
      tiltLabel.textContent = tilt ? '移軸景深：開' : '移軸景深：關';
    };
    this.refreshToggles = refreshToggles;
    return h(
      'div',
      { class: 'card menu hidden', role: 'menu' },
      item(ICONS.planet, '新星球…', () => {
        this.toggleMenu(false);
        this.showNewPlanet();
      }),
      item(ICONS.share, '複製分享連結', () => {
        this.toggleMenu(false);
        this.handlers.onShare();
      }),
      h('div', { class: 'menu-sep' }),
      item(soundIcon, soundLabel, () => {
        const s = this.handlers.onToggleSound();
        refreshToggles(s, this.toggles.tilt, this.toggles.steady);
      }),
      item(ICONS.blur, tiltLabel, () => {
        const t = this.handlers.onToggleTiltShift();
        refreshToggles(this.toggles.sound, t, this.toggles.steady);
      }),
      item(ICONS.camera, steadyLabel, () => {
        const s = this.handlers.onToggleSteady();
        refreshToggles(this.toggles.sound, this.toggles.tilt, s);
      }),
      h('div', { class: 'menu-sep' }),
      item(ICONS.download, '匯出存檔', () => {
        this.toggleMenu(false);
        this.handlers.onExport();
      }),
      item(ICONS.upload, '匯入存檔', () => fileInput.click()),
      item(ICONS.help, '操作說明', () => {
        this.toggleMenu(false);
        this.showHelp();
      }),
      fileInput
    );
  }

  private toggles = { sound: true, tilt: true, steady: true };
  refreshToggles!: (sound: boolean, tilt: boolean, steady: boolean) => void;

  /** 換鏡位時的淡出淡入 */
  setCurtain(on: boolean): void {
    this.el.curtain.classList.toggle('on', on);
  }

  toggleMenu(open = !this.menuOpen): void {
    this.menuOpen = open;
    this.el.menu.classList.toggle('hidden', !open);
  }

  private buildSide(): HTMLElement {
    this.el.wxIcon = h('span', { class: 'wx-icon' });
    this.el.wxPlace = h('div', { class: 'wx-place' });
    this.el.wxCond = h('div', { class: 'wx-cond' });
    this.el.wxTemp = h('div', { class: 'wx-temp' });
    this.el.wxWind = h('div', { class: 'wx-line' });
    this.el.wxExtra = h('div', { class: 'wx-line' });
    this.el.wxSeason = h('span', { class: 'chip' });
    this.el.wxClock = h('span', { class: 'chip mono' });
    const weather = h(
      'div',
      { class: 'card weather', 'aria-live': 'off' },
      h('div', { class: 'wx-head' }, h('span', {}, '畫面中央的天氣'), h('span', { class: 'wx-chips' }, this.el.wxSeason, this.el.wxClock)),
      h('div', { class: 'wx-main' }, this.el.wxIcon, h('div', { class: 'wx-text' }, this.el.wxPlace, this.el.wxCond), this.el.wxTemp),
      h('div', { class: 'wx-row' }, icon(ICONS.wind), this.el.wxWind),
      this.el.wxExtra
    );
    this.el.site = h('button', { class: 'card site hidden', title: '飛往施工現場', onclick: () => this.handlers.onFocusSite() });
    this.el.inspector = h('div', { class: 'card inspector hidden', 'aria-live': 'polite' });
    return h('div', { class: 'side' }, weather, this.el.site, this.el.inspector);
  }

  private buildJournal(): HTMLElement {
    this.journalList = h('ol', { class: 'journal-list' });
    const toggle = h('button', { class: 'journal-head', 'aria-expanded': 'true' }, icon(ICONS.book), h('span', {}, '觀測日誌'));
    const wrap = h('div', { class: 'card journal' }, toggle, this.journalList);
    toggle.addEventListener('click', () => {
      this.journalOpen = !this.journalOpen;
      wrap.classList.toggle('collapsed', !this.journalOpen);
      toggle.setAttribute('aria-expanded', String(this.journalOpen));
    });
    if (this.compact.matches) {
      this.journalOpen = false;
      wrap.classList.add('collapsed');
    }
    return wrap;
  }

  private buildBottom(): HTMLElement {
    const bar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': '觀察對象' });
    WATCHES.forEach((t, i) => {
      if (i === 5) bar.append(h('span', { class: 'toolbar-sep' }));
      const b = h(
        'button',
        { class: 'tool', title: `${t.label}（${t.key}）— ${t.desc}`, 'aria-label': t.label, onclick: () => this.handlers.onWatch(t.id) },
        icon(ICONS[t.icon]),
        h('span', { class: 'tool-label' }, t.label),
        h('kbd', {}, t.key)
      );
      this.watchButtons.set(t.id, b);
      bar.append(b);
    });
    this.el.hint = h('div', { class: 'hint hidden', role: 'status' });
    this.el.follow = h('div', { class: 'follow hidden' });
    return h('div', { class: 'bottom' }, this.el.follow, this.el.hint, bar);
  }

  // ───────────── 狀態更新 ─────────────

  setWatch(watch: Watch | null): void {
    for (const [id, b] of this.watchButtons) {
      b.classList.toggle('active', id === watch);
      b.setAttribute('aria-pressed', String(id === watch));
    }
  }

  setSpeed(speed: number): void {
    for (const b of this.speedButtons) b.classList.toggle('active', Number(b.dataset.speed) === speed);
  }

  setHint(text: string | null, tone: 'info' | 'ok' | 'bad' = 'info'): void {
    const el = this.el.hint;
    if (!text) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.dataset.tone = tone;
    el.textContent = text;
  }

  setFollow(text: string | null, onNext?: () => void, onExit?: () => void): void {
    const el = this.el.follow;
    el.innerHTML = '';
    this.root.classList.toggle('following', !!text);
    if (!text) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.append(icon(ICONS.camera), h('span', { class: 'follow-text' }, text));
    if (onNext) el.append(h('button', { class: 'pill', onclick: () => onNext() }, '下一個', h('span', { class: 'key' }, ' F')));
    el.append(h('button', { class: 'pill', onclick: () => onExit?.() }, '結束', h('span', { class: 'key' }, ' Esc')));
  }

  update(world: World): void {
    let air = 0;
    let ships = 0;
    for (const v of world.traffic.vehicles) {
      if (v.kind === 'ship') ships++;
      else air++;
    }
    const key = `${world.population}|${world.stations.size}|${world.trains.length}|${air}|${ships}|${world.day}|${world.seed}`;
    if (key !== this.lastStats) {
      this.lastStats = key;
      this.el.pop.textContent = fmt(world.population);
      this.el.stations.textContent = String(world.stations.size);
      this.el.trains.textContent = String(world.trains.length);
      this.el.air.textContent = String(air);
      this.el.ships.textContent = String(ships);
      this.el.day.textContent = `第 ${world.day} 天`;
      this.el.seed.textContent = world.seed;
    }
    const c = world.planner.construction;
    const site = this.el.site;
    if (c && c.index < c.links.length) {
      site.classList.remove('hidden');
      const pct = Math.round((c.index / Math.max(1, c.links.length)) * 100);
      const text = `施工中：${c.label} · ${pct}%`;
      if (site.dataset.text !== text) {
        site.dataset.text = text;
        site.innerHTML = '';
        site.append(icon(ICONS.target), h('span', {}, text));
      }
    } else site.classList.add('hidden');
  }

  setWeather(r: WeatherReadout): void {
    const key = JSON.stringify(r);
    if (key === this.lastWeather) return;
    this.lastWeather = key;
    this.el.wxIcon.innerHTML = '';
    this.el.wxIcon.append(icon(ICONS[r.icon]));
    this.el.wxPlace.textContent = r.place;
    this.el.wxCond.textContent = r.condition;
    this.el.wxTemp.textContent = r.temp;
    this.el.wxWind.textContent = r.wind;
    this.el.wxExtra.textContent = r.extra;
    this.el.wxExtra.classList.toggle('hidden', !r.extra);
    this.el.wxSeason.textContent = r.season;
    this.el.wxClock.textContent = r.clock;
  }

  setJournal(entries: LogEntry[]): void {
    this.journalList.innerHTML = '';
    for (const e of entries.slice(-6).reverse()) this.journalList.append(this.logItem(e));
  }

  pushLog(e: LogEntry): void {
    this.journalList.prepend(this.logItem(e));
    while (this.journalList.children.length > 6) this.journalList.lastChild?.remove();
  }

  private logItem(e: LogEntry): HTMLElement {
    return h('li', { class: `log ${e.tone}` }, h('span', { class: 'log-day' }, `D${e.day}`), h('span', {}, e.text));
  }

  toast(text: string, tone: LogTone | 'bad' = 'info'): void {
    const t = h('div', { class: `toast ${tone}`, role: 'status' }, text);
    this.el.toasts.append(t);
    setTimeout(() => t.classList.add('out'), 2600);
    setTimeout(() => t.remove(), 3100);
    while (this.el.toasts.children.length > 3) this.el.toasts.firstChild?.remove();
  }

  // ───────────── 資訊面板 ─────────────

  /** followed：面板顯示的正是跟拍中的對象（手機上會取代獨立的跟拍列） */
  showInspector(title: string, subtitle: string, rows: [string, string][], actions: InspectorAction[], onClose: () => void, followed = false): void {
    const el = this.el.inspector;
    this.inspectorActions = actions;
    this.inspectorClose = onClose;
    this.root.classList.add('has-inspector');
    this.root.classList.toggle('inspect-followed', followed);
    el.classList.remove('hidden');
    // 數值每秒更新數次：版面相同時只換文字，否則手指按下到放開之間按鈕被重建，點擊會失效
    const key = JSON.stringify([title, subtitle, rows.map((r) => r[0]), actions.map((a) => [a.label, a.tone, a.compactOnly])]);
    if (key === this.inspectorKey) {
      rows.forEach(([, v], i) => {
        const dd = this.inspectorValues[i];
        if (dd.textContent !== v) dd.textContent = v;
      });
      return;
    }
    this.inspectorKey = key;
    this.inspectorValues = rows.map(([, v]) => h('dd', {}, v));
    el.innerHTML = '';
    el.append(
      h(
        'div',
        { class: 'insp-head' },
        h('div', { class: 'insp-name' }, h('div', { class: 'insp-title' }, title), h('div', { class: 'insp-sub' }, subtitle)),
        h('button', { class: 'icon-btn small', 'aria-label': '關閉', onclick: () => this.inspectorClose() }, icon(ICONS.close))
      ),
      h('dl', { class: 'insp-rows' }, ...rows.map(([k], i) => h('div', {}, h('dt', {}, k), this.inspectorValues[i])))
    );
    if (actions.length) {
      el.append(
        h(
          'div',
          { class: 'insp-actions' },
          ...actions.map((a, i) => h('button', { class: `btn ${a.tone ?? ''} ${a.compactOnly ? 'compact-only' : ''}`, onclick: () => this.inspectorActions[i]?.onClick() }, a.label))
        )
      );
    }
  }

  hideInspector(): void {
    this.el.inspector.classList.add('hidden');
    this.root.classList.remove('has-inspector', 'inspect-followed');
  }

  /** 沒有被介面遮住的畫面中心（像素）；桌面版面板都在邊緣，直接用畫面中央 */
  clearCenter(): { x: number; y: number } {
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    if (!this.compact.matches) return { x: w / 2, y: hgt / 2 };
    const box = (el: Element | null) => {
      const r = el?.getBoundingClientRect();
      return r && r.height > 0 ? r : null;
    };
    const top = box(this.root.querySelector('.weather'))?.bottom ?? 0;
    let right = w;
    let bottom = box(this.root.querySelector('.toolbar'))?.top ?? hgt;
    const follow = box(this.el.follow);
    if (follow) bottom = Math.min(bottom, follow.top);
    for (const el of [this.el.inspector, this.el.site]) {
      const r = box(el);
      if (!r) continue;
      // 橫式時資訊卡在右側，直式時在下方
      if (r.left > w * 0.4) right = Math.min(right, r.left);
      else bottom = Math.min(bottom, r.top);
    }
    return { x: right / 2, y: (top + bottom) / 2 };
  }

  // ───────────── 對話框 ─────────────

  private modal(content: HTMLElement, dismissable = true): () => void {
    const backdrop = h('div', { class: 'modal-backdrop' });
    const close = () => {
      backdrop.classList.add('out');
      setTimeout(() => backdrop.remove(), 200);
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable) close();
    };
    document.addEventListener('keydown', onKey);
    if (dismissable) backdrop.addEventListener('click', (e) => e.target === backdrop && close());
    backdrop.append(content);
    this.root.append(backdrop);
    (content.querySelector('button.primary') as HTMLElement | null)?.focus();
    return close;
  }

  showWelcome(onStart: () => void): void {
    let close = () => {};
    const card = h(
      'div',
      { class: 'modal card welcome', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'welcome-title' },
      h('div', { class: 'welcome-logo', html: LOGO }),
      h('h1', { id: 'welcome-title' }, 'MiniWorld 微縮星球觀測站'),
      h('p', { class: 'lead' }, '一顆掌心大小的星球自己運轉著：鐵道公司一格一格鋪設新路線，村落因為鐵路長成城市，雲層隨風飄過，雨雪改變地貌，飛機、熱氣球與船隻往來穿梭。你只需要靜靜觀察。'),
      h(
        'ol',
        { class: 'steps' },
        h('li', {}, h('b', {}, '縮放觀察'), '：拉近能看到草地與樹梢隨風擺動、積雪覆蓋屋頂、雨點在水面激起漣漪。'),
        h('li', {}, h('b', {}, '跟拍'), '：下方按鈕（或數字鍵 1–5）會跟著列車、飛機、熱氣球、飛船或船隻移動。'),
        h('li', {}, h('b', {}, '設施'), '：按 6–8 飛往風車、水車、工廠，看看它們的轉速與煙量怎麼隨風、隨雨改變。')
      ),
      h('p', { class: 'muted' }, '每顆星球的鐵路、航線與天氣都是隨機生成的。點選任何東西都能看到它的即時狀態。'),
      h(
        'div',
        { class: 'modal-actions' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              close();
              onStart();
            },
          },
          '開始觀察'
        )
      )
    );
    close = this.modal(card, false);
  }

  showHelp(): void {
    let close = () => {};
    const row = (k: string, v: string) => h('tr', {}, h('th', {}, k), h('td', {}, v));
    const card = h(
      'div',
      { class: 'modal card help', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'help-title' },
      h('h2', { id: 'help-title' }, '操作說明'),
      h(
        'table',
        { class: 'keys' },
        row('拖曳', '旋轉星球'),
        row('右鍵拖曳 / Q E', '轉動視角方向'),
        row('滾輪 / 雙指 / + -', '縮放（拉近會出現移軸景深）'),
        row('WASD / 方向鍵', '移動視角'),
        row('1 – 5', '跟拍列車、飛機、熱氣球、飛船、船隻'),
        row('6 – 8', '飛往風車、水車、工廠'),
        row('F', '跟拍同類的下一個'),
        row('空白鍵', '暫停 / 繼續'),
        row('Esc', '結束跟拍、關閉面板')
      ),
      h('h3', {}, '值得留意的變化'),
      h(
        'ul',
        { class: 'tips' },
        h('li', {}, '風向袋、帆船的帆、煙囪的煙、草地與樹梢都朝同一個下風方向擺動。'),
        h('li', {}, '寒冷地區下雪會慢慢積雪，天氣回暖後積雪會融化；季節每 2 天輪替一次，南北半球相反。'),
        h('li', {}, '風車轉速跟著風級變化，風力發電機有切入風速；水車在雨後轉得更快。'),
        h('li', {}, '城鎮人口增加後會建機場、增設風力發電機與工廠；鐵道公司也會汰換舊型蒸汽機車。'),
        h('li', {}, '看久了覺得暈？選單裡的「跟拍鏡頭」選「平穩」，並把畫面拉遠一點會更舒服。'),
        h('li', {}, '進度會自動存在這個瀏覽器裡。')
      ),
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn primary', onclick: () => close() }, '知道了'))
    );
    close = this.modal(card);
  }

  showNewPlanet(): void {
    let close = () => {};
    const input = h('input', { class: 'input mono', placeholder: '留空則隨機', maxlength: 12, 'aria-label': '星球種子' }) as HTMLInputElement;
    const card = h(
      'div',
      { class: 'modal card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'np-title' },
      h('h2', { id: 'np-title' }, '前往新星球'),
      h('p', { class: 'muted' }, '目前星球的觀測紀錄會被取代（可以先從選單匯出存檔）。輸入朋友分享的種子，就能得到同一顆星球。'),
      input,
      h(
        'div',
        { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => close() }, '取消'),
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              close();
              this.handlers.onNewPlanet(input.value.trim() || null);
            },
          },
          '出發'
        )
      )
    );
    close = this.modal(card);
    input.focus();
  }
}

const LOGO = `<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" fill="#3f9fc6"/><path d="M7.5 22c3-6 9-9.5 14.5-8.5 4.5.8 8 3.6 10.2 7.5-4.6 6.3-18.2 7.6-24.7 1z" fill="#94c46a"/><path d="M5 25.5c6 2.2 22 2.2 30 0" stroke="#c4553b" stroke-width="2.4" fill="none" stroke-linecap="round"/><circle cx="20" cy="20" r="16" fill="none" stroke="#1c2b45" stroke-opacity=".25"/></svg>`;
