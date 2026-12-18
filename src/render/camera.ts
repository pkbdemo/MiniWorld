import { MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { PLANET_RADIUS } from '../world/constants';

const FAR_DIST = 36;
const NEAR_DIST = 0.9;

/**
 * 星球攝影機：以「注視點方向 + 前方切線 + 縮放程度」描述。
 * 遠景時看向星球中心，拉近時注視點滑到地表，並逐漸傾斜成貼地視角。
 */
export class CameraRig {
  readonly camera: PerspectiveCamera;
  /** 注視的地表方向（單位向量） */
  readonly focus = new Vector3(0.3, 0.5, 0.8).normalize();
  /** 螢幕上方對應的地表切線方向 */
  readonly forward = new Vector3();
  /** 0 = 太空全景，1 = 貼地近景 */
  zoom = 0.12;
  targetZoom = 0.35;
  private targetFocus = this.focus.clone();
  private targetForward = new Vector3();
  /** 注視點地表高度（相對海平面） */
  surfaceHeight = 0;
  readonly target = new Vector3();
  private _q = new Quaternion();

  constructor(aspect: number) {
    this.camera = new PerspectiveCamera(38, aspect, 0.02, 1200);
    this.forward.set(0, 1, 0).projectOnPlane(this.focus).normalize();
    this.targetForward.copy(this.forward);
    this.apply(1);
  }

  get distance(): number {
    return FAR_DIST * Math.pow(NEAR_DIST / FAR_DIST, this.zoom);
  }

  /** 傾斜角（弧度），近景時最多約 62° */
  get pitch(): number {
    return MathUtils.smoothstep(this.zoom, 0.35, 1) * 1.08;
  }

  /** 視野中地表的大約半寬（給陰影範圍、拖曳速度用） */
  get viewExtent(): number {
    return this.distance * Math.tan(MathUtils.degToRad(this.camera.fov / 2)) * this.camera.aspect;
  }

  /** 每像素對應的地表弧度 */
  radiansPerPixel(screenHeight: number): number {
    const eyeToGround = Math.max(0.4, this.camera.position.length() - PLANET_RADIUS - this.surfaceHeight);
    const along = this.zoom > 0.5 ? this.distance : eyeToGround;
    return (2 * along * Math.tan(MathUtils.degToRad(this.camera.fov / 2))) / screenHeight / PLANET_RADIUS;
  }

  /** 拖曳：以螢幕位移旋轉注視點 */
  pan(dxPx: number, dyPx: number, screenHeight: number): void {
    const k = this.radiansPerPixel(screenHeight);
    const right = this.targetForward.clone().cross(this.targetFocus).normalize();
    const move = right.multiplyScalar(-dxPx * k).addScaledVector(this.targetForward, dyPx * k);
    const angle = move.length();
    if (angle < 1e-7) return;
    const axis = this.targetFocus.clone().cross(move).normalize();
    this._q.setFromAxisAngle(axis, angle);
    this.targetFocus.applyQuaternion(this._q).normalize();
    this.targetForward.applyQuaternion(this._q).projectOnPlane(this.targetFocus).normalize();
  }

  /** 朝某方向旋轉注視點（鍵盤） */
  nudge(dx: number, dy: number): void {
    const step = (0.02 + 0.3 * (1 - this.zoom)) * 0.08;
    const right = this.targetForward.clone().cross(this.targetFocus).normalize();
    const move = right.multiplyScalar(dx * step).addScaledVector(this.targetForward, dy * step);
    const angle = move.length();
    if (angle < 1e-7) return;
    this._q.setFromAxisAngle(this.targetFocus.clone().cross(move).normalize(), angle);
    this.targetFocus.applyQuaternion(this._q).normalize();
    this.targetForward.applyQuaternion(this._q).projectOnPlane(this.targetFocus).normalize();
  }

  rotateHeading(rad: number): void {
    this.targetForward.applyAxisAngle(this.targetFocus, rad).normalize();
  }

  zoomBy(delta: number, toward?: Vector3): void {
    const before = this.targetZoom;
    this.targetZoom = MathUtils.clamp(this.targetZoom + delta, 0, 1);
    // 拉近時注視點往游標方向靠
    if (toward && this.targetZoom > before) {
      const t = Math.min(1, (this.targetZoom - before) * 2.2);
      this.flyTo(this.targetFocus.clone().lerp(toward, t).normalize());
    }
  }

  flyTo(dir: Vector3, zoom?: number): void {
    const q = new Quaternion().setFromUnitVectors(this.targetFocus, dir.clone().normalize());
    this.targetFocus.copy(dir).normalize();
    this.targetForward.applyQuaternion(q).projectOnPlane(this.targetFocus).normalize();
    if (zoom !== undefined) this.targetZoom = zoom;
  }

  /** 跟拍：直接設定目標 */
  follow(dir: Vector3, heading: Vector3, zoom: number): void {
    this.targetFocus.copy(dir).normalize();
    const f = heading.clone().projectOnPlane(this.targetFocus);
    if (f.lengthSq() > 1e-8) this.targetForward.copy(f.normalize());
    this.targetZoom = zoom;
  }

  update(dt: number): void {
    this.apply(1 - Math.exp(-dt * 7));
  }

  private apply(t: number): void {
    this.zoom += (this.targetZoom - this.zoom) * t;
    // 以球面插值移動注視點，前方向量隨之平行移動
    const q = new Quaternion().setFromUnitVectors(this.focus, this.focus.clone().lerp(this.targetFocus, t).normalize());
    this.focus.applyQuaternion(q).normalize();
    this.forward.applyQuaternion(q);
    this.forward.lerp(this.targetForward, t).projectOnPlane(this.focus).normalize();
    if (!Number.isFinite(this.forward.x) || this.forward.lengthSq() < 0.5) {
      this.forward.set(0, 1, 0).projectOnPlane(this.focus).normalize();
    }

    const surface = PLANET_RADIUS + this.surfaceHeight;
    const slide = MathUtils.smoothstep(this.zoom, 0, 0.55);
    this.target.copy(this.focus).multiplyScalar(surface * slide);
    const pitch = this.pitch;
    const dist = this.distance + (1 - slide) * surface;
    const offset = this.focus.clone().multiplyScalar(Math.cos(pitch)).addScaledVector(this.forward, -Math.sin(pitch));
    this.camera.position.copy(this.target).addScaledVector(offset, dist);
    this.camera.up.copy(this.forward).multiplyScalar(Math.cos(pitch)).addScaledVector(this.focus, Math.sin(pitch)).normalize();
    this.camera.lookAt(this.target);
    // 近景時近裁切面縮小，避免穿模；遠景放大以保留深度精度
    this.camera.near = this.zoom > 0.6 ? 0.01 : 0.1;
    this.camera.updateProjectionMatrix();
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
