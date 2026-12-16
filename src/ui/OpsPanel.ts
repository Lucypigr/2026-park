import { CAPACITY_RULES } from '../guests/guestConfig';
import type { BusinessAnalysis } from '../economy/analysis';
import { ECONOMY, fmtClock, minutesPerSecond } from '../economy/economyConfig';
import { FINANCE_KINDS, FINANCE_LABELS, type FinanceKind, type FinanceRecord, type KindTotals } from '../economy/Finance';
import {
  PHASE_LABELS,
  type CleaningReport,
  type ComplaintStat,
  type DayReport,
  type DemandReport,
  type GroupReport,
  type ProfileReport,
  type ParkPhase,
  type ParkRating,
  type RideReport,
  type ServiceReport,
  type UpkeepReport,
} from '../economy/ParkOps';
import { PARK_LEVELS, type LevelProgress, type ReputationDay } from '../economy/reputation';
import type { RejectReason } from '../guests/GuestManager';
import { GUEST_PROFILES, PROFILE_KEYS, type ProfileKey } from '../guests/guestProfiles';
import { AGE_CLASSES, AGE_LABELS, GROUP_LEAVE_LABELS, GROUP_TYPE_LABELS, GROUP_TYPES, type GroupType } from '../guests/groups';
import { el, fmtSigned } from './Hud';
import { PriceStepper } from './PriceStepper';

/** 營運面板需要的資料與操作（由 Game 實作） */
export interface OpsSource {
  readonly phase: ParkPhase;
  readonly day: number;
  readonly minute: number;
  readonly money: number;
  readonly guestsInPark: number;
  readonly ticketPrice: number;
  readonly ticketReference: number;
  readonly priceMin: number;
  readonly priceMax: number;
  readonly maintenance: number;
  /** 目前門票下願意入園的遊客比例（0–1，估計值） */
  acceptShare(price: number): number;
  today(): { totals: Readonly<KindTotals>; operatingRevenue: number; operatingCost: number; operatingProfit: number; netChange: number; startMoney: number };
  todayGuests(): { admissions: number; rejected: number; ridesCompleted: number };
  /** M06：園區評價、園內平均滿意度、今日離園統計與主要不滿原因 */
  satisfaction(): { rating: ParkRating; average: number | null; leaves: { left: number; early: number; abnormal: number }; complaints: readonly ComplaintStat[] };
  /** M07-A：園區清潔度與清潔工作、今日員工薪資 */
  cleaning(): OpsCleaning;
  /** M07-B：設施耐久度、故障與維修技師 */
  upkeep(): OpsUpkeep;
  /** M08-A：園區聲望、等級、吸引力與客源 */
  reputation(): OpsReputation;
  /** M09-B：遊客類型與暈眩 */
  profiles(): OpsProfiles;
  /** M09-C：群組遊客 */
  groups(): OpsGroups;
  /** 沒有可遊玩設施等提醒（無則 null） */
  warning(): string | null;
  records(): readonly FinanceRecord[];
  facilityName(id: number): string;
  history(): readonly DayReport[];
  open(): void;
  setTicket(price: number): number;
  nextDay(): void;
  /** M11：園區模擬容量 */
  capacity(): OpsCapacity;
  setCapacity(n: number): { ok: boolean; reason?: string };
  /** M11：經營分析（已結算報表；day＝null 為最近一日；沒有報表時為 null） */
  analysis(day: number | null): BusinessAnalysis | null;
}

/** M11：營運面板的園區模擬容量 */
export interface OpsCapacity {
  readonly setting: number;
  readonly effective: number;
  readonly stress: number | null;
  readonly adjustable: boolean;
  readonly legacyHint: string | null;
}

/** M07-A：營運面板的清潔與員工摘要 */
export interface OpsCleaning {
  /** 園區清潔度（0–100）與分項（無垃圾桶／廁所時為 null） */
  readonly score: number;
  readonly parts: { litter: number; bins: number | null; restrooms: number | null };
  readonly litter: number;
  readonly fullBins: number;
  readonly bins: number;
  readonly pending: number;
  readonly staff: number;
  readonly working: number;
  readonly wages: { amount: number; staff: number; fixed: boolean; mechanicWages: number; mechanics: number };
  readonly today: CleaningReport;
}

/** M07-B：營運面板的設施維修摘要 */
export interface OpsUpkeep {
  readonly rides: readonly { id: number; name: string; durability: number; condition: string; conditionKey: string; work: string | null }[];
  readonly mechanics: number;
  readonly working: number;
  readonly pending: number;
  readonly today: UpkeepReport;
}

/** M08-A：營運面板的聲望與客源 */
export interface OpsReputation {
  readonly value: number;
  readonly progress: LevelProgress;
  /** 今日吸引力倍率（fixed＝開園時已確定；否則為依目前聲望的預估） */
  readonly attraction: { readonly value: number; readonly fixed: boolean };
  readonly demand: DemandReport;
  readonly rejectReasons: Readonly<Record<RejectReason, number>>;
  /** 最近的聲望結算紀錄（舊 → 新） */
  readonly history: readonly ReputationDay[];
  readonly inPark: number;
}

/** M09-B：營運面板的遊客類型與暈眩（inPark／sick／resting 為目前在園；today 為今日累計） */
export interface OpsProfiles {
  readonly keys: readonly ProfileKey[];
  readonly labels: readonly string[];
  readonly inPark: Readonly<Record<ProfileKey, number>>;
  readonly sick: number;
  readonly resting: number;
  readonly today: ProfileReport;
}

/** M09-C：營運面板的群組摘要（組數與人數分開；單人每人一組） */
export interface OpsGroups {
  readonly groupsNow: Readonly<Record<GroupType, number>>;
  readonly guestsNow: Readonly<Record<GroupType, number>>;
  /** 目前正在等待成員／部分成員搭乘中的群組數 */
  readonly waitingNow: number;
  readonly today: GroupReport;
}

export type OpsTab = 'ops' | 'records' | 'report' | 'analysis';

/** 拒絕入園與無法入園的原因（顯示順序） */
const REJECT_LABELS: Record<RejectReason, string> = {
  'ticket-price': '門票太貴',
  'ride-price': '設施票價太貴',
  'no-money': '預算不足',
  'no-ride': '沒有可遊玩設施',
  intensity: '沒有符合刺激度接受範圍的設施',
};

const TABS: [OpsTab, string][] = [
  ['ops', '營運'],
  ['records', '財務紀錄'],
  ['report', '每日報表'],
  ['analysis', '經營分析'],
];

const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;
const pct = (v: number | null) => (v === null ? '無資料' : `${Math.round(v * 100)}%`);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * 營運面板（置中對話框）：營業與門票、今日收支、財務紀錄、每日結算報表（近 7 日趨勢、設施排行、與前一日比較、下一日）。
 * 資料只讀自 OpsSource；開啟時由 Game 定期呼叫 refresh()。
 */
export class OpsPanel {
  readonly root: HTMLElement;
  private readonly src: OpsSource;
  private readonly tabBtns = new Map<OpsTab, HTMLButtonElement>();
  private readonly body: HTMLElement;
  private readonly opsView: HTMLElement;
  private readonly opsDynamic: HTMLElement;
  private readonly openBtn: HTMLButtonElement;
  private readonly ticket: PriceStepper;
  private readonly ticketHint: HTMLElement;
  private readonly capBtns = new Map<number, HTMLButtonElement>();
  private readonly capHint: HTMLElement;
  private capKey = '';
  private readonly recordsView: HTMLElement;
  private readonly recordsList: HTMLElement;
  private readonly recordsFilter: HTMLSelectElement;
  private readonly reportView: HTMLElement;
  private readonly analysisView: HTMLElement;
  private analysisDay: number | null = null;
  private analysisKey = '';
  private tab: OpsTab = 'ops';
  private reportDay: number | null = null;
  private reportKey = '';
  private dynKey = '';
  private recKey = '';
  private readonly onClose: () => void;

