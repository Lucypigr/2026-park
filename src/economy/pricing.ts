/**
 * 價格接受模型（簡單、可測試）：
 *  每位遊客有一個固定的接受程度 t（入園時以固定種子亂數產生），
 *  願意支付的最高價格＝參考價格 × t。價格越高，t 足夠大的遊客比例越低；免費一律接受。
 *  t = Infinity 表示不檢查價格（M03／M04 的獨立測試場景）。
 */
export function maxAcceptable(reference: number, tolerance: number): number {
  return reference * tolerance;
}

export function willingToPay(price: number, reference: number, tolerance: number): boolean {
  if (price <= 0 || tolerance === Infinity) return true;
  return price <= maxAcceptable(reference, tolerance) + 1e-9;
}

/** 接受程度均勻分布時，願意支付某價格的遊客比例（UI 提示與測試用） */
export function acceptShare(price: number, reference: number, tMin: number, tMax: number): number {
  if (price <= 0) return 1;
  const need = price / reference;
  return Math.min(1, Math.max(0, (tMax - need) / (tMax - tMin)));
}
