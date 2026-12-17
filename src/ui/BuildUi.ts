import type { CoasterInfo } from '../rides/coaster/coasterInfo';
import type { BuildController, Preview } from '../build/BuildController';
import { CATEGORY_LABELS, CATEGORY_ORDER, facilitiesIn, needsPathAccess, RIDE_GROUP_LABELS, RIDE_GROUP_ORDER, unlockLevel, type FacilityCategory, type FacilityDef, type RideGroup } from '../build/catalog';
import { DISPATCH_RULES, RIDE_SPECS, type MaxWait, type MinLoad } from '../rides/rideConfig';
import { QUEUE_PATH_RULES } from '../rides/queuePath';
import { accessTiles } from '../build/footprint';
import { fmtMoney, type ParkBuildings, type Placement } from '../build/ParkBuildings';
import type { RoadNetwork } from '../build/RoadNetwork';
import type { Tile } from '../map/GridMap';
import { el, fmtSigned, type Hud } from './Hud';
import { PriceStepper } from './PriceStepper';
import type { SkinInfo, UpgradeInfo } from '../economy/ParkOps';
import { UPGRADE_TRACKS, type RideSkin, type UpgradeTrack } from '../rides/rideUpgrades';
import { BLUEPRINTS, isCoasterModel } from '../rides/coaster/blueprints';
import { buildCoaster } from '../rides/coaster/coaster';
import { M_PER_TILE } from '../rides/coaster/physics';
import { RATING_META, rideExperience, type RatingKey, type RideExperience } from '../rides/rideRatings';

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
/** 手機直向（窄螢幕） */
const isNarrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches;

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
  /** M09-B：個性與個人特徵（本次入園不變） */
  readonly profile: { readonly key: string; readonly label: string; readonly ideal: number; readonly max: number; readonly tolerance: number };
  /** M09-B：暈眩值（0–100，越高越不舒服）與舒適狀態 */
  readonly nausea: number;
  readonly nauseaKey: string;
  readonly nauseaLabel: string;
  /** M09-B：目前目的地的主要選擇理由與最近的設施體驗想法 */
  readonly reason: string | null;
  readonly experience: { readonly text: string; readonly tone: 'good' | 'bad' | 'info' } | null;
  /** M09-C：年齡層 */
  readonly age: { readonly key: string; readonly label: string };
  /** M09-C：群組（id 為 null＝單人或已脫離群組） */
  readonly group: GuestGroupInfo;
}

/** M09-C：遊客面板的群組資訊 */
export interface GuestGroupInfo {
  readonly id: number | null;
  readonly type: string;
  readonly typeLabel: string;
  readonly size: number;
  /** 群組狀態與共同活動（單人為 null） */
  readonly state: string | null;
  readonly activity: string | null;
  /** 正在等待的成員（還在設施內或路上） */
  readonly waitingFor: readonly number[];
  readonly members: readonly { readonly id: number; readonly age: string; readonly leader: boolean; readonly self: boolean }[];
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
  // —— M08-B：升級後的實際數值、外觀與投資 ——
  /** 原始（未升級）每輪運轉秒數與每輪耐久消耗 */
  readonly baseDuration: number;
  readonly duration: number;
  readonly baseWear: number;
  /** 乘坐舒適：每次完成搭乘額外增加的滿意度 */
  readonly comfort: number;
  /** 三條升級路線目前階級 */
  readonly tiers: Readonly<Record<UpgradeTrack, number>>;
  /** 目前外觀名稱 */
  readonly skinName: string;
  /** 模型 key（外觀縮圖用） */
  readonly model: string;
  /** 已投入的升級／外觀費用（拆除不退還） */
  readonly upgradeSpent: number;
  readonly skinSpent: number;
  // —— M09-A：體驗評分與說明 ——
  readonly experience: RideExperience;
  /** M10：雲霄飛車（其他設施為 null） */
  readonly coaster: CoasterInfo | null;
  /** M11：排隊模式與專用排隊道 */
  readonly queuePath: QueuePathInfo;
  /** M11：發車設定（pending＝本輪結束後才套用） */
  readonly dispatch: { readonly minLoad: MinLoad; readonly maxWait: MaxWait; readonly pending: boolean };
  /** M11：今日發車與排隊統計（累計座位、平均／最長排隊秒數、放棄排隊人數） */
  readonly queueToday: { readonly seats: number; readonly waitAvg: number | null; readonly waitMax: number; readonly abandons: number };
}

/** M11：專用排隊道資訊 */
export interface QueuePathInfo {
  readonly mode: 'simple' | 'path';
  readonly tiles: number;
  /** 設施內排隊線可容納人數（簡易模式的上限） */
  readonly internal: number;
  /** 目前有效容量（專用排隊道＝內側＋每格 2 人，受每座上限與園區容量限制） */
  readonly capacity: number;
  /** 未套用上限前的容量（說明用） */
  readonly raw: number;
  readonly parkCap: number;
  /** 排隊道無法使用的原因（null＝可用或簡易模式） */
  readonly issue: string | null;
  /** 排隊道上（外側）的遊客 */
  readonly onPath: number;
  /** 全部清除可退回的金額 */
  readonly refund: number;
  /** 不能變更排隊道的原因（隊伍中有遊客） */
  readonly busy: string | null;
}

/** 遊樂設施營運資料來源（由 Game 實作） */
export interface RideUiSource {
  info(id: number): RideInfo | null;
  setOpen(id: number, open: boolean): void;
  /** 設定票價，回傳實際套用的價格 */
  setPrice(id: number, price: number): number | null;
  /** M07-B：玩家安排／取消保養 */
  requestMaintenance(id: number, on: boolean): void;
  /** M08-B：升級路線狀態與升級（expectTier＝確認時看到的目標階級，防重複扣款） */
  upgradeInfo(id: number, track: UpgradeTrack): UpgradeInfo | null;
  upgrade(id: number, track: UpgradeTrack, expectTier: number): void;
  /** M08-B：外觀清單、購買／切換與縮圖（尚未產生時 null） */
  skinInfo(id: number): SkinInfo[] | null;
  applySkin(id: number, skin: RideSkin): void;
  thumb(model: string, skin: RideSkin): string | null;
  /** M10：雲霄飛車測試運轉與搭乘視角 */
  testCoaster(id: number): void;
  rideView(id: number): void;
  /** M11：專用排隊道（開始建造工具／清除）與發車設定 */
  startQueue(id: number): void;
  clearQueue(id: number): void;
  setDispatch(id: number, d: { minLoad?: MinLoad; maxWait?: MaxWait }): void;
}

