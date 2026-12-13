/**
 * 純數學的剛體變換（不依賴 Three.js）：四元數與位置。
 * 模擬（座位姿勢）與模型動畫共用同一份計算，確保乘客與設施部件一致。
 * 慣例與 Three.js 相同：右手座標、四元數 [x, y, z, w]；繞 Y 軸 a 弧度時 +Z 轉向 +X（yaw）。
 */

export type Q = [number, number, number, number];
export type V3 = [number, number, number];

export interface Xf {
  x: number;
  y: number;
  z: number;
  q: Q;
}

export const qIdent = (): Q => [0, 0, 0, 1];

export function qAxis(ax: number, ay: number, az: number, a: number): Q {
  const s = Math.sin(a / 2);
  return [ax * s, ay * s, az * s, Math.cos(a / 2)];
}

export const qYaw = (a: number): Q => qAxis(0, 1, 0, a);
export const qPitch = (a: number): Q => qAxis(1, 0, 0, a);
export const qRoll = (a: number): Q => qAxis(0, 0, 1, a);

export function qMul(a: Q, b: Q): Q {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

/** 以四元數旋轉向量 */
export function qRot(q: Q, x: number, y: number, z: number): V3 {
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
}

/** 由正交基底（本地 X、Y、Z 軸在父座標中的方向）建立四元數 */
export function qFromBasis(X: V3, Y: V3, Z: V3): Q {
  const m00 = X[0], m10 = X[1], m20 = X[2];
  const m01 = Y[0], m11 = Y[1], m21 = Y[2];
  const m02 = Z[0], m12 = Z[1], m22 = Z[2];
  const tr = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

export const xf = (x: number, y: number, z: number, q: Q = qIdent()): Xf => ({ x, y, z, q });

/** parent ∘ child（child 以 parent 的本地座標表示） */
export function xfMul(p: Xf, c: Xf, out?: Xf): Xf {
  const [rx, ry, rz] = qRot(p.q, c.x, c.y, c.z);
  const q = qMul(p.q, c.q);
  const o = out ?? { x: 0, y: 0, z: 0, q };
  o.x = p.x + rx;
  o.y = p.y + ry;
  o.z = p.z + rz;
  o.q = q;
  return o;
}

/** 本地點轉為父座標 */
export function xfPoint(p: Xf, x: number, y: number, z: number): V3 {
  const [rx, ry, rz] = qRot(p.q, x, y, z);
  return [p.x + rx, p.y + ry, p.z + rz];
}

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * 平台式進度曲線：0 → 1，兩端速度為 0；ramp 為加速／減速所占比例（0–0.5）。
 * 速度為梯形（緩衝段以 smoothstep 形狀），積分後正規化，因此 s(1) 恰為 1（整數圈數回到原位）。
 */
export function plateau(u: number, ramp: number): number {
  const x = clamp01(u);
  const r = Math.min(0.5, Math.max(1e-3, ramp));
  // 速度 v(x)：0..r 由 0 升到 1（smoothstep），r..1-r 為 1，1-r..1 降回 0；smoothstep 在區間上的積分為一半
  const total = 1 - r; // 2 × r/2 + (1 - 2r)
  const rampInt = (t: number) => r * (t * t * t - (t * t * t * t) / 2); // ∫0..t smoothstep(τ) dτ × r，t∈[0,1]
  let acc: number;
  if (x < r) acc = rampInt(x / r);
  else if (x <= 1 - r) acc = r / 2 + (x - r);
  else acc = total - rampInt((1 - x) / r);
  return acc / total;
}

/** 起訖平順的包絡（0 → 1 → 0），a／b 為升起與落下所占比例 */
export const envelope = (u: number, a: number, b: number) => smoothstep(0, a, u) * (1 - smoothstep(1 - b, 1, u));
