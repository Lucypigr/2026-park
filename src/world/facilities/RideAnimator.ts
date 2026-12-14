import type * as THREE from 'three';
import { carouselBob, type RideModel } from '../../rides/rideGeometry';
import { setFerrisCabins } from './FacilityModels';
import { isMechModel } from '../../rides/mechRides';
import { applyMechPose, findMechParts, type MechParts } from './mechModels';
import { applyCoasterPose, findCoasterParts, isCoasterModel, type CoasterParts } from './coasterModels';

/**
 * 遊樂設施動畫：只讀取模擬層的動畫值（RideSystem 的 anim），套用到模型的可動部件。
 *  - 旋轉木馬：轉盤 rotation.y；奇偶木馬組上下起伏
 *  - 摩天輪：輪體 rotation.z；車廂（InstancedMesh）移到吊點並保持直立
 *  - 海盜船：船體繞支點 rotation.z 擺動
 * 動畫值在固定步長中推進，此處以插值後的值套用，與遊客座位位置一致。
 */
export interface RideParts {
  readonly model: RideModel;
  readonly rotor: THREE.Object3D | null;
  readonly horsesA: THREE.Object3D | null;
  readonly horsesB: THREE.Object3D | null;
  readonly swing: THREE.Object3D | null;
  readonly cabins: THREE.InstancedMesh[];
  /** M10 機械式設施的部件（剛體群組與重複部件） */
  readonly mech: MechParts | null;
  /** M10 雲霄飛車列車（動畫值＝列車前端弧長） */
  readonly coaster: CoasterParts | null;
  last: number;
}

export function findRideParts(obj: THREE.Object3D, model: RideModel): RideParts {
  const cabins: THREE.InstancedMesh[] = [];
  obj.traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh && o.name.startsWith('ferris-cabin')) cabins.push(o as THREE.InstancedMesh);
  });
  return {
    model,
    rotor: obj.getObjectByName('rotor') ?? null,
    horsesA: obj.getObjectByName('horsesA') ?? null,
    horsesB: obj.getObjectByName('horsesB') ?? null,
    swing: obj.getObjectByName('swing') ?? null,
    cabins,
    mech: isMechModel(model) ? findMechParts(obj, model) : null,
    coaster: isCoasterModel(model) ? findCoasterParts(obj, model) : null,
    last: Number.NaN,
  };
}

export function applyRideAnim(parts: RideParts, anim: number): void {
  if (parts.last === anim) return;
  parts.last = anim;
  if (parts.mech) applyMechPose(parts.mech, anim);
  else if (parts.coaster) applyCoasterPose(parts.coaster, anim);
  else if (parts.model === 'carousel') {
    if (parts.rotor) parts.rotor.rotation.y = anim;
    if (parts.horsesA) parts.horsesA.position.y = carouselBob(anim, false);
    if (parts.horsesB) parts.horsesB.position.y = carouselBob(anim, true);
  } else if (parts.model === 'ferris-wheel') {
    if (parts.rotor) parts.rotor.rotation.z = anim;
    if (parts.cabins.length) setFerrisCabins(parts.cabins, anim);
  } else if (parts.swing) {
    parts.swing.rotation.z = anim;
  }
}
