import { GUEST_PROFILES, PROFILE_KEYS, type GuestProfileDef, type GuestTraits, type ProfileKey } from './guestProfiles';

/**
 * M09-C 群組遊客與年齡層的集中設定與純函式（不依賴 Three.js、不依賴 GuestManager）。
 * 所有數值為 Tiny Park Tycoon 自行設計的初始平衡值，不是 RCT 系列的原版數值。
 *  - 群組只負責「一起行動」：每位成員仍是獨立遊客（自己的金錢、需求、滿意度、個性、暈眩與紀錄），沒有群組錢包。
 *  - 年齡層只影響個性抽樣比例與可接受刺激度；不模擬身高、生日、性別或人際關係。
 *  - 群組只存在於執行期（不存檔）；存檔只保存每日報表的群組統計。
 */

export type GroupType = 'solo' | 'couple' | 'friends' | 'family';
export const GROUP_TYPES: readonly GroupType[] = ['solo', 'couple', 'friends', 'family'];

export type AgeClass = 'child' | 'teen' | 'adult';
export const AGE_CLASSES: readonly AgeClass[] = ['child', 'teen', 'adult'];

export interface GroupTypeDef {
  readonly key: GroupType;
  readonly label: string;
  /** 生成比例（以群組數計，四種合計 1） */
  readonly share: number;
  readonly minSize: number;
  readonly maxSize: number;
  /**
   * 共同體驗的重視程度：候選設施分數 × （願意參加的成員比例）^ sharePower。
   * 家庭、情侶重視一起玩（2），朋友可接受部分成員參加（0.6）。
   */
  readonly sharePower: number;
  /** 遊樂設施至少要有這個比例的成員願意參加才列入候選（沒有任何設施符合時放寬） */
  readonly minShare: number;
}

export interface AgeDef {
  readonly key: AgeClass;
  readonly label: string;
  /** 個性抽樣比例（休閒／均衡／刺激；合計 1） */
  readonly profileShares: Readonly<Record<ProfileKey, number>>;
  /** 可接受刺激度上限的上限（兒童 ≤ 40；不設限為 100） */
  readonly maxIntensityCap: number;
  /** 理想刺激度的上限 */
  readonly idealCap: number;
  /** 畫面上的身高比例（共用遊客模型縮放） */
  readonly scale: number;
}

export interface GroupRules {
  readonly types: Readonly<Record<GroupType, GroupTypeDef>>;
  readonly ages: Readonly<Record<AgeClass, AgeDef>>;
  /** 單人遊客為青少年的機率（其餘為成人） */
  readonly soloTeenChance: number;
  /** 朋友群組為青少年同伴的機率（整組同一年齡層；其餘為成人朋友） */
  readonly friendsTeenChance: number;
  /** 家庭：成人 1–2 位，其餘為孩子；孩子為青少年的機率 */
  readonly familyAdultsMax: number;
  readonly familyTeenChance: number;
  // —— 移動 ——
  /** 同行時成員與領隊的間距（格；第 k 位成員保持 k × spacing） */
  readonly spacing: number;
  /** 有成員落後超過此距離（格）時領隊停下等待 */
  readonly maxGap: number;
  /** 領隊每趟路程最多等待秒數（之後繼續前進，不會永久停住） */
  readonly leaderWaitMax: number;
  /** 所有成員在領隊此距離（格）內視為已集合 */
  readonly gatherRadius: number;
  /** 集合（走回領隊身邊）最多秒數，逾時直接決定下一個目的地 */
  readonly regroupMax: number;
  /** 等待仍在進行中的成員：超過此秒數，仍受困（道路不通）的非兒童成員改為單獨行動 */
  readonly gatherMax: number;
  /** 閉園時等待同伴的上限秒數（之後已集合的成員先離園；兒童不會被留下） */
  readonly closingGatherMax: number;
}

export const GROUP_RULES: GroupRules = {
  types: {
    solo: { key: 'solo', label: '單人', share: 0.2, minSize: 1, maxSize: 1, sharePower: 0, minShare: 0 },
    couple: { key: 'couple', label: '情侶', share: 0.25, minSize: 2, maxSize: 2, sharePower: 2, minShare: 1 },
    friends: { key: 'friends', label: '朋友', share: 0.3, minSize: 2, maxSize: 4, sharePower: 0.6, minShare: 0.25 },
    family: { key: 'family', label: '家庭', share: 0.25, minSize: 3, maxSize: 5, sharePower: 2, minShare: 0.5 },
  },
  ages: {
    child: { key: 'child', label: '兒童', profileShares: { casual: 0.7, balanced: 0.3, thrill: 0 }, maxIntensityCap: 40, idealCap: 25, scale: 0.72 },
    teen: { key: 'teen', label: '青少年', profileShares: { casual: 0.15, balanced: 0.4, thrill: 0.45 }, maxIntensityCap: 100, idealCap: 100, scale: 0.93 },
    adult: {
      key: 'adult',
      label: '成人',
      profileShares: { casual: GUEST_PROFILES.casual.share, balanced: GUEST_PROFILES.balanced.share, thrill: GUEST_PROFILES.thrill.share },
      maxIntensityCap: 100,
      idealCap: 100,
      scale: 1,
    },
  },
  soloTeenChance: 0.15,
  friendsTeenChance: 0.35,
  familyAdultsMax: 2,
  familyTeenChance: 0.25,
  spacing: 0.45,
  maxGap: 2.6,
  leaderWaitMax: 8,
  gatherRadius: 1.6,
  regroupMax: 25,
  gatherMax: 120,
  closingGatherMax: 45,
};

