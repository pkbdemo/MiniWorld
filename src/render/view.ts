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
import { CAR_LENGTH } from '../sim/types';
import { PLANET_RADIUS } from '../world/constants';
import { nearestTile } from '../world/hexsphere';
import { CameraRig } from './camera';
import { BuildingLayer, GrassLayer, PeakLayer, StationLayer, TreeLayer } from './decor';
import { FacilityLayer } from './facilities';
import { TileHighlight } from './overlay';
import { PlanetMesh, createOcean, tileSurfaceHeight } from './planet';
import { PostFX } from './postfx';
import { Lighting, createAtmosphere, createBackdrop, createStars } from './sky';
import { SmokeSystem } from './smoke';
import { TrackLayer } from './tracks';
import { TrainLayer } from './trains';
import { TrafficLayer } from './vehicles';
import { CloudLayer, Precipitation, RainShafts, syncWeatherUniforms } from './weatherfx';

type Layer = 'rail' | 'stations' | 'towns' | 'trees' | 'trains' | 'traffic' | 'facilities';
const LAYERS: Layer[] = ['rail', 'stations', 'towns', 'trees', 'trains', 'traffic', 'facilities'];

/** 世界的 3D 呈現：持有 three.js 場景，回應模擬事件重建圖層。 */
export class WorldView {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly rig: CameraRig;
  readonly lighting = new Lighting();
  readonly highlight: TileHighlight;
  readonly smoke = new SmokeSystem();
  readonly clouds = new CloudLayer();
  readonly shafts = new RainShafts();
  readonly precip = new Precipitation();
  private postfx: PostFX;
  private worldGroup = new Group();
  private planet!: PlanetMesh;
  private trees!: TreeLayer;
  private grass!: GrassLayer;
  private peaks!: PeakLayer;
  private buildings!: BuildingLayer;
  private stations!: StationLayer;
  private tracks!: TrackLayer;
  trains!: TrainLayer;
  traffic!: TrafficLayer;
  facilities!: FacilityLayer;
  private dirty = new Set<Layer>();
  private unsub: (() => void)[] = [];
  private townTinted = new Set<number>();
  private weatherVersion = -1;
  private clock = 0;
  /** 跟拍空中物體時，攝影機注視點的高度（相對海平面）；null = 貼地 */
  followAltitude: number | null = null;
  /** 平穩跟拍中：減輕移軸模糊 */
  calm = false;
  private snapNext = false;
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

    this.rig = new CameraRig(container.clientWidth, container.clientHeight);
    this.scene.background = createBackdrop();
    this.scene.add(createStars(), this.lighting.group, createAtmosphere(), createOcean(), this.worldGroup);
    this.scene.add(this.smoke.mesh, this.clouds.mesh, this.shafts.group, this.precip.group);