/** M08-B：設施面板分頁 */
type RideTab = 'ops' | 'track' | 'queue' | 'exp' | 'upgrade' | 'skin';
const RIDE_TABS: { id: RideTab; label: string }[] = [
  { id: 'ops', label: '營運' },
  { id: 'track', label: '軌道' },
  { id: 'queue', label: '排隊' },
  { id: 'exp', label: '體驗' },
  { id: 'upgrade', label: '升級' },
  { id: 'skin', label: '外觀' },
];
const TRACK_ICONS: Record<UpgradeTrack, string> = {
  speed: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 13l4-4M10 3h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  structure: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 6v6c0 4.5 3.4 7.8 8 9 4.6-1.2 8-4.5 8-9V6z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8.5 12l2.5 2.5 4.5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  comfort: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
};

/** M09-A：體驗評分圖示（自製 SVG）：樂趣度＝星形、刺激度＝閃電、暈眩度＝螺旋 */
const RATING_ICONS: Record<RatingKey, string> = {
  excitement: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
  intensity: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 3 5.5 13.5h5.5L9.5 21l9-11h-5.7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
  nausea: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12.2a1.2 1.2 0 1 1 1.2-1.2 3 3 0 0 1-3 3 4 4 0 0 1-4-4 5.5 5.5 0 0 1 5.5-5.5A7 7 0 0 1 18.7 11a8.3 8.3 0 0 1-8.3 8.3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
};

/** 遊客／營運提供給介面的資料（由 Game 實作） */
export interface GuestUiSource {
  /** 沒有選取時的園區提示（營運階段、警告）；null＝一般提示 */
  parkHint(): { text: string; tone: 'ok' | 'info' | 'warn' } | null;
  selected(): GuestInfo | null;
  clearSelection(): void;
  /** M09-C：切換到同群組的其他成員 */
  selectGuest(id: number): void;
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
  /** M10：遊樂設施清單的分組篩選 */
  private rideGroup: RideGroup | 'all' = 'all';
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
  // —— M08-B：設施面板分頁、升級／外觀內容與確認 ——
  private readonly ctxTabs: HTMLElement;
  private readonly tabBtns = new Map<RideTab, HTMLButtonElement>();
  private readonly ctxPane: HTMLElement;
  private rideTab: RideTab = 'ops';
  private tabRideId: number | null = null;
  private pending: { id: number; kind: 'upgrade'; track: UpgradeTrack; tier: number } | { id: number; kind: 'skin'; skin: RideSkin } | null = null;
  private paneKey = '';
  private paneUsed = false;
  private tabsUsed = false;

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
    // M08-B：遊樂設施分頁（營運／升級／外觀）與分頁內容
    this.ctxTabs = el('div', 'ctx-tabs');
    this.ctxTabs.setAttribute('role', 'tablist');
    this.ctxTabs.setAttribute('aria-label', '設施資訊分頁');
    this.ctxTabs.hidden = true;
    for (const t of RIDE_TABS) {
      const b = el('button', 'ctx-tab', t.label) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.tab = t.id;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-label', `${t.label}分頁`);
      b.setAttribute('aria-selected', String(t.id === 'ops'));
      b.addEventListener('click', () => this.setRideTab(t.id));
      this.ctxTabs.append(b);
      this.tabBtns.set(t.id, b);
    }
    this.ctxPane = el('div', 'ctx-pane');
    this.ctxPane.hidden = true;
    main.append(head, this.ctxTabs, this.ctxDetail, this.ctxPane, this.ctxThoughts, this.ctxStatus);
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
    if (this.openCategory === 'ride') this.renderTray();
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
    if (cat === 'ride') {
      this.renderRideTray(activeId, money);
      return;
    }
    this.tray.classList.remove('tray-rides', 'placing');
    // 內容不變時不重建（建造狀態常因營運更新而通知；重建會讓正在點擊的按鈕被替換）
    const key = `${cat}|${activeId}|${facilitiesIn(cat).filter((d) => d.role !== 'queue').map((d) => (d.cost > money ? 0 : 1)).join('')}`;
    if (key === this.trayKey) return;
    this.trayKey = key;
    this.tray.replaceChildren(
      el('div', 'tray-title', CATEGORY_LABELS[cat]),
      ...facilitiesIn(cat).filter((d) => d.role !== 'queue').map((def) => {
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

  /**
   * M10：遊樂設施清單：分組篩選（全部／家庭／休閒觀景／刺激／雲霄飛車）與設施卡片
   * （模型縮圖、價格、占地、容量、三項評分、解鎖條件）。未解鎖的設施也會顯示，但不能選取建造。
   */
  private renderRideTray(activeId: string | null, money: number): void {
    const group = this.rideGroup;
    const all = facilitiesIn('ride');
    const list = group === 'all' ? all : all.filter((d) => d.group === group);
    const thumbs = list.map((d) => this.rideSrc?.thumb(d.model, 'classic') ?? null);
    const locks = list.map((d) => this.buildings.lockedReason(d));
    const key = `ride|${group}|${activeId}|${list.map((d, k) => `${d.id}:${d.cost > money ? 0 : 1}${locks[k] ? 0 : 1}${thumbs[k] ? 1 : 0}`).join(',')}`;
    if (key === this.trayKey) return;
    this.trayKey = key;
    this.tray.classList.add('tray-rides');
    // 放置預覽中：清單縮成精簡列（只留名稱與價格），讓出畫面給預覽與情境列
    this.tray.classList.toggle('placing', activeId !== null);
    const tabs = el('div', 'tray-groups');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '遊樂設施分組');
    for (const g of ['all', ...RIDE_GROUP_ORDER] as const) {
      const label = g === 'all' ? '全部' : RIDE_GROUP_LABELS[g];
      const b = el('button', `tray-group${g === group ? ' active' : ''}`, label) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.group = g;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(g === group));
      b.setAttribute('aria-label', `顯示${label}`);
      b.addEventListener('click', () => {
        this.rideGroup = g;
        this.trayKey = '';
        this.renderTray();
      });
      tabs.append(b);
    }
    const cards = el('div', 'tray-cards');
    if (!list.length) cards.append(el('p', 'tray-empty', '此分組尚無設施'));
    list.forEach((def, k) => cards.append(this.rideCard(def, activeId, money, thumbs[k], locks[k])));
    this.tray.replaceChildren(tabs, cards);
  }

  private rideCard(def: FacilityDef, activeId: string | null, money: number, thumb: string | null, locked: string | null): HTMLButtonElement {
    const spec = RIDE_SPECS[def.id];
    const exp = rideExperience(def.id);
    const lv = unlockLevel(def);
    const b = el('button', `tray-item ride-card${def.cost > money ? ' unaffordable' : ''}${locked ? ' locked' : ''}`) as HTMLButtonElement;
    b.type = 'button';
    b.dataset.facility = def.id;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(activeId === def.id));
    if (locked) b.setAttribute('aria-disabled', 'true');
    const pic = el('span', 'card-thumb');
    if (thumb) {
      const img = document.createElement('img');
      img.src = thumb;
      img.alt = '';
      pic.append(img);
    }
    const r = exp?.ratings;
    const cap = spec ? `${spec.capacity} 人` : '';
    // M10 雲霄飛車：固定藍圖名稱與軌道長度（由同一條軌道取樣計算）
    const bp = isCoasterModel(def.model) ? BLUEPRINTS[def.model] : null;
    const trackLen = bp ? Math.round(buildCoaster(bp).path.length * M_PER_TILE) : 0;
    const track = bp ? `軌道「${bp.name}」${trackLen} 公尺` : '';
    b.append(
      pic,
      el('span', 'item-name', def.name),
      el('span', 'item-meta', `<span class="item-price">${fmtMoney(def.cost)}</span><span class="item-size">${def.size.w}×${def.size.d}</span><span class="item-cap">${cap}</span>`),
      el(
        'span',
        'card-ratings',
        r ? `<span data-rating="excitement" title="樂趣度">樂 ${r.excitement}</span><span data-rating="intensity" title="刺激度">刺 ${r.intensity}</span><span data-rating="nausea" title="暈眩度">暈 ${r.nausea}</span>` : '',
      ),
      ...(bp ? [el('span', 'card-track', `${bp.name}・${trackLen} m`)] : []),
      el('span', `card-lock${locked ? '' : ' open'}`, locked ? `🔒 Lv.${lv} 解鎖` : `Lv.${lv}`),
    );
    b.setAttribute(
      'aria-label',
      `${def.name}，${fmtMoney(def.cost)}，占地 ${def.size.w}×${def.size.d}${cap ? `，容量 ${cap}` : ''}${track ? `，${track}` : ''}${r ? `，樂趣度 ${r.excitement}、刺激度 ${r.intensity}、暈眩度 ${r.nausea}` : ''}${locked ? `，${locked}` : ''}`,
    );
    if (bp) b.title = `${track}：${bp.summary}`;
    b.addEventListener('click', () => {
      if (locked) {
        this.ctl.announce(`🔒 ${def.name}：${locked}`, 'error');
        return;
      }
      this.ctl.selectFacility(def.id);
      if (isCompact()) this.closeTray();
    });
    return b;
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
    this.paneUsed = false;
    this.tabsUsed = false;
    this.renderContextBody();
    // 未使用的區塊清空（先畫後清，避免同一內容每次刷新都重建 DOM）
    if (!this.detailUsed) this.detail([]);
    if (!this.thoughtsUsed) this.thoughts([]);
    if (!this.paneUsed) this.pane('', () => []);
    if (!this.tabsUsed) {
      this.ctxTabs.hidden = true;
      this.context.classList.remove('has-tabs');
      delete this.context.dataset.tab;
      // 離開設施面板：下次開啟回到營運分頁（拆除確認中保留，取消後回到原分頁）
      if (this.ctl.state.kind !== 'inspect') this.tabRideId = null;
    }
  }