  constructor(parent: HTMLElement, src: OpsSource, onClose: () => void = () => {}) {
    this.src = src;
    this.onClose = onClose;
    this.root = el('section', 'ops-card panel');
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', '營運面板');
    this.root.hidden = true;
    const head = el('div', 'ops-head');
    head.append(el('h2', 'ops-title', '園區營運'));
    const tabs = el('div', 'ops-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of TABS) {
      const b = el('button', 'ops-tab', label) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.tab = id;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-label', label);
      b.addEventListener('click', () => this.show(id));
      this.tabBtns.set(id, b);
      tabs.append(b);
    }
    const close = el('button', 'help-close ops-close', '✕') as HTMLButtonElement;
    close.type = 'button';
    close.setAttribute('aria-label', '關閉營運面板');
    close.addEventListener('click', () => this.close());
    head.append(tabs, close);

    // —— 營運：開始營業、門票、今日收支 ——
    this.opsView = el('div', 'ops-view');
    const ticketRow = el('div', 'ops-ticket');
    this.ticket = new PriceStepper({
      label: '入園門票',
      aria: '入園門票',
      min: src.priceMin,
      max: src.priceMax,
      onChange: (v) => {
        const p = src.setTicket(v);
        this.refresh(true);
        return p;
      },
    });
    this.ticketHint = el('div', 'ops-hint');
    ticketRow.append(this.ticket.root, this.ticketHint);
    this.openBtn = el('button', 'ctx-btn tone-primary ops-open', '開始營業') as HTMLButtonElement;
    this.openBtn.type = 'button';
    this.openBtn.dataset.action = 'ops-open';
    this.openBtn.setAttribute('aria-label', '開始營業');
    this.openBtn.addEventListener('click', () => src.open());
    // M11：園區模擬容量（只在準備中或結算時可調整；與畫質設定分開，不隨 FPS 自動改變）
    const capRow = el('div', 'ops-ticket ops-capacity');
    const capHead = el('div', 'cap-head');
    capHead.append(el('span', 'ps-label', '園區模擬容量'));
    const capSeg = el('div', 'cap-seg');
    capSeg.setAttribute('role', 'radiogroup');
    capSeg.setAttribute('aria-label', '園區模擬容量');
    for (const n of CAPACITY_RULES.options) {
      const b = el('button', 'cap-opt', `${CAPACITY_RULES.labels[n]} ${n}`) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.cap = String(n);
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', `園區模擬容量：${CAPACITY_RULES.labels[n]} ${n} 人`);
      b.addEventListener('click', () => {
        const r = src.setCapacity(n);
        if (!r.ok && r.reason) this.capHint.textContent = r.reason;
        this.refresh(true);
      });
      this.capBtns.set(n, b);
      capSeg.append(b);
    }
    capHead.append(capSeg);
    this.capHint = el('div', 'ops-hint cap-hint');
    capRow.append(capHead, this.capHint);
    this.opsDynamic = el('div', 'ops-dynamic');
    this.opsView.append(ticketRow, capRow, this.openBtn, this.opsDynamic);

    this.recordsView = el('div', 'ops-view ops-records');
    // 類型篩選：票價紀錄數量多，篩選後仍可查到門票、成本、建造等紀錄
    const filterRow = el('label', 'rec-filter');
    filterRow.append(el('span', '', '類型'));
    this.recordsFilter = document.createElement('select');
    this.recordsFilter.setAttribute('aria-label', '篩選財務紀錄類型');
    this.recordsFilter.append(new Option('全部', ''), ...FINANCE_KINDS.map((k) => new Option(FINANCE_LABELS[k], k)));
    this.recordsFilter.addEventListener('change', () => this.refresh(true));
    this.recordsFilter.addEventListener('keydown', (e) => e.stopPropagation());
    filterRow.append(this.recordsFilter);
    this.recordsList = el('div', 'rec-list');
    this.recordsView.append(filterRow, this.recordsList);
    this.reportView = el('div', 'ops-view ops-report');
    this.body = el('div', 'ops-body');
    this.analysisView = el('div', 'ops-view ops-analysis');
    this.analysisView.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('button');
      if (t?.dataset.aday) {
        this.analysisDay = Number(t.dataset.aday);
        this.refresh(true);
      }
    });
    this.body.append(this.opsView, this.recordsView, this.reportView, this.analysisView);
    this.root.append(head, this.body);
    // 報表內的按鈕（事件委派，報表內容會重建）
    this.reportView.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('button');
      if (!t) return;
      if (t.dataset.day) {
        this.reportDay = Number(t.dataset.day);
        this.refresh(true);
      } else if (t.dataset.action === 'next-day') {
        src.nextDay();
      } else if (t.dataset.action === 'report-close') this.close();
    });
    parent.append(this.root);
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  get activeTab(): OpsTab {
    return this.tab;
  }

  show(tab: OpsTab = this.tab, day: number | null = null): void {
    this.tab = tab;
    if (day !== null) this.reportDay = day;
    this.root.hidden = false;
    for (const [id, b] of this.tabBtns) {
      b.setAttribute('aria-selected', String(id === tab));
    }
    this.opsView.hidden = tab !== 'ops';
    this.recordsView.hidden = tab !== 'records';
    this.reportView.hidden = tab !== 'report';
    this.analysisView.hidden = tab !== 'analysis';
    this.root.dataset.tab = tab;
    this.refresh(true);
  }

  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.onClose();
  }

  /** 重新整理目前分頁（內容不變時不重建 DOM） */
  refresh(force = false): void {
    if (this.root.hidden) return;
    if (force) {
      this.dynKey = '';
      this.recKey = '';
      this.reportKey = '';
      this.analysisKey = '';
    }
    if (this.tab === 'ops') this.renderOps();
    else if (this.tab === 'records') this.renderRecords();
    else if (this.tab === 'analysis') this.renderAnalysis();
    else this.renderReport();
  }

  private renderOps(): void {
    const s = this.src;
    this.ticket.set(s.ticketPrice);
    const share = s.acceptShare(s.ticketPrice);
    this.ticketHint.textContent = `參考價 ${money(s.ticketReference)}・預估約 ${Math.round(share * 100)}% 遊客願意付費入園；調整只影響之後入園的遊客`;
    this.openBtn.hidden = s.phase !== 'preparing';
    this.renderCapacity();
    const t = s.today();
    const g = s.todayGuests();
    const warn = s.warning();
    const sat = s.satisfaction();
    const avg = sat.average === null ? null : Math.round(sat.average);
    const c = s.cleaning();
    const ck = [Math.round(c.score), c.litter, c.fullBins, c.bins, c.pending, c.staff, c.working, c.wages, c.today.litterGenerated, c.today.litterCleaned, c.today.binsEmptied, c.today.restroomsCleaned];
    const u = s.upkeep();
    const uk = [u.rides.map((x) => [x.id, Math.round(x.durability), x.conditionKey, x.work]), u.mechanics, u.working, u.pending, u.today.maints, u.today.repairs, u.today.breakdowns, Math.round(u.today.downtime)];
    const rp = s.reputation();
    const rk = [rp.value, rp.progress.level, rp.attraction, rp.demand, rp.rejectReasons, rp.history.length, rp.inPark];
    const pf = s.profiles();
    const gp = s.groups();
    const key = JSON.stringify([s.phase, s.day, fmtClock(s.minute), s.money, s.guestsInPark, t, g, warn, sat.rating, avg, sat.leaves, sat.complaints.map((x) => [x.reason, x.guests]), ck, uk, rk, pf, gp]);
    if (key === this.dynKey) return;
    this.dynKey = key;
    const row = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
    const settled = s.phase === 'settlement';
    this.opsDynamic.innerHTML =
      `<p class="ops-state"><b>Day ${s.day}</b>・${fmtClock(s.minute)}・<span class="phase-chip ph-${s.phase}">${PHASE_LABELS[s.phase]}</span>・園內 ${s.guestsInPark} 人</p>` +
      (warn ? `<p class="ops-warn" role="alert">⚠ ${esc(warn)}</p>` : '') +
      fameOps(rp, s.phase) +
      `<h3>${settled ? '本日（已結算）' : '今日'}收支</h3>` +
      `<table class="ops-table"><tbody>` +
      row('入園人數', `${g.admissions} 人${g.rejected ? `（未入園 ${g.rejected} 人）` : ''}`) +
      row('完成搭乘', `${g.ridesCompleted} 次`) +
      row('門票收入', money(t.totals.ticket), 'inc') +
      row('設施收入', money(t.totals['ride-fare']), 'inc') +
      row('餐飲收入', money(t.totals['food-sale']), 'inc') +
      row('設施營運成本', money(-t.totals['ride-cost']), 'exp') +
      row('餐飲商品成本', money(-t.totals['food-cost']), 'exp') +
      row('園區維護費', t.totals.maintenance ? money(-t.totals.maintenance) : `結算時扣除 ${money(s.maintenance)}`, 'exp') +
      row(
        '員工薪資',
        t.totals['staff-wage'] + t.totals['mechanic-wage']
          ? money(-(t.totals['staff-wage'] + t.totals['mechanic-wage']))
          : c.wages.amount
            ? `結算時扣除 ${money(c.wages.amount)}（${c.wages.staff} 名${c.wages.mechanics ? `，含技師 ${c.wages.mechanics} 名 ${money(c.wages.mechanicWages)}` : ''}${c.wages.fixed ? '' : '・預估'}）`
            : '$0（沒有員工）',
        'exp',
      ) +
      row('設施保養費', money(-t.totals['ride-maint']), 'exp') +
      row('故障維修費', money(-t.totals['ride-repair']), 'exp') +
      row('營業利潤', fmtSigned(t.operatingProfit), `sum ${t.operatingProfit < 0 ? 'neg' : 'pos'}`) +
      row('建造支出', money(-t.totals.build), 'exp') +
      row('設施升級支出', money(-t.totals['ride-upgrade']), 'exp') +
      row('外觀購買支出', money(-t.totals['ride-skin']), 'exp') +
      row('土地購買支出', money(-t.totals.land), 'exp') +
      row('投資合計', money(-(t.totals.build + t.totals['ride-upgrade'] + t.totals['ride-skin'] + t.totals.land)), 'sum') +
      row('拆除退款', money(t.totals.refund), 'inc') +
      row('淨現金變化', fmtSigned(t.netChange), `sum ${t.netChange < 0 ? 'neg' : 'pos'}`) +
      row('期初資金', money(t.startMoney)) +
      row(settled ? '期末資金' : '目前資金', money(settled ? t.startMoney + t.netChange : s.money), s.money < 0 ? 'neg' : '') +
      `</tbody></table>` +
      (s.money < 0 ? `<p class="ops-warn">⚠ 資金為負數：無法建造新設施（可繼續營運，沒有貸款或破產）</p>` : '') +
      `<h3>遊客滿意度</h3>` +
      `<table class="ops-table sat-table"><tbody>` +
      row('園區評價', ratingHtml(sat.rating)) +
      row('園內平均滿意度', avg === null ? '園內沒有遊客' : `${avg}／100`) +
      row('今日離園', `${sat.leaves.left} 人${sat.leaves.early ? `（提早離園 ${sat.leaves.early}）` : ''}${sat.leaves.abnormal ? `・異常清除 ${sat.leaves.abnormal}` : ''}`) +
      row('主要不滿', complaintText(sat.complaints)) +
      `</tbody></table>` +
      `<p class="ops-note">評價＝今日正常離園遊客的平均最終滿意度（異常清除不計入）；結算時以評價更新園區聲望，聲望決定之後的潛在客源</p>` +
      profileOps(pf, settled) +
      groupOps(gp, settled) +
      `<h3>園區清潔</h3>` +
      `<table class="ops-table clean-table"><tbody>` +
      row('園區清潔度', cleanHtml(c.score)) +
      row('地面垃圾', `${c.litter} 件`, c.litter >= 10 ? 'neg' : '') +
      row('已滿垃圾桶', `${c.fullBins}／${c.bins} 個`, c.fullBins ? 'neg' : '') +
      row('待處理清潔工作', `${c.pending} 項`) +
      row('清潔人員', c.staff ? `${c.staff} 名${s.phase === 'open' || s.phase === 'closing' ? `・工作中 ${c.working}` : ''}` : '尚未聘僱（可在「員工」面板聘僱）') +
      row('今日清潔', `清除垃圾 ${c.today.litterCleaned}・清空垃圾桶 ${c.today.binsEmptied}・清潔廁所 ${c.today.restroomsCleaned}`) +
      `</tbody></table>` +
      upkeepOps(u, s.phase);
  }

  private renderCapacity(): void {
    const c = this.src.capacity();
    const key = JSON.stringify(c);
    if (key === this.capKey) return;
    this.capKey = key;
    for (const [n, b] of this.capBtns) {
      b.setAttribute('aria-checked', String(n === c.setting));
      b.disabled = !c.adjustable;
    }
    const base = c.adjustable
      ? '同時在園人數上限：只減少因人數上限被擋在門外的遊客，不會增加潛在客源。人數越多越吃效能，與畫質設定分開。'
      : '營業中不能調整：請在準備中或每日結算時變更。';
    this.capHint.innerHTML =
      esc(base) +
      (c.stress !== null ? `<br><b>壓力測試覆寫：目前上限 ${c.stress} 人（不寫入存檔）</b>` : '') +
      (c.legacyHint ? `<br><span class="cap-legacy">💡 ${esc(c.legacyHint)}</span>` : '');
  }

  private renderRecords(): void {
    const all = this.src.records();
    const last = all[all.length - 1];
    const kind = this.recordsFilter.value as FinanceKind | '';
    const key = `${all.length}|${last?.id ?? 0}|${kind}`;
    if (key === this.recKey) return;
    this.recKey = key;
    const recs = kind ? all.filter((r) => r.kind === kind) : all;
    const shown = recs.slice(-60).reverse();
    const who = (r: FinanceRecord) =>
      r.guestId !== undefined && r.facilityId !== undefined
        ? `遊客 #${r.guestId}・${esc(this.src.facilityName(r.facilityId))}`
        : r.guestId !== undefined
          ? `遊客 #${r.guestId}`
          : r.facilityId !== undefined
            ? esc(this.src.facilityName(r.facilityId))
            : '園區';
    this.recordsList.innerHTML =
      `<p class="ops-note">${kind ? `${FINANCE_LABELS[kind]}：` : ''}最近 ${shown.length} 筆（共 ${last?.id ?? 0} 筆，保留最近 ${all.length} 筆）；正數＝資金增加，負數＝資金減少</p>` +
      (shown.length === 0
        ? `<p class="ops-empty">${kind ? '沒有此類型的紀錄' : '尚無財務紀錄'}</p>`
        : `<table class="ops-table rec-table"><thead><tr><th>#</th><th>時間</th><th>類型</th><th>對象</th><th>金額</th></tr></thead><tbody>` +
          shown
            .map(
              (r) =>
                `<tr class="${r.amount < 0 ? 'exp' : 'inc'}"><td>${r.id}</td><td>D${r.day} ${fmtClock(r.minute)}</td><td>${FINANCE_LABELS[r.kind]}</td><td class="who">${who(r)}</td><td>${fmtSigned(r.amount)}</td></tr>`,
            )
            .join('') +
          `</tbody></table>`);
  }

  /** M11 經營分析：只讀已結算報表與財務累計；回收期標示為估算 */
  private renderAnalysis(): void {
    const s = this.src;
    const hist = s.history();
    const a = s.analysis(this.analysisDay);
    const key = a ? `${hist.length}|${hist[hist.length - 1]?.day}|${a.day}|${a.payback.investment}` : 'empty';
    if (key === this.analysisKey) return;
    this.analysisKey = key;
    if (!a) {
      this.analysisView.innerHTML = `<p class="ops-empty">尚未完成任何營業日。經營分析使用已結算的每日報表，閉園結算後即可查看。</p>`;
      return;
    }
    const n = (v: number | null, unit = '') => (v === null ? '無資料' : `${v.toLocaleString('en-US')}${unit}`);
    const sec = (v: number | null) => (v === null ? '無資料' : `${Math.round(v)} 秒`);
    const line = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
    const stay =
      a.stayAvg === null ? '無資料' : `${Math.round(a.stayAvg)} 模擬秒（約遊戲時間 ${Math.round(a.stayAvg * minutesPerSecond())} 分鐘）`;
    const pb = a.payback;
    const payback =
      pb.days !== null
        ? `約 ${pb.days.toLocaleString('en-US')} 個營業日（估算）`
        : `無法估算（${pb.reason === 'loss' ? '近期平均營業利潤 ≤ 0' : `已結算 ${pb.sampleDays} 日，至少需要 3 日`}）`;
    const profitCls = a.operatingProfit < 0 ? 'neg' : 'pos';
    const rides = [...a.rides].sort((p, q) => q.net - p.net || q.riders - p.riders);
    this.analysisView.innerHTML =
      `<div class="rep-days" role="group" aria-label="選擇分析日期">${hist
        .map((h) => `<button type="button" class="rep-day" data-aday="${h.day}" aria-pressed="${h.day === a.day}" aria-label="Day ${h.day} 經營分析">D${h.day}</button>`)
        .join('')}</div>` +
      `<div class="rep-head"><h3>Day ${a.day} 經營分析</h3><span class="rep-badge ${profitCls}">營業利潤 ${fmtSigned(a.operatingProfit)}</span></div>` +
      `<div class="rep-grid">` +
      `<table class="ops-table"><caption>客源</caption><tbody>` +
      line('潛在遊客', n(a.potential, ' 人')) +
      line('實際入園', `${a.admitted.toLocaleString('en-US')} 人`) +
      line('人數上限擋下', n(a.capacityBlocked, ' 人') + (a.capacity !== null ? `<small>（容量 ${a.capacity}）</small>` : '')) +
      line('價格拒絕', `${a.priceRejects} 人<small>（門票／票價／預算）</small>`) +
      line('偏好拒絕', `${a.preferenceRejects} 人<small>（刺激度／無可玩設施）</small>`) +
      (a.unreachable ? line('道路未連接', `${a.unreachable} 人`) : '') +
      `</tbody></table>` +
      `<table class="ops-table"><caption>遊客</caption><tbody>` +
      line('平均停留', stay) +
      line('人均搭乘', a.ridesPerGuest === null ? '無資料' : `${a.ridesPerGuest.toFixed(2)} 次`) +
      line('人均消費', a.spendPerGuest === null ? '無資料' : `${money(Math.round(a.spendPerGuest))}<small>（門票＋設施＋餐飲）</small>`) +
      line('平均排隊', sec(a.queueAvg)) +
      line('最長排隊', sec(a.queueMax)) +
      line('放棄排隊', n(a.abandons, ' 人')) +
      `</tbody></table>` +
      `<table class="ops-table"><caption>營收與回收</caption><tbody>` +
      line('設施收入', money(a.rideRevenue), 'inc') +
      line('設施營運成本', money(-a.rideCost), 'exp') +
      line('設施座位利用率', pct(a.utilization)) +
      line('營業收入', money(a.operatingRevenue), 'inc') +
      line('營業成本', money(-a.operatingCost), 'exp') +
      line('營業利潤', fmtSigned(a.operatingProfit), `sum ${profitCls}`) +
      line('目前淨投資', money(pb.investment)) +
      line('近期平均營業利潤', pb.avgProfit === null ? '無資料' : `${fmtSigned(Math.round(pb.avgProfit))}<small>（${pb.sampleDays} 日）</small>`) +
      line('投資回收期', payback, pb.days === null ? 'ops-note' : '') +
      `</tbody></table>` +
      `</div>` +
      `<p class="ops-note">回收期為估算：以目前淨投資（建造＋升級＋外觀＋土地 − 拆除退款）÷ 最近最多 7 個已結算日的平均營業利潤，不代表未來實際收益。</p>` +
      `<h3>建議 <small>（依當日數據）</small></h3>` +
      `<ul class="analysis-tips">${a.suggestions.map((t) => `<li data-tip="${t.key}">${esc(t.text)}</li>`).join('')}</ul>` +
      `<h3>設施營運 <small>（依淨額排序）</small></h3>` +
      (rides.length === 0
        ? `<p class="ops-empty">沒有遊樂設施</p>`
        : `<div class="table-scroll"><table class="ops-table ride-table"><thead><tr><th>設施</th><th>搭乘</th><th>運轉</th><th>收入</th><th>成本</th><th>淨額</th><th>載客率</th><th>平均排隊</th><th>放棄</th></tr></thead><tbody>` +
          rides
            .map(
              (x) =>
                `<tr><th scope="row">${esc(x.name)} #${x.id}</th><td>${x.riders}</td><td>${x.runs}</td><td>${money(x.revenue)}</td><td>${money(-x.cost)}</td><td class="${x.net < 0 ? 'neg' : ''}">${fmtSigned(x.net)}</td><td>${pct(x.load)}</td><td>${sec(x.queueAvg)}</td><td>${x.abandons ?? '無資料'}</td></tr>`,
            )
            .join('') +
          `</tbody></table></div>`);
  }

  private renderReport(): void {
    const s = this.src;
    const hist = s.history();
    if (hist.length === 0) {
      const key = 'empty';
      if (this.reportKey === key) return;
      this.reportKey = key;
      this.reportView.innerHTML = `<p class="ops-empty">尚未完成任何營業日。開始營業，18:00 閉園清場後會產生結算報表。</p>`;
      return;
    }
    const latest = hist[hist.length - 1];
    let r = hist.find((h) => h.day === this.reportDay) ?? latest;
    if (this.reportDay === null) r = latest;
    const settlement = s.phase === 'settlement';
    const key = `${hist.length}|${latest.day}|${r.day}|${settlement}`;
    if (key === this.reportKey) return;
    this.reportKey = key;
    const prev = hist.find((h) => h.day === r.day - 1) ?? null;
    const profitCls = r.operatingProfit < 0 ? 'neg' : 'pos';
    const delta = (cur: number, old: number | undefined, fmt: (n: number) => string) => {
      if (old === undefined) return '<span class="delta">—</span>';
      const d = cur - old;
      return `<span class="delta ${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '▲' : d < 0 ? '▼' : '＝'} ${fmt(Math.abs(d))}</span>`;
    };
    const plain = (n: number) => n.toLocaleString('en-US');
    const m = (n: number) => `$${n.toLocaleString('en-US')}`;
    const ranked = [...r.rides].sort((a, b) => b.net - a.net || b.riders - a.riders);
    const line = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
    this.reportView.innerHTML =
      `<div class="rep-days" role="group" aria-label="選擇報表日期">${hist
        .map((h) => `<button type="button" class="rep-day" data-day="${h.day}" aria-pressed="${h.day === r.day}" aria-label="Day ${h.day} 報表">D${h.day}</button>`)
        .join('')}</div>` +
      `<div class="rep-head"><h3>Day ${r.day} 結算</h3><span class="rep-badge ${profitCls}">${r.operatingProfit < 0 ? '虧損' : '盈餘'} ${fmtSigned(r.operatingProfit)}</span></div>` +
      `<div class="rep-grid">` +
      `<table class="ops-table"><tbody>` +
      line('入園人數', `${r.admissions} 人${r.rejected ? `（未入園 ${r.rejected}）` : ''}`) +
      line('完成搭乘', `${r.ridesCompleted} 次`) +
      line('門票收入', money(r.ticketRevenue), 'inc') +
      line('設施收入', money(r.rideRevenue), 'inc') +
      line('餐飲收入', money(r.foodRevenue), 'inc') +
      line('營業收入', money(r.operatingRevenue), 'sum') +
      line('設施營運成本', money(-r.rideCosts), 'exp') +
      line('餐飲商品成本', money(-r.foodCost), 'exp') +
      line('園區維護費', money(-r.maintenance), 'exp') +
      line('員工薪資', money(-r.wages), 'exp') +
      line('設施保養費', money(-r.upkeep.maintCost), 'exp') +
      line('故障維修費', money(-r.upkeep.repairCost), 'exp') +
      line('營業成本', money(-r.operatingCost), 'sum') +
      line('營業利潤', fmtSigned(r.operatingProfit), `sum ${profitCls}`) +
      `</tbody></table>` +
      `<table class="ops-table"><tbody>` +
      line('建造支出', money(-r.buildSpend), 'exp') +
      line('設施升級支出', money(-r.upgradeSpend), 'exp') +
      line('外觀購買支出', money(-r.skinSpend), 'exp') +
      line('土地購買支出', money(-(r.landSpend ?? 0)), 'exp') +
      line('累計土地支出', money(-(r.landTotal ?? 0))) +
      line('投資合計', money(-r.investment), 'sum') +
      line('拆除退款', money(r.refunds), 'inc') +
      line('淨現金變化', fmtSigned(r.netChange), `sum ${r.netChange < 0 ? 'neg' : 'pos'}`) +
      line('期初資金', money(r.startMoney)) +
      line('期末資金', money(r.endMoney), r.endMoney < 0 ? 'neg' : '') +
      `</tbody></table>` +
      `<table class="ops-table sat-table"><tbody>` +
      line('園區評價', ratingHtml(r.rating)) +
      line('平均滿意度', r.rating.score === null ? '尚無資料' : `${Math.round(r.rating.score)}／100（${r.rating.samples} 人）`) +
      line('提早離園', `${r.earlyLeaves} 人${r.abnormalLeaves ? `・異常清除 ${r.abnormalLeaves}` : ''}`) +
      line('主要不滿', complaintText(r.complaints)) +
      line('餐飲淨額', fmtSigned(r.foodNet), r.foodNet < 0 ? 'neg' : '') +
      `</tbody></table>` +
      `<table class="ops-table cmp-table"><caption>與前一日比較</caption><tbody>` +
      (prev
        ? line('入園人數', delta(r.admissions, prev.admissions, plain)) +
          line('營業收入', delta(r.operatingRevenue, prev.operatingRevenue, m)) +
          line('營業利潤', delta(r.operatingProfit, prev.operatingProfit, m)) +
          line('餐飲收入', delta(r.foodRevenue, prev.foodRevenue, m)) +
          line('完成搭乘', delta(r.ridesCompleted, prev.ridesCompleted, plain)) +
          (r.demand && prev.demand ? line('潛在客源', delta(r.demand.potential, prev.demand.potential, plain)) : '')
        : `<tr><td colspan="2" class="ops-note">${hist[0].day === r.day && r.day > 1 ? '前一日資料已超出保留範圍' : '首日，沒有前一日資料'}</td></tr>`) +
      `</tbody></table>` +
      `</div>` +
      fameSection(r, hist) +
      profileSection(r) +
      groupSection(r) +
      cleaningSection(r) +
      upkeepSection(r) +
      `<h3>設施表現與排行 <small>（依淨額排序）</small></h3>` +
      (ranked.length === 0
        ? `<p class="ops-empty">沒有遊樂設施</p>`
        : `<div class="table-scroll"><table class="ops-table ride-table"><thead><tr><th>#</th><th>設施</th><th>搭乘</th><th>運轉</th><th>收入</th><th>成本</th><th>淨額</th><th>載客率</th></tr></thead><tbody>` +
          ranked.map((x, i) => rideRow(x, i + 1)).join('') +
          `</tbody></table></div>`) +
      `<h3>商店與服務設施</h3>` +
      (r.services.length === 0
        ? `<p class="ops-empty">沒有商店或服務設施</p>`
        : `<div class="table-scroll"><table class="ops-table svc-table"><thead><tr><th>設施</th><th>使用</th><th>收入</th><th>商品成本</th><th>淨額</th></tr></thead><tbody>` +
          [...r.services].sort((a, b) => b.net - a.net || b.uses - a.uses).map(serviceRow).join('') +
          `</tbody></table></div>`) +
      `<h3>近 ${hist.length} 日趨勢</h3>` +
      trendChart(hist, r.day) +
      `<div class="rep-actions">` +
      (settlement && r.day === latest.day ? `<button type="button" class="ctx-btn tone-primary" data-action="next-day" aria-label="進入下一日">下一日 → Day ${latest.day + 1}</button>` : '') +
      `<button type="button" class="ctx-btn" data-action="report-close" aria-label="關閉報表">關閉</button>` +
      `</div>`;
  }
}

