import * as THREE from 'three';
import type { Guest } from '../guests/Guest';
import type { GridMap } from '../map/GridMap';
import { heightAt, localToTile, seatPose, tileToLocal, type SeatPose } from '../rides/rideGeometry';
import type { RideSystem } from '../rides/RideSystem';
import type { ServiceSystem } from '../services/ServiceSystem';

/** 座位姿勢查詢（GuestsView 使用；只讀取模擬資料） */
export interface RidePoseSource {
  /** 搭乘中遊客的座位世界座標（臀部位置）與朝向；未就座回傳 null */
  seat(g: Guest, alpha: number, pos: THREE.Vector3, quat: THREE.Quaternion): { straddle: boolean } | null;
  /** 在設施占地內行走時的地面高度（平台、樓梯、基座） */
  groundY(g: Guest, tx: number, tz: number): number;
}

const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

/**
 * 以 rideGeometry 的同一份座位公式計算遊客座位姿勢，確保遊客與設施動畫一致：
 * 世界旋轉 = Ry(設施朝向) · Rz(船體擺角) · Ry(座位朝向)。
 */
export class RidePoses implements RidePoseSource {
  private readonly pose: SeatPose = { x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false };
  private readonly qa = new THREE.Quaternion();
  private readonly qb = new THREE.Quaternion();
  private readonly result = { straddle: false };

  constructor(
    private readonly map: GridMap,
    private readonly rides: RideSystem,
    private readonly services: ServiceSystem | null = null,
  ) {}

  seat(g: Guest, alpha: number, pos: THREE.Vector3, quat: THREE.Quaternion): { straddle: boolean } | null {
    // M06：坐在長椅上休息
    if (g.svcId !== null && this.services) {
      const b = this.services.seatPose(g);
      if (!b) return null;
      pos.set(this.map.originX + b.x * this.map.tileSize, b.y, this.map.originZ + b.z * this.map.tileSize);
      quat.setFromAxisAngle(Y, b.yaw);
      this.result.straddle = false;
      return this.result;
    }
    if (g.state !== 'riding' || g.rideId === null || g.seat < 0) return null;
    const r = this.rides.get(g.rideId);
    if (!r) return null;
    const anim = r.prevAnim + (r.anim - r.prevAnim) * alpha;
    const p = seatPose(r.model, g.seat, anim, this.pose);
    const t = localToTile(r.center, r.rot, p);
    pos.set(this.map.originX + t.x * this.map.tileSize, p.y, this.map.originZ + t.z * this.map.tileSize);
    quat.setFromAxisAngle(Y, (-r.rot * Math.PI) / 2);
    if (p.q) {
      // M10：完整朝向（翻轉、擺盪、雲霄飛車車廂）
      quat.multiply(this.qa.set(p.q[0], p.q[1], p.q[2], p.q[3]));
    } else {
      if (p.roll) quat.multiply(this.qa.setFromAxisAngle(Z, p.roll));
      quat.multiply(this.qb.setFromAxisAngle(Y, p.yaw));
    }
    this.result.straddle = p.straddle;
    return this.result;
  }

  groundY(g: Guest, tx: number, tz: number): number {
    const sid = g.svcId ?? g.exitFrom;
    if (sid !== null && this.services?.get(sid)) return this.services.groundAt(sid, tx, tz);
    const id = g.rideId ?? g.exitFrom;
    if (id === null) return 0;
    const r = this.rides.get(id);
    if (!r) return 0;
    const l = tileToLocal(r.center, r.rot, { x: tx, z: tz });
    return heightAt(r.model, l.x, l.z);
  }
}
