import { GOALS } from '../sim/goals';
import { TRAIN_KINDS, TRAIN_SPECS, type LogEntry, type LogTone, type TrainKind } from '../sim/types';
import type { World } from '../sim/world';
import { fmt, h, icon } from './dom';
import { ICONS } from './icons';

export type Tool = 'observe' | 'track' | 'station' | 'train' | 'trees' | 'demolish';

export const TOOLS: { id: Tool; label: string; key: string; desc: string }[] = [
  { id: 'observe', label: '觀察', key: '1', desc: '拖曳旋轉星球、滾輪縮放，點選城鎮、車站或列車查看資訊' },
  { id: 'track', label: '鋪軌', key: '2', desc: '點起點、再點終點，會自動避開急彎、架橋、挖隧道' },
  { id: 'station', label: '車站', key: '3', desc: '點在鐵軌上；兩格內的城鎮會有旅客上門' },
  { id: 'train', label: '列車', key: '4', desc: '點一座車站發車，列車會輪流前往所有連通的車站' },
  { id: 'trees', label: '植樹', key: '5', desc: '在空地種下一片小樹林' },
  { id: 'demolish', label: '拆除', key: '6', desc: '先拆車站、再拆鐵軌，退回一半費用' },
];

export interface HudHandlers {
  onTool(tool: Tool): void;
  onSpeed(speed: number): void;
  onTrainKind(kind: TrainKind): void;
  onNewPlanet(seed: string | null): void;
  onExport(): void;
  onImport(file: File): void;
  onToggleSound(): boolean;
  onToggleTiltShift(): boolean;
  onShare(): void;
  onFocusGoal(): void;
  onUiSound(): void;
}

export class Hud {
  readonly root: HTMLElement;
  readonly labels: HTMLElement;
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  private speedButtons: HTMLButtonElement[] = [];
  private kindButtons = new Map<TrainKind, HTMLButtonElement>();
  private el: Record<string, HTMLElement> = {};
  private journalList!: HTMLElement;
  private journalOpen = true;
  private menuOpen = false;
  private lastStats = '';
  private lastGoal = '';
  private kinds!: HTMLElement;