/** 清潔度：數值＋文字等級（不只靠顏色） */
function cleanHtml(score: number): string {
  const v = Math.round(score);
  const level = v >= 85 ? ['good', '乾淨'] : v >= 60 ? ['ok', '尚可'] : v >= 35 ? ['low', '髒亂'] : ['bad', '非常髒亂'];
  return `<span class="clean-level cl-${level[0]}">${v}／100・${level[1]}</span>`;
}

/** 每日報表：清潔與員工 */
function cleaningSection(r: DayReport): string {
  const c = r.cleaning;
  const line = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  return (
    `<h3>清潔與員工</h3>` +
    `<div class="rep-grid">` +
    `<table class="ops-table"><tbody>` +
    line('清潔人員', `${r.staffCount - r.mechanicCount} 名`) +
    line('清潔人員薪資', money(-(r.wages - r.mechanicWages)), 'exp') +
    line('平均清潔度', c.cleanlinessAvg === null ? '無資料' : cleanHtml(c.cleanlinessAvg)) +
    line('結算時清潔度', cleanHtml(c.cleanlinessEnd)) +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('產生垃圾', `${c.litterGenerated} 件`) +
    line('投入垃圾桶', `${c.litterBinned} 件`) +
    line('丟在道路', `${c.litterDropped} 件`, c.litterDropped ? 'neg' : '') +
    line('閉園剩餘垃圾', `${c.litterAtClose} 件${c.fullBinsAtClose ? `・滿桶 ${c.fullBinsAtClose}` : ''}`, c.litterAtClose ? 'neg' : '') +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('清除垃圾', `${c.litterCleaned} 件`) +
    line('清空垃圾桶', `${c.binsEmptied} 次`) +
    line('清潔廁所', `${c.restroomsCleaned} 次`) +
    line('人均工作', r.staffCount ? `${((c.litterCleaned + c.binsEmptied + c.restroomsCleaned) / r.staffCount).toFixed(1)} 項` : '—') +
    `</tbody></table>` +
    `</div>`
  );
}

