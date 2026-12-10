import { el } from './Hud';

/** 員工列表中的一列 */
export interface StaffRow {
  readonly id: number;
  readonly kind: string;
  /** 職業：janitor 清潔人員、mechanic 維修技師 */
  readonly kindKey: 'janitor' | 'mechanic';
  readonly state: string;
  readonly stateKey: string;
  readonly task: string | null;
  readonly roomId: number;
  readonly roomName: string;
  readonly jobsToday: number;
  readonly jobsTotal: number;
  readonly wage: number;
  readonly stranded: boolean;
}

/** 員工休息室摘要 */
export interface RoomRow {
  readonly id: number;
  readonly name: string;
  readonly members: number;
  readonly capacity: number;
  readonly connected: boolean;
}

/** 員工管理面板資料來源（由 Game 實作） */
export interface StaffPanelSource {
  /** 準備中或結算（可聘僱／解僱／分配） */
  manageable(): boolean;
  /** 營業中（員工在場景工作） */
  onDuty(): boolean;
  staff(): readonly StaffRow[];
  rooms(): readonly RoomRow[];
  /** 每日薪資（依職業） */
  readonly wage: number;
  readonly mechanicWage: number;
  readonly maxStaff: number;
  readonly roomCapacity: number;
  /** 不能聘僱的原因（null＝可以；清潔人員與維修技師共用休息室與總上限） */
  hireBlocked(): string | null;
  /** 待處理工作：清潔、設施保養／維修 */
  pendingTasks(): number;
  pendingRepairs(): number;
  hire(kind?: 'janitor' | 'mechanic'): void;
  fire(id: number): void;
  assign(id: number, roomId: number): void;
  /** 在場景中選取員工（營業中） */
  focus(id: number): void;
}

