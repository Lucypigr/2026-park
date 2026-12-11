import type { LandOwnership } from '../map/land';

/**
 * M08-C：由已擁有地塊計算土地外框（純資料，不依賴 Three.js）。
 * 只有「已擁有地塊」與「未擁有／地圖外」相鄰的邊會產生圍籬；已擁有地塊之間不產生內部圍籬。
 * 共線且相連的邊合併為一段，端點依凸角（向外延伸）／凹角（不延伸或內縮）調整，使轉角無縫。
 */

export interface FenceSegment {
  /** 'h'：沿 x 方向（北／南邊）；'v'：沿 z 方向（東／西邊） */
  readonly axis: 'h' | 'v';
  /** 邊所在的世界座標線（h 為 z、v 為 x） */
  readonly line: number;
  /** 沿線範圍（世界座標，a < b） */
  readonly a: number;
  readonly b: number;
  /** 外側方向（-1 或 +1，h 為 z 方向、v 為 x 方向） */
  readonly out: -1 | 1;
  /** 兩端是否為凸角（true＝向外延伸；false＝凹角） */
  readonly convexA: boolean;
  readonly convexB: boolean;
}

/** 由擁有狀態計算外框線段 */
export function landOutline(land: LandOwnership, originX: number, originZ: number): FenceSegment[] {
  const { cols, rows, chunkSize: s, x0, z0 } = land.rules;
  const wx = (cx: number) => originX + x0 + cx * s;
  const wz = (cz: number) => originZ + z0 + cz * s;
  const own = (cx: number, cz: number) => land.isOwnedAt(cx, cz);
  const out: FenceSegment[] = [];
  // 北／南邊：每一條水平線 z = cz（地塊單位）
  for (const side of [-1, 1] as const) {
    for (let cz = 0; cz < rows; cz++) {
      let cx = 0;
      while (cx < cols) {
        const edge = (c: number) => own(c, cz) && !own(c, cz + side);
        if (!edge(cx)) {
          cx++;
          continue;
        }
        const start = cx;
        while (cx < cols && edge(cx)) cx++;
        const end = cx;
        // 端點沿線方向的下一個地塊（園區內側）若已擁有，表示外框在此向外轉折＝凹角
        out.push({
          axis: 'h',
          line: wz(side < 0 ? cz : cz + 1),
          a: wx(start),
          b: wx(end),
          out: side,
          convexA: !own(start - 1, cz),
          convexB: !own(end, cz),
        });
      }
    }
  }
  // 西／東邊：每一條垂直線
  for (const side of [-1, 1] as const) {
    for (let cx = 0; cx < cols; cx++) {
      let cz = 0;
      while (cz < rows) {
        const edge = (c: number) => own(cx, c) && !own(cx + side, c);
        if (!edge(cz)) {
          cz++;
          continue;
        }
        const start = cz;
        while (cz < rows && edge(cz)) cz++;
        const end = cz;
        out.push({
          axis: 'v',
          line: wx(side < 0 ? cx : cx + 1),
          a: wz(start),
          b: wz(end),
          out: side,
          convexA: !own(cx, start - 1),
          convexB: !own(cx, end),
        });
      }
    }
  }
  return out;
}

/** 世界座標點是否位於已擁有土地內（含 pad 的外擴範圍） */
export function nearOwned(land: LandOwnership, originX: number, originZ: number, x: number, z: number, pad: number): boolean {
  const { chunkSize: s, x0, z0 } = land.rules;
  for (const [dx, dz] of [
    [0, 0],
    [-pad, -pad],
    [pad, -pad],
    [-pad, pad],
    [pad, pad],
    [-pad, 0],
    [pad, 0],
    [0, -pad],
    [0, pad],
  ] as const) {
    const cx = Math.floor((x + dx - originX - x0) / s);
    const cz = Math.floor((z + dz - originZ - z0) / s);
    if (land.isOwnedAt(cx, cz)) return true;
  }
  return false;
}