  /** M08-B：切換設施分頁（取消尚未確認的升級／購買） */
  /** M11：點選排隊道時開啟所屬設施的「排隊」分頁 */
  openQueueTab(rideId: number): void {
    this.tabRideId = rideId;
    this.rideTab = 'queue';
    this.pending = null;
    this.refreshContext();
  }

  private setRideTab(tab: RideTab): void {
    this.rideTab = tab;
    this.pending = null;
    this.refreshContext();
  }

  /** M08-B：分頁內容；key 不變時不重建 DOM（定期刷新不替換按鈕） */
  private pane(key: string, build: () => HTMLElement[]): void {
    this.paneUsed = key !== '';
    if (key === this.paneKey) return;
    this.paneKey = key;
    this.ctxPane.hidden = key === '';
    this.ctxPane.replaceChildren(...(key === '' ? [] : build()));
  }

  private paneButton(label: string, aria: string, tone: 'primary' | 'plain', disabled: boolean, run: () => void): HTMLButtonElement {
    const b = el('button', `pane-btn tone-${tone}`, label) as HTMLButtonElement;
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    b.disabled = disabled;
    b.addEventListener('click', run);
    return b;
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
      // M09-A：遊樂設施的體驗評分（與已建設施面板同一來源）；建造預覽用精簡版，說明放在資訊標籤列
      const exp = rideExperience(def.id);
      // M10：容量併入占地標籤（不增加標籤數，手機情境列不變高）
      const cap = RIDE_SPECS[def.id] ? `・${RIDE_SPECS[def.id].capacity} 人` : '';
      this.meta([t.kind === 'move' ? '移動不收費' : fmtMoney(def.cost), `${s.w}×${s.d}${cap}`, ...facing, ...(exp?.note ? [exp.note] : [])]);
      if (exp?.note) this.ctxMeta.lastElementChild?.classList.add('exp-chip');
      this.facilityStatus(pv, coarse, t.kind === 'move');
      if (exp) this.experiencePane(def.id, exp, true);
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
    if (t.kind === 'queue') {
      this.renderQueueTool(t.rideId);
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
    // M09-B：遊客類型標籤放在標題列（資訊標籤列維持一行，手機情境列不增高）
    const titleKey = `${g.id}|${g.profile.key}|${g.age.key}`;
    if (this.ctxTitle.dataset.key !== titleKey || !this.ctxTitle.querySelector('.profile-chip')) {
      this.ctxTitle.dataset.key = titleKey;
      const chip = el('span', `ctx-chip profile-chip pf-${g.profile.key}`, g.profile.label);
      chip.setAttribute('aria-label', `遊客類型：${g.profile.label}`);
      // M09-C：年齡層（與個性分開；只影響可接受刺激度）
      const age = el('span', `age-chip age-${g.age.key}`, g.age.label);
      age.setAttribute('aria-label', `年齡層：${g.age.label}`);
      this.ctxTitle.replaceChildren(document.createTextNode(`遊客 #${g.id}`), chip, age);
    }
    this.meta([g.state, `已參觀 ${g.visited}／${g.goal}`, `已搭乘 ${g.ridesTaken} 次`, `剩餘 ${fmtMoney(g.money)}`]);
    const tone = (v: number) => (v < 20 ? 'warn' : v < 40 ? 'low' : undefined);
    this.detail([
      ...g.needs.map((n): [string, string, string | undefined, number] => [n.label, String(Math.round(n.value)), tone(n.value), n.value]),
      ['滿意度', String(Math.round(g.satisfaction)), g.satisfaction < 25 ? 'warn' : g.satisfaction >= 70 ? 'ok' : undefined, g.satisfaction],
      // M09-B：暈眩值越高越不舒服（獨立配色，不使用需求量條「越高越好」的語意）
      ['暈眩值', String(Math.round(g.nausea)), `naus nl-${g.nauseaKey}`, g.nausea],
    ]);
    this.guestPane(g);
    // 手機直向：已顯示「最近體驗」時不再另列一行想法（體驗本身就是想法），避免情境列遮住地圖
    this.thoughts(g.thoughts.slice(0, isNarrow() && g.experience ? 0 : isCompact() ? 1 : 2));
    const where = g.ride ?? `目標：${g.target}${g.reason ? `（${g.reason}）` : ''}`;
    this.status(`${where}${g.note ? `・${g.note}` : ''}`, g.note ? 'warn' : 'info');
    this.setActions([{ id: 'close-guest', label: '關閉', aria: '關閉遊客資訊', run: () => this.guestSrc?.clearSelection() }]);
  }

  /** M09-B：遊客偏好與暈眩摘要（內容不變時不重建 DOM） */
  private guestPane(g: GuestInfo): void {
    const n = Math.round(g.nausea);
    const exp = g.experience;
    const gr = g.group;
    const key = ['guest', g.id, g.profile.key, g.profile.ideal, g.profile.max, g.profile.tolerance, n, g.nauseaKey, exp?.text ?? '', JSON.stringify(gr)].join('|');
    this.pane(key, () => {
      const box = el('div', 'guest-pref');
      box.dataset.profile = g.profile.key;
      box.dataset.nausea = String(n);
      const facts = el('dl', 'gp-facts');
      const fact = (k: string, v: string, name: string) => {
        const d = el('div', 'gp-fact');
        d.dataset.k = name;
        d.append(el('dt', '', k), el('dd', '', v));
        facts.append(d);
      };
      fact('理想刺激度', String(g.profile.ideal), 'ideal');
      fact('可接受上限', String(g.profile.max), 'max');
      fact('暈眩耐受度', String(g.profile.tolerance), 'tolerance');
      const st = el('p', `gp-naus nl-${g.nauseaKey}`);
      st.textContent = `舒適狀態：${g.nauseaLabel}（暈眩值越高越不舒服）`;
      box.append(facts, st);
      box.append(this.groupLine(gr));
      if (exp) {
        const e = el('p', `gp-exp tone-${exp.tone}`);
        e.textContent = `最近體驗：「${exp.text}」`;
        box.append(e);
      }
      return [box];
    });
  }

  /** M09-C：群組摘要（類型、編號、人數、狀態與共同活動、等待中的成員）＋切換成員按鈕 */
  private groupLine(gr: GuestGroupInfo): HTMLElement {
    const line = el('p', 'gp-group');
    line.dataset.group = gr.id === null ? '' : String(gr.id);
    line.dataset.type = gr.type;
    if (gr.id === null) {
      line.textContent = gr.type === 'solo' ? '同行：單人遊客' : `同行：${gr.typeLabel}（已單獨行動）`;
      return line;
    }
    const txt = el('span', 'gp-group-text');
    const parts = [`${gr.typeLabel} #${gr.id}・${gr.size} 人`];
    if (gr.state) parts.push(gr.state);
    if (gr.activity) parts.push(`共同目的地：${gr.activity}`);
    if (gr.waitingFor.length) parts.push(`等待 ${gr.waitingFor.map((id) => `#${id}`).join('、')}`);
    txt.textContent = parts.join('｜');
    line.append(txt);
    const list = el('span', 'gp-members');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', '同群組成員');
    for (const m of gr.members) {
      if (m.self) continue;
      const b = el('button', 'gp-member', `#${m.id}${m.leader ? '★' : ''}`) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.member = String(m.id);
      b.setAttribute('aria-label', `查看成員 #${m.id}（${m.age}${m.leader ? '・領隊' : ''}）`);
      b.addEventListener('click', () => this.guestSrc?.selectGuest(m.id));
      list.append(b);
    }
    line.append(list);
    return line;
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

  /** 遊樂設施面板：狀態與票價，以及營運／升級／外觀三個分頁 */
  private renderRide(p: Placement, r: RideInfo, refund: number): void {
    this.context.dataset.mode = 'ride';
    // M10：「軌道」分頁只有雲霄飛車
    if (this.rideTab === 'track' && !r.coaster) this.rideTab = 'ops';
    // 非雲霄飛車不放入「軌道」分頁按鈕（不只隱藏），分頁列只含實際可用的分頁
    const trackBtn = this.tabBtns.get('track')!;
    if (!r.coaster) trackBtn.remove();
    else if (!trackBtn.isConnected) this.tabBtns.get('ops')!.after(trackBtn);
    this.context.dataset.tab = this.rideTab;
    this.context.classList.add('has-tabs');
    this.tabsUsed = true;
    this.ctxTabs.hidden = false;
    for (const [id, b] of this.tabBtns) {
      b.classList.toggle('active', id === this.rideTab);
      b.setAttribute('aria-selected', String(id === this.rideTab));
    }
    this.meta([r.status]);
    const chip = this.ctxMeta.firstElementChild;
    chip?.classList.add('ride-status', `st-${r.statusKey}`);
    this.priceRideId = p.id;
    this.ridePrice.root.hidden = false;
    this.ridePrice.set(r.price);
    this.ridePrice.root.title = `參考價 ${fmtMoney(r.reference)}；每輪營運成本 ${fmtMoney(r.runCost)}；調價只影響之後排隊的遊客`;
    if (this.rideTab === 'exp') return this.renderExperience(p, r);
    if (this.rideTab === 'track' && r.coaster) return this.renderTrack(p, r, r.coaster);
    if (this.rideTab === 'upgrade') return this.renderUpgrades(p, r);
    if (this.rideTab === 'queue') return this.renderQueue(p, r);
    if (this.rideTab === 'skin') return this.renderSkins(p, r);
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
    const num = (v: number) => String(Math.round(v * 100) / 100);
    const faster = r.duration < r.baseDuration;
    const tougher = r.wear < r.baseWear;
    const cs = r.coaster;
    const coasterRows: [string, string, (string | undefined)?, number?][] = cs
      ? [
          ['測試', cs.testState === 'testing' ? `${cs.testLabel} ${Math.round((cs.testProgress ?? 0) * 100)}%` : cs.testLabel, cs.testState === 'passed' ? 'ok' : cs.testState === 'testing' ? undefined : 'warn'],
          ['列車', cs.train],
        ]
      : [];
    this.detail([
      ...coasterRows,
      ['耐久度', `${d}%・${r.condition}`, durTone, r.durability],
      ['維修', svcText, r.service ? 'ok' : r.broken ? 'warn' : undefined],
      ['排隊', `${r.queue}／${r.queueMax}${r.queuePath.mode === 'path' ? '・專用排隊道' : ''}`, r.queue >= r.queueMax || r.queuePath.issue ? 'warn' : undefined],
      ['搭乘', `${r.riders}／${r.capacity} 人`],
      ['剩餘', r.remaining === null ? '—' : `${Math.ceil(r.remaining)} 秒`],
      ['運轉', faster ? `${num(r.duration)} 秒（原 ${num(r.baseDuration)}）` : `${num(r.duration)} 秒／輪`, faster ? 'ok' : undefined],
      ['磨損', tougher ? `−${num(r.wear)}%（原 ${num(r.baseWear)}）` : `−${num(r.wear)}%／輪`, tougher ? 'ok' : undefined],
      ['舒適', r.comfort > 0 ? `滿意度 +${r.comfort}／次` : '無加成', r.comfort > 0 ? 'ok' : undefined],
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
    else if (cs?.testState === 'testing') this.status(`空車測試運轉中（${Math.round((cs.testProgress ?? 0) * 100)}%）：不收費、不載客，通過後才接待遊客`, 'info');
    else if (r.lock) this.status('⚠ 設施內有遊客，暫不可移動或拆除（請先停止營運，等待遊客離開）', 'warn');
    else if (cs && cs.testState === 'failed') this.status(`✗ 測試未通過：${cs.issues[0] ?? '未知原因'}`, 'error');
    else if (cs && cs.testState === 'untested') this.status('⚠ 尚未通過測試：按「測試運轉」讓空車跑一圈，通過後才接待遊客', 'warn');
    else if (!r.connected) this.status('⚠ 未連接道路：遊客無法前往，請在藍色箭頭處鋪設道路並連通園區入口', 'warn');
    else if (r.queuePath.issue) this.status(`⚠ 排隊道無法使用：${r.queuePath.issue}。已停止接收新遊客（見「排隊」分頁）`, 'warn');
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
      ...this.coasterActions(p, cs),
      { id: 'move', label: '移動', aria: r.lock ? `移動設施（${r.lock}）` : '移動設施', run: () => this.ctl.startMove() },
      { id: 'demolish', label: `拆除 +${fmtMoney(refund)}`, aria: r.lock ? `拆除（${r.lock}）` : '拆除', tone: 'danger', run: () => this.ctl.requestDemolish() },
      { id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() },
    ]);
  }

  /**
   * M09-A：體驗評分區塊（建造預覽與設施面板「體驗」分頁共用）：三項評分的數值、量條、程度與設施說明。
   * 各評分使用不同色系，不以「高＝好」的顏色表示；刺激度與暈眩度不是品質分數。
   */
  private experiencePane(defId: string, exp: RideExperience, compact = false): void {
    const key = `exp|${compact ? 'c' : 'f'}|${defId}|${exp.lines.map((l) => `${l.key}:${l.value}:${l.band.key}`).join(',')}|${exp.note}`;
    this.pane(key, () => {
      const box = el('div', `ride-exp${compact ? ' compact' : ''}`);
      box.dataset.ride = defId;
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', '設施體驗評分');
      box.dataset.note = exp.note;
      if (exp.note && !compact) box.append(el('p', 'exp-note', exp.note));
      const list = el('dl', 'exp-list');
      for (const l of exp.lines) {
        const row = el('div', 'exp-row');
        row.dataset.rating = l.key;
        row.dataset.band = l.band.key;
        row.title = `${l.label}（${RATING_META[l.key].en}）：${RATING_META[l.key].hint}`;
        const dt = el('dt', 'exp-k', `${RATING_ICONS[l.key]}<span>${l.label}</span>`);
        const dd = el('dd', 'exp-v');
        const num = el('span', 'exp-num');
        num.textContent = String(l.value);
        const band = el('span', 'exp-band');
        band.textContent = l.band.label;
        dd.append(num, band);
        const bar = el('span', 'exp-bar');
        bar.setAttribute('role', 'meter');
        bar.setAttribute('aria-valuemin', '0');
        bar.setAttribute('aria-valuemax', '100');
        bar.setAttribute('aria-valuenow', String(l.value));
        bar.setAttribute('aria-label', `${l.label} ${l.value}，${l.band.label}`);
        const fill = el('span', 'exp-fill');
        fill.style.width = `${l.value}%`;
        bar.append(fill);
        row.append(dt, dd, bar);
        list.append(row);
      }
      box.append(list);
      return [box];
    });
  }

  /** M10：雲霄飛車的「測試運轉」與「搭乘視角」按鈕 */
  private coasterActions(p: Placement, cs: CoasterInfo | null): Action[] {
    if (!cs) return [];
    const out: Action[] = [];
    if (cs.testState !== 'testing' && cs.testState !== 'passed')
      out.push({ id: 'coaster-test', label: '測試運轉', aria: '雲霄飛車空車測試運轉（不收費、不載客）', tone: 'primary', run: () => this.rideSrc?.testCoaster(p.id) });
    out.push({
      id: 'ride-view',
      label: '搭乘視角',
      aria: cs.canRideView ? '切換為搭乘視角（跟隨列車）' : '搭乘視角（目前無法使用）',
      disabled: !cs.canRideView,
      run: () => this.rideSrc?.rideView(p.id),
    });
    return out;
  }

  /** M10：軌道分頁：藍圖、主要元素、列車、測試結果與實測統計 */
  private renderTrack(p: Placement, r: RideInfo, cs: CoasterInfo): void {
    const st = cs.stats;
    const n1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
    const rows: [string, string, (string | undefined)?, number?][] = [
      ['藍圖', cs.blueprint],
      ['元素', cs.elements.join('、') || '—'],
      ['列車', `${cs.cars} 節・每節 ${cs.seatsPerCar} 座・共 ${cs.seats} 座`],
      ['測試', cs.testLabel, cs.testState === 'passed' ? 'ok' : cs.testState === 'testing' ? undefined : 'warn'],
    ];
    if (st) {
      rows.push(
        ['長度', `${Math.round(st.length)} 公尺`],
        ['最高', `${n1(st.maxHeight)} 公尺`],
        ['最大落差', `${n1(st.maxDrop)} 公尺`],
        ['最高速', `${Math.round(st.maxSpeed)} 公里／時`],
        ['平均速', `${Math.round(st.avgSpeed)} 公里／時`],
        ['一圈', `${Math.round(st.lapTime)} 秒（每輪 ${cs.runSeconds} 秒）`],
        ['急彎', `${st.sharpTurns} 處`],
        ['翻轉', `${st.inversions} 次`],
        ['騰空', `${n1(st.airtime)} 秒`],
        ['垂直 G', `${n1(st.minVertG)} ～ ${n1(st.maxVertG)} G`],
        ['側向 G', `${n1(st.maxLatG)} G`],
      );
    } else rows.push(['實測數據', cs.testState === 'testing' ? '測試中…' : '通過測試後顯示']);
    this.detail(rows);
    if (cs.testState === 'failed') this.status(`✗ 測試未通過：${cs.issues.join('；')}`, 'error');
    else if (cs.testState === 'passed') this.status(`${cs.summary}。評分已依實測數據修正（每項最多 ±12）`, 'ok');
    else this.status(`${cs.summary}。測試運轉：空車跑一圈，檢查軌道並測量數據；通過後才接待遊客`, cs.testState === 'testing' ? 'info' : 'warn');
    void r;
    this.setActions([...this.coasterActions(p, cs), { id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() }]);
  }

  /**
   * M11：排隊分頁：排隊模式、專用排隊道（建造／清除）、容量與發車設定。
   * 排隊道失效時停止接收新遊客並顯示原因，不會自動改回簡易排隊。
   */
  private renderQueue(p: Placement, r: RideInfo): void {
    const q = r.queuePath;
    const path = q.mode === 'path';
    const rows: [string, string, (string | undefined)?, number?][] = [
      ['模式', path ? '專用排隊道' : '簡易排隊（設施前的排隊線）', path ? 'ok' : undefined],
      ['排隊道', path ? `${q.tiles} 格・每格 ${QUEUE_PATH_RULES.perTile} 人` : `尚未建造・${fmtMoney(QUEUE_PATH_RULES.cost)}／格`],
      [
        '容量',
        path
          ? `${q.capacity} 人（內側 ${q.internal}＋排隊道 ${q.tiles * QUEUE_PATH_RULES.perTile}${q.capacity < q.raw ? `；上限 ${Math.min(QUEUE_PATH_RULES.maxGuests, q.parkCap)}` : ''}）`
          : `${q.capacity} 人`,
      ],
      ['目前排隊', `${r.queue}／${r.queueMax} 人${path ? `・排隊道上 ${q.onPath}` : ''}`, r.queue >= r.queueMax ? 'warn' : undefined],
      ['狀態', q.issue ?? (path ? '可使用' : '—'), q.issue ? 'warn' : path ? 'ok' : undefined],
    ];
    const d = r.dispatch;
    rows.push(['發車', `${d.minLoad === 100 ? '坐滿或等待逾時' : `達 ${d.minLoad}% 即可發車`}・最長等待 ${d.maxWait} 秒${d.pending ? '（本輪結束後套用）' : ''}`]);
    const t = r.today;
    const qt = r.queueToday;
    const sec = (v: number) => `${Math.round(v)} 秒`;
    rows.push(
      ['每輪', `運轉 ${Math.round(r.duration * 10) / 10} 秒・可用座位 ${r.capacity}`],
      ['今日', `${t.riders} 人次・${t.runs} 輪・座位 ${qt.seats}`],
      ['滿座率', t.load === null ? '無資料' : `${Math.round(t.load * 100)}%`],
      ['排隊時間', qt.waitAvg === null ? '無資料' : `平均 ${sec(qt.waitAvg)}・最長 ${sec(qt.waitMax)}`, qt.waitAvg !== null && qt.waitAvg > 90 ? 'warn' : undefined],
      ['放棄排隊', `${qt.abandons} 人`, qt.abandons > 0 ? 'warn' : undefined],
    );
    this.detail(rows);
    const key = `queue|${p.id}|${d.minLoad}|${d.maxWait}`;
    this.pane(key, () => {
      const box = el('div', 'dispatch-pane');
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', '發車設定');
      const seg = <T extends number>(label: string, opts: readonly T[], cur: T, fmt: (v: T) => string, aria: (v: T) => string, set: (v: T) => void) => {
        const row = el('div', 'dispatch-row');
        row.append(el('span', 'dispatch-k', label));
        const g = el('div', 'segmented');
        for (const v of opts) {
          const b = el('button', 'seg-btn', fmt(v)) as HTMLButtonElement;
          b.type = 'button';
          b.setAttribute('aria-label', aria(v));
          b.setAttribute('aria-pressed', String(v === cur));
          b.addEventListener('click', () => set(v));
          g.append(b);
        }
        row.append(g);
        return row;
      };
      box.append(
        seg('最低登乘', DISPATCH_RULES.minLoads, d.minLoad, (v) => `${v}%`, (v) => `最低登乘比例 ${v}%`, (v) => this.rideSrc?.setDispatch(p.id, { minLoad: v })),
        seg('最長等待', DISPATCH_RULES.maxWaits, d.maxWait, (v) => `${v} 秒`, (v) => `最長發車等待 ${v} 秒`, (v) => this.rideSrc?.setDispatch(p.id, { maxWait: v })),
      );
      return [box];
    });
    if (q.issue) this.status(`⚠ 排隊道無法使用：${q.issue}。已停止接收新遊客（不會自動改回簡易排隊）；修復路線或清除排隊道`, 'warn');
    else if (path) this.status(`專用排隊道：遊客由末端排隊入口進入、依序前進（不插隊）；搭乘後由出口回到公共道路`, 'ok');
    else this.status(`沒有排隊道時使用簡易排隊。建造排隊道：由設施入口（藍色箭頭）開始，連到公共道路，並讓出口連接另一條公共道路`, 'info');
    const acts: Action[] = [
      {
        id: 'queue-build',
        label: path ? '延伸排隊道' : '建造排隊道',
        aria: q.busy ? `建造排隊道（${q.busy}）` : path ? '由排隊道末端延伸' : '由設施入口開始建造專用排隊道',
        tone: 'primary',
        disabled: !!q.busy,
        run: () => this.rideSrc?.startQueue(p.id),
      },
    ];
    if (path)
      acts.push({
        id: 'queue-clear',
        label: `清除排隊道 +${fmtMoney(q.refund)}`,
        aria: q.busy ? `清除排隊道（${q.busy}）` : `清除整條排隊道並退回 ${fmtMoney(q.refund)}`,
        tone: 'danger',
        disabled: !!q.busy,
        run: () => this.rideSrc?.clearQueue(p.id),
      });
    acts.push({ id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() });
    this.setActions(acts);
  }

  /** M11：排隊道建造工具的情境列 */
  private renderQueueTool(rideId: number): void {
    const p = this.buildings.get(rideId);
    const pv = this.ctl.preview();
    this.ctxTitle.textContent = `${p?.def.name ?? '設施'}・排隊道路`;
    this.meta([`${fmtMoney(QUEUE_PATH_RULES.cost)}／格`, `每格 ${QUEUE_PATH_RULES.perTile} 人`]);
    const coarse = isCoarse();
    if (pv?.kind === 'queue') {
      if (pv.plan.ok) this.status(`✓ 新增 ${pv.plan.cells.length} 格・${fmtMoney(pv.plan.cost)}，${coarse ? '按「確認」' : '點擊'}建造`, 'ok');
      else this.status(`✗ ${pv.plan.reason ?? '無法建造排隊道'}`, 'error');
    } else this.status(coarse ? '點選地格預覽排隊道（由入口或目前末端以直線／轉彎連接），再按「確認」' : '移動游標預覽排隊道，點擊建造；可連續延伸、轉彎做成蛇形（Esc 結束）');
    this.setActions([
      { id: 'confirm', label: '確認', aria: '確認建造排隊道', tone: 'primary', disabled: !(pv?.kind === 'queue' && pv.plan.ok), run: () => this.ctl.confirm() },
      { id: 'cancel', label: '完成', aria: '結束建造排隊道', run: () => this.ctl.cancel() },
    ]);
  }

  /** M09-A：體驗分頁（只顯示評分；升級與外觀不改變評分） */
  private renderExperience(p: Placement, r: RideInfo): void {
    this.experiencePane(p.def.id, r.experience);
    this.status(
      r.coaster
        ? `雲霄飛車評分＝設計值依測試實測數據修正（每項最多 ±12${r.coaster.testState === 'passed' ? '' : '；尚未通過測試，目前為設計值'}）；升級與外觀不改變`
        : '評分為設施類型的設計值，升級與外觀不改變；刺激度不是越高越好，暈眩度不是品質分數',
      'info',
    );
    this.setActions([{ id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() }]);
  }

  /** M08-B：升級分頁：三條路線的目前階級、目前與下一階效果、費用、門檻（未解鎖原因）；升級需在情境列確認後才扣款 */
  private renderUpgrades(p: Placement, r: RideInfo): void {
    const src = this.rideSrc;
    const infos = UPGRADE_TRACKS.map((tr) => src?.upgradeInfo(p.id, tr)).filter((x): x is UpgradeInfo => !!x);
    const pend = this.pending?.kind === 'upgrade' && this.pending.id === p.id ? this.pending : null;
    // 確認中的路線已不能升級（例如資金變少、階段改變）：取消確認
    if (pend) {
      const cur = infos.find((i) => i.track === pend.track);
      if (!cur || cur.next !== pend.tier || cur.reason) this.pending = null;
    }
    const pending = this.pending?.kind === 'upgrade' && this.pending.id === p.id ? this.pending : null;
    const key = `up|${p.id}|${pending ? `${pending.track}${pending.tier}` : '-'}|${infos.map((i) => `${i.track}${i.tier}:${i.reason ?? 'ok'}:${i.cost}`).join(',')}`;
    this.pane(key, () => [
      ...infos.map((i) => {
        const card = el('div', `up-card${i.reason && i.next ? (i.unlocked ? ' blocked' : ' locked') : ''}${i.next ? '' : ' maxed'}${pending?.track === i.track ? ' pending' : ''}`);
        card.dataset.track = i.track;
        const pips = Array.from({ length: i.maxTier }, (_, k) => `<span class="pip${k < i.tier ? ' on' : ''}"></span>`).join('');
        const head = el('div', 'up-head', `${TRACK_ICONS[i.track]}<span class="up-name">${i.name}</span><span class="up-tier" aria-label="目前第 ${i.tier} 階，共 ${i.maxTier} 階">${pips}<span>${i.tier}／${i.maxTier}</span></span>`);
        const now = el('div', 'up-line');
        now.textContent = `目前：${i.current}`;
        const next = el('div', 'up-line up-next');
        next.textContent = i.next ? `第 ${i.next} 階：${i.nextEffect}` : '已達最高階';
        const req = el('div', 'up-line up-req');
        req.textContent = i.next ? `${fmtMoney(i.cost)}・需 Lv.${i.minLevel}${i.next > 1 ? '＋第 1 階' : ''}` : i.summary;
        card.append(head, now, next, req);
        if (i.next) {
          const ok = !i.reason;
          const btn = this.paneButton(
            ok ? `升級 ${fmtMoney(i.cost)}` : i.unlocked ? '無法升級' : `Lv.${i.minLevel} 解鎖`,
            ok ? `${i.name}升級到第 ${i.next} 階（${fmtMoney(i.cost)}，需確認）` : `${i.name}無法升級：${i.reason}`,
            ok ? 'primary' : 'plain',
            !ok,
            () => {
              this.pending = { id: p.id, kind: 'upgrade', track: i.track, tier: i.next! };
              this.refreshContext();
            },
          );
          btn.dataset.upgrade = i.track;
          card.append(btn);
          if (i.reason) {
            const why = el('div', 'up-why');
            why.textContent = i.reason;
            card.append(why);
          }
        }
        return card;
      }),
    ]);
    if (pending) {
      const i = infos.find((x) => x.track === pending.track)!;
      this.status(`確認升級「${i.name}」第 ${i.tier} → ${pending.tier} 階：${i.nextEffect}；費用 ${fmtMoney(i.cost)}（需 Lv.${i.minLevel}）。不恢復耐久度、不解除故障，拆除不退還`, 'warn');
      this.setActions([
        { id: 'upgrade-confirm', label: `確認升級 ${fmtMoney(i.cost)}`, aria: `確認升級${i.name}到第 ${pending.tier} 階`, tone: 'primary', run: () => this.confirmPending() },
        { id: 'upgrade-cancel', label: '取消', aria: '取消升級', run: () => this.setPending(null) },
      ]);
      return;
    }
    const block = infos.find((i) => i.reason && i.unlocked && i.next)?.reason ?? null;
    const total = r.upgradeSpent;
    this.status(
      block && !infos.some((i) => !i.reason)
        ? `⚠ ${block}`
        : `第 2 階為總效果（不與第 1 階相加）；升級只能在準備中或結算進行${total ? `・已投入 ${fmtMoney(total)}` : ''}`,
      block && !infos.some((i) => !i.reason) ? 'warn' : 'info',
    );
    this.setActions([{ id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() }]);
  }

  /** M08-B：外觀分頁：實際模型縮圖、目前外觀、購買（需確認）／免費切換、未解鎖原因 */
  private renderSkins(p: Placement, r: RideInfo): void {
    const src = this.rideSrc;
    const list = src?.skinInfo(p.id) ?? [];
    let pend = this.pending?.kind === 'skin' && this.pending.id === p.id ? this.pending : null;
    if (pend) {
      const cur = list.find((x) => x.skin === pend!.skin);
      if (!cur || cur.reason || cur.owned) this.pending = pend = null;
    }
    const thumbs = list.map((s) => src?.thumb(r.model, s.skin) ?? null);
    const key = `skin|${p.id}|${pend?.skin ?? '-'}|${list.map((s, k) => `${s.skin}:${s.owned ? 1 : 0}${s.current ? 1 : 0}:${s.reason ?? 'ok'}:${thumbs[k] ? 1 : 0}`).join(',')}`;
    this.pane(key, () =>
      list.map((s, k) => {
        const card = el('div', `skin-card${s.current ? ' current' : ''}${!s.unlocked && !s.owned ? ' locked' : ''}${pend?.skin === s.skin ? ' pending' : ''}`);
        card.dataset.skin = s.skin;
        const pic = el('div', 'skin-thumb');
        const url = thumbs[k];
        if (url) {
          const img = document.createElement('img');
          img.src = url;
          img.alt = `${p.def.name}・${s.name}外觀預覽`;
          img.width = 84;
          img.height = 60;
          pic.append(img);
        } else pic.append(el('span', 'skin-loading', '預覽產生中'));
        const name = el('div', 'skin-name');
        name.textContent = s.name;
        const state = el('div', 'skin-state');
        state.textContent = s.current ? '使用中' : s.owned ? '已擁有・免費切換' : s.unlocked ? `${fmtMoney(s.cost)}・Lv.${s.minLevel}` : `Lv.${s.minLevel} 解鎖・${fmtMoney(s.cost)}`;
        card.append(pic, name, state);
        if (!s.current) {
          const ok = !s.reason;
          const btn = this.paneButton(
            s.owned ? '切換' : ok ? `購買 ${fmtMoney(s.cost)}` : s.unlocked ? '無法購買' : '未解鎖',
            ok ? (s.owned ? `切換為${s.name}外觀（免費）` : `購買${s.name}外觀（${fmtMoney(s.cost)}，需確認）`) : `${s.name}：${s.reason}`,
            ok ? (s.owned ? 'plain' : 'primary') : 'plain',
            !ok,
            () => {
              if (s.owned) src?.applySkin(p.id, s.skin);
              else this.setPending({ id: p.id, kind: 'skin', skin: s.skin });
            },
          );
          btn.dataset.skinAction = s.owned ? 'switch' : 'buy';
          card.append(btn);
        }
        if (s.reason && !s.current) {
          const why = el('div', 'up-why');
          why.textContent = s.reason;
          card.append(why);
        }
        return card;
      }),
    );
    if (pend) {
      const s = list.find((x) => x.skin === pend!.skin)!;
      this.status(`確認購買「${s.name}」外觀 ${fmtMoney(s.cost)}？購買後本設施可免費切換；只改變外觀，不影響營運數值，拆除不退還`, 'warn');
      this.setActions([
        { id: 'skin-confirm', label: `確認購買 ${fmtMoney(s.cost)}`, aria: `確認購買${s.name}外觀`, tone: 'primary', run: () => this.confirmPending() },
        { id: 'skin-cancel', label: '取消', aria: '取消購買外觀', run: () => this.setPending(null) },
      ]);
      return;
    }
    const block = list.find((s) => !s.current && s.reason && s.unlocked)?.reason ?? null;
    this.status(
      block && list.every((s) => s.current || s.reason) ? `⚠ ${block}` : `目前外觀：${r.skinName}。外觀不影響營運；每座設施分別購買${r.skinSpent ? `・已投入 ${fmtMoney(r.skinSpent)}` : ''}`,
      block && list.every((s) => s.current || s.reason) ? 'warn' : 'info',
    );
    this.setActions([{ id: 'close', label: '關閉', aria: '關閉設施資訊', run: () => this.ctl.cancel() }]);
  }

  private setPending(p: BuildUi['pending']): void {
    this.pending = p;
    this.refreshContext();
  }

  /** 確認升級／購買：先清除確認狀態（重複點擊不會再次送出），扣款由 ParkOps 檢查全部條件 */
  private confirmPending(): void {
    const p = this.pending;
    this.pending = null;
    if (!p || !this.rideSrc) return this.refreshContext();
    if (p.kind === 'upgrade') this.rideSrc.upgrade(p.id, p.track, p.tier);
    else this.rideSrc.applySkin(p.id, p.skin);
    this.refreshContext();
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
    if (this.tabRideId !== p.id) {
      // 選取另一個設施：回到營運分頁並取消未確認的操作
      this.tabRideId = p.id;
      this.rideTab = 'ops';
      this.pending = null;
    }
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
      this.pending = null;
      const extra = ride && ride.upgradeSpent + ride.skinSpent > 0 ? `；升級 ${fmtMoney(ride.upgradeSpent)}、外觀 ${fmtMoney(ride.skinSpent)} 不退還` : ride ? '；升級與外觀費用不退還' : '';
      this.status(`確定拆除？將退還 ${fmtMoney(refund)}（原始建造費 ${fmtMoney(p.paid)} 的 50%${extra}）`, 'warn');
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
