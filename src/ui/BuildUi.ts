import type { BuildController, Preview } from '../build/BuildController';
import { CATEGORY_LABELS, CATEGORY_ORDER, facilitiesIn, needsPathAccess, type FacilityCategory } from '../build/catalog';
import { accessTiles } from '../build/footprint';
import { fmtMoney, type ParkBuildings, type Placement } from '../build/ParkBuildings';
import type { RoadNetwork } from '../build/RoadNetwork';
import type { Tile } from '../map/GridMap';
import { el, fmtSigned, type Hud } from './Hud';
import { PriceStepper } from './PriceStepper';

const TILE_KIND_LABEL: Record<Tile['kind'], string> = { grass: '草地', entrance: '園區入口' };

const CATEGORY_ICONS: Record<FacilityCategory, string> = {
  path: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20 9 4M21 20 15 4M12 6v2.5M12 11v2.5M12 16v3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  ride: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 3v14M5 10h14M7 5l10 10M17 5 7 15" stroke="currentColor" stroke-width="1"/><path d="M8 21l4-6 4 6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
  food: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11a8 5 0 0 1 16 0z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M3.5 14h17M5 17.5h14a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 17.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  service: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13h16M5 13v6M19 13v6M5 9h14v4H5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  scenery: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c3.5 0 6 2.6 6 5.6 0 3.1-2.7 5.4-6 5.4s-6-2.3-6-5.4C6 5.6 8.5 3 12 3z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 14v7M8.5 21h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
};

const ROTATE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12a7 7 0 1 1-2.05-4.95" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M19.5 3.5V8H15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const isCoarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const isCompact = () => typeof matchMedia === 'function' && matchMedia('(max-width: 640px), (max-height: 500px)').matches;

/** 選取遊客時顯示的資訊 */
export interface GuestInfo {
  readonly id: number;
  readonly state: string;
  readonly target: string;
  readonly visited: number;
  readonly goal: number;
  readonly note: string | null;
  /** 剩餘金額 */
  readonly money: number;
  /** 已搭乘遊樂設施次數 */
  readonly ridesTaken: number;
  /** 排隊／搭乘／使用服務設施的狀態說明（不在設施內時為 null） */
  readonly ride: string | null;
  /** M06：四項需求（0–100，越高越好） */
  readonly needs: readonly { readonly key: string; readonly label: string; readonly value: number }[];
  /** M06：滿意度（0–100） */
  readonly satisfaction: number;
  /** M06：近期想法（新到舊） */
  readonly thoughts: readonly { readonly text: string; readonly tone: 'good' | 'bad' | 'info' }[];
}

/** M06：選取商店／廁所／長椅時顯示的營運資料 */
export interface ServiceInfo {
  readonly kind: 'food' | 'restroom' | 'bench';
  readonly open: boolean;
  readonly status: string;
  readonly statusKey: string;
  /** 商品名稱（例：漢堡）與恢復效果說明（例：飽食度 +60） */
  readonly item: string;
  readonly effect: string;
  /** 每次服務秒數 */
  readonly duration: number;
  /** 售價、參考價與商品成本（廁所／長椅為 0） */
  readonly price: number;
  readonly reference: number;
  readonly unitCost: number;
  /** 目前售價下願意購買的遊客比例估計（0–1） */
  readonly share: number;
  readonly queue: number;
  readonly queueMax: number;
  readonly users: number;
  readonly capacity: number;
  /** 今日：使用（銷售）次數、收入、商品成本、淨額 */
  readonly today: { uses: number; revenue: number; cost: number; net: number };
  readonly connected: boolean;
  readonly lock: string | null;
  /** M07-A：廁所清潔度（0–100；其他設施為 null）與前往清潔中的員工 */
  readonly clean: number | null;
  readonly cleanBy: number | null;
}

/** M07-A：選取清潔人員時顯示的資訊 */
export interface StaffInfo {
  readonly id: number;
  readonly kind: string;
  readonly state: string;
  readonly task: string | null;
  readonly room: string;
  readonly jobsToday: number;
  readonly jobsTotal: number;
  readonly wage: number;
  readonly stranded: boolean;
  /** 職業 */
  readonly kindKey: 'janitor' | 'mechanic';
  /** 正在現場工作（清理／清空／清潔／保養／維修） */
  readonly working: boolean;
}

/** M07-A：垃圾桶資訊 */
export interface BinInfo {
  readonly fill: number;
  readonly capacity: number;
  readonly connected: boolean;
  /** 前往清空中的清潔人員（無則 null） */
  readonly reservedBy: number | null;
}

/** M07-A：員工休息室資訊 */
export interface StaffRoomInfo {
  readonly members: readonly { id: number; state: string }[];
  readonly capacity: number;
  readonly connected: boolean;
  readonly lock: string | null;
}

/** M07-A：清潔與員工資料來源（由 Game 實作） */
export interface CleaningUiSource {
  bin(id: number): BinInfo | null;
  room(id: number): StaffRoomInfo | null;
  selectedStaff(): StaffInfo | null;
  clearStaff(): void;
  openStaffPanel(): void;
}

/** 商店／服務設施資料來源（由 Game 實作） */
export interface ServiceUiSource {
  info(id: number): ServiceInfo | null;
  setOpen(id: number, open: boolean): void;
  /** 設定售價（只限商店），回傳實際套用的價格 */
  setPrice(id: number, price: number): number | null;
}