/** 停機時間：模擬秒換算為遊戲時間（分鐘） */
function downtimeText(seconds: number): string {
  const min = Math.round(seconds * minutesPerSecond(ECONOMY));
  if (min <= 0) return '0 分鐘';
  return min >= 60 ? `${Math.floor(min / 60)} 小時 ${min % 60} 分鐘` : `${min} 分鐘`;
}

/** 營運面板：設施耐久度、故障與維修技師 */
function upkeepOps(u: OpsUpkeep, phase: ParkPhase): string {
  const row = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  const broken = u.rides.filter((x) => x.conditionKey === 'broken').length;
  const need = u.rides.filter((x) => x.conditionKey === 'need').length;
  const onDuty = phase === 'open' || phase === 'closing';
  return (
    `<h3>設施維修</h3>` +
    `<table class="ops-table upkeep-table"><tbody>` +
    row('故障設施', broken ? `${broken} 座（不接待遊客）` : '0 座', broken ? 'neg' : '') +
    row('需要保養', `${need} 座`, need ? 'neg' : '') +
    row('維修技師', u.mechanics ? `${u.mechanics} 名${onDuty ? `・工作中 ${u.working}` : ''}` : broken ? '⚠ 尚未聘僱：故障設施無法修復' : '尚未聘僱（可在「員工」面板聘僱）', !u.mechanics && broken ? 'neg' : '') +
    row('待處理維修', `${u.pending} 項`) +
    row('今日保養／維修', `保養 ${u.today.maints} 次 ${money(u.today.maintCost)}・維修 ${u.today.repairs} 次 ${money(u.today.repairCost)}`) +
    row('今日故障／停機', `故障 ${u.today.breakdowns} 次・停機 ${downtimeText(u.today.downtime)}`) +
    `</tbody></table>` +
    (u.rides.length
      ? `<ul class="dur-list">${u.rides
          .map(
            (x) =>
              `<li class="dur-${x.conditionKey}"><span class="dur-name">${esc(x.name)} #${x.id}</span><span class="dur-bar" role="img" aria-label="耐久度 ${Math.round(x.durability)}%"><i style="width:${Math.max(0, Math.min(100, x.durability))}%"></i></span><b>${Math.round(x.durability)}%</b><span class="dur-cond">${esc(x.work ?? x.condition)}</span></li>`,
          )
          .join('')}</ul>`
      : '')
  );
}

/** 每日報表：保養與維修 */
function upkeepSection(r: DayReport): string {
  const u = r.upkeep;
  const line = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  const rides = [...r.rides].sort((a, b) => b.downtime - a.downtime || a.id - b.id);
  return (
    `<h3>保養與維修</h3>` +
    `<div class="rep-grid">` +
    `<table class="ops-table"><tbody>` +
    line('維修技師', `${r.mechanicCount} 名`) +
    line('維修技師薪資', money(-r.mechanicWages), 'exp') +
    line('故障次數', `${u.breakdowns} 次`, u.breakdowns ? 'neg' : '') +
    line('結算時故障', `${u.brokenAtClose} 座`, u.brokenAtClose ? 'neg' : '') +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('保養次數', `${u.maints} 次`) +
    line('保養費用', money(-u.maintCost), 'exp') +
    line('維修次數', `${u.repairs} 次`) +
    line('維修費用', money(-u.repairCost), 'exp') +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('停機時間合計', downtimeText(u.downtime), u.downtime ? 'neg' : '') +
    line('保養與維修合計', money(-(u.maintCost + u.repairCost)), 'exp') +
    `</tbody></table>` +
    `</div>` +
    (rides.length
      ? `<div class="table-scroll"><table class="ops-table upkeep-rides"><thead><tr><th>設施</th><th>故障</th><th>保養</th><th>維修</th><th>費用</th><th>停機</th></tr></thead><tbody>` +
        rides
          .map(
            (x) =>
              `<tr class="${x.breakdowns ? 'neg' : ''}"><td class="who">${esc(x.name)} <small>#${x.id}</small></td><td>${x.breakdowns}</td><td>${x.maints}</td><td>${x.repairs}</td><td>${money(-x.upkeep)}</td><td>${downtimeText(x.downtime)}</td></tr>`,
          )
          .join('') +
        `</tbody></table></div>`
      : '')
  );
}

