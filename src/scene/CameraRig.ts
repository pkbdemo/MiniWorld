import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { PLANET_RADIUS, ToolMode, TrainState } from '../types';

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;

  private domElement: HTMLElement;
  private followedTrainId: string | null = null;
  private followAzimuth = 0.52; // radians offset from directly behind train
  private followPitch = 0.42; // elevation angle above track
  private followDistance = 2.65;
  private isDraggingFollow = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private desiredPos = new THREE.Vector3();
  private desiredTarget = new THREE.Vector3();
  private desiredUp = new THREE.Vector3(0, 1, 0);
  private currentLookAt = new THREE.Vector3(0, 0, 0);
  private transitioningOut = false;

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera;
    this.domElement = domElement;

    this.camera.position.set(16.5, 12.2, 21.5);
    this.camera.lookAt(0, 0, 0);

    this.controls = new OrbitControls(camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.enablePan = false;
    this.controls.minDistance = PLANET_RADIUS + 2.05;
    this.controls.maxDistance = 40;
    this.controls.rotateSpeed = 0.65;
    this.controls.zoomSpeed = 0.95;

    this.bindFollowPointerEvents();
  }

  private bindFollowPointerEvents(): void {
    this.domElement.addEventListener('pointerdown', (e) => {
      if (!this.followedTrainId) return;
      if (e.button === 0 || e.button === 2) {
        this.isDraggingFollow = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isDraggingFollow || !this.followedTrainId) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.followAzimuth -= dx * 0.008;
      this.followPitch = THREE.MathUtils.clamp(this.followPitch + dy * 0.006, 0.16, 1.15);
    });

    window.addEventListener('pointerup', () => {
      this.isDraggingFollow = false;
    });

    this.domElement.addEventListener(
      'wheel',
      (e) => {
        if (!this.followedTrainId) return;
        e.preventDefault();
        this.followDistance = THREE.MathUtils.clamp(
          this.followDistance + e.deltaY * 0.0025,
          1.35,
          6.8
        );
      },
      { passive: false }
    );
  }

  setToolMode(mode: ToolMode): void {
    if (this.followedTrainId) {
      this.controls.enabled = false;
      return;
    }
    this.controls.enabled = true;
    // In Observe mode, left-drag rotates planet naturally.
    // In Track/Forest/Erase mode, right-drag / middle-drag rotates while left-click paints/lays rails.
    if (mode === 'observe') {
      this.controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
      };
    } else {
      this.controls.mouseButtons = {
        LEFT: null as unknown as THREE.MOUSE,
        MIDDLE: THREE.MOUSE.ROTATE,
        RIGHT: THREE.MOUSE.ROTATE,
      };
    }
  }

  getFollowedTrainId(): string | null {
    return this.followedTrainId;
  }

  followTrain(trainId: string): void {
    this.followedTrainId = trainId;
    this.transitioningOut = false;
    this.controls.enabled = false;
    this.followAzimuth = 0.58;
    this.followPitch = 0.42;
    this.followDistance = 2.65;
  }

  exitFollow(currentToolMode: ToolMode): void {
    if (!this.followedTrainId) return;
    this.followedTrainId = null;
    this.transitioningOut = true;

    // Pull smoothly outward along current radial direction so zoom-out feels cinematic
    const radial = this.camera.position.clone().normalize();
    this.desiredPos.copy(radial).multiplyScalar(25.5);
    this.desiredTarget.set(0, 0, 0);
    this.desiredUp.set(0, 1, 0);
    this.setToolMode(currentToolMode);
  }

  focusDirectionFromSpace(dir: THREE.Vector3, distance = 22): void {
    this.followedTrainId = null;
    this.transitioningOut = false;
    this.controls.enabled = true;
    this.camera.up.set(0, 1, 0);
    const targetPos = dir.clone().normalize().multiplyScalar(distance);
    this.camera.position.copy(targetPos);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  /**
   * Returns 0 (outer space) to 1 (macro close-up / train follow-cam)
   * used to dynamically scale Tilt-Shift bokeh and sound attenuation.
   */
  getMacroFactor(): number {
    if (this.followedTrainId) return 1.0;
    const dist = this.camera.position.length();
    return THREE.MathUtils.clamp((26 - dist) / 13.2, 0.14, 1.0);
  }

  update(dt: number, trains: TrainState[]): TrainState | null {
    if (this.followedTrainId) {
      const train = trains.find((t) => t.id === this.followedTrainId) ?? null;
      if (!train) {
        this.exitFollow('observe');
        return null;
      }

      // Local tangent frame aligned to planet surface normal & train heading
      const up = train.normal.clone().normalize();
      const forward = train.tangent.clone().normalize();
      const side = new THREE.Vector3().crossVectors(forward, up).normalize();

      const horizDist = Math.cos(this.followPitch) * this.followDistance;
      const vertDist = Math.sin(this.followPitch) * this.followDistance;

      const backDir = forward
        .clone()
        .multiplyScalar(-Math.cos(this.followAzimuth))
        .addScaledVector(side, Math.sin(this.followAzimuth))
        .normalize();

      this.desiredPos
        .copy(train.position)
        .addScaledVector(backDir, horizDist)
        .addScaledVector(up, vertDist + 0.14);

      // Keep camera safely above planet surface even over steep mountains
      const minR = train.position.length() + 0.45;
      if (this.desiredPos.length() < minR) {
        this.desiredPos.normalize().multiplyScalar(minR);
      }

      this.desiredTarget
        .copy(train.position)
        .addScaledVector(forward, 0.42)
        .addScaledVector(up, 0.12);

      const lerpAlpha = 1 - Math.exp(-dt * 6.5);
      this.camera.position.lerp(this.desiredPos, lerpAlpha);
      this.currentLookAt.lerp(this.desiredTarget, lerpAlpha * 1.15);
      this.camera.up.lerp(up, 1 - Math.exp(-dt * 4.5)).normalize();
      this.camera.lookAt(this.currentLookAt);
      return train;
    }

    if (this.transitioningOut) {
      const alpha = 1 - Math.exp(-dt * 5.2);
      this.camera.position.lerp(this.desiredPos, alpha);
      this.controls.target.lerp(this.desiredTarget, alpha);
      this.camera.up.lerp(this.desiredUp, alpha).normalize();
      if (this.camera.position.distanceTo(this.desiredPos) < 0.35) {
        this.camera.up.set(0, 1, 0);
        this.transitioningOut = false;
      }
      this.controls.update();
      return null;
    }

    // Smooth altitude-adaptive orbit & zoom speed so close-up surface inspection feels precise
    const dist = this.camera.position.length();
    const zoomRatio = THREE.MathUtils.clamp((dist - PLANET_RADIUS) / 22, 0.18, 1.0);
    this.controls.rotateSpeed = 0.22 + zoomRatio * 0.55;
    this.controls.update();
    return null;
  }
}