/** 選取遊樂設施時顯示的營運資料 */
export interface RideInfo {
  readonly open: boolean;
  readonly status: string;
  readonly statusKey: string;
  /** 目前票價與參考價格（預設票價） */
  readonly price: number;
  readonly reference: number;
  /** 每輪營運成本 */
  readonly runCost: number;
  /** 目前票價下願意搭乘的遊客比例估計（0–1） */
  readonly share: number;
  /** 今日營運：搭乘人次、運轉次數、收入、成本、淨額、平均載客率（無運轉時 null） */
  readonly today: { riders: number; runs: number; revenue: number; cost: number; net: number; load: number | null };
  readonly queue: number;
  readonly queueMax: number;
  readonly riders: number;
  readonly capacity: number;
  /** 本輪剩餘秒數（未運轉時 null） */
  readonly remaining: number | null;
  readonly served: number;
  readonly revenue: number;
  readonly connected: boolean;
  /** 不可移動／拆除的原因 */
  readonly lock: string | null;
  // —— M07-B：耐久度、故障與保養 ——
  readonly durability: number;
  readonly condition: string;
  readonly conditionKey: 'normal' | 'recommend' | 'need' | 'broken';
  readonly broken: boolean;
  readonly maintRequested: boolean;
  /** 預估費用（故障為維修費，否則保養費） */
  readonly cost: number;
  /** 技師已抵達：hold 等待乘客下乘、work 工作中（progress 0–1） */
  readonly service: { staffId: number; stage: 'hold' | 'work'; work: 'maint' | 'repair'; progress: number | null } | null;
  /** 已接下此工作（前往中或處理中）的技師 */
  readonly assigned: number | null;
  /** 已聘僱的技師人數 */
  readonly mechanics: number;
  /** 自動派遣門檻與故障門檻（%）、每輪消耗 */
  readonly autoAt: number;
  readonly brokenAt: number;
  readonly wear: number;
}

/** 遊樂設施營運資料來源（由 Game 實作） */
export interface RideUiSource {
  info(id: number): RideInfo | null;
  setOpen(id: number, open: boolean): void;
  /** 設定票價，回傳實際套用的價格 */
  setPrice(id: number, price: number): number | null;
  /** M07-B：玩家安排／取消保養 */
  requestMaintenance(id: number, on: boolean): void;
}

/** 遊客／營運提供給介面的資料（由 Game 實作） */
export interface GuestUiSource {
  /** 沒有選取時的園區提示（營運階段、警告）；null＝一般提示 */
  parkHint(): { text: string; tone: 'ok' | 'info' | 'warn' } | null;
  selected(): GuestInfo | null;
  clearSelection(): void;
}

interface Action {
  id: string;
  label: string;
  aria: string;
  tone?: 'primary' | 'danger' | 'plain';
  icon?: string;
  disabled?: boolean;
  run(): void;
}

/**
 * 建造介面：分類列、項目清單、情境列（地格／設施資訊、建造狀態與操作按鈕）、提示訊息。
 * 由 Game 在狀態改變時呼叫 render()。
 */
export class BuildUi {
  private readonly ctl: BuildController;
  private readonly buildings: ParkBuildings;
  private readonly network: RoadNetwork;
  private readonly money: () => number;
  private readonly dock: HTMLElement;
  private readonly tray: HTMLElement;
  private readonly context: HTMLElement;
  private readonly ctxTitle: HTMLElement;
  private readonly ctxMeta: HTMLElement;
  private readonly ctxStatus: HTMLElement;
  private readonly ctxDetail: HTMLElement;
  private readonly ctxActions: HTMLElement;
  private readonly toast: HTMLElement;
  private readonly tabs = new Map<FacilityCategory, HTMLButtonElement>();
  private openCategory: FacilityCategory | null = null;
  private actionsKey = '';
  private toastKey = '';
  private trayKey = '';
  private selectedTile: Tile | null = null;
  private guestSrc: GuestUiSource | null = null;
  private rideSrc: RideUiSource | null = null;
  private serviceSrc: ServiceUiSource | null = null;
  private cleanSrc: CleaningUiSource | null = null;
  private detailKey = '';
  private thoughtsKey = '';
  private detailUsed = false;
  private thoughtsUsed = false;
  private readonly ctxThoughts: HTMLElement;
  private readonly ridePrice: PriceStepper;
  private priceRideId: number | null = null;
  private readonly shopPrice: PriceStepper;
  private priceShopId: number | null = null;

  constructor(hud: Hud, ctl: BuildController, buildings: ParkBuildings, network: RoadNetwork, money: () => number) {
    this.ctl = ctl;
    this.buildings = buildings;
    this.network = network;
    this.money = money;

    // 情境列（沿用 M01 的 .tile-info 樣式與位置）
    this.context = el('div', 'tile-info context-bar panel');
    this.context.setAttribute('aria-live', 'polite');
    const main = el('div', 'ctx-main');
    this.ctxTitle = el('span', 'ctx-title');
    this.ctxMeta = el('span', 'ctx-meta');
    this.ctxStatus = el('div', 'ctx-status');
    this.ctxDetail = el('dl', 'ctx-detail');
    this.ctxDetail.hidden = true;
    const head = el('div', 'ctx-head');
    // 遊樂設施票價（只在檢視遊樂設施時顯示）
    this.ridePrice = new PriceStepper({
      label: '票價',
      aria: '設施票價',
      min: 0,
      max: 100,
      onChange: (v) => {
        if (this.priceRideId === null || !this.rideSrc) return null;
        const p = this.rideSrc.setPrice(this.priceRideId, v);
        this.refreshContext();
        return p;
      },
    });
    this.ridePrice.root.hidden = true;
    // 商店售價（只在檢視商店時顯示）
    this.shopPrice = new PriceStepper({
      label: '售價',
      aria: '商品售價',
      min: 0,
      max: 100,
      onChange: (v) => {
        if (this.priceShopId === null || !this.serviceSrc) return null;
        const p = this.serviceSrc.setPrice(this.priceShopId, v);
        this.refreshContext();
        return p;
      },
    });
    this.shopPrice.root.hidden = true;
    this.shopPrice.root.dataset.price = 'shop';
    this.ctxThoughts = el('ul', 'ctx-thoughts');
    this.ctxThoughts.setAttribute('aria-label', '近期想法');
    this.ctxThoughts.hidden = true;
    head.append(this.ctxTitle, this.ctxMeta, this.ridePrice.root, this.shopPrice.root);
    main.append(head, this.ctxDetail, this.ctxThoughts, this.ctxStatus);
    this.ctxActions = el('div', 'ctx-actions');
    this.context.append(main, this.ctxActions);

    // 項目清單
    this.tray = el('div', 'build-tray panel');
    this.tray.setAttribute('role', 'listbox');
    this.tray.setAttribute('aria-label', '建造項目');
    this.tray.hidden = true;

    // 分類列
    this.dock = el('nav', 'build-dock panel');
    this.dock.setAttribute('aria-label', '建造選單');
    for (const cat of CATEGORY_ORDER) {
      const b = el('button', 'dock-btn', `${CATEGORY_ICONS[cat]}<span class="dock-label">${CATEGORY_LABELS[cat]}</span>`) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.category = cat;
      b.setAttribute('aria-label', CATEGORY_LABELS[cat]);
      b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', () => this.toggleCategory(cat));
      this.dock.append(b);
      this.tabs.set(cat, b);
    }

    this.toast = el('div', 'build-toast');
    this.toast.setAttribute('role', 'status');
    this.toast.hidden = true;

    hud.bottom.prepend(this.context, this.tray);
    hud.bottomRow.prepend(this.dock);
    hud.root.append(this.toast);
    this.render();
  }