export const GROUP_TYPE_LABELS: Record<GroupType, string> = { solo: '單人', couple: '情侶', friends: '朋友', family: '家庭' };
export const AGE_LABELS: Record<AgeClass, string> = { child: '兒童', teen: '青少年', adult: '成人' };

/** 群組狀態（遊客面板與營運面板顯示） */
export type GroupState = 'together' | 'activity' | 'partial' | 'waiting' | 'regrouping' | 'leaving';
export const GROUP_STATE_LABELS: Record<GroupState, string> = {
  together: '一起移動',
  activity: '共同活動',
  partial: '部分成員搭乘中',
  waiting: '等待成員',
  regrouping: '重新集合',
  leaving: '一起離園',
};

/** 群組離園原因 */
export type GroupLeaveReason = 'goal' | 'mood' | 'nausea' | 'closing';
export const GROUP_LEAVE_LABELS: Record<GroupLeaveReason, string> = { goal: '玩夠了', mood: '成員不開心', nausea: '成員嚴重暈眩', closing: '閉園' };

/** 執行期的群組資料（不存檔） */
export interface GuestGroup {
  readonly id: number;
  readonly type: GroupType;
  /** 成員遊客編號（生成順序；第一位為最初的領隊） */
  readonly members: number[];
  leader: number;
  state: GroupState;
  /** 目前共同目的地（設施編號）與活動名稱 */
  target: number | null;
  activity: string | null;
  /** 決定目的地時願意參加的成員（抵達後其餘成員在附近等待） */
  willing: number[];
  /** 正在一起前往目的地或一起離園（領隊等待、成員保持間距） */
  travel: boolean;
  /** 本趟領隊已等待秒數 */
  leaderWait: number;
  /** 有成員已空閒、仍在等其他成員的開始時間（-1＝沒有在等） */
  since: number;
  /** 開始集合（走回領隊身邊）的時間（-1＝未開始） */
  regroupAt: number;
  /** 嚴重暈眩但長椅暫時全滿：全組原地休息到此時間 */
  holdUntil: number;
  /** 下次檢查等待中成員迫切需求的時間（每秒一次，不逐影格） */
  detourCheck: number;
  /** 已決定一起離園 */
  departing: boolean;
  leaveReason: GroupLeaveReason | null;
  readonly createdAt: number;
  /** 群組決策次數（測試與統計） */
  decisions: number;
}

/** 一個群組的組成（入園前以固定種子亂數決定） */
export interface GroupComposition {
  readonly type: GroupType;
  readonly ages: readonly AgeClass[];
}

/** 期望群組人數（生成間隔換算：長期潛在遊客「人數」維持與單人生成時相同） */
export function expectedGroupSize(rules: GroupRules = GROUP_RULES): number {
  let total = 0;
  let sum = 0;
  for (const k of GROUP_TYPES) {
    const t = rules.types[k];
    total += t.share;
    sum += t.share * ((t.minSize + t.maxSize) / 2);
  }
  return total > 0 ? sum / total : 1;
}

/** 依比例累加選取 */
function pickShare<K extends string>(keys: readonly K[], share: (k: K) => number, u: number): K {
  const total = keys.reduce((s, k) => s + share(k), 0);
  let acc = 0;
  for (const k of keys) {
    acc += share(k) / total;
    if (u < acc) return k;
  }
  return keys[keys.length - 1];
}

/**
 * 群組組成：rng 依序提供 [0,1) 亂數（類型、人數、各成員年齡），結果可重現。
 *  - 單人：成人或青少年；情侶：兩位成人；朋友：2–4 位同年齡層（青少年或成人）；
 *  - 家庭：3–5 人，成人 1–2 位（第一位必定是成人），其餘為孩子（兒童或青少年），至少一位兒童。
 */
