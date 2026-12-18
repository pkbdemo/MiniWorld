import './styles.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { Soundscape } from './audio/Soundscape';
import { CameraRig } from './scene/CameraRig';
import { PlanetRenderer } from './scene/PlanetRenderer';
import { RailwaySystem } from './scene/RailwaySystem';
import { createTiltShiftPass } from './scene/TiltShiftPass';
import { ObserverChronicle } from './sim/chronicle';
import { EcoSimulation } from './sim/ecoSim';
import { generateRandomSeed } from './sim/noise';
import { PlanetTerrain } from './sim/planetGen';
import {
  clearPlanetLocal,
  exportSaveAsFile,
  getSeedFromUrl,
  loadPlanetLocal,
  parseSaveJson,
  savePlanetLocal,
  setSeedInUrl,
} from './storage';
import { EcoCell, SavePayload, ToolMode, TrainKind } from './types';
import { HudController, LightingPreset } from './ui/HudController';

class MiniWorldApp {
  private canvasRoot: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private cameraRig: CameraRig;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private tiltShiftPass: ShaderPass;

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.DirectionalLight;
  private sunDir = new THREE.Vector3(1, 0.45, 0.7).normalize();
  private sunAngle = 0.65;
  private lightingPreset: LightingPreset = 'auto';
  private userTiltStrength = 0.72;

  private terrain!: PlanetTerrain;
  private sim!: EcoSimulation;
  private planetRenderer!: PlanetRenderer;
  private railway!: RailwaySystem;
  private chronicle: ObserverChronicle;
  private sound = new Soundscape();
  private hud: HudController;

  private toolMode: ToolMode = 'observe';
  private trainKind: TrainKind = 'steam';
  private selectedCell: EcoCell | null = null;

  // Pointer interaction state
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = new THREE.Vector2();
  private isPointerDown = false;
  private isFreehandDrawing = false;
  private freehandPointCount = 0;
  private lastBrushTime = 0;

  private clock = new THREE.Clock();
  private hudRefreshTimer = 0;
  private autosaveTimer = 0;
  private followCycleIdx = 0;