  setGuestSource(src: GuestUiSource): void {
    this.guestSrc = src;
    this.render();
  }

  setRideSource(src: RideUiSource): void {
    this.rideSrc = src;
    this.render();
  }

  setCleaningSource(src: CleaningUiSource): void {
    this.cleanSrc = src;
    this.render();
  }

  setServiceSource(src: ServiceUiSource): void {
    this.serviceSrc = src;
    this.render();
  }

  /** 只更新情境列（例如選取中的遊客狀態變化），不重建清單 */
  refreshContext(): void {
    this.renderContext();
    this.renderToast();
  }

  setSelectedTile(tile: Tile | null): void {
    this.selectedTile = tile;
    this.render();
  }

  /** 關閉項目清單（例如鏡頭操作或按 Esc 時） */
  closeTray(): void {
    this.openCategory = null;
    this.renderTray();
  }

  private toggleCategory(cat: FacilityCategory): void {
    this.openCategory = this.openCategory === cat ? null : cat;
    this.renderTray();
  }

  private renderTray(): void {
    for (const [cat, b] of this.tabs) {
      const open = this.openCategory === cat;
      b.setAttribute('aria-expanded', String(open));
      const t = this.ctl.state;
      const activeCat = t.kind === 'place' || t.kind === 'path' ? t.def.category : null;
      b.classList.toggle('active', activeCat === cat);
    }
    const cat = this.openCategory;
    this.tray.hidden = cat === null;
    if (cat === null) {
      this.trayKey = '';
      return;
    }
    const t = this.ctl.state;
    const activeId = t.kind === 'place' || t.kind === 'path' ? t.def.id : null;
    const money = this.money();
    // 內容不變時不重建（建造狀態常因營運更新而通知；重建會讓正在點擊的按鈕被替換）
    const key = `${cat}|${activeId}|${facilitiesIn(cat).map((d) => (d.cost > money ? 0 : 1)).join('')}`;
    if (key === this.trayKey) return;
    this.trayKey = key;
    this.tray.replaceChildren(
      el('div', 'tray-title', CATEGORY_LABELS[cat]),
      ...facilitiesIn(cat).map((def) => {
        const b = el(
          'button',
          `tray-item${def.cost > money ? ' unaffordable' : ''}`,
          `<span class="item-name">${def.name}</span><span class="item-meta"><span class="item-price">${fmtMoney(def.cost)}${def.isPath ? '／格' : ''}</span><span class="item-size">${def.size.w}×${def.size.d}</span></span>`,
        ) as HTMLButtonElement;
        b.type = 'button';
        b.dataset.facility = def.id;
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String(activeId === def.id));
        b.setAttribute('aria-label', `${def.name}，${fmtMoney(def.cost)}${def.isPath ? '每格' : ''}，占地 ${def.size.w}×${def.size.d}`);
        b.addEventListener('click', () => {
          this.ctl.selectFacility(def.id);
          if (isCompact()) this.closeTray();
        });
        return b;
      }),
    );
  }

  render(): void {
    this.renderTray();
    this.renderContext();
    this.renderToast();
  }

  private renderToast(): void {
    const n = this.ctl.notice;
    const key = n ? `${n.tone}:${n.text}` : '';
    if (key === this.toastKey) return;
    this.toastKey = key;
    this.toast.hidden = !n;
    if (n) {
      this.toast.textContent = n.text;
      this.toast.className = `build-toast tone-${n.tone}`;
    }
  }

  private setActions(actions: Action[]): void {
    const key = actions.map((a) => `${a.id}|${a.label}|${a.disabled ? 1 : 0}`).join(',');
    if (key === this.actionsKey) {
      // 僅更新回呼（避免重建按鈕造成點擊遺失）
      actions.forEach((a, i) => ((this.ctxActions.children[i] as HTMLButtonElement & { _run?: () => void })._run = a.run));
      return;
    }
    this.actionsKey = key;
    this.ctxActions.replaceChildren(
      ...actions.map((a) => {
        const b = el('button', `ctx-btn tone-${a.tone ?? 'plain'}`, `${a.icon ?? ''}<span>${a.label}</span>`) as HTMLButtonElement & { _run?: () => void };
        b.type = 'button';
        b.dataset.action = a.id;
        b.setAttribute('aria-label', a.aria);
        b.disabled = !!a.disabled;
        b._run = a.run;
        b.addEventListener('click', () => b._run?.());
        return b;
      }),
    );
  }

  private status(text: string, tone: 'ok' | 'error' | 'info' | 'warn' = 'info'): void {
    this.ctxStatus.textContent = text;
    this.ctxStatus.className = `ctx-status tone-${tone}`;
    this.ctxStatus.hidden = !text;
  }

  /** 數據格（設施營運／遊客資訊）；第 4 欄為 0–100 時顯示量條。內容不變時不重建 DOM */
  private detail(rows: [string, string, (string | undefined)?, number?][]): void {
    const key = rows.map((r) => r.join('|')).join(',');
    this.detailUsed = rows.length > 0;
    if (key === this.detailKey) return;
    this.detailKey = key;
    this.ctxDetail.hidden = rows.length === 0;
    this.ctxDetail.classList.toggle('meters', rows.some((r) => r[3] !== undefined));
    this.ctxDetail.replaceChildren(
      ...rows.map(([k, v, cls, bar]) => {
        const d = el('div', `d-item${cls ? ` ${cls}` : ''}${bar !== undefined ? ' d-meter' : ''}`);
        const dd = el('dd', 'd-v');
        dd.textContent = v;
        d.append(el('dt', 'd-k', k), dd);
        if (bar !== undefined) {
          const m = el('span', 'd-bar');
          m.setAttribute('aria-hidden', 'true');
          const f = el('span', 'd-fill');
          f.style.width = `${Math.max(0, Math.min(100, bar))}%`;
          m.append(f);
          d.append(m);
        }
        return d;
      }),
    );
  }

  /** 遊客近期想法；內容不變時不重建 DOM */
  private thoughts(list: readonly { text: string; tone: string }[]): void {
    const key = list.map((t) => `${t.tone}:${t.text}`).join('|');
    this.thoughtsUsed = list.length > 0;
    if (key === this.thoughtsKey) return;
    this.thoughtsKey = key;
    this.ctxThoughts.hidden = list.length === 0;
    this.ctxThoughts.replaceChildren(
      ...list.map((t) => {
        const li = el('li', `thought tone-${t.tone}`);
        li.textContent = `「${t.text}」`;
        return li;
      }),
    );
  }

  private meta(parts: string[]): void {
    this.ctxMeta.replaceChildren(...parts.map((p) => el('span', 'ctx-chip', p)));
  }

  private renderContext(): void {
    this.detailUsed = false;
    this.thoughtsUsed = false;
    this.renderContextBody();
    // 未使用的區塊清空（先畫後清，避免同一內容每次刷新都重建 DOM）
    if (!this.detailUsed) this.detail([]);
    if (!this.thoughtsUsed) this.thoughts([]);
  }

  private renderContextBody(): void {
    const t = this.ctl.state;
    const coarse = isCoarse();
    this.context.classList.remove('empty');
    this.context.dataset.mode = t.kind;
    this.ridePrice.root.hidden = true;
    this.shopPrice.root.hidden = true;
    if (t.kind === 'place' || t.kind === 'move') {
      const pv = this.ctl.preview();
      const def = t.kind === 'place' ? t.def : this.buildings.get(t.id)?.def;
      if (!def) return;
      const s = t.rot % 2 === 0 ? def.size : { w: def.size.d, d: def.size.w };
      this.ctxTitle.textContent = t.kind === 'move' ? `移動：${def.name}` : def.name;
      const facing = needsPathAccess(def) ? [`入口朝${['南', '西', '北', '東'][t.rot]}`] : [];
      this.meta([t.kind === 'move' ? '移動不收費' : fmtMoney(def.cost), `${s.w}×${s.d}`, ...facing]);
      this.facilityStatus(pv, coarse, t.kind === 'move');
      this.setActions([
        { id: 'rotate', label: '旋轉', aria: '旋轉 90 度', icon: ROTATE_ICON, run: () => this.ctl.rotate() },
        { id: 'confirm', label: t.kind === 'move' ? '確認移動' : '確認', aria: t.kind === 'move' ? '確認移動' : '確認建造', tone: 'primary', disabled: !(pv?.kind === 'facility' && pv.check.ok), run: () => this.ctl.confirm() },
        { id: 'cancel', label: '取消', aria: t.kind === 'move' ? '取消移動' : '取消建造', run: () => this.ctl.cancel() },
      ]);
      return;
    }
    if (t.kind === 'path') {
      const pv = this.ctl.preview();
      this.ctxTitle.textContent = t.def.name;
      this.meta([`${fmtMoney(t.def.cost)}／格`, '1×1']);
      if (pv?.kind === 'path') {
        const blocked = pv.plan.cells.filter((c) => c.status === 'blocked').length;
        const parts = [`新增 ${pv.plan.newCount} 格・${fmtMoney(pv.plan.cost)}`];
        if (blocked) parts.push(`${blocked} 格無法鋪設`);
        if (!pv.plan.affordable) this.status(`✗ 資金不足（需要 ${fmtMoney(pv.plan.cost)}）`, 'error');
        else if (pv.plan.newCount === 0) this.status(blocked ? '✗ 此處無法鋪設道路' : '此處已有道路', blocked ? 'error' : 'info');
        else this.status(`✓ ${parts.join('，')}${coarse ? '' : '・按住左鍵拖曳可連續鋪設'}`, blocked ? 'warn' : 'ok');
      } else {
        this.status(coarse ? '點選起點，再點選終點後按「確認」' : '按住左鍵拖曳連續鋪設（Esc 取消）');
      }
      const loose = this.network.disconnectedRoadCount;
      if (loose && pv?.kind !== 'path') this.status(`⚠ ${loose} 格道路尚未連通園區入口`, 'warn');
      this.setActions([
        { id: 'confirm', label: '確認鋪設', aria: '確認鋪設道路', tone: 'primary', disabled: !(pv?.kind === 'path' && pv.plan.newCount > 0 && pv.plan.affordable), run: () => this.ctl.confirm() },
        { id: 'cancel', label: '完成', aria: '結束鋪設道路', run: () => this.ctl.cancel() },
      ]);
      return;
    }
    if (t.kind === 'inspect') {
      const p = this.buildings.get(t.id);
      if (!p) return;
      this.renderInspect(p, t.confirmDemolish);
      return;
    }
    // 選取中的清潔人員
    const staff = this.cleanSrc?.selectedStaff() ?? null;
    if (staff) {
      this.renderStaff(staff);
      return;
    }
    // 選取中的遊客
    const guest = this.guestSrc?.selected() ?? null;
    if (guest) {
      this.renderGuest(guest);
      return;
    }
    // 一般檢視：地格資訊
    const tile = this.selectedTile;
    this.setActions([]);
    if (!tile) {
      this.context.classList.add('empty');
      this.ctxTitle.textContent = '';
      this.meta([]);
      const bad = this.network.disconnectedFacilities.length;
      const hint = this.guestSrc?.parkHint() ?? null;
      if (hint && hint.tone === 'warn') this.status(hint.text, 'warn');
      else if (bad) this.status(`⚠ ${bad} 項設施未連接道路`, 'warn');
      else if (hint) this.status(hint.text, hint.tone);
      else this.status(coarse ? '點選地格查看座標，或從建造選單選擇項目' : '點選地格查看座標，或從下方建造選單選擇項目', 'info');
      this.ctxStatus.classList.add('tile-hint');
      return;
    }
    this.ctxTitle.innerHTML = `<span class="tile-title">地格</span> <span class="tile-coord" data-x="${tile.x}" data-z="${tile.z}">(${tile.x}, ${tile.z})</span>`;
    const entrance = tile.kind === 'entrance';
    this.meta([TILE_KIND_LABEL[tile.kind], tile.buildable ? '可建造' : '不可建造']);
    this.ctxMeta.lastElementChild?.classList.add(tile.buildable ? 'ok' : 'no');
    const bad = this.network.disconnectedFacilities.length;
    if (entrance) this.status('園區入口：可在營運面板設定門票（不可移動或拆除）', 'info');
    else if (this.buildings.isApron(tile.x, tile.z)) this.status('入口通道：僅能鋪設道路', 'info');
    else if (bad) this.status(`⚠ ${bad} 項設施未連接道路`, 'warn');
    else this.status('', 'info');
  }

  private renderGuest(g: GuestInfo): void {
    this.context.dataset.mode = 'guest';
    this.ctxTitle.textContent = `遊客 #${g.id}`;
    this.meta([g.state, `已參觀 ${g.visited}／${g.goal}`, `已搭乘 ${g.ridesTaken} 次`, `剩餘 ${fmtMoney(g.money)}`]);
    const tone = (v: number) => (v < 20 ? 'warn' : v < 40 ? 'low' : undefined);
    this.detail([
      ...g.needs.map((n): [string, string, string | undefined, number] => [n.label, String(Math.round(n.value)), tone(n.value), n.value]),
      ['滿意度', String(Math.round(g.satisfaction)), g.satisfaction < 25 ? 'warn' : g.satisfaction >= 70 ? 'ok' : undefined, g.satisfaction],
    ]);
    this.thoughts(g.thoughts.slice(0, isCompact() ? 2 : 3));
    const where = g.ride ?? `目標：${g.target}`;
    this.status(`${where}${g.note ? `・${g.note}` : ''}`, g.note ? 'warn' : 'info');
    this.setActions([{ id: 'close-guest', label: '關閉', aria: '關閉遊客資訊', run: () => this.guestSrc?.clearSelection() }]);
  }

  private renderStaff(s: StaffInfo): void {
    this.context.dataset.mode = 'staff';
    this.ctxTitle.textContent = `${s.kind} #${s.id}`;
    this.meta([s.state, s.room, `薪資 ${fmtMoney(s.wage)}／日`]);
    this.detail([
      ['目前工作', s.task ?? '無'],
      ['今日完成', `${s.jobsToday} 項`],
      ['累計完成', `${s.jobsTotal} 項`],
    ]);
    if (s.stranded) this.status('⚠ 所在位置或休息室門口沒有可行走道路：原地待命，修復道路後會重新出發', 'warn');
    else
      this.status(
        s.task
          ? s.working
            ? s.kindKey === 'mechanic'
              ? '工作中：暫停新登乘，乘客下乘後保養／維修，完成時扣費並恢復營運'
              : '工作中：完成後立即尋找下一項工作'
            : '沿道路前往工作地點（不穿越建築與草地）'
          : s.kindKey === 'mechanic'
            ? '沒有需要保養或維修的設施：返回休息室待命'
            : '沒有待處理的清潔工作：返回休息室待命',
        s.task ? 'ok' : 'info',
      );
    this.setActions([
      { id: 'open-staff', label: '員工管理', aria: '開啟員工管理', run: () => this.cleanSrc?.openStaffPanel() },
      { id: 'close-staff', label: '關閉', aria: '關閉員工資訊', run: () => this.cleanSrc?.clearStaff() },
    ]);
  }

  /** M07-A：垃圾桶（容量與使用量）與員工休息室（隸屬員工） */
  private renderCleaningFacility(p: Placement, refund: number): boolean {
    const bin = this.cleanSrc?.bin(p.id) ?? null;
    const room = bin ? null : (this.cleanSrc?.room(p.id) ?? null);
    if (!bin && !room) return false;
    const actions: Action[] = [];
    if (bin) {
      this.context.dataset.mode = 'bin';
      const full = bin.fill >= bin.capacity;
      const near = bin.fill >= bin.capacity * 0.75;
      this.meta([full ? '已滿' : near ? '接近滿載' : '使用中', `容量 ${bin.capacity}`]);
      this.ctxMeta.firstElementChild?.classList.add('ride-status', `st-${full ? 'full' : near ? 'warn' : 'open'}`);
      const pctv = Math.round((bin.fill / bin.capacity) * 100);
      this.detail([
        ['使用量', `${bin.fill}／${bin.capacity}`, full ? 'warn' : near ? 'low' : undefined, pctv],
        ['道路', bin.connected ? '已連接' : '未連接', bin.connected ? 'ok' : 'warn'],
        ['員工', bin.reservedBy !== null ? `#${bin.reservedBy} 前往` : '—'],
      ]);
      if (!bin.connected) this.status('⚠ 未連接道路：遊客與清潔人員無法使用，請在藍色箭頭處鋪設道路', 'warn');
      else if (full) this.status('⚠ 垃圾桶已滿：遊客會把垃圾丟在道路上，附近遊客會不滿；聘僱清潔人員清空', 'warn');
      else this.status('遊客購買餐飲後會把垃圾丟進 3 格內可抵達的垃圾桶', 'ok');
    } else if (room) {
      this.context.dataset.mode = 'staff-room';
      this.meta([`員工 ${room.members.length}／${room.capacity}`]);
      this.detail([
        ['員工', `${room.members.length}／${room.capacity} 人`],
        ['道路', room.connected ? '已連接' : '未連接', room.connected ? 'ok' : 'warn'],
        ...room.members.slice(0, 4).map((m): [string, string] => [`#${m.id}`, m.state]),
      ]);
      if (!room.connected) this.status('⚠ 入口未連接道路：清潔人員無法出勤，請在藍色箭頭處鋪設道路', 'warn');
      else if (room.lock) this.status(`⚠ ${room.lock}`, 'warn');
      else this.status('清潔人員開園時從這裡出發，沒有工作時返回待命', 'ok');
      actions.push({ id: 'open-staff', label: '員工管理', aria: '開啟員工管理', run: () => this.cleanSrc?.openStaffPanel() });
    }
    this.setActions([
      ...actions,
      { id: 'move', label: '移動', aria: '移動設施', run: () => this.ctl.startMove() },
      { id: 'demolish', label: `拆除 +${fmtMoney(refund)}`, aria: room?.lock ? `拆除（${room.lock}）` : '拆除', tone: 'danger', run: () => this.ctl.requestDemolish() },
      { id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() },
    ]);
    return true;
  }

  private facilityStatus(pv: Preview | null, coarse: boolean, moving: boolean): void {
    if (!pv || pv.kind !== 'facility') {
      this.status(coarse ? '點選地面選擇位置' : '移動游標選擇位置');
      return;
    }
    if (!pv.check.ok) {
      this.status(`✗ ${pv.check.reason}`, 'error');
      return;
    }
    const connected = !needsPathAccess(pv.def) || accessTiles(pv.def, pv.x, pv.z, pv.rot).some((a) => a.kind === 'entrance' && this.network.isConnected(a.tile.x, a.tile.z));
    const how = coarse ? '按「確認」' : '點擊';
    const base = moving ? `✓ 可以移動到此處，${how}完成` : `✓ 可以建造，${how}${coarse ? '建造' : '放置（R 旋轉）'}`;
    if (!connected) this.status(`${base}・入口尚未連接道路（可先建造）`, 'warn');
    else this.status(base, 'ok');
  }

  /** 遊樂設施營運面板：狀態、票價設定、排隊、搭乘、剩餘時間、今日收支與載客率、累計接待與收入、道路連接，以及開放／停止營運 */
  private renderRide(p: Placement, r: RideInfo, refund: number): void {
    this.context.dataset.mode = 'ride';
    this.meta([r.status]);
    const chip = this.ctxMeta.firstElementChild;
    chip?.classList.add('ride-status', `st-${r.statusKey}`);
    this.priceRideId = p.id;
    this.ridePrice.root.hidden = false;
    this.ridePrice.set(r.price);
    this.ridePrice.root.title = `參考價 ${fmtMoney(r.reference)}；每輪營運成本 ${fmtMoney(r.runCost)}；調價只影響之後排隊的遊客`;
    const t = r.today;
    const d = Math.round(r.durability * 10) / 10;
    const durTone = r.conditionKey === 'broken' || r.conditionKey === 'need' ? 'warn' : r.conditionKey === 'recommend' ? 'low' : 'ok';
    const work = r.service?.work === 'repair' || r.broken ? '維修' : '保養';
    const svcText = r.service
      ? r.service.stage === 'work'
        ? `#${r.service.staffId} ${work}中 ${Math.round((r.service.progress ?? 0) * 100)}%`
        : `#${r.service.staffId} 等待乘客下乘`
      : r.assigned !== null
        ? `#${r.assigned} 前往・預估 ${fmtMoney(r.cost)}`
        : r.broken
          ? `故障・維修費 ${fmtMoney(r.cost)}`
          : r.maintRequested || r.durability <= r.autoAt
            ? `待保養・保養費 ${fmtMoney(r.cost)}${r.maintRequested ? '（已安排）' : ''}`
            : `正常・保養費 ${fmtMoney(r.cost)}`;
    this.detail([
      ['耐久度', `${d}%・${r.condition}`, durTone, r.durability],
      ['維修', svcText, r.service ? 'ok' : r.broken ? 'warn' : undefined],
      ['排隊', `${r.queue}／${r.queueMax}`, r.queue >= r.queueMax ? 'warn' : undefined],
      ['搭乘', `${r.riders}／${r.capacity}`],
      ['剩餘', r.remaining === null ? '—' : `${Math.ceil(r.remaining)} 秒`],
      ['道路', r.connected ? '已連接' : '未連接', r.connected ? 'ok' : 'warn'],
      ['今日', `${t.riders} 人・${t.runs} 輪`],
      ['收入', fmtMoney(t.revenue)],
      ['成本', fmtMoney(t.cost)],
      ['淨額', fmtSigned(t.net), t.net < 0 ? 'warn' : t.net > 0 ? 'ok' : undefined],
      ['載客率', t.load === null ? '無資料' : `${Math.round(t.load * 100)}%`],
      ['累計', `${r.served} 人・${fmtMoney(r.revenue)}`],
    ]);
    if (r.service) {
      if (r.service.stage === 'work') this.status(`${work}中：維修技師 #${r.service.staffId} 工作中，完成後扣 ${fmtMoney(r.cost)} 並恢復 100%（期間不能移動或拆除）`, 'info');
      else this.status(`維修技師 #${r.service.staffId} 已抵達：暫停新登乘，未付款的排隊遊客離開，乘客完成本輪後開始${work}`, 'info');
    } else if (r.broken)
      this.status(
        r.mechanics
          ? `⚠ 設施故障：不接受遊客；維修技師${r.assigned !== null ? ` #${r.assigned} 正在前往` : '會優先前往'}維修（${fmtMoney(r.cost)}）`
          : `⚠ 設施故障：不接受遊客，不會自行恢復；請在「員工」面板聘僱維修技師`,
        'warn',
      );
    else if (r.lock) this.status('⚠ 設施內有遊客，暫不可移動或拆除（請先停止營運，等待遊客離開）', 'warn');
    else if (!r.connected) this.status('⚠ 未連接道路：遊客無法前往，請在藍色箭頭處鋪設道路並連通園區入口', 'warn');
    else if (r.conditionKey === 'need')
      this.status(`⚠ 需要保養：耐久度 ${d}%，每輪 −${r.wear}%，降到 ${r.brokenAt}% 以下會故障${r.mechanics ? '' : '（需要聘僱維修技師）'}`, 'warn');
    else if (!r.open) this.status('已停止營運：不接受新遊客', 'info');
    else if (r.conditionKey === 'recommend' && !r.mechanics) this.status(`建議保養：耐久度 ${d}%（≤ ${r.autoAt}% 時維修技師會自動前往；尚未聘僱技師）`, 'warn');
    else if (r.share <= 0) this.status(`票價遠高於參考價 ${fmtMoney(r.reference)}：沒有遊客願意搭乘`, 'warn');
    else if (r.share < 0.6) this.status(`票價偏高：約 ${Math.round(r.share * 100)}% 遊客願意搭乘（參考價 ${fmtMoney(r.reference)}）`, 'warn');
    else this.status(`營運中：排隊時鎖定票價、登乘時付款；每輪成本 ${fmtMoney(r.runCost)}`, 'ok');
    const maint: Action[] = r.broken || r.service
      ? []
      : r.maintRequested
        ? [{ id: 'ride-maint-cancel', label: '取消保養', aria: '取消安排此設施的保養', run: () => this.rideSrc?.requestMaintenance(p.id, false) }]
        : [
            {
              id: 'ride-maint',
              label: '安排保養',
              aria: r.durability >= 100 ? '安排保養（耐久度已滿，不需要保養）' : `安排維修技師保養此設施（${fmtMoney(r.cost)}）`,
              disabled: r.durability >= 100,
              run: () => this.rideSrc?.requestMaintenance(p.id, true),
            },
          ];
    this.setActions([
      r.open
        ? { id: 'ride-close', label: '停止營運', aria: '停止營運此設施', run: () => this.rideSrc?.setOpen(p.id, false) }
        : { id: 'ride-open', label: '開放營運', aria: '開放營運此設施', tone: 'primary', run: () => this.rideSrc?.setOpen(p.id, true) },
      ...maint,
      { id: 'move', label: '移動', aria: r.lock ? `移動設施（${r.lock}）` : '移動設施', run: () => this.ctl.startMove() },
      { id: 'demolish', label: `拆除 +${fmtMoney(refund)}`, aria: r.lock ? `拆除（${r.lock}）` : '拆除', tone: 'danger', run: () => this.ctl.requestDemolish() },
      { id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() },
    ]);
  }

  /** M06：商店／廁所／長椅面板：狀態、售價（商店）、商品成本、排隊、使用人數與容量、今日銷售與收支、開放／停止營運 */
  private renderService(p: Placement, s: ServiceInfo, refund: number): void {
    this.context.dataset.mode = 'service';
    this.meta([s.status]);
    this.ctxMeta.firstElementChild?.classList.add('ride-status', `st-${s.statusKey}`);
    const shop = s.kind === 'food';
    if (shop) {
      this.priceShopId = p.id;
      this.shopPrice.root.hidden = false;
      this.shopPrice.set(s.price);
      this.shopPrice.root.title = `參考價 ${fmtMoney(s.reference)}；商品成本 ${fmtMoney(s.unitCost)}／份；調價只影響之後排隊的遊客`;
    }
    const t = s.today;
    const use = s.kind === 'bench' ? '休息' : s.kind === 'restroom' ? '使用' : '服務';
    const rows: [string, string, string?][] = [
      [use, `${s.users}／${s.capacity}`, s.users >= s.capacity ? 'warn' : undefined],
      ...(s.queueMax > 0 ? [['排隊', `${s.queue}／${s.queueMax}`, s.queue >= s.queueMax ? 'warn' : undefined] as [string, string, string?]] : []),
      ['效果', `${s.effect}・${s.duration} 秒`],
      ['道路', s.connected ? '已連接' : '未連接', s.connected ? 'ok' : 'warn'],
    ];
    if (shop) {
      rows.push(
        ['成本', `${fmtMoney(s.unitCost)}／份`],
        ['今日', `售出 ${t.uses} 份`],
        ['收入', fmtMoney(t.revenue)],
        ['商品成本', fmtMoney(t.cost)],
        ['淨額', fmtSigned(t.net), t.net < 0 ? 'warn' : t.net > 0 ? 'ok' : undefined],
      );
    } else {
      rows.push(['今日', `${t.uses} 人次`], ['費用', '免費']);
    }
    const meter: [string, string, string?, number?][] = rows;
    if (s.clean !== null) {
      const c = Math.round(s.clean);
      meter.splice(1, 0, ['清潔度', `${c}／100${c < 20 ? '・嚴重髒污' : c < 50 ? '・需要清潔' : ''}`, c < 20 ? 'warn' : c < 50 ? 'low' : 'ok', c]);
      if (s.cleanBy !== null) meter.push(['員工', `#${s.cleanBy} ${s.statusKey === 'cleaning' ? '清潔中' : '前往'}`]);
    }
    this.detail(meter);
    if (s.lock) this.status('⚠ 設施內有遊客，暫不可移動或拆除（請先停止營運，等待遊客離開）', 'warn');
    else if (!s.connected) this.status('⚠ 未連接道路：遊客無法前往，請在藍色箭頭處鋪設道路並連通園區入口', 'warn');
    else if (!s.open) this.status('已停止營運：不接受新遊客', 'info');
    else if (shop && s.share <= 0) this.status(`售價遠高於參考價 ${fmtMoney(s.reference)}：沒有遊客願意購買`, 'warn');
    else if (shop && s.share < 0.6) this.status(`售價偏高：約 ${Math.round(s.share * 100)}% 遊客願意購買（參考價 ${fmtMoney(s.reference)}）`, 'warn');
    else if (s.statusKey === 'cleaning') this.status('清潔中：暫停接受新遊客，目前使用者完成後開始清潔', 'info');
    else if (s.clean !== null && s.clean < 20) this.status('⚠ 廁所嚴重髒污：遊客會改用其他廁所，使用後滿意度大幅下降；需要清潔人員', 'warn');
    else if (s.clean !== null && s.clean < 50) this.status('廁所需要清潔：使用後滿意度下降；清潔人員有空時會前來清潔', 'warn');
    else if (shop) this.status(`販售${s.item}：排隊時鎖定售價、完成購買時付款；每份成本 ${fmtMoney(s.unitCost)}`, 'ok');
    else this.status(s.kind === 'bench' ? '免費：體力不足的遊客會坐下休息' : '免費：需要如廁的遊客會前來使用', 'ok');
    this.setActions([
      s.open
        ? { id: 'service-close', label: '停止營運', aria: '停止營運此設施', run: () => this.serviceSrc?.setOpen(p.id, false) }
        : { id: 'service-open', label: '開放營運', aria: '開放營運此設施', tone: 'primary', run: () => this.serviceSrc?.setOpen(p.id, true) },
      { id: 'move', label: '移動', aria: s.lock ? `移動設施（${s.lock}）` : '移動設施', run: () => this.ctl.startMove() },
      { id: 'demolish', label: `拆除 +${fmtMoney(refund)}`, aria: s.lock ? `拆除（${s.lock}）` : '拆除', tone: 'danger', run: () => this.ctl.requestDemolish() },
      { id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() },
    ]);
  }

  private renderInspect(p: Placement, confirmDemolish: boolean): void {
    const refund = this.buildings.refundFor(p);
    const s = p.rot % 2 === 0 ? p.def.size : { w: p.def.size.d, d: p.def.size.w };
    this.ctxTitle.textContent = p.def.name;
    const ride = this.rideSrc?.info(p.id) ?? null;
    if (ride && !confirmDemolish) {
      this.renderRide(p, ride, refund);
      return;
    }
    const svc = this.serviceSrc?.info(p.id) ?? null;
    if (svc && !confirmDemolish) {
      this.renderService(p, svc, refund);
      return;
    }
    if (!confirmDemolish && this.renderCleaningFacility(p, refund)) return;
    this.detail([]);
    this.meta([CATEGORY_LABELS[p.def.category], `${s.w}×${s.d}`, `建造費 ${fmtMoney(p.paid)}`]);
    if (confirmDemolish) {
      this.status(`確定拆除？將退還 ${fmtMoney(refund)}（建造費 50%）`, 'warn');
      this.setActions([
        { id: 'demolish-confirm', label: `確認拆除 +${fmtMoney(refund)}`, aria: '確認拆除', tone: 'danger', run: () => this.ctl.confirmDemolish() },
        { id: 'demolish-cancel', label: '取消', aria: '取消拆除', run: () => this.ctl.cancel() },
      ]);
      return;
    }
    if (p.def.isPath) {
      const ok = this.network.isConnected(p.x, p.z);
      this.status(ok ? '✓ 已連通園區入口' : '⚠ 尚未連通園區入口', ok ? 'ok' : 'warn');
    } else if (!needsPathAccess(p.def)) {
      this.status('景觀裝飾不需要連接道路', 'info');
    } else {
      const ok = this.network.isFacilityConnected(p);
      this.status(ok ? '✓ 已連接道路' : '⚠ 未連接道路：請在藍色箭頭處鋪設道路並連通園區入口', ok ? 'ok' : 'warn');
    }
    this.setActions([
      ...(p.def.isPath ? [] : [{ id: 'move', label: '移動', aria: '移動設施', run: () => this.ctl.startMove() } as Action]),
      { id: 'demolish', label: `拆除 +${fmtMoney(refund)}`, aria: '拆除', tone: 'danger', run: () => this.ctl.requestDemolish() },
      { id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() },
    ]);
  }
}