  constructor(root: HTMLElement, private handlers: HudHandlers) {
    this.root = root;
    this.labels = h('div', { class: 'labels' });
    root.append(this.labels, this.buildTop(), this.buildSide(), this.buildJournal(), this.buildBottom(), h('div', { class: 'toasts', id: 'toasts' }));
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

    this.el.money = h('b', {});
    this.el.pop = h('b', {});
    this.el.trains = h('b', {});
    const menuBtn = h('button', { class: 'icon-btn', title: '選單', 'aria-label': '選單', onclick: () => this.toggleMenu() }, icon(ICONS.menu));
    const stats = h(
      'div',
      { class: 'card stats' },
      h('div', { class: 'stat', title: '資金' }, icon(ICONS.money), this.el.money),
      h('div', { class: 'stat', title: '星球總人口' }, icon(ICONS.people), this.el.pop),
      h('div', { class: 'stat', title: '營運中的列車' }, icon(ICONS.train), this.el.trains),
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
    const soundIcon = h('span', {});
    const item = (ic: string | HTMLElement, label: string | HTMLElement, fn: () => void) =>
      h('button', { class: 'menu-item', onclick: fn }, typeof ic === 'string' ? icon(ic) : ic, typeof label === 'string' ? h('span', {}, label) : label);
    const refreshToggles = (sound: boolean, tilt: boolean) => {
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
        refreshToggles(s, tiltLabel.textContent!.endsWith('開'));
      }),
      item(ICONS.blur, tiltLabel, () => {
        const t = this.handlers.onToggleTiltShift();
        refreshToggles(soundLabel.textContent!.endsWith('開'), t);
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

  refreshToggles: (sound: boolean, tilt: boolean) => void = () => {};

  toggleMenu(open = !this.menuOpen): void {
    this.menuOpen = open;
    this.el.menu.classList.toggle('hidden', !open);
  }

  private buildSide(): HTMLElement {
    this.el.goalTitle = h('div', { class: 'goal-title' });
    this.el.goalHint = h('div', { class: 'goal-hint' });
    this.el.goalMeta = h('div', { class: 'goal-meta' });
    const goal = h(
      'div',
      { class: 'card goal', role: 'button', tabindex: 0, title: '目前任務', onclick: () => this.handlers.onFocusGoal() },
      h('div', { class: 'goal-head' }, icon(ICONS.flag), h('span', {}, '任務')),
      this.el.goalTitle,
      this.el.goalHint,
      this.el.goalMeta
    );
    this.el.goal = goal;
    this.el.inspector = h('div', { class: 'card inspector hidden', 'aria-live': 'polite' });
    return h('div', { class: 'side' }, goal, this.el.inspector);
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
    if (window.innerWidth < 760) {
      this.journalOpen = false;
      wrap.classList.add('collapsed');
    }
    return wrap;
  }

  private buildBottom(): HTMLElement {
    const bar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': '工具' });
    for (const t of TOOLS) {
      const b = h(
        'button',
        { class: 'tool', title: `${t.label}（${t.key}）— ${t.desc}`, 'aria-label': t.label, onclick: () => this.handlers.onTool(t.id) },
        icon(ICONS[t.id]),
        h('span', { class: 'tool-label' }, t.label),
        h('kbd', {}, t.key)
      );
      this.toolButtons.set(t.id, b);
      bar.append(b);
    }
    this.kinds = h('div', { class: 'kinds hidden' });
    for (const k of TRAIN_KINDS) {
      const spec = TRAIN_SPECS[k];
      const b = h(
        'button',
        { class: 'kind', onclick: () => this.handlers.onTrainKind(k) },
        h('span', { class: `kind-swatch ${k}` }),
        h('span', { class: 'kind-text' }, h('b', {}, spec.label), h('small', {}, `$${fmt(spec.cost)} · 載客 ${spec.capacity}`)),
        h('span', { class: 'kind-lock' })
      );
      b.title = spec.desc;
      this.kindButtons.set(k, b);
      this.kinds.append(b);
    }
    this.el.hint = h('div', { class: 'hint hidden', role: 'status' });
    this.el.follow = h('div', { class: 'follow hidden' });
    return h('div', { class: 'bottom' }, this.el.follow, this.el.hint, this.kinds, bar);
  }

  // ───────────── 狀態更新 ─────────────

  setTool(tool: Tool): void {
    for (const [id, b] of this.toolButtons) {
      b.classList.toggle('active', id === tool);
      b.setAttribute('aria-pressed', String(id === tool));
    }
    this.kinds.classList.toggle('hidden', tool !== 'train');
  }

  setSpeed(speed: number): void {
    for (const b of this.speedButtons) b.classList.toggle('active', Number(b.dataset.speed) === speed);
  }

  setTrainKind(kind: TrainKind, world: World): void {
    for (const [k, b] of this.kindButtons) {
      b.classList.toggle('active', k === kind);
      const unlocked = world.isTrainUnlocked(k);
      b.classList.toggle('locked', !unlocked);
      (b.querySelector('.kind-lock') as HTMLElement).textContent = unlocked ? '' : `載客 ${fmt(TRAIN_SPECS[k].unlockPassengers)} 人次解鎖`;
    }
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

  setFollow(text: string | null, onExit?: () => void): void {
    const el = this.el.follow;
    el.innerHTML = '';
    if (!text) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.append(icon(ICONS.camera), h('span', {}, text), h('button', { class: 'pill', onclick: () => onExit?.() }, '結束跟拍 Esc'));
  }

  update(world: World): void {
    const key = `${Math.floor(world.money)}|${world.population}|${world.trains.length}|${world.day}|${world.seed}`;
    if (key !== this.lastStats) {
      this.lastStats = key;
      this.el.money.textContent = `$${fmt(world.money)}`;
      this.el.pop.textContent = fmt(world.population);
      this.el.trains.textContent = String(world.trains.length);
      this.el.day.textContent = `第 ${world.day} 天`;
      this.el.seed.textContent = world.seed;
    }
    const g = world.currentGoal();
    const gk = g ? `${g.id}|${world.goalsDone.size}` : 'done';
    if (gk !== this.lastGoal) {
      this.lastGoal = gk;
      if (g) {
        this.el.goalTitle.textContent = g.title;
        this.el.goalHint.textContent = g.hint;
        this.el.goalMeta.textContent = `${world.goalsDone.size + 1} / ${GOALS.length} · 獎勵 $${fmt(g.reward)}`;
      } else {
        this.el.goalTitle.textContent = '所有任務完成！';
        this.el.goalHint.textContent = '這顆星球已經是繁華的鐵道之星。試試看新的星球，或繼續擴建。';
        this.el.goalMeta.textContent = `${GOALS.length} / ${GOALS.length}`;
      }
      this.el.goal.classList.remove('pulse');
      void this.el.goal.offsetWidth;
      this.el.goal.classList.add('pulse');
    }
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

  showInspector(title: string, subtitle: string, rows: [string, string][], actions: { label: string; onClick: () => void; tone?: 'danger' | 'primary' }[], onClose: () => void): void {
    const el = this.el.inspector;
    el.innerHTML = '';
    el.classList.remove('hidden');
    el.append(
      h('div', { class: 'insp-head' }, h('div', {}, h('div', { class: 'insp-title' }, title), h('div', { class: 'insp-sub' }, subtitle)), h('button', { class: 'icon-btn small', 'aria-label': '關閉', onclick: onClose }, icon(ICONS.close))),
      h('dl', { class: 'insp-rows' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    );
    if (actions.length) el.append(h('div', { class: 'insp-actions' }, ...actions.map((a) => h('button', { class: `btn ${a.tone ?? ''}`, onclick: a.onClick }, a.label))));
  }

  hideInspector(): void {
    this.el.inspector.classList.add('hidden');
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
      h('h1', { id: 'welcome-title' }, 'MiniWorld 微縮鐵道星球'),
      h('p', { class: 'lead' }, '一顆掌心大小的星球上，散落著十幾座安靜的小村落。鋪一條鐵軌、蓋兩座車站、派出第一班小火車——村落會因為鐵路而慢慢長成城市。'),
      h(
        'ol',
        { class: 'steps' },
        h('li', {}, h('b', {}, '鋪軌'), '：點起點、再點終點，路線會自動避開急彎，遇海架橋、遇山挖隧道。'),
        h('li', {}, h('b', {}, '車站'), '：蓋在鐵軌上，兩格內的城鎮才會有旅客。'),
        h('li', {}, h('b', {}, '列車'), '：點一座車站發車，列車會在所有連通的車站間輪流往返、賺取車資。')
      ),
      h('p', { class: 'muted' }, '拖曳旋轉星球，滾輪或雙指縮放。沒有失敗、沒有時間壓力，慢慢玩就好。'),
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn primary', onclick: () => { close(); onStart(); } }, '開始建設'))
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
        row('1 – 6', '切換工具'),
        row('空白鍵', '暫停 / 繼續'),
        row('F', '跟拍下一列火車'),
        row('Esc / 右鍵', '取消目前操作')
      ),
      h('h3', {}, '小訣竅'),
      h(
        'ul',
        { class: 'tips' },
        h('li', {}, '有列車停靠的城鎮每天成長，旅客越多長得越快；人口 800 成為「鎮」、2,600 成為「市」。'),
        h('li', {}, '車資依旅程長度計算，長途路線比較賺錢。'),
        h('li', {}, '鐵軌不能急轉彎。分岔時，列車只會走平順的方向。'),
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
      h('p', { class: 'muted' }, '目前星球的進度會被取代（可以先從選單匯出存檔）。輸入朋友分享的種子，就能得到同一顆星球。'),
      input,
      h(
        'div',
        { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => close() }, '取消'),
        h('button', { class: 'btn primary', onclick: () => { close(); this.handlers.onNewPlanet(input.value.trim() || null); } }, '出發')
      )
    );
    close = this.modal(card);
    input.focus();
  }
}

const LOGO = `<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" fill="#3f9fc6"/><path d="M7.5 22c3-6 9-9.5 14.5-8.5 4.5.8 8 3.6 10.2 7.5-4.6 6.3-18.2 7.6-24.7 1z" fill="#94c46a"/><path d="M5 25.5c6 2.2 22 2.2 30 0" stroke="#c4553b" stroke-width="2.4" fill="none" stroke-linecap="round"/><circle cx="20" cy="20" r="16" fill="none" stroke="#1c2b45" stroke-opacity=".25"/></svg>`;