  constructor() {
    this.canvasRoot = document.getElementById('canvas-root')!;
    const hudRoot = document.getElementById('hud-root')!;

    // 1. Renderer & Scene
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.canvasRoot.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060c1a);

    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 320);
    this.cameraRig = new CameraRig(this.camera, this.renderer.domElement);

    // 2. Warm Miniature Diorama Lighting Rig
    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.35);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 60;
    const d = 15;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    this.hemiLight = new THREE.HemisphereLight(0xaad8ff, 0x263b62, 0.96);
    this.scene.add(this.hemiLight);

    this.rimLight = new THREE.DirectionalLight(0x5b8fc9, 0.68);
    this.scene.add(this.rimLight);

    // 3. Post-Processing Pipeline: Render -> Subtle Bloom (Night Glow) -> Tilt-Shift Miniature Bokeh
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.38,
      0.62,
      0.74
    );
    this.composer.addPass(this.bloomPass);

    this.tiltShiftPass = createTiltShiftPass(window.innerWidth, window.innerHeight);
    this.composer.addPass(this.tiltShiftPass);

    // 4. Chronicle & HUD
    this.chronicle = new ObserverChronicle((entries) => {
      this.hud.updateChronicle(entries);
    });

    this.hud = new HudController(hudRoot, {
      onSelectTool: (mode) => this.setToolMode(mode),
      onSelectTrainKind: (kind) => this.setTrainKind(kind),
      onCommitDraft: () => this.commitCurrentDraft(false),
      onUndoDraft: () => {
        this.railway.undoDraftPoint();
        this.hud.setDraftCount(this.railway.getDraftCount());
      },
      onCancelDraft: () => {
        this.railway.clearDraft();
        this.hud.setDraftCount(0);
      },
      onCycleFollowTrain: () => this.cycleFollowTrain(),
      onExitFollow: () => this.exitFollow(),
      onRerollPlanet: () => this.startNewPlanet(generateRandomSeed(), true),
      onSelectLighting: (preset) => {
        this.lightingPreset = preset;
        this.hud.setLightingPreset(preset);
      },
      onChangeTiltShift: (val) => {
        this.userTiltStrength = val;
      },
      onToggleAudio: () => this.sound.toggle(),
      onExportSave: () => {
        exportSaveAsFile(this.buildSavePayload());
        this.hud.showToast('已匯出微縮星球 JSON 存檔');
      },
      onImportSaveFile: (file) => this.importSaveFile(file),
      onResetView: () => {
        this.exitFollow();
        this.cameraRig.focusDirectionFromSpace(this.sunDir.clone().add(new THREE.Vector3(0.3, 0.4, 0.2)), 25.5);
      },
      onCloseInspector: () => {
        this.selectedCell = null;
        this.hud.hideInspector();
      },
    });

    // 5. Boot world (restore saved planet or create fresh seeded planet)
    this.bootWorld();

    // 6. Events & Loop
    this.bindInteractions();
    window.addEventListener('resize', () => this.onResize());
    this.animate();
  }

  private bootWorld(): void {
    const urlSeed = getSeedFromUrl();
    const saved = loadPlanetLocal();

    if (saved && (!urlSeed || urlSeed === saved.seed)) {
      this.loadFromPayload(saved, false);
      this.hud.showToast(`已載入微縮星球 #${saved.seed}`);
      return;
    }

    const seed = urlSeed ?? generateRandomSeed();
    this.startNewPlanet(seed, false);
  }

  private disposeCurrentWorld(): void {
    if (this.planetRenderer) {
      this.scene.remove(this.planetRenderer.root);
      this.planetRenderer.dispose();
    }
    if (this.railway) {
      this.railway.clearAll();
      this.scene.remove(this.railway.root);
    }
  }

  private startNewPlanet(seed: string, resetStorage: boolean): void {
    if (resetStorage) clearPlanetLocal();
    this.exitFollow();
    this.disposeCurrentWorld();

    this.terrain = new PlanetTerrain(seed);
    this.sim = new EcoSimulation(this.terrain);
    this.planetRenderer = new PlanetRenderer(this.terrain, this.sim);
    this.railway = new RailwaySystem(this.terrain);

    this.scene.add(this.planetRenderer.root);
    this.scene.add(this.railway.root);

    setSeedInUrl(seed);
    this.chronicle.reset(seed);

    // Lay a scenic starter railway automatically so the planet is alive on frame 1!
    const starter = this.railway.generateStarterRoute();
    if (starter) {
      this.sim.recomputeRailInfluence(this.railway.routes);
      // Warm-start a few cozy villages along the starter route
      for (const c of this.sim.cells) {
        if (c.railInfluence > 0.42 && c.elevation > 0.04 && c.elevation < 0.62) {
          c.growth = 0.32 + c.seedOffset * 0.25;
          c.stage = c.seedOffset > 0.45 ? 'village' : 'farm';
        }
      }
      this.chronicle.recordRouteBuilt(1, starter);

      // Aim camera nicely toward the sunlit starter route
      const mid = starter.samples[Math.floor(starter.samples.length / 2)];
      this.sunDir.copy(mid.normal).add(new THREE.Vector3(0.45, 0.35, 0.35)).normalize();
      this.sunAngle = Math.atan2(this.sunDir.z, this.sunDir.x);
      this.cameraRig.focusDirectionFromSpace(
        mid.normal.clone().add(new THREE.Vector3(0.28, 0.22, 0.15)),
        23.5
      );
    }

    this.selectedCell = null;
    this.hud.hideInspector();
    this.hud.setDraftCount(0);
    this.hud.updateMetrics(this.sim.getMetrics(this.railway.routes, this.railway.trains));
    this.persistLocal();
  }

  private loadFromPayload(payload: SavePayload, announce = true): void {
    this.exitFollow();
    this.disposeCurrentWorld();

    this.terrain = new PlanetTerrain(payload.seed);
    this.sim = new EcoSimulation(this.terrain);
    this.sim.dayCount = Math.max(1, payload.dayCount || 1);
    this.sim.applySavedEcoForests(payload.ecoForestCellIds || []);

    this.planetRenderer = new PlanetRenderer(this.terrain, this.sim);
    this.railway = new RailwaySystem(this.terrain);
    this.railway.loadSerialized(payload.routes);
    this.sim.recomputeRailInfluence(this.railway.routes);

    // Give loaded routes immediate settlements proportional to route density
    for (const c of this.sim.cells) {
      if (c.stage === 'wild' && c.railInfluence > 0.35 && c.elevation > 0.04 && c.elevation < 0.62) {
        c.growth = 0.42 + c.seedOffset * 0.35;
        c.stage = c.railInfluence > 0.65 && c.seedOffset > 0.5 ? 'town' : 'village';
      }
    }

    this.scene.add(this.planetRenderer.root);
    this.scene.add(this.railway.root);

    setSeedInUrl(payload.seed);
    this.chronicle.reset(payload.seed);
    if (this.railway.routes.length > 0) {
      const mid = this.railway.routes[0].samples[Math.floor(this.railway.routes[0].samples.length / 2)];
      this.cameraRig.focusDirectionFromSpace(mid.normal.clone().add(new THREE.Vector3(0.25, 0.25, 0.2)), 24);
    }

    this.selectedCell = null;
    this.hud.hideInspector();
    this.hud.setDraftCount(0);
    this.hud.updateMetrics(this.sim.getMetrics(this.railway.routes, this.railway.trains));
    if (announce) this.hud.showToast(`已成功匯入星球 #${payload.seed}`);
  }

  private buildSavePayload(): SavePayload {
    return {
      version: 1,
      seed: this.terrain.seed,
      dayCount: this.sim.dayCount,
      routes: this.railway.serialize(),
      ecoForestCellIds: this.sim.getEcoForestCellIds(),
    };
  }

  private persistLocal(): void {
    savePlanetLocal(this.buildSavePayload());
  }

  private importSaveFile(file: File): void {
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseSaveJson(String(reader.result || ''));
      if (!parsed) {
        this.hud.showToast('存檔格式不正確，請選擇有效的 MiniWorld JSON 檔');
        return;
      }
      this.loadFromPayload(parsed, true);
      this.persistLocal();
    };
    reader.readAsText(file);
  }

  private setToolMode(mode: ToolMode): void {
    if (mode !== 'observe' && this.cameraRig.getFollowedTrainId()) {
      this.exitFollow();
    }
    if (this.toolMode === 'track' && mode !== 'track') {
      this.railway.clearDraft();
      this.hud.setDraftCount(0);
    }
    if (this.toolMode === 'erase' && mode !== 'erase') {
      this.railway.setHoveredRoute(null);
    }

    this.toolMode = mode;
    this.hud.setActiveTool(mode);
    this.cameraRig.setToolMode(mode);

    this.canvasRoot.classList.remove('mode-track', 'mode-forest', 'mode-erase');
    if (mode === 'track') {
      this.canvasRoot.classList.add('mode-track');
      this.hud.showToast('鋪軌模式：左鍵點選或拖曳畫線，右鍵可旋轉星球');
    } else if (mode === 'forest') {
      this.canvasRoot.classList.add('mode-forest');
      this.hud.showToast('植林模式：左鍵點擊或塗抹陸地種下復育林帶');
    } else if (mode === 'erase') {
      this.canvasRoot.classList.add('mode-erase');
      this.hud.showToast('拆除模式：點擊欲收回的鐵路線');
    }
  }

  private setTrainKind(kind: TrainKind): void {
    this.trainKind = kind;
    this.hud.setActiveTrainKind(kind);
  }

  private commitCurrentDraft(closed: boolean): void {
    const route = this.railway.commitDraft(this.trainKind, closed);
    this.hud.setDraftCount(0);
    if (!route) return;

    this.sim.recomputeRailInfluence(this.railway.routes);
    this.chronicle.recordRouteBuilt(this.sim.dayCount, route);
    this.sound.playRouteComplete();
    this.persistLocal();

    const extras = [
      route.bridgeCount > 0 ? `${route.bridgeCount} 跨海橋` : '',
      route.tunnelCount > 0 ? `${route.tunnelCount} 隧道` : '',
    ]
      .filter(Boolean)
      .join('・');
    this.hud.showToast(`「${route.name}」已通車${extras ? `（${extras}）` : ''}！點擊小火車即可貼地跟拍`);
  }

  private cycleFollowTrain(): void {
    if (this.railway.trains.length === 0) {
      this.hud.showToast('星球上還沒有運行中的列車，先鋪一條鐵軌吧！');
      return;
    }
    this.setToolMode('observe');
    this.selectedCell = null;
    const train = this.railway.trains[this.followCycleIdx % this.railway.trains.length];
    this.followCycleIdx++;
    this.cameraRig.followTrain(train.id);
    this.sound.playFollowEngage();
    this.hud.showTrainFollowState(train);
  }

  private exitFollow(): void {
    if (!this.cameraRig.getFollowedTrainId()) return;
    this.cameraRig.exitFollow(this.toolMode);
    this.hud.showTrainFollowState(null);
    this.hud.hideInspector();
  }

  private setPointerNdc(e: PointerEvent | MouseEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private raycastPlanetDir(): THREE.Vector3 | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects([this.planetRenderer.terrainMesh, this.planetRenderer.hitSphere], false);
    if (hits.length === 0) return null;
    return hits[0].point.clone().normalize();
  }

  private bindInteractions(): void {
    const dom = this.renderer.domElement;

    dom.addEventListener('contextmenu', (e) => e.preventDefault());

    dom.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.isPointerDown = true;
      this.pointerDownPos.set(e.clientX, e.clientY);
      this.setPointerNdc(e);

      if (this.cameraRig.getFollowedTrainId()) return;

      if (this.toolMode === 'forest') {
        const dir = this.raycastPlanetDir();
        if (dir) this.applyForestBrush(dir, true);
      } else if (this.toolMode === 'track') {
        this.isFreehandDrawing = false;
        this.freehandPointCount = 0;
      }
    });

    dom.addEventListener('pointermove', (e) => {
      this.setPointerNdc(e);
      if (this.cameraRig.getFollowedTrainId()) return;

      if (this.toolMode === 'track') {
        const dir = this.raycastPlanetDir();
        this.railway.updatePreviewCursor(dir);

        // Smooth freehand track drawing while holding left mouse button
        if (this.isPointerDown && dir) {
          const movedPx = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
          if (movedPx > 14) {
            if (!this.isFreehandDrawing) {
              this.isFreehandDrawing = true;
              const { closedLoop } = this.railway.addDraftPoint(dir);
              if (closedLoop) {
                this.commitCurrentDraft(true);
                this.isPointerDown = false;
                return;
              }
              this.freehandPointCount = 1;
              this.hud.setDraftCount(this.railway.getDraftCount());
            } else {
              const prevCount = this.railway.getDraftCount();
              const { closedLoop } = this.railway.addDraftPoint(dir);
              if (closedLoop) {
                this.commitCurrentDraft(true);
                this.isPointerDown = false;
                return;
              }
              if (this.railway.getDraftCount() > prevCount) {
                this.freehandPointCount++;
                this.sound.playPinPlace();
                this.hud.setDraftCount(this.railway.getDraftCount());
              }
            }
          }
        }
      } else if (this.toolMode === 'forest' && this.isPointerDown) {
        const dir = this.raycastPlanetDir();
        if (dir) this.applyForestBrush(dir, false);
      } else if (this.toolMode === 'erase') {
        this.raycaster.setFromCamera(this.pointerNdc, this.camera);
        const hits = this.raycaster.intersectObjects(this.railway.getRouteHitMeshes(), false);
        const routeId = hits.length > 0 ? (hits[0].object.userData.routeId as string) : null;
        this.railway.setHoveredRoute(routeId);
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || !this.isPointerDown) return;
      this.isPointerDown = false;
      this.setPointerNdc(e);

      const movedPx = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);

      if (this.toolMode === 'track') {
        if (this.isFreehandDrawing) {
          this.isFreehandDrawing = false;
          if (this.freehandPointCount >= 2 && this.railway.getDraftCount() >= 2) {
            this.commitCurrentDraft(false);
          }
          return;
        }

        if (movedPx < 8) {
          const dir = this.raycastPlanetDir();
          if (dir) {
            const { closedLoop } = this.railway.addDraftPoint(dir);
            if (closedLoop) {
              this.commitCurrentDraft(true);
            } else {
              this.sound.playPinPlace();
              this.hud.setDraftCount(this.railway.getDraftCount());
            }
          }
        }
        return;
      }

      if (movedPx >= 8) return;

      if (this.toolMode === 'erase') {
        this.raycaster.setFromCamera(this.pointerNdc, this.camera);
        const hits = this.raycaster.intersectObjects(this.railway.getRouteHitMeshes(), false);
        if (hits.length > 0) {
          const routeId = hits[0].object.userData.routeId as string;
          const removed = this.railway.removeRoute(routeId);
          if (removed) {
            this.sim.recomputeRailInfluence(this.railway.routes);
            this.chronicle.recordRouteRemoved(this.sim.dayCount, removed.name);
            this.sound.playErase();
            this.persistLocal();
            this.hud.showToast(`已收回「${removed.name}」`);
          }
        }
        return;
      }

      if (this.toolMode === 'observe' && !this.cameraRig.getFollowedTrainId()) {
        // 1. Check if user clicked a miniature train -> engage third-person Follow-Cam!
        this.raycaster.setFromCamera(this.pointerNdc, this.camera);
        const trainHits = this.raycaster.intersectObjects(this.railway.getTrainHitMeshes(), true);
        if (trainHits.length > 0) {
          const tid = trainHits[0].object.userData.trainId as string | undefined;
          if (tid) {
            const train = this.railway.trains.find((t) => t.id === tid);
            if (train) {
              this.selectedCell = null;
              this.cameraRig.followTrain(tid);
              this.sound.playFollowEngage();
              this.hud.showTrainFollowState(train);
              return;
            }
          }
        }

        // 2. Otherwise inspect the clicked eco-cell state machine
        const dir = this.raycastPlanetDir();
        if (dir) {
          const cell = this.sim.findNearestCell(dir);
          this.selectedCell = cell;
          this.hud.showCellInspector(cell);
        }
      }
    });

    dom.addEventListener('dblclick', () => {
      if (this.toolMode === 'track' && this.railway.getDraftCount() >= 2) {
        this.commitCurrentDraft(false);
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.cameraRig.getFollowedTrainId()) {
          this.exitFollow();
        } else if (this.railway.getDraftCount() > 0) {
          this.railway.clearDraft();
          this.hud.setDraftCount(0);
        } else {
          this.selectedCell = null;
          this.hud.hideInspector();
        }
      } else if (e.key === 'Enter' && this.toolMode === 'track' && this.railway.getDraftCount() >= 2) {
        this.commitCurrentDraft(false);
      } else if ((e.key === 'Backspace' || e.key === 'z') && this.toolMode === 'track') {
        this.railway.undoDraftPoint();
        this.hud.setDraftCount(this.railway.getDraftCount());
      } else if (e.key === '1') {
        this.setToolMode('observe');
      } else if (e.key === '2') {
        this.setToolMode('track');
      } else if (e.key === '3') {
        this.setToolMode('forest');
      } else if (e.key === '4') {
        this.setToolMode('erase');
      } else if (e.key === 'f' || e.key === 'F') {
        this.cycleFollowTrain();
      }
    });
  }

  private applyForestBrush(dir: THREE.Vector3, logEvent: boolean): void {
    const now = performance.now();
    if (!logEvent && now - this.lastBrushTime < 140) return;
    this.lastBrushTime = now;

    const planted = this.sim.plantEcoForest(dir);
    if (planted > 0) {
      this.sound.playPlantForest();
      if (logEvent) {
        const cell = this.sim.findNearestCell(dir);
        this.chronicle.recordForestPlanted(this.sim.dayCount, cell.regionName);
      }
      this.persistLocal();
    }
  }

  private updateLighting(dt: number): void {
    const camDir = this.camera.position.clone().normalize();

    if (this.lightingPreset === 'auto') {
      this.sunAngle += dt * 0.085;
      this.sunDir.set(Math.cos(this.sunAngle), 0.34, Math.sin(this.sunAngle)).normalize();
    } else if (this.lightingPreset === 'noon') {
      // Sun directly behind/above camera for bright vibrant daylight diorama view
      const targetSun = camDir.clone().add(new THREE.Vector3(0.25, 0.45, 0.15)).normalize();
      this.sunDir.lerp(targetSun, Math.min(1, dt * 4)).normalize();
    } else if (this.lightingPreset === 'dawn') {
      // Golden side-angle grazing sun for dramatic mountain & bridge shadows
      const side = new THREE.Vector3(-camDir.z, 0.25, camDir.x).normalize();
      const targetSun = side.multiplyScalar(0.88).addScaledVector(camDir, 0.25).normalize();
      this.sunDir.lerp(targetSun, Math.min(1, dt * 4)).normalize();
    } else if (this.lightingPreset === 'night') {
      // Sun behind the planet so the facing hemisphere glows with golden railway city lights!
      const targetSun = camDir.clone().multiplyScalar(-0.88).add(new THREE.Vector3(0.2, 0.25, 0.1)).normalize();
      this.sunDir.lerp(targetSun, Math.min(1, dt * 4)).normalize();
    }

    this.sunLight.position.copy(this.sunDir).multiplyScalar(32);
    this.rimLight.position.copy(this.sunDir).multiplyScalar(-24).add(new THREE.Vector3(0, 10, 0));

    // Gently warm sun color at grazing angles
    const facingDot = camDir.dot(this.sunDir);
    if (this.lightingPreset === 'dawn' || Math.abs(facingDot) < 0.35) {
      this.sunLight.color.setHex(0xffddb0);
    } else {
      this.sunLight.color.setHex(0xfff4e0);
    }

    // Subtle bloom boost on night side so glowing cities & train lamps sparkle softly
    const nightAmt = THREE.MathUtils.clamp((0.2 - facingDot) / 0.8, 0, 1);
    this.bloomPass.strength = THREE.MathUtils.lerp(0.24, 0.52, nightAmt);
  }

  private onResize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(w, h);
    this.tiltShiftPass.uniforms.uResolution.value.set(w, h);
  }

  private animate = (): void => {
    requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta());
    const elapsed = this.clock.elapsedTime;

    this.updateLighting(dt);

    // Advance trains & ecological simulation state machine
    this.railway.update(dt, this.sim);
    this.sim.step(dt, this.sunDir, this.railway.routes, this.railway.trains);
    this.planetRenderer.update(dt, elapsed, this.sunDir, this.sim);

    // Update camera rig (Orbit or Train Follow-Cam)
    const followedTrain = this.cameraRig.update(dt, this.railway.trains);
    const macroFactor = this.cameraRig.getMacroFactor();

    // Dynamic Tilt-Shift blur intensity scales organically from space -> macro follow-cam
    this.tiltShiftPass.uniforms.uBlurStrength.value =
      this.userTiltStrength * THREE.MathUtils.lerp(0.18, 0.96, macroFactor);
    this.tiltShiftPass.uniforms.uFocusWidth.value = THREE.MathUtils.lerp(0.24, 0.13, macroFactor);

    // Generative ambient soundscape
    this.sound.update(dt, macroFactor, this.sim.ecoBalance, this.railway.trains.length);

    // Update HUD & Observer Chronicle at crisp 3Hz cadence (zero DOM churn)
    this.hudRefreshTimer += dt;
    if (this.hudRefreshTimer >= 0.33) {
      this.hudRefreshTimer = 0;
      const metrics = this.sim.getMetrics(this.railway.routes, this.railway.trains);
      this.hud.updateMetrics(metrics);

      const camDir = this.camera.position.clone().normalize();
      const isNight = camDir.dot(this.sunDir) < -0.15;
      this.chronicle.update(0.33, metrics, this.railway.trains, isNight);

      if (followedTrain) {
        this.hud.showTrainFollowState(followedTrain);
      } else if (this.selectedCell) {
        this.hud.showCellInspector(this.selectedCell);
      }
    }

    // Periodic autosave
    this.autosaveTimer += dt;
    if (this.autosaveTimer >= 15) {
      this.autosaveTimer = 0;
      this.persistLocal();
    }

    this.composer.render();
  };
}

new MiniWorldApp();