export function drawComposition(rng: () => number, rules: GroupRules = GROUP_RULES): GroupComposition {
  const type = pickShare(GROUP_TYPES, (k) => rules.types[k].share, rng());
  const t = rules.types[type];
  const size = t.minSize + Math.floor(rng() * (t.maxSize - t.minSize + 1));
  const ages: AgeClass[] = [];
  if (type === 'solo') ages.push(rng() < rules.soloTeenChance ? 'teen' : 'adult');
  else if (type === 'couple') ages.push('adult', 'adult');
  else if (type === 'friends') {
    const age: AgeClass = rng() < rules.friendsTeenChance ? 'teen' : 'adult';
    for (let i = 0; i < size; i++) ages.push(age);
  } else {
    const adults = Math.min(size - 1, 1 + Math.floor(rng() * rules.familyAdultsMax));
    for (let i = 0; i < adults; i++) ages.push('adult');
    for (let i = adults; i < size; i++) ages.push(rng() < rules.familyTeenChance ? 'teen' : 'child');
    // 家庭至少一位兒童
    if (!ages.includes('child')) ages[size - 1] = 'child';
  }
  return { type, ages };
}

/** 依個性與年齡層建立個人特徵（耐受度與 M09-B drawTraits 相同的取整規則） */
export function traitsFor(def: GuestProfileDef, age: AgeDef, u: number): GuestTraits {
  const tol = Math.round(def.toleranceMin + u * (def.toleranceMax - def.toleranceMin + 1) - 0.5);
  const maxIntensity = Math.min(def.maxIntensity, age.maxIntensityCap);
  return {
    profile: def.key,
    idealIntensity: Math.min(def.idealIntensity, age.idealCap, maxIntensity),
    maxIntensity,
    nauseaTolerance: Math.min(def.toleranceMax, Math.max(def.toleranceMin, tol)),
  };
}

/** 年齡層影響個性抽樣比例與可接受刺激度（兒童上限 ≤ 40，永遠不會搭乘超過自己上限的設施） */
export function drawAgeTraits(age: AgeClass, u1: number, u2: number, rules: GroupRules = GROUP_RULES): GuestTraits {
  const a = rules.ages[age];
  const key = pickShare(PROFILE_KEYS, (k) => a.profileShares[k], u1);
  return traitsFor(GUEST_PROFILES[key], a, u2);
}

/**
 * 家庭成員不得全部相同個性：全部相同時，第一位成人改為另一種個性（相同耐受度位置），
 * 讓家庭成年人之間的偏好可以不同。回傳是否有調整。
 */
export function diversifyFamily(ages: readonly AgeClass[], traits: GuestTraits[], u: readonly number[], rules: GroupRules = GROUP_RULES): boolean {
  if (traits.length < 2 || !traits.every((t) => t.profile === traits[0].profile)) return false;
  const i = ages.indexOf('adult');
  if (i < 0) return false;
  const next: ProfileKey = traits[0].profile === 'balanced' ? 'casual' : 'balanced';
  traits[i] = traitsFor(GUEST_PROFILES[next], rules.ages.adult, u[i]);
  return true;
}

// —— 群組決策（純函式） ——

/** 某位成員對一個候選設施的意願（決策時點的個人選擇權重；0＝不適合或不想去） */
export interface MemberOption {
  readonly member: number;
  readonly weight: number;
}

export interface GroupCandidate {
  readonly id: number;
  /** 各成員的權重（已依該成員最高權重標準化為 0–1） */
  readonly members: readonly MemberOption[];
  /** 服務設施（偏低需求）：不套用最低參與比例 */
  readonly service: boolean;
}

export interface ScoredCandidate {
  readonly id: number;
  readonly score: number;
  /** 願意參加的成員比例 */
  readonly share: number;
}

/**
 * 群組候選設施分數：願意參加成員的平均意願 × 參與比例^sharePower。
 * 遊樂設施的參與比例低於 minShare 時不列入（全部都不符合時放寬，不會因一位成員不適合而永遠卡住）。
 */
export function scoreGroupCandidates(type: GroupType, size: number, candidates: readonly GroupCandidate[], rules: GroupRules = GROUP_RULES): ScoredCandidate[] {
  const t = rules.types[type];
  const n = Math.max(1, size);
  const scored = candidates
    .map((c) => {
      const will = c.members.filter((m) => m.weight > 0);
      if (will.length === 0) return null;
      const share = will.length / n;
      const mean = will.reduce((s, m) => s + m.weight, 0) / will.length;
      return { id: c.id, share, score: mean * Math.pow(share, t.sharePower), service: c.service };
    })
    .filter((c): c is ScoredCandidate & { service: boolean } => c !== null && c.score > 0);
  const strict = scored.filter((c) => c.service || c.share >= t.minShare - 1e-9);
  const pool = strict.some((c) => !c.service) ? strict : scored;
  return pool.map(({ id, score, share }) => ({ id, score, share }));
}
