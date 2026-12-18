import {
  ACESFilmicToneMapping,
  Group,
  MathUtils,
  PCFSoftShadowMap,
  Ray,
  SRGBColorSpace,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Mesh,
} from 'three';
import type { World } from '../sim/world';
import { PLANET_RADIUS } from '../world/constants';
import { nearestTile } from '../world/hexsphere';
import { CameraRig } from './camera';
import { BuildingLayer, PeakLayer, StationLayer, TreeLayer } from './decor';
import { TileHighlight } from './overlay';
import { PlanetMesh, createOcean, tileSurfaceHeight } from './planet';
import { PostFX } from './postfx';
import { Clouds, Lighting, createAtmosphere, createBackdrop, createStars } from './sky';
import { TrackLayer, TrackPreview } from './tracks';
import { TrainLayer } from './trains';

type Layer = 'rail' | 'stations' | 'towns' | 'trees' | 'trains';

/** 世界的 3D 呈現：持有 three.js 場景，回應模擬事件重建圖層。 */
export class WorldView {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly rig: CameraRig;
  readonly lighting = new Lighting();
  readonly highlight: TileHighlight;
  readonly preview: TrackPreview;
  private postfx: PostFX;
  private worldGroup = new Group();
  private planet!: PlanetMesh;
  private trees!: TreeLayer;
  private peaks!: PeakLayer;
  private buildings!: BuildingLayer;
  private stations!: StationLayer;
  private tracks!: TrackLayer;
  trains!: TrainLayer;
  private clouds!: Clouds;
  private dirty = new Set<Layer>();
  private unsub: (() => void)[] = [];
  private townTinted = new Set<number>();
  tiltShift = true;

  constructor(
    private container: HTMLElement,
    public world: World
  ) {
    this.renderer = new WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.rig = new CameraRig(container.clientWidth / Math.max(1, container.clientHeight));
    this.scene.background = createBackdrop();
    this.scene.add(createStars(), this.lighting.group, createAtmosphere(), createOcean(), this.worldGroup);

    this.highlight = new TileHighlight(world);
    this.preview = new TrackPreview(world);
    this.scene.add(this.highlight.mesh, this.preview.mesh);

    this.postfx = new PostFX(this.renderer, this.scene, this.rig.camera);
    this.buildWorld(world);
    this.resize();
  }

  /** 換一顆星球：重建所有與世界相關的圖層 */
  setWorld(world: World): void {
    this.unsub.forEach((u) => u());
    this.unsub = [];
    this.planet.dispose();
    this.worldGroup.clear();
    this.world = world;
    this.highlight.set(null);
    this.preview.show(null, true);
    this.highlight.world = world;
    this.preview.world = world;
    this.buildWorld(world);
  }

  private buildWorld(world: World): void {
    this.planet = new PlanetMesh(world.sphere, world.terrain);
    this.trees = new TreeLayer(world);
    this.peaks = new PeakLayer(world);
    this.buildings = new BuildingLayer(world);
    this.stations = new StationLayer(world);
    this.tracks = new TrackLayer(world);
    this.trains = new TrainLayer(world);
    this.clouds = new Clouds(world.seed);
    this.worldGroup.add(this.planet.mesh, this.peaks.group, this.trees.group, this.buildings.group, this.stations.group, this.tracks.group, this.trains.group, this.clouds.group);
    this.townTinted.clear();
    for (const l of ['rail', 'stations', 'towns', 'trees', 'trains'] as Layer[]) {
      this.dirty.add(l);
      this.unsub.push(world.events.on(l, () => this.dirty.add(l)));
    }
  }