function serviceRow(x: ServiceReport): string {
  const free = x.kind !== 'food';
  return `<tr class="${x.net < 0 ? 'neg' : ''}"><td class="who">${esc(x.name)} <small>#${x.id}</small></td><td>${x.uses}${free ? ' 人次' : ' 份'}</td><td>${free ? '免費' : money(x.revenue)}</td><td>${free ? '—' : money(-x.cost)}</td><td>${free ? '—' : fmtSigned(x.net)}</td></tr>`;
}

/** 評價：0–100 分與星等（0.5 顆為單位）；沒有樣本時顯示「尚無評價」 */
function ratingHtml(r: ParkRating): string {
  if (r.score === null || r.stars === null) return '<span class="rating none">尚無評價</span>';
  const label = `${r.stars} 顆星，${Math.round(r.score)} 分（${r.samples} 位遊客）`;
  return `<span class="rating" role="img" aria-label="${label}"><span class="stars" aria-hidden="true"><span class="stars-on" style="width:${(r.stars / 5) * 100}%">★★★★★</span>☆☆☆☆☆</span> <b>${r.stars.toFixed(1)}</b> <small>${Math.round(r.score)} 分・${r.samples} 人</small></span>`;
}

function complaintText(list: readonly ComplaintStat[]): string {
  if (list.length === 0) return '無';
  return list
    .slice(0, 3)
    .map((c) => `${esc(c.label)}${c.guests ? ` <small>(${c.guests} 人)</small>` : ''}`)
    .join('、');
}