    this.highlight = new TileHighlight(world);
    this.scene.add(this.highlight.mesh);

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
    this.highlight.world = world;
    this.weatherVersion = -1;
    this.followAltitude = null;
    this.buildWorld(world);
  }

  private buildWorld(world: World): void {
    this.planet = new PlanetMesh(world.sphere, world.terrain);
    this.trees = new TreeLayer(world);
    this.grass = new GrassLayer(world);
    this.peaks = new PeakLayer(world);
    this.buildings = new BuildingLayer(world);
    this.stations = new StationLayer(world);
    this.tracks = new TrackLayer(world);
    this.trains = new TrainLayer(world, this.smoke);
    this.traffic = new TrafficLayer(world, this.smoke);
    this.facilities = new FacilityLayer(world, this.smoke);
    this.worldGroup.add(
      this.planet.mesh,
      this.peaks.group,
      this.trees.group,
      this.grass.group,
      this.buildings.group,
      this.stations.group,
      this.tracks.group,
      this.trains.group,
      this.traffic.group,
      this.facilities.group
    );
    this.townTinted.clear();
    for (const l of LAYERS) {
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
    const ground = d.has('trees') || d.has('towns') || d.has('rail') || d.has('traffic') || d.has('facilities');
    if (d.has('rail') || d.has('stations')) this.tracks.rebuild();
    if (d.has('stations') || d.has('rail')) this.stations.rebuild();
    if (ground) this.trees.rebuild();
    if (ground) this.grass.rebuild();
    if (d.has('rail')) this.peaks.rebuild();
    if (d.has('trains')) this.trains.sync();
    if (d.has('traffic') || d.has('rail')) this.traffic.rebuildStatic();
    if (d.has('traffic')) this.traffic.sync();
    if (d.has('facilities')) this.facilities.rebuild();
    d.clear();
  }

  resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.postfx.setSize(w, h);
    this.rig.setViewport(w, h);
  }

  /** 夜晚程度：0 白天、1 深夜 */
  nightAt(p: Vector3): number {
    const d = p.clone().normalize().dot(this.world.sunDir);
    return MathUtils.smoothstep(-d, -0.05, 0.2);
  }

  /** 下一幀直接切到目標鏡位，不做移動過程 */
  snapCamera(): void {
    this.snapNext = true;
  }

  /** dt：真實經過時間；gameDt：模擬經過時間（暫停時為 0） */
  frame(dt: number, gameDt: number): void {
    this.flush();
    const w = this.world;
    this.clock += dt;
    this.weatherVersion = syncWeatherUniforms(w.weather, this.weatherVersion, this.clock);
    // 攝影機注視點高度：跟拍空中物體時跟著高度，否則貼著地形
    const focusTile = nearestTile(w.sphere, this.rig.focus);
    const h = this.followAltitude ?? Math.max(0, tileSurfaceHeight(w.terrain[focusTile]));
    this.rig.surfaceHeight += (h - this.rig.surfaceHeight) * (this.snapNext ? 1 : Math.min(1, dt * 4));
    if (this.snapNext) this.rig.snap();
    else this.rig.update(dt);
    this.snapNext = false;
    const extent = MathUtils.clamp(this.rig.viewSpan * 1.3, 1.6, 13);
    this.lighting.update(w.sunDir, this.rig.target.clone().setLength(PLANET_RADIUS), extent, this.rig.camera.position);
    this.trains.update(dt);
    this.traffic.update(dt, gameDt, this.clock, this.rig.zoom, (p) => this.nightAt(p));
    this.facilities.update(dt, gameDt);
    this.smoke.update(gameDt > 0 ? dt : 0);
    this.clouds.update(w.weather, this.rig.zoom, this.rig.target, this.rig.viewSpan * 0.6);
    this.shafts.update(w, this.rig.zoom);
    const ground = Math.max(0, tileSurfaceHeight(w.terrain[focusTile]));
    this.precip.update(gameDt > 0 ? dt : 0, w, this.rig.focus, this.rig.zoom, this.rig.viewSpan, ground);
    const strength = this.tiltShift ? MathUtils.smoothstep(this.rig.zoom, 0.45, 0.95) * (this.calm ? 0.4 : 1) : 0;
    this.postfx.enabled = this.tiltShift;
    this.postfx.configure(strength, this.rig.focusY);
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
    // 地平線遮擋：攝影機到該點的線段是否穿過星球
    const camPos = cam.position;
    const d = p.clone().sub(camPos);
    const len = d.length();
    d.divideScalar(len);
    const tc = -camPos.dot(d);
    let occluded = false;
    if (tc > 0 && tc < len - 0.05) {
      const closest = camPos.clone().addScaledVector(d, tc).length();
      occluded = closest < PLANET_RADIUS * 0.995;
    }
    return {
      x: rect.left + ((v.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - v.y) / 2) * rect.height,
      visible: v.z < 1 && !occluded,
    };
  }

  /** 世界長度在某點投影到畫面上的像素數 */
  private pixels(p: Vector3, size: number): number {
    const cam = this.rig.camera;
    const depth = Math.max(0.05, p.distanceTo(cam.position));
    return (size / depth / (2 * Math.tan(MathUtils.degToRad(cam.fov / 2)))) * this.renderer.domElement.clientHeight;
  }

  /** 交通工具在畫面上佔據的圓形範圍（列車每節車廂一個），供標籤避讓 */
  screenCircles(kind: 'train' | 'vehicle', id: number): { x: number; y: number; r: number }[] {
    const pts: [Vector3, number][] = [];
    if (kind === 'train') {
      const tr = this.world.trains.find((t) => t.id === id);
      for (const pose of tr?.poses ?? []) if (!pose.hidden) pts.push([pose.position, CAR_LENGTH * 0.5]);
    } else {
      const v = this.world.traffic.vehicle(id);
      const c = this.traffic.centerOf(id);
      if (v && c && v.visible) pts.push([c, this.traffic.radiusOf(v)]);
    }
    return pts.map(([p, r]) => {
      const s = this.project(p);
      return { x: s.x, y: s.y, r: this.pixels(p, r) };
    });
  }

  /** 找出最靠近游標的物件；點選範圍至少 radius 像素，物件看起來更大時跟著變大 */
  private nearest(points: Iterable<[number, Vector3, number]>, clientX: number, clientY: number, radius: number): number | null {
    let best: number | null = null;
    let bestD = Infinity;
    for (const [id, p, size] of points) {
      const s = this.project(p);
      if (!s.visible) continue;
      const d = Math.hypot(s.x - clientX, s.y - clientY);
      if (d < bestD && d < Math.max(radius, this.pixels(p, size))) {
        bestD = d;
        best = id;
      }
    }
    return best;
  }

  pickTrain(clientX: number, clientY: number): number | null {
    const w = this.world;
    function* pts(): Generator<[number, Vector3, number]> {
      for (const tr of w.trains) for (const pose of tr.poses) if (!pose.hidden) yield [tr.id, pose.position, CAR_LENGTH * 0.5];
    }
    return this.nearest(pts(), clientX, clientY, 22);
  }

  pickVehicle(clientX: number, clientY: number): number | null {
    const layer = this.traffic;
    const w = this.world;
    function* pts(): Generator<[number, Vector3, number]> {
      for (const v of w.traffic.vehicles) if (v.visible) yield [v.id, layer.centerOf(v.id)!, layer.radiusOf(v) * 0.8];
    }
    return this.nearest(pts(), clientX, clientY, 26);
  }

  pickFacility(clientX: number, clientY: number): number | null {
    const w = this.world;
    function* pts(): Generator<[number, Vector3, number]> {
      for (const f of w.facilities.list) {
        const t = w.terrain[f.tile];
        yield [f.id, w.sphere.tiles[f.tile].center.clone().multiplyScalar(PLANET_RADIUS + Math.max(0, tileSurfaceHeight(t)) + 0.12), 0.1];
      }
    }
    return this.nearest(pts(), clientX, clientY, 20);
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  debugMeshes(): Mesh[] {
    return [this.planet.mesh];
  }
}