  private flush(): void {
    if (this.dirty.size === 0) return;
    const d = this.dirty;
    if (d.has('towns')) {
      this.buildings.rebuild();
      const now = new Set<number>();
      for (const t of this.world.towns) for (const tile of t.tiles) now.add(tile);
      for (const tile of now) if (!this.townTinted.has(tile)) this.planet.setTownTint(tile, true);
      for (const tile of this.townTinted) if (!now.has(tile)) this.planet.setTownTint(tile, false);
      this.townTinted = now;
    }
    if (d.has('rail') || d.has('stations')) this.tracks.rebuild();
    if (d.has('stations') || d.has('rail')) this.stations.rebuild();
    if (d.has('trees') || d.has('towns') || d.has('rail')) this.trees.rebuild();
    if (d.has('rail')) this.peaks.rebuild();
    if (d.has('trains')) this.trains.sync();
    d.clear();
  }

  resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.postfx.setSize(w, h);
    this.rig.setAspect(w / Math.max(1, h));
  }

  frame(dt: number): void {
    this.flush();
    // 攝影機注視點高度跟著地形
    const focusTile = nearestTile(this.world.sphere, this.rig.focus);
    const h = Math.max(0, tileSurfaceHeight(this.world.terrain[focusTile]));
    this.rig.surfaceHeight += (h - this.rig.surfaceHeight) * Math.min(1, dt * 4);
    this.rig.update(dt);
    const extent = MathUtils.clamp(this.rig.viewExtent * 1.3, 1.6, 13);
    this.lighting.update(this.world.dayFraction, this.rig.target.clone().setLength(PLANET_RADIUS), extent);
    this.trains.update(dt);
    this.clouds.update(dt, this.rig.zoom);
    const strength = this.tiltShift ? MathUtils.smoothstep(this.rig.zoom, 0.45, 0.95) : 0;
    this.postfx.enabled = this.tiltShift;
    this.postfx.configure(strength, 0.5);
    this.postfx.render();
  }

  // ───────────────────────── 點選 ─────────────────────────

  private ndc = new Vector2();
  private ray = new Ray();
  private sphere = new Sphere(new Vector3(), PLANET_RADIUS);

  /** 從螢幕座標找出地塊：先與球面求交，再依地塊高度迭代修正 */
  pickTile(clientX: number, clientY: number): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const cam = this.rig.camera;
    this.ray.origin.setFromMatrixPosition(cam.matrixWorld);
    this.ray.direction.set(this.ndc.x, this.ndc.y, 0.5).unproject(cam).sub(this.ray.origin).normalize();
    let tile = -1;
    let radius = PLANET_RADIUS + 0.1;
    const hit = new Vector3();
    for (let iter = 0; iter < 3; iter++) {
      this.sphere.radius = radius;
      if (!this.ray.intersectSphere(this.sphere, hit)) {
        if (iter === 0) return null;
        break;
      }
      tile = nearestTile(this.world.sphere, hit.normalize());
      radius = PLANET_RADIUS + Math.max(0, tileSurfaceHeight(this.world.terrain[tile]));
    }
    return tile >= 0 ? tile : null;
  }

  /** 世界座標 → 螢幕座標；visible 表示在星球正面 */
  project(p: Vector3): { x: number; y: number; visible: boolean } {
    const cam = this.rig.camera;
    const v = p.clone().project(cam);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const toCam = cam.position.clone().sub(p);
    const facing = toCam.dot(p.clone().normalize()) > 0;
    // 地平線遮擋：從攝影機看去是否被星球擋住
    const occluded = !facing && this.rig.zoom < 0.9;
    return {
      x: rect.left + ((v.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - v.y) / 2) * rect.height,
      visible: v.z < 1 && !occluded,
    };
  }

  pickTrain(clientX: number, clientY: number): number | null {
    let best: number | null = null;
    let bestD = 22;
    const c = new Vector3();
    for (const tr of this.world.trains) {
      for (const pose of tr.poses) {
        if (pose.hidden) continue;
        c.copy(pose.position);
        const s = this.project(c);
        if (!s.visible) continue;
        const d = Math.hypot(s.x - clientX, s.y - clientY);
        if (d < bestD) {
          bestD = d;
          best = tr.id;
        }
      }
    }
    return best;
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  debugMeshes(): Mesh[] {
    return [this.planet.mesh];
  }
}