function rideRow(x: RideReport, rank: number): string {
  return `<tr class="${x.net < 0 ? 'neg' : ''}"><td>${rank}</td><td class="who">${esc(x.name)} <small>#${x.id}</small></td><td>${x.riders}</td><td>${x.runs}</td><td>${money(x.revenue)}</td><td>${money(-x.cost)}</td><td>${fmtSigned(x.net)}</td><td>${pct(x.load)}</td></tr>`;
}

/** 近 7 日營業收入（長條）與營業利潤（折線）；同一金額軸，含 0 基準線 */
function trendChart(hist: readonly DayReport[], selected: number): string {
  const W = 520;
  const H = 170;
  const padL = 52;
  const padR = 10;
  const padT = 12;
  const padB = 24;
  const vals = hist.flatMap((h) => [h.operatingRevenue, h.operatingProfit]);
  let hi = Math.max(0, ...vals);
  let lo = Math.min(0, ...vals);
  if (hi === lo) hi = lo + 100;
  const pad = (hi - lo) * 0.08;
  hi += pad;
  if (lo < 0) lo -= pad;
  const y = (v: number) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB);
  const slot = (W - padL - padR) / Math.max(hist.length, 1);
  const cx = (i: number) => padL + slot * (i + 0.5);
  const bw = Math.min(34, slot * 0.5);
  const fmt = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
  const ticks = [hi - pad, 0, ...(lo < 0 ? [lo + pad] : [])].filter((v, i, a) => a.indexOf(v) === i);
  let svg = `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="近 ${hist.length} 日營業收入與營業利潤：${hist
    .map((h) => `Day ${h.day} 收入 ${fmt(h.operatingRevenue)}、利潤 ${fmt(h.operatingProfit)}`)
    .join('；')}">`;
  for (const t of ticks) {
    svg += `<line class="grid${t === 0 ? ' zero' : ''}" x1="${padL}" x2="${W - padR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/>`;
    svg += `<text class="ax" x="${padL - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${fmt(t)}</text>`;
  }
  const y0 = y(0);
  hist.forEach((h, i) => {
    const top = y(Math.max(0, h.operatingRevenue));
    const hgt = Math.max(0, y0 - top);
    const x = cx(i) - bw / 2;
    // 長條：上方 4px 圓角、貼齊 0 基準線
    const r = Math.min(4, hgt, bw / 2);
    const d = hgt <= 0 ? '' : `M${x},${y0} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y0} Z`;
    svg += `<g class="bar-g${h.day === selected ? ' sel' : ''}"><title>Day ${h.day}：營業收入 ${fmt(h.operatingRevenue)}，營業利潤 ${fmt(h.operatingProfit)}</title>`;
    svg += `<rect class="hit" x="${(cx(i) - slot / 2).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${H - padT - padB}"/>`;
    if (d) svg += `<path class="bar" d="${d}"/>`;
    svg += `</g>`;
    svg += `<text class="ax${h.day === selected ? ' sel' : ''}" x="${cx(i).toFixed(1)}" y="${H - 7}" text-anchor="middle">D${h.day}</text>`;
  });
  const pts = hist.map((h, i) => `${cx(i).toFixed(1)},${y(h.operatingProfit).toFixed(1)}`);
  if (hist.length > 1) svg += `<polyline class="pline" points="${pts.join(' ')}"/>`;
  hist.forEach((h, i) => {
    svg += `<circle class="pdot" cx="${cx(i).toFixed(1)}" cy="${y(h.operatingProfit).toFixed(1)}" r="4.5"><title>Day ${h.day}：營業利潤 ${fmt(h.operatingProfit)}</title></circle>`;
  });
  svg += `</svg>`;
  const legend = `<div class="trend-legend"><span><i class="lg-bar"></i>營業收入</span><span><i class="lg-line"></i>營業利潤</span></div>`;
  return `<div class="trend-wrap">${legend}${svg}</div>`;
}

// —————————————————— M08-A：園區聲望與客源 ——————————————————

const fmtRep = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
const fmtDelta = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return r > 0 ? `▲ ${r.toFixed(2)}` : r < 0 ? `▼ ${Math.abs(r).toFixed(2)}` : '＝ 0.00';
};

/** 等級徽章與名稱 */
function levelHtml(level: number, name: string): string {
  return `<span class="fame-lv" data-lv="${level}">Lv.${level}</span> <b>${esc(name)}</b>`;
}

/** 聲望量條：目前聲望與各等級門檻刻度（不只靠顏色：附數值與文字） */
function fameMeter(value: number, p: LevelProgress): string {
  const ticks = PARK_LEVELS.slice(1)
    .map((l) => `<span class="fame-tick${l.level <= p.level ? ' done' : ''}" style="left:${l.threshold}%" title="Lv.${l.level} ${esc(l.name)}：聲望 ${l.threshold}"></span>`)
    .join('');
  const label = p.next ? `聲望 ${fmtRep(value)}／100，距離 Lv.${p.next.level} ${p.next.name}（${p.next.threshold}）還差 ${fmtRep(p.remaining)}` : `聲望 ${fmtRep(value)}／100，已達最高等級`;
  return `<div class="fame-meter" role="img" aria-label="${label}"><i style="width:${Math.max(0, Math.min(100, value))}%"></i>${ticks}</div>`;
}

/** 未入園原因（入園檢查拒絕＋人數上限＋道路未連接） */
function turnAwayText(d: DemandReport, reasons: Readonly<Record<RejectReason, number>>): string {
  const parts: string[] = [];
  for (const k of Object.keys(REJECT_LABELS) as RejectReason[]) if (reasons[k]) parts.push(`${REJECT_LABELS[k]} ${reasons[k]}`);
  if (d.capacity) parts.push(`人數上限 ${d.capacity}`);
  if (d.unreachable) parts.push(`道路未連接設施 ${d.unreachable}`);
  return parts.length ? parts.join('・') : '無';
}

/** 營運分頁：園區聲望、等級、吸引力、客源與近 7 日聲望 */
function fameOps(rp: OpsReputation, phase: ParkPhase): string {
  const p = rp.progress;
  const d = rp.demand;
  const row = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  const turned = d.potential - d.admitted;
  const full = rp.inPark >= d.maxGuests && (phase === 'open' || phase === 'closing');
  const today = phase === 'settlement' ? '本日' : '今日';
  return (
    `<h3>園區聲望</h3>` +
    `<div class="fame-card">` +
    `<div class="fame-head">${levelHtml(p.level, p.name)}<span class="fame-val">聲望 <b>${fmtRep(rp.value)}</b>／100</span></div>` +
    fameMeter(rp.value, p) +
    `<p class="fame-next">${
      p.next
        ? `下一級 ${levelHtml(p.next.level, p.next.name)}：聲望 ${p.next.threshold}・還差 <b>${fmtRep(p.remaining)}</b>（進度 ${Math.round(p.progress * 100)}%）`
        : '已解鎖最高等級'
    }${p.currentLevel < p.level ? `<br><small>目前聲望對應 Lv.${p.currentLevel}；已解鎖的等級不會收回，但客源依目前聲望計算</small>` : ''}</p>` +
    `</div>` +
    `<table class="ops-table fame-table"><tbody>` +
    row('遊客吸引力', `×${rp.attraction.value.toFixed(2)}${rp.attraction.fixed ? `（${today}・開園時確定）` : '（預估・開園時依聲望確定）'}`) +
    row('生成嘗試', `每 ${d.interval.toFixed(2)} 秒 1 位潛在遊客`) +
    row(`${today}潛在客源`, `${d.potential} 人`) +
    row(`${today}實際入園`, `${d.admitted} 人`) +
    row('未入園', turned ? `${turned} 人：${turnAwayText(d, rp.rejectReasons)}` : '0 人', turned ? 'neg' : '') +
    row('園內人數', `${rp.inPark}／${d.maxGuests} 人${full ? '・已滿' : ''}`, full ? 'neg' : '') +
    `</tbody></table>` +
    (d.capacity > 0 || full
      ? `<p class="ops-warn fame-cap" role="status">⚠ 園區容量不足：同時在園上限 ${d.maxGuests} 人${d.capacity ? `，${today}已有 ${d.capacity} 位潛在遊客因人數上限無法入園` : '，新的潛在遊客暫時無法入園'}（可在準備中或結算時提高園區模擬容量）</p>`
      : '') +
    `<h3>近 ${Math.min(7, rp.history.length) || 7} 日聲望</h3>` +
    fameTrend(rp.history.slice(-7)) +
    `<p class="ops-note">每日結算：新聲望＝舊聲望＋(當日評價−舊聲望)×25%×樣本權重（10 位以上離園遊客為 100%，沒有評價時不變）。吸引力＝0.5＋聲望÷100，只影響潛在客源，不直接增加資金。</p>`
  );
}

