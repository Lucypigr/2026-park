import * as THREE from 'three';
import type { RideSkin } from '../rides/rideUpgrades';

/**
 * M08-B：外觀縮圖（以實際的設施模型原型渲染，不是另外繪製的圖片）。
 * 每個「模型＋外觀」只產生一次並快取為 data URL；在主畫面渲染前，用主要 WebGLRenderer 在畫布角落渲染一次，
 * 立即複製到 2D 畫布，接著主畫面整張覆蓋（不需要第二個 WebGL context，色調對應與正式畫面相同）。
 * 每影格最多產生一張，避免卡頓；頁面隱藏時不渲染，因此不會產生。
 */
export class SkinThumbnails {
  static readonly W = 168;
  static readonly H = 120;
  private readonly cache = new Map<string, string>();
  private readonly queue: { model: string; skin: RideSkin }[] = [];
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(28, SkinThumbnails.W / SkinThumbnails.H, 0.1, 60);
  private readonly holder = new THREE.Group();
  private readonly out: HTMLCanvasElement;
  private readonly listeners = new Set<() => void>();
  private readonly protoOf: (model: string, skin: RideSkin) => THREE.Object3D;
  private readonly ready: () => boolean;
  /** 已產生的縮圖數（測試） */
  generated = 0;

  constructor(protoOf: (model: string, skin: RideSkin) => THREE.Object3D, ready: () => boolean = () => true) {
    this.protoOf = protoOf;
    this.ready = ready;
    this.scene.background = new THREE.Color('#e8e2d4');
    this.scene.add(new THREE.HemisphereLight('#f4efe4', '#8a8270', 1.6));
    const sun = new THREE.DirectionalLight('#fff6e6', 2.4);
    sun.position.set(4, 7, 5);
    this.scene.add(sun, this.holder);
    this.out = document.createElement('canvas');
    this.out.width = SkinThumbnails.W * 2;
    this.out.height = SkinThumbnails.H * 2;
  }

  /** 取得縮圖（尚未產生時排入佇列並回傳 null，產生後通知監聽者） */
  get(model: string, skin: RideSkin): string | null {
    const key = `${model}|${skin}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (!this.queue.some((q) => q.model === model && q.skin === skin)) this.queue.push({ model, skin });
    return null;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get pending(): number {
    return this.queue.length;
  }

  /** 在主畫面渲染前呼叫：產生一張排隊中的縮圖（之後主畫面會整張覆蓋畫布） */
  flush(renderer: THREE.WebGLRenderer): void {
    const job = this.queue[0];
    if (!job) return;
    // 先建立原型（第一次使用主題時開始載入貼圖）；貼圖未載入完成時下一影格再試
    const proto = this.protoOf(job.model, job.skin);
    if (!this.ready()) return;
    this.queue.shift();
    const obj = proto.clone();
    this.holder.clear();
    this.holder.add(obj);
    obj.position.set(0, 0, 0);
    obj.rotation.set(0, 0, 0);
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    // 排隊欄杆在設施前方且很低：以主體高度為主取景，稍微放大
    center.y = box.min.y + size.y * 0.45;
    const r = Math.max(size.x * 0.82, size.y * 1.15, size.z * 0.82) * 0.5;
    const dist = r / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const dir = new THREE.Vector3(0.62, 0.55, 1).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.lookAt(center);
    this.camera.updateMatrixWorld();

    const pr = renderer.getPixelRatio();
    const w = SkinThumbnails.W;
    const h = SkinThumbnails.H;
    const prevScissor = renderer.getScissorTest();
    const prevViewport = renderer.getViewport(new THREE.Vector4());
    renderer.setViewport(0, 0, w, h);
    renderer.setScissor(0, 0, w, h);
    renderer.setScissorTest(true);
    renderer.render(this.scene, this.camera);
    const src = renderer.domElement;
    const ctx = this.out.getContext('2d')!;
    ctx.clearRect(0, 0, this.out.width, this.out.height);
    ctx.drawImage(src, 0, src.height - h * pr, w * pr, h * pr, 0, 0, this.out.width, this.out.height);
    renderer.setScissorTest(prevScissor);
    renderer.setViewport(prevViewport);
    this.holder.clear();
    this.cache.set(`${job.model}|${job.skin}`, this.out.toDataURL('image/jpeg', 0.85));
    this.generated++;
    for (const l of this.listeners) l();
  }
}