const money = (n: number) => `$${n.toLocaleString('en-US')}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * 員工管理面板（置中對話框，與營運面板同一套樣式）：人數與每日薪資、聘僱、每位員工的狀態／目前工作／休息室／今日工作數，
 * 解僱與分配休息室。內容以 key 判斷是否重建，按鈕以事件委派處理（定期刷新不會吃掉點擊）。
 */
export class StaffPanel {
  readonly root: HTMLElement;
  private readonly src: StaffPanelSource;
  private readonly summary: HTMLElement;
  private readonly hireBtn: HTMLButtonElement;
  private readonly hireMechBtn: HTMLButtonElement;
  private readonly hireHint: HTMLElement;
  private readonly list: HTMLElement;
  private readonly roomsEl: HTMLElement;
  private key = '';
  private readonly onClose: () => void;

  constructor(parent: HTMLElement, src: StaffPanelSource, onClose: () => void = () => {}) {
    this.src = src;
    this.onClose = onClose;
    this.root = el('section', 'staff-card panel');
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', '員工管理');
    this.root.hidden = true;
    const head = el('div', 'staff-head');
    head.append(el('h2', 'staff-title', '員工管理'));
    const close = el('button', 'help-close ops-close', '✕') as HTMLButtonElement;
    close.type = 'button';
    close.setAttribute('aria-label', '關閉員工管理');
    close.addEventListener('click', () => this.close());
    head.append(el('span', 'staff-head-gap'), close);

    const body = el('div', 'staff-scroll staff-body');
    this.summary = el('div', 'staff-summary');
    const hireRow = el('div', 'staff-hire');
    this.hireBtn = el('button', 'ctx-btn tone-primary', '') as HTMLButtonElement;
    this.hireBtn.type = 'button';
    this.hireBtn.dataset.action = 'staff-hire';
    this.hireBtn.addEventListener('click', () => src.hire('janitor'));
    this.hireMechBtn = el('button', 'ctx-btn tone-primary staff-hire-mech', '') as HTMLButtonElement;
    this.hireMechBtn.type = 'button';
    this.hireMechBtn.dataset.action = 'staff-hire-mechanic';
    this.hireMechBtn.addEventListener('click', () => src.hire('mechanic'));
    this.hireHint = el('p', 'ops-hint staff-hint');
    const btns = el('div', 'staff-hire-btns');
    btns.append(this.hireBtn, this.hireMechBtn);
    hireRow.append(btns, this.hireHint);
    this.list = el('div', 'staff-list');
    this.roomsEl = el('div', 'staff-rooms');
    body.append(this.summary, hireRow, this.list, this.roomsEl);
    this.root.append(head, body);

    // 列表內的操作（事件委派：列表內容會重建）
    this.list.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      const id = Number(b.dataset.staff);
      if (b.dataset.action === 'staff-fire') src.fire(id);
      else if (b.dataset.action === 'staff-focus') src.focus(id);
    });
    this.list.addEventListener('change', (e) => {
      const t = e.target as HTMLSelectElement;
      if (t.dataset.action === 'staff-room') src.assign(Number(t.dataset.staff), Number(t.value));
    });
    this.list.addEventListener('keydown', (e) => e.stopPropagation());
    parent.append(this.root);
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  show(): void {
    this.root.hidden = false;
    this.refresh(true);
  }

  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.onClose();
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.show();
  }

  refresh(force = false): void {
    if (this.root.hidden) return;
    const s = this.src;
    const staff = s.staff();
    const rooms = s.rooms();
    const manage = s.manageable();
    const duty = s.onDuty();
    const blocked = s.hireBlocked();
    const pending = s.pendingTasks();
    const repairs = s.pendingRepairs();
    const key = JSON.stringify([staff, rooms, manage, duty, blocked, pending, repairs]);
    if (!force && key === this.key) return;
    this.key = key;

    const wages = staff.reduce((a, r) => a + r.wage, 0);
    const jobs = staff.reduce((a, r) => a + r.jobsToday, 0);
    const jan = staff.filter((r) => r.kindKey === 'janitor').length;
    const mech = staff.length - jan;
    this.summary.innerHTML =
      `<div class="staff-stat"><span>員工（清潔 ${jan}・技師 ${mech}）</span><b>${staff.length}／${s.maxStaff}</b></div>` +
      `<div class="staff-stat"><span>每日薪資</span><b>${money(wages)}</b></div>` +
      `<div class="staff-stat"><span>今日完成</span><b>${jobs} 項</b></div>` +
      `<div class="staff-stat"><span>待處理（清潔／維修）</span><b>${pending}／${repairs} 項</b></div>`;

    this.hireBtn.innerHTML = `聘僱清潔人員 <small>${money(s.wage)}／日</small>`;
    this.hireBtn.disabled = blocked !== null;
    this.hireBtn.setAttribute('aria-label', blocked ? `聘僱清潔人員（${blocked}）` : `聘僱清潔人員，每日薪資 ${money(s.wage)}`);
    this.hireMechBtn.innerHTML = `聘僱維修技師 <small>${money(s.mechanicWage)}／日</small>`;
    this.hireMechBtn.disabled = blocked !== null;
    this.hireMechBtn.setAttribute('aria-label', blocked ? `聘僱維修技師（${blocked}）` : `聘僱維修技師，每日薪資 ${money(s.mechanicWage)}`);
    this.hireHint.textContent = blocked
      ? `⚠ ${blocked}`
      : `薪資在每日結算時依開園時的名單扣除；營業中不能聘僱或解僱。清潔人員撿拾垃圾、清空垃圾桶與清潔廁所；維修技師保養設施並修復故障`;
    this.hireHint.classList.toggle('warn', blocked !== null);

    if (staff.length === 0) {
      this.list.innerHTML = `<p class="ops-empty">尚未聘僱員工。${rooms.length ? '按「聘僱清潔人員」或「聘僱維修技師」開始。' : '先在建造選單「服務」建造員工休息室，再回來聘僱。'}</p>`;
    } else {
      const roomOpts = (r: StaffRow) =>
        rooms
          .map((m) => {
            const full = m.members >= m.capacity && m.id !== r.roomId;
            return `<option value="${m.id}"${m.id === r.roomId ? ' selected' : ''}${full ? ' disabled' : ''}>${esc(m.name)} #${m.id}（${m.members}／${m.capacity}）</option>`;
          })
          .join('');
      this.list.innerHTML =
        `<div class="table-scroll"><table class="ops-table staff-table"><thead><tr><th>員工</th><th>狀態</th><th>休息室</th><th>今日</th><th><span class="sr-only">操作</span></th></tr></thead><tbody>` +
        staff
          .map(
            (r) =>
              `<tr data-staff="${r.id}" data-kind="${r.kindKey}" class="st-${r.stateKey}${r.stranded ? ' stranded' : ''}">` +
              `<td class="who"><span class="kind-dot kind-${r.kindKey}" aria-hidden="true"></span>${duty ? `<button type="button" class="link-btn" data-action="staff-focus" data-staff="${r.id}" aria-label="在場景中選取${esc(r.kind)} #${r.id}">` : ''}${esc(r.kind)} #${r.id}${duty ? '</button>' : ''}</td>` +
              `<td class="st"><span class="staff-state">${esc(r.state)}</span>${r.task ? `<small class="staff-task">${esc(r.task)}</small>` : ''}${r.stranded ? '<small class="staff-task warn">無法抵達道路</small>' : ''}</td>` +
              `<td class="room"><select data-action="staff-room" data-staff="${r.id}" aria-label="${esc(r.kind)} #${r.id} 的休息室"${manage && rooms.length > 1 ? '' : ' disabled'}>${roomOpts(r)}</select></td>` +
              `<td class="jobs">${r.jobsToday} 項<small class="staff-task">累計 ${r.jobsTotal}</small></td>` +
              `<td class="act"><button type="button" class="ctx-btn tone-danger staff-fire" data-action="staff-fire" data-staff="${r.id}" aria-label="解僱${esc(r.kind)} #${r.id}"${manage ? '' : ' disabled'}>解僱</button></td>` +
              `</tr>`,
          )
          .join('') +
        `</tbody></table></div>`;
    }

    this.roomsEl.innerHTML = rooms.length
      ? `<h3>員工休息室</h3><ul class="staff-room-list">${rooms
          .map(
            (m) =>
              `<li><b>${esc(m.name)} #${m.id}</b> <span>${m.members}／${m.capacity} 人</span>${m.connected ? '' : ' <span class="warn">⚠ 入口未連接道路</span>'}</li>`,
          )
          .join('')}</ul>` +
        `<p class="ops-note">每座休息室最多 ${s.roomCapacity} 人；有員工隸屬的休息室不能拆除（請先解僱或分配到其他休息室）。${duty ? '營業中只能查看，閉園結算後可調整。' : ''}</p>`
      : `<p class="ops-note">尚未建造員工休息室（建造選單 → 服務 → 員工休息室，需連接道路）。</p>`;
  }
}