/** 近 7 日聲望折線（單一數列：不需圖例）；含等級門檻參考線 */
function fameTrend(hist: readonly ReputationDay[]): string {
  if (hist.length === 0) return `<p class="ops-empty">尚無聲望紀錄：完成第一次結算後顯示</p>`;
  const W = 520;
  const H = 150;
  const padL = 40;
  const padR = 12;
  const padT = 12;
  const padB = 24;
  const vals = hist.flatMap((h) => [h.before, h.after]);
  let lo = Math.max(0, Math.floor((Math.min(...vals) - 4) / 5) * 5);
  let hi = Math.min(100, Math.ceil((Math.max(...vals) + 4) / 5) * 5);
  if (hi - lo < 10) {
    lo = Math.max(0, lo - 5);
    hi = Math.min(100, hi + 5);
  }
  const y = (v: number) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB);
  const slot = (W - padL - padR) / hist.length;
  const cx = (i: number) => padL + slot * (i + 0.5);
  let svg = `<svg class="trend fame-trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="近 ${hist.length} 日聲望：${hist
    .map((h) => `Day ${h.day} ${fmtRep(h.after)}（${fmtDelta(h.delta)}）`)
    .join('；')}">`;
  for (const v of [lo, hi]) {
    svg += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`;
    svg += `<text class="ax" x="${padL - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${v}</text>`;
  }
  for (const l of PARK_LEVELS.slice(1)) {
    if (l.threshold <= lo || l.threshold >= hi) continue;
    svg += `<line class="lv-line" x1="${padL}" x2="${W - padR}" y1="${y(l.threshold).toFixed(1)}" y2="${y(l.threshold).toFixed(1)}"/>`;
    svg += `<text class="ax lv-ax" x="${W - padR}" y="${(y(l.threshold) - 4).toFixed(1)}" text-anchor="end">Lv.${l.level}（${l.threshold}）</text>`;
  }
  hist.forEach((h, i) => {
    svg += `<rect class="hit" x="${(cx(i) - slot / 2).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${H - padT - padB}"><title>Day ${h.day}：聲望 ${fmtRep(h.after)}（${fmtDelta(h.delta)}）・評價 ${h.rating === null ? '無' : Math.round(h.rating)}</title></rect>`;
    svg += `<text class="ax" x="${cx(i).toFixed(1)}" y="${H - 7}" text-anchor="middle">D${h.day}</text>`;
  });
  if (hist.length > 1) svg += `<polyline class="fline" points="${hist.map((h, i) => `${cx(i).toFixed(1)},${y(h.after).toFixed(1)}`).join(' ')}"/>`;
  hist.forEach((h, i) => {
    svg += `<circle class="fdot" cx="${cx(i).toFixed(1)}" cy="${y(h.after).toFixed(1)}" r="4.5"><title>Day ${h.day}：聲望 ${fmtRep(h.after)}（${fmtDelta(h.delta)}）</title></circle>`;
  });
  const lastI = hist.length - 1;
  const last = hist[lastI]!;
  svg += `<text class="ax fval" x="${cx(lastI).toFixed(1)}" y="${(y(last.after) - 9).toFixed(1)}" text-anchor="middle">${fmtRep(last.after)}</text>`;
  svg += `</svg>`;
  return `<div class="trend-wrap">${svg}</div>`;
}

/** 每日報表：聲望與客源 */
function fameSection(r: DayReport, hist: readonly DayReport[]): string {
  const line = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  const rp = r.reputation;
  const d = r.demand;
  if (!rp || !d) return `<h3>聲望與客源</h3><p class="ops-empty">此日為舊版本存檔的報表，沒有聲望與客源資料</p>`;
  const lvl = PARK_LEVELS[rp.maxLevel - 1]!;
  const repHist = hist.filter((h) => h.reputation && h.day <= r.day).map((h) => h.reputation!).slice(-7);
  return (
    `<h3>聲望與客源</h3>` +
    (rp.unlocked.length
      ? `<p class="fame-up" role="status">🎉 園區升級：${rp.unlocked.map((n) => levelHtml(n, PARK_LEVELS[n - 1]!.name)).join('、')}</p>`
      : '') +
    `<div class="rep-grid">` +
    `<table class="ops-table"><tbody>` +
    line('當日評價', rp.rating === null ? '無有效評價（聲望不變）' : `${Math.round(rp.rating)}／100（${rp.samples} 人・權重 ${Math.round(rp.weight * 100)}%）`) +
    line('聲望', `${fmtRep(rp.before)} → <b>${fmtRep(rp.after)}</b>`) +
    line('聲望變動', `<span class="delta ${rp.delta > 0.005 ? 'up' : rp.delta < -0.005 ? 'down' : ''}">${fmtDelta(rp.delta)}</span>`) +
    line('園區等級', levelHtml(rp.maxLevel, lvl.name)) +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('遊客吸引力', `×${d.attraction.toFixed(2)}（每 ${d.interval.toFixed(2)} 秒）`) +
    line('潛在客源', `${d.potential} 人`) +
    line('實際入園', `${d.admitted} 人`) +
    line('未入園', `${d.potential - d.admitted} 人`, d.potential > d.admitted ? 'neg' : '') +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('門票／設施／預算', `${r.rejectReasons['ticket-price']}／${r.rejectReasons['ride-price']}／${r.rejectReasons['no-money']} 人`) +
    line('沒有可遊玩設施', `${r.rejectReasons['no-ride']} 人`) +
    line('刺激度不合', r.profiles ? `${r.rejectReasons.intensity} 人` : '無資料') +
    line('人數上限', `${d.capacity} 人`, d.capacity ? 'neg' : '') +
    line('道路未連接', `${d.unreachable} 人`) +
    `</tbody></table>` +
    `</div>` +
    (d.capacity ? `<p class="ops-warn fame-cap">⚠ 園區容量不足：同時在園上限 ${d.maxGuests} 人，${d.capacity} 位潛在遊客無法入園</p>` : '') +
    (repHist.length ? `<h3>近 ${repHist.length} 日聲望</h3>` + fameTrend(repHist) : '')
  );
}

/** M09-B：營運分頁的遊客類型與暈眩（區分目前在園與今日累計） */
function profileOps(p: OpsProfiles, settled: boolean): string {
  const today = settled ? '本日' : '今日';
  const t = p.today;
  const cells = (f: (k: ProfileKey) => string) => p.keys.map((k) => `<td>${f(k)}</td>`).join('');
  const row = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  return (
    `<h3>遊客類型與暈眩</h3>` +
    `<table class="ops-table pf-table"><thead><tr><th scope="col"><span class="sr-only">項目</span></th>${p.labels
      .map((l, i) => `<th scope="col"><span class="pf-dot pf-${p.keys[i]}" aria-hidden="true"></span>${l}</th>`)
      .join('')}</tr></thead><tbody>` +
    `<tr data-row="in-park"><th scope="row">目前在園</th>${cells((k) => `${p.inPark[k]}`)}</tr>` +
    `<tr data-row="admitted"><th scope="row">${today}入園（累計）</th>${cells((k) => `${t.admitted[k]}`)}</tr>` +
    `<tr data-row="rides"><th scope="row">${today}搭乘（累計）</th>${cells((k) => `${t.rides[k]}`)}</tr>` +
    `</tbody></table>` +
    `<table class="ops-table pf-sum"><tbody>` +
    row(`刺激度不合未入園（${today}）`, `${t.rejectedIntensity} 人`, t.rejectedIntensity ? 'neg' : '') +
    row(`因暈眩前往休息（${today}）`, `${t.nauseaRest} 人`) +
    row(`嚴重暈眩提前離園（${today}）`, `${t.nauseaLeave} 人`, t.nauseaLeave ? 'neg' : '') +
    row('目前明顯不適（在園）', `${p.sick} 人${p.resting ? `・長椅休息中 ${p.resting}` : ''}`, p.sick ? 'neg' : '') +
    `</tbody></table>` +
    `<p class="ops-note">「目前」為即時在園人數；「${today}」為開園以來累計。刺激度不是越高越好：刺激型偏好海盜船等高刺激設施，休閒型只接受刺激度 55 以下；暈眩值越高越不舒服，長椅可加快恢復。</p>`
  );
}

/** M09-B：每日報表的遊客類型與暈眩（舊版本存檔的報表顯示「無資料」，不以 0 代替） */
function profileSection(r: DayReport): string {
  const p = r.profiles;
  if (!p) return `<h3>遊客類型與暈眩</h3><p class="ops-empty">此日為舊版本存檔的報表，沒有遊客類型與暈眩資料（無資料）</p>`;
  const line = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  const keys = PROFILE_KEYS;
  const per = (k: ProfileKey) => (p.admitted[k] ? (p.rides[k] / p.admitted[k]).toFixed(1) : '—');
  return (
    `<h3>遊客類型與暈眩</h3>` +
    `<div class="rep-grid">` +
    `<table class="ops-table pf-table"><thead><tr><th scope="col"><span class="sr-only">項目</span></th>${keys
      .map((k) => `<th scope="col"><span class="pf-dot pf-${k}" aria-hidden="true"></span>${GUEST_PROFILES[k].label}</th>`)
      .join('')}</tr></thead><tbody>` +
    `<tr><th scope="row">入園</th>${keys.map((k) => `<td>${p.admitted[k]}</td>`).join('')}</tr>` +
    `<tr><th scope="row">完成搭乘</th>${keys.map((k) => `<td>${p.rides[k]}</td>`).join('')}</tr>` +
    `<tr><th scope="row">人均搭乘</th>${keys.map((k) => `<td>${per(k)}</td>`).join('')}</tr>` +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('刺激度不合未入園', `${p.rejectedIntensity} 人`, p.rejectedIntensity ? 'neg' : '') +
    line('因暈眩前往休息', `${p.nauseaRest} 人`) +
    line('嚴重暈眩提前離園', `${p.nauseaLeave} 人`, p.nauseaLeave ? 'neg' : '') +
    line('最高暈眩 ≥ 60', `${p.highNausea} 人`) +
    line('平均最高暈眩值', p.peakNauseaAvg === null ? '無資料' : p.peakNauseaAvg.toFixed(1)) +
    `</tbody></table>` +
    `</div>`
  );
}

/** M09-C：群組類型表頭（文字標籤；組數與人數分列標示） */
const groupHead = () =>
  `<thead><tr><th scope="col"><span class="sr-only">項目</span></th>${GROUP_TYPES.map((k) => `<th scope="col">${GROUP_TYPE_LABELS[k]}</th>`).join('')}</tr></thead>`;
const avgOf = (sum: number, n: number, digits = 0) => (n > 0 ? (sum / n).toFixed(digits) : '—');
const shareOf = (n: number, total: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : '—');

/** M09-C：營運分頁的群組遊客（目前在園＝即時；今日＝開園以來累計；組數與人數分開） */
function groupOps(p: OpsGroups, settled: boolean): string {
  const today = settled ? '本日' : '今日';
  const t = p.today.byType;
  const cells = (f: (k: GroupType) => string) => GROUP_TYPES.map((k) => `<td>${f(k)}</td>`).join('');
  const guests = GROUP_TYPES.reduce((a, k) => a + t[k].guests, 0);
  const nowGroups = GROUP_TYPES.reduce((a, k) => a + p.groupsNow[k], 0);
  const row = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  const gt = p.today;
  return (
    `<h3>群組遊客</h3>` +
    `<table class="ops-table pf-table gp-table">${groupHead()}<tbody>` +
    `<tr data-row="groups-now"><th scope="row">目前在園（組）</th>${cells((k) => `${p.groupsNow[k]}`)}</tr>` +
    `<tr data-row="guests-now"><th scope="row">目前在園（人）</th>${cells((k) => `${p.guestsNow[k]}`)}</tr>` +
    `<tr data-row="groups-today"><th scope="row">${today}入園（組）</th>${cells((k) => `${t[k].groups}`)}</tr>` +
    `<tr data-row="guests-today"><th scope="row">${today}入園（人）</th>${cells((k) => `${t[k].guests}`)}</tr>` +
    `<tr data-row="share"><th scope="row">人數占比</th>${cells((k) => shareOf(t[k].guests, guests))}</tr>` +
    `<tr data-row="sat"><th scope="row">平均滿意度</th>${cells((k) => avgOf(t[k].satisfactionSum, t[k].left))}</tr>` +
    `<tr data-row="spend"><th scope="row">人均花費</th>${cells((k) => (t[k].guests ? money(Math.round((t[k].ticket + t[k].ride + t[k].food) / t[k].guests)) : '—'))}</tr>` +
    `<tr data-row="rides"><th scope="row">人均搭乘</th>${cells((k) => avgOf(t[k].rides, t[k].guests, 1))}</tr>` +
    `</tbody></table>` +
    `<table class="ops-table gp-sum"><tbody>` +
    row('目前在園群組', `${nowGroups} 組・等待成員中 ${p.waitingNow} 組`) +
    row(`整組未入園（${today}）`, `${gt.rejectedGroups} 組（入園檢查）・${gt.turnedAwayGroups} 組（人數上限／道路）`, gt.rejectedGroups + gt.turnedAwayGroups ? 'neg' : '') +
    row(`平均等待同伴（${today}）`, gt.waitAvg === null ? '無資料' : `${Math.round(gt.waitAvg)} 秒／人`) +
    `</tbody></table>` +
    `<p class="ops-note">「組」為群組數（單人每人一組）、「人」為遊客人數；客源、入園、評價與聲望一律以人計。每位成員各自付款、各自評分，沒有群組錢包；滿意度為正常離園者的平均。</p>`
  );
}

/** M09-C：每日報表的群組遊客（舊版本存檔的報表顯示「無資料」，不以 0 代替） */
function groupSection(r: DayReport): string {
  const g = r.groups;
  if (!g) return `<h3>群組遊客</h3><p class="ops-empty">此日為舊版本存檔的報表，沒有群組遊客資料（無資料）</p>`;
  const t = g.byType;
  const cells = (f: (k: GroupType) => string) => GROUP_TYPES.map((k) => `<td>${f(k)}</td>`).join('');
  const line = (k: string, v: string, cls = '') => `<tr class="${cls}"><th scope="row">${k}</th><td>${v}</td></tr>`;
  const leaves = (Object.keys(g.groupLeaves) as (keyof typeof g.groupLeaves)[]).filter((k) => g.groupLeaves[k] > 0);
  return (
    `<h3>群組遊客</h3>` +
    `<div class="rep-grid">` +
    `<table class="ops-table pf-table gp-table">${groupHead()}<tbody>` +
    `<tr><th scope="row">入園（組）</th>${cells((k) => `${t[k].groups}`)}</tr>` +
    `<tr><th scope="row">入園（人）</th>${cells((k) => `${t[k].guests}`)}</tr>` +
    `<tr><th scope="row">平均滿意度</th>${cells((k) => avgOf(t[k].satisfactionSum, t[k].left))}</tr>` +
    `<tr><th scope="row">門票＋設施</th>${cells((k) => money(t[k].ticket + t[k].ride))}</tr>` +
    `<tr><th scope="row">餐飲</th>${cells((k) => money(t[k].food))}</tr>` +
    `<tr><th scope="row">人均搭乘</th>${cells((k) => avgOf(t[k].rides, t[k].guests, 1))}</tr>` +
    `</tbody></table>` +
    `<table class="ops-table"><tbody>` +
    line('年齡層（人）', AGE_CLASSES.map((k) => `${AGE_LABELS[k]} ${g.ages[k]}`).join('・')) +
    line('整組未入園', `${g.rejectedGroups} 組・人數上限／道路 ${g.turnedAwayGroups} 組`) +
    line('提早離園原因', `不開心 ${g.earlyLeave.mood}・暈眩 ${g.earlyLeave.nausea} 人`, g.earlyLeave.mood + g.earlyLeave.nausea ? 'neg' : '') +
    line('群組離園', leaves.length ? leaves.map((k) => `${GROUP_LEAVE_LABELS[k]} ${g.groupLeaves[k]}`).join('・') + ' 組' : '—') +
    line('平均等待同伴', g.waitAvg === null ? '無資料' : `${Math.round(g.waitAvg)} 秒／人`) +
    `</tbody></table>` +
    `</div>`
  );
}
