import * as THREE from 'three';
import { EcoSimulation } from '../sim/ecoSim';
import { PlanetTerrain } from '../sim/planetGen';
import {
  BRIDGE_CLEARANCE,
  MOUNTAIN_TUNNEL_ELEV,
  PLANET_RADIUS,
  RailRouteData,
  SEA_LEVEL,
  SegmentKind,
  SerializedRoute,
  TRACK_SURFACE_OFFSET,
  TrackSample,
  TRAIN_SPECS,
  TrainKind,
  TrainState,
} from '../types';
import {
  ArticulatedTrainVisual,
  createStationMesh,
  createTrainVisual,
  createTunnelPortalMesh,
} from './models/AssetRegistry';

interface RouteVisual {
  routeId: string;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  highlightMeshes: THREE.Mesh[];
}

interface TrainPuff {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const ROUTE_NAMES = [
  '星環山海線', '琥珀沙丘快線', '雪嶺雲端線', '翡翠峽灣本線',
  '極光環球幹線', '晨霧牧野線', '赤陶拱橋線', '銀月縱貫線',
  '松風溪谷線', '澄海星光線', '遠航跨洋線', '微風高地線',
];

export class RailwaySystem {
  readonly root = new THREE.Group();
  readonly routes: RailRouteData[] = [];
  readonly trains: TrainState[] = [];

  private terrain: PlanetTerrain;
  private routeVisuals = new Map<string, RouteVisual>();
  private trainVisuals = new Map<string, ArticulatedTrainVisual>();
  private previewGroup = new THREE.Group();
  private draftDirs: THREE.Vector3[] = [];
  private cursorDir: THREE.Vector3 | null = null;
  private hoveredRouteId: string | null = null;
  private nextRouteIndex = 1;

  // Steam & Maglev particles
  private puffs: TrainPuff[] = [];
  private puffGeo = new THREE.IcosahedronGeometry(0.036, 0);
  private steamMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  });
  private maglevSparkMat = new THREE.MeshBasicMaterial({
    color: 0x7ef7de,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });

  // Shared track materials
  private railSteelMat = new THREE.MeshStandardMaterial({
    color: 0xd4dbe2,
    metalness: 0.7,
    roughness: 0.3,
  });
  private maglevRailMat = new THREE.MeshStandardMaterial({
    color: 0x7fe8d4,
    emissive: 0x2ca898,
    emissiveIntensity: 0.65,
    roughness: 0.25,
    metalness: 0.35,
  });
  private ballastMat = new THREE.MeshStandardMaterial({ color: 0x8b7e6b, roughness: 0.95 });
  private sleeperMat = new THREE.MeshStandardMaterial({ color: 0x5c3e28, roughness: 0.9 });
  private bridgeStoneMat = new THREE.MeshStandardMaterial({ color: 0xc2b29b, roughness: 0.85 });
  private bridgeParapetMat = new THREE.MeshStandardMaterial({ color: 0xa6634b, roughness: 0.8 });
  private eraseHighlightMat = new THREE.MeshBasicMaterial({
    color: 0xf0654a,
    transparent: true,
    opacity: 0.55,
  });

  private tmpUp = new THREE.Vector3(0, 1, 0);
  private tmpMat4 = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpSide = new THREE.Vector3();
  private tmpPos = new THREE.Vector3();

  constructor(terrain: PlanetTerrain) {
    this.terrain = terrain;
    this.root.add(this.previewGroup);
  }

  getDraftCount(): number {
    return this.draftDirs.length;
  }

  /**
   * Snap candidate direction to an existing station endpoint if close enough.
   */
  snapDirection(dir: THREE.Vector3): { dir: THREE.Vector3; snapped: boolean } {
    const u = dir.clone().normalize();
    const snapCos = Math.cos(0.085);

    // Also allow closing current loop back to draft start
    if (this.draftDirs.length >= 3 && this.draftDirs[0].dot(u) > snapCos) {
      return { dir: this.draftDirs[0].clone(), snapped: true };
    }

    for (const r of this.routes) {
      const endpoints = [r.controlDirs[0], r.controlDirs[r.controlDirs.length - 1]];
      for (const ep of endpoints) {
        if (ep.dot(u) > snapCos) {
          return { dir: ep.clone(), snapped: true };
        }
      }
    }
    return { dir: u, snapped: false };
  }

  addDraftPoint(dir: THREE.Vector3): { closedLoop: boolean } {
    const { dir: snappedDir } = this.snapDirection(dir);

    // Avoid duplicate points too close together
    if (this.draftDirs.length > 0) {
      const prev = this.draftDirs[this.draftDirs.length - 1];
      if (prev.dot(snappedDir) > Math.cos(0.055)) {
        return { closedLoop: false };
      }
    }

    // Check if closing loop back to start
    if (this.draftDirs.length >= 3 && this.draftDirs[0].dot(snappedDir) > Math.cos(0.085)) {
      return { closedLoop: true };
    }

    this.draftDirs.push(snappedDir);
    this.rebuildPreview();
    return { closedLoop: false };
  }

  updatePreviewCursor(dir: THREE.Vector3 | null): void {
    this.cursorDir = dir ? this.snapDirection(dir).dir : null;
    this.rebuildPreview();
  }

  undoDraftPoint(): void {
    this.draftDirs.pop();
    this.rebuildPreview();
  }

  clearDraft(): void {
    this.draftDirs = [];
    this.cursorDir = null;
    this.rebuildPreview();
  }

  commitDraft(trainKind: TrainKind, closed = false): RailRouteData | null {
    if (this.draftDirs.length < 2) {
      this.clearDraft();
      return null;
    }
    const points = this.draftDirs.map((d) => d.clone());
    this.clearDraft();
    return this.buildRoute(points, trainKind, closed);
  }

  private rebuildPreview(): void {
    while (this.previewGroup.children.length > 0) {
      const child = this.previewGroup.children[0];
      this.previewGroup.remove(child);
      if ((child as THREE.Mesh).geometry) (child as THREE.Mesh).geometry.dispose();
    }

    const pinGeo = new THREE.SphereGeometry(0.11, 10, 8);
    const pinMat = new THREE.MeshBasicMaterial({ color: 0xffd76e });

    for (const d of this.draftDirs) {
      const elev = Math.max(0.05, this.terrain.sampleElevation(d));
      const p = d.clone().multiplyScalar(PLANET_RADIUS + elev + 0.11);
      const pin = new THREE.Mesh(pinGeo, pinMat);
      pin.position.copy(p);
      this.previewGroup.add(pin);
    }

    const pts = [...this.draftDirs];
    if (this.cursorDir) pts.push(this.cursorDir);
    if (pts.length >= 2) {
      const previewVectors: THREE.Vector3[] = [];
      const stepsPerSeg = 14;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        for (let s = 0; s <= stepsPerSeg; s++) {
          const t = s / stepsPerSeg;
          const d = a.clone().lerp(b, t).normalize();
          const elev = this.terrain.sampleElevation(d);
          const r =
            elev < 0.04
              ? SEA_LEVEL + BRIDGE_CLEARANCE + 0.07
              : elev > MOUNTAIN_TUNNEL_ELEV
              ? PLANET_RADIUS + MOUNTAIN_TUNNEL_ELEV + 0.08
              : PLANET_RADIUS + elev + 0.11;
          previewVectors.push(d.multiplyScalar(r));
        }
      }
      const curve = new THREE.CatmullRomCurve3(previewVectors);
      const tubeGeo = new THREE.TubeGeometry(curve, Math.max(16, previewVectors.length * 2), 0.042, 6, false);
      const tubeMat = new THREE.MeshBasicMaterial({
        color: 0xffd76e,
        transparent: true,
        opacity: 0.78,
      });
      this.previewGroup.add(new THREE.Mesh(tubeGeo, tubeMat));
    } else if (this.cursorDir) {
      const elev = Math.max(0.04, this.terrain.sampleElevation(this.cursorDir));
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.13, 0.18, 20),
        new THREE.MeshBasicMaterial({ color: 0xffd76e, side: THREE.DoubleSide, transparent: true, opacity: 0.8 })
      );
      ring.position.copy(this.cursorDir).multiplyScalar(PLANET_RADIUS + elev + 0.09);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.cursorDir);
      this.previewGroup.add(ring);
    }
  }

  /**
   * Builds a full 3D spherical spline railway with automatic stone arch bridges
   * over oceans/straits and automatic mountain tunnels with stone portals!
   */
  buildRoute(
    controlDirs: THREE.Vector3[],
    trainKind: TrainKind,
    closed: boolean,
    customId?: string,
    customName?: string
  ): RailRouteData {
    const id = customId ?? `route-${this.nextRouteIndex}`;
    const name = customName ?? ROUTE_NAMES[(this.nextRouteIndex - 1) % ROUTE_NAMES.length];
    this.nextRouteIndex++;

    // 1. Subdivide along great-circle arcs so long drags curve cleanly around the sphere
    const refinedDirs: THREE.Vector3[] = [];
    const segCount = closed ? controlDirs.length : controlDirs.length - 1;
    for (let i = 0; i < segCount; i++) {
      const a = controlDirs[i];
      const b = controlDirs[(i + 1) % controlDirs.length];
      const angle = a.angleTo(b);
      const subs = Math.max(1, Math.ceil(angle / 0.14));
      for (let s = 0; s < subs; s++) {
        const d = a.clone().lerp(b, s / subs).normalize();
        refinedDirs.push(d);
      }
    }
    if (!closed) {
      refinedDirs.push(controlDirs[controlDirs.length - 1].clone().normalize());
    }

    // 2. Smooth spline on the unit sphere
    const dirCurve = new THREE.CatmullRomCurve3(refinedDirs, closed, 'centripetal', 0.45);
    const approxArc = dirCurve.getLength() * PLANET_RADIUS;
    const sampleCount = THREE.MathUtils.clamp(Math.round(approxArc * 6.5), 32, 320);

    // 3. Classify elevation & determine ground / bridge / tunnel smoothly
    const rawElevs: number[] = [];
    const sampleDirs: THREE.Vector3[] = [];
    for (let i = 0; i <= sampleCount; i++) {
      const t = i / sampleCount;
      const d = dirCurve.getPoint(closed ? t % 1 : t).normalize();
      sampleDirs.push(d);
      rawElevs.push(this.terrain.sampleElevation(d));
    }

    // Smooth target track heights:
    // - Bridge over water/low coast (elev < 0.04) -> gentle arched deck above sea level
    // - Tunnel through steep alpine peaks (elev > MOUNTAIN_TUNNEL_ELEV) -> bores smoothly inside mountain
    const targetRadii = new Float32Array(sampleCount + 1);
    const kinds: SegmentKind[] = new Array(sampleCount + 1);

    for (let i = 0; i <= sampleCount; i++) {
      const e = rawElevs[i];
      if (e < 0.045) {
        kinds[i] = 'bridge';
        targetRadii[i] = SEA_LEVEL + BRIDGE_CLEARANCE + Math.min(0.055, Math.max(0, -e * 0.1));
      } else if (e > MOUNTAIN_TUNNEL_ELEV) {
        kinds[i] = 'tunnel';
        targetRadii[i] = PLANET_RADIUS + MOUNTAIN_TUNNEL_ELEV - 0.05;
      } else {
        kinds[i] = 'ground';
        targetRadii[i] = PLANET_RADIUS + e + TRACK_SURFACE_OFFSET;
      }
    }

    // Gentle 3-pass elevation smoothing so tracks never kink abruptly at bridge ramps or foothills
    for (let pass = 0; pass < 3; pass++) {
      const next = new Float32Array(targetRadii);
      for (let i = 1; i < sampleCount; i++) {
        const avg = (targetRadii[i - 1] + targetRadii[i] * 2 + targetRadii[i + 1]) * 0.25;
        if (kinds[i] === 'ground') {
          next[i] = Math.max(PLANET_RADIUS + rawElevs[i] + TRACK_SURFACE_OFFSET * 0.65, avg);
        } else if (kinds[i] === 'bridge') {
          next[i] = Math.max(SEA_LEVEL + BRIDGE_CLEARANCE, avg);
        } else {
          next[i] = avg;
        }
      }
      targetRadii.set(next);
    }

    // Count distinct bridge spans and tunnel bores
    let bridgeCount = 0;
    let tunnelCount = 0;
    for (let i = 1; i <= sampleCount; i++) {
      if (kinds[i] === 'bridge' && kinds[i - 1] !== 'bridge') bridgeCount++;
      if (kinds[i] === 'tunnel' && kinds[i - 1] !== 'tunnel') tunnelCount++;
    }

    // 4. Construct final TrackSample array with tangents & total world length
    const samples: TrackSample[] = [];
    const positions: THREE.Vector3[] = [];
    for (let i = 0; i <= sampleCount; i++) {
      const pos = sampleDirs[i].clone().multiplyScalar(targetRadii[i]);
      positions.push(pos);
    }

    let totalLength = 0;
    for (let i = 0; i <= sampleCount; i++) {
      if (i > 0) totalLength += positions[i].distanceTo(positions[i - 1]);
      const prevIdx = i === 0 ? (closed ? sampleCount - 1 : 0) : i - 1;
      const nextIdx = i === sampleCount ? (closed ? 1 : sampleCount) : i + 1;
      const tangent = positions[nextIdx].clone().sub(positions[prevIdx]).normalize();
      samples.push({
        pos: positions[i],
        normal: sampleDirs[i].clone(),
        tangent,
        elevation: rawElevs[i],
        kind: kinds[i],
        t: i / sampleCount,
      });
    }

    const route: RailRouteData = {
      id,
      name,
      controlDirs: controlDirs.map((d) => d.clone().normalize()),
      trainKind,
      closed,
      samples,
      length: totalLength,
      bridgeCount,
      tunnelCount,
      createdAt: Date.now(),
    };

    this.routes.push(route);
    this.buildRouteVisual(route);
    this.spawnTrainForRoute(route);
    return route;
  }

  private buildRouteVisual(route: RailRouteData): void {
    const group = new THREE.Group();
    const highlightMeshes: THREE.Mesh[] = [];
    const { samples, closed, trainKind } = route;

    // 1. Twin metallic steel rails along the full curve
    const leftPts: THREE.Vector3[] = [];
    const rightPts: THREE.Vector3[] = [];
    const centerPts: THREE.Vector3[] = [];
    const gauge = 0.036;

    for (const s of samples) {
      this.tmpSide.crossVectors(s.tangent, s.normal).normalize();
      const raised = s.pos.clone().addScaledVector(s.normal, 0.012);
      centerPts.push(s.pos.clone());
      leftPts.push(raised.clone().addScaledVector(this.tmpSide, gauge));
      rightPts.push(raised.clone().addScaledVector(this.tmpSide, -gauge));
    }

    const railMat = trainKind === 'maglev' ? this.maglevRailMat : this.railSteelMat;
    const leftCurve = new THREE.CatmullRomCurve3(leftPts, closed);
    const rightCurve = new THREE.CatmullRomCurve3(rightPts, closed);
    const centerCurve = new THREE.CatmullRomCurve3(centerPts, closed);
    const tubularSegs = Math.min(280, Math.max(40, samples.length * 2));

    const leftRail = new THREE.Mesh(new THREE.TubeGeometry(leftCurve, tubularSegs, 0.0085, 5, closed), railMat);
    const rightRail = new THREE.Mesh(new THREE.TubeGeometry(rightCurve, tubularSegs, 0.0085, 5, closed), railMat);
    leftRail.castShadow = true;
    rightRail.castShadow = true;
    group.add(leftRail, rightRail);
    highlightMeshes.push(leftRail, rightRail);

    // Gravel ballast ribbon
    const ballast = new THREE.Mesh(
      new THREE.TubeGeometry(centerCurve, Math.floor(tubularSegs * 0.75), 0.044, 5, closed),
      this.ballastMat
    );
    ballast.receiveShadow = true;
    group.add(ballast);
    highlightMeshes.push(ballast);

    // Invisible thicker hit-tube for easy Erase mode clicking
    const hitMesh = new THREE.Mesh(
      new THREE.TubeGeometry(centerCurve, Math.floor(tubularSegs * 0.5), 0.22, 6, closed),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitMesh.userData.routeId = route.id;
    group.add(hitMesh);

    // 2. Instanced Wooden Railway Ties (Sleepers) & Bridge Piers
    const sleeperGeo = new THREE.BoxGeometry(0.105, 0.014, 0.024);
    const nonTunnelSamples = samples.filter((s) => s.kind !== 'tunnel');
    const sleepers = new THREE.InstancedMesh(sleeperGeo, this.sleeperMat, nonTunnelSamples.length);

    const bridgeIndices: number[] = [];
    let sleeperCount = 0;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.kind === 'tunnel') continue;

      this.tmpSide.crossVectors(s.tangent, s.normal).normalize();
      this.tmpMat4.makeBasis(this.tmpSide, s.normal, s.tangent);
      this.tmpQuat.setFromRotationMatrix(this.tmpMat4);
      this.tmpMat4.compose(s.pos, this.tmpQuat, new THREE.Vector3(1, 1, 1));
      sleepers.setMatrixAt(sleeperCount++, this.tmpMat4);

      if (s.kind === 'bridge') {
        bridgeIndices.push(i);
      }
    }
    sleepers.count = sleeperCount;
    sleepers.instanceMatrix.needsUpdate = true;
    group.add(sleepers);

    // 3. Automatic Stone Arch Viaduct Bridge Deck + Piers over water
    if (bridgeIndices.length > 0) {
      const deckGeo = new THREE.BoxGeometry(0.155, 0.048, 0.28);
      const deckInst = new THREE.InstancedMesh(deckGeo, this.bridgeStoneMat, bridgeIndices.length);
      const parapetGeo = new THREE.BoxGeometry(0.172, 0.028, 0.28);
      const parapetInst = new THREE.InstancedMesh(parapetGeo, this.bridgeParapetMat, bridgeIndices.length);

      const pierStride = 4;
      const pierCount = Math.ceil(bridgeIndices.length / pierStride);
      const pierGeo = new THREE.BoxGeometry(0.12, 0.72, 0.075);
      const pierInst = new THREE.InstancedMesh(pierGeo, this.bridgeStoneMat, Math.max(1, pierCount));

      let pIdx = 0;
      for (let b = 0; b < bridgeIndices.length; b++) {
        const s = samples[bridgeIndices[b]];
        this.tmpSide.crossVectors(s.tangent, s.normal).normalize();
        this.tmpMat4.makeBasis(this.tmpSide, s.normal, s.tangent);
        this.tmpQuat.setFromRotationMatrix(this.tmpMat4);

        this.tmpPos.copy(s.pos).addScaledVector(s.normal, -0.022);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, new THREE.Vector3(1, 1, 1));
        deckInst.setMatrixAt(b, this.tmpMat4);

        this.tmpPos.copy(s.pos).addScaledVector(s.normal, 0.01);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, new THREE.Vector3(1, 1, 1));
        parapetInst.setMatrixAt(b, this.tmpMat4);

        if (b % pierStride === 1 && pIdx < pierCount) {
          this.tmpPos.copy(s.pos).addScaledVector(s.normal, -0.37);
          this.tmpMat4.compose(this.tmpPos, this.tmpQuat, new THREE.Vector3(1, 1, 1));
          pierInst.setMatrixAt(pIdx++, this.tmpMat4);
        }
      }

      deckInst.instanceMatrix.needsUpdate = true;
      parapetInst.instanceMatrix.needsUpdate = true;
      pierInst.count = pIdx;
      pierInst.instanceMatrix.needsUpdate = true;
      deckInst.castShadow = true;
      pierInst.castShadow = true;
      group.add(deckInst, parapetInst, pierInst);
    }

    // 4. Automatic Sculpted Stone Tunnel Portals where route enters/exits high mountains
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1];
      const curr = samples[i];
      if ((prev.kind !== 'tunnel' && curr.kind === 'tunnel') || (prev.kind === 'tunnel' && curr.kind !== 'tunnel')) {
        const portal = createTunnelPortalMesh();
        const anchor = prev.kind !== 'tunnel' ? prev : curr;
        this.tmpSide.crossVectors(anchor.tangent, anchor.normal).normalize();
        this.tmpMat4.makeBasis(this.tmpSide, anchor.normal, anchor.tangent);
        portal.position.copy(anchor.pos).addScaledVector(anchor.normal, -0.015);
        portal.quaternion.setFromRotationMatrix(this.tmpMat4);
        group.add(portal);
      }
    }

    // 5. Miniature Stations at Route Terminals (or midway on closed loops)
    const stationIndices = closed ? [0, Math.floor(samples.length / 2)] : [1, samples.length - 2];
    for (const sIdx of stationIndices) {
      const s = samples[THREE.MathUtils.clamp(sIdx, 0, samples.length - 1)];
      if (s.kind !== 'ground') continue;
      const station = createStationMesh(trainKind);
      this.tmpSide.crossVectors(s.tangent, s.normal).normalize();
      this.tmpMat4.makeBasis(this.tmpSide, s.normal, s.tangent);
      station.position.copy(s.pos).addScaledVector(this.tmpSide, 0.155).addScaledVector(s.normal, -0.02);
      station.quaternion.setFromRotationMatrix(this.tmpMat4);
      group.add(station);
    }

    this.root.add(group);
    this.routeVisuals.set(route.id, { routeId: route.id, group, hitMesh, highlightMeshes });
  }

  private spawnTrainForRoute(route: RailRouteData): void {
    const trainId = `train-${route.id}`;
    const spec = TRAIN_SPECS[route.trainKind];
    const trainNum = String(this.trains.length + 1).padStart(2, '0');
    const name = `${spec.shortLabel} ${trainNum} 號`;

    const first = route.samples[0];
    const state: TrainState = {
      id: trainId,
      routeId: route.id,
      name,
      kind: route.trainKind,
      t: 0.08,
      direction: 1,
      speed: spec.speed,
      position: first.pos.clone(),
      normal: first.normal.clone(),
      tangent: first.tangent.clone(),
      currentKind: first.kind,
      currentBiome: 'meadow',
      currentTemp: 16,
      currentRegion: route.name,
    };

    const visual = createTrainVisual(route.trainKind, trainId);
    this.root.add(visual.group);
    this.trains.push(state);
    this.trainVisuals.set(trainId, visual);
  }

  removeRoute(routeId: string): RailRouteData | null {
    const rIdx = this.routes.findIndex((r) => r.id === routeId);
    if (rIdx === -1) return null;
    const [removed] = this.routes.splice(rIdx, 1);

    const vis = this.routeVisuals.get(routeId);
    if (vis) {
      this.root.remove(vis.group);
      this.routeVisuals.delete(routeId);
    }

    for (let i = this.trains.length - 1; i >= 0; i--) {
      if (this.trains[i].routeId === routeId) {
        const tid = this.trains[i].id;
        const tv = this.trainVisuals.get(tid);
        if (tv) {
          this.root.remove(tv.group);
          this.trainVisuals.delete(tid);
        }
        this.trains.splice(i, 1);
      }
    }

    if (this.hoveredRouteId === routeId) this.hoveredRouteId = null;
    return removed;
  }

  setHoveredRoute(routeId: string | null): void {
    if (this.hoveredRouteId === routeId) return;

    if (this.hoveredRouteId) {
      const oldVis = this.routeVisuals.get(this.hoveredRouteId);
      const oldRoute = this.routes.find((r) => r.id === this.hoveredRouteId);
      if (oldVis && oldRoute) {
        const baseRail = oldRoute.trainKind === 'maglev' ? this.maglevRailMat : this.railSteelMat;
        oldVis.highlightMeshes[0].material = baseRail;
        oldVis.highlightMeshes[1].material = baseRail;
        oldVis.highlightMeshes[2].material = this.ballastMat;
      }
    }

    this.hoveredRouteId = routeId;

    if (routeId) {
      const vis = this.routeVisuals.get(routeId);
      if (vis) {
        for (const m of vis.highlightMeshes) {
          m.material = this.eraseHighlightMat;
        }
      }
    }
  }

  getRouteHitMeshes(): THREE.Object3D[] {
    const list: THREE.Object3D[] = [];
    for (const v of this.routeVisuals.values()) list.push(v.hitMesh);
    return list;
  }

  getTrainHitMeshes(): THREE.Object3D[] {
    const list: THREE.Object3D[] = [];
    for (const tv of this.trainVisuals.values()) list.push(tv.group);
    return list;
  }

  private sampleRouteAt(route: RailRouteData, tNorm: number): TrackSample {
    const n = route.samples.length - 1;
    let t = tNorm;
    if (route.closed) {
      t = ((t % 1) + 1) % 1;
    } else {
      t = THREE.MathUtils.clamp(t, 0, 1);
    }
    const f = t * n;
    const i0 = Math.floor(f);
    const i1 = Math.min(n, i0 + 1);
    const alpha = f - i0;
    const a = route.samples[i0];
    const b = route.samples[i1];

    return {
      pos: a.pos.clone().lerp(b.pos, alpha),
      normal: a.normal.clone().lerp(b.normal, alpha).normalize(),
      tangent: a.tangent.clone().lerp(b.tangent, alpha).normalize(),
      elevation: THREE.MathUtils.lerp(a.elevation, b.elevation, alpha),
      kind: alpha < 0.5 ? a.kind : b.kind,
      t,
    };
  }

  update(dt: number, sim: EcoSimulation): void {
    for (const train of this.trains) {
      const route = this.routes.find((r) => r.id === train.routeId);
      if (!route || route.length < 0.1) continue;

      const deltaT = (train.speed * dt) / route.length;
      train.t += deltaT * train.direction;

      if (route.closed) {
        train.t = ((train.t % 1) + 1) % 1;
      } else {
        if (train.t >= 0.97) {
          train.t = 0.97;
          train.direction = -1;
        } else if (train.t <= 0.03) {
          train.t = 0.03;
          train.direction = 1;
        }
      }

      const visual = this.trainVisuals.get(train.id);
      if (!visual) continue;

      const carSpacingT = 0.255 / route.length;

      for (let c = 0; c < visual.cars.length; c++) {
        const sampleT = train.t - train.direction * c * carSpacingT;
        const s = this.sampleRouteAt(route, sampleT);
        const forward = s.tangent.clone().multiplyScalar(train.direction);
        const side = new THREE.Vector3().crossVectors(forward, s.normal).normalize();
        const trueUp = new THREE.Vector3().crossVectors(side, forward).normalize();

        const carObj = visual.cars[c];
        carObj.position.copy(s.pos).addScaledVector(trueUp, 0.015);
        this.tmpMat4.makeBasis(side, trueUp, forward);
        carObj.quaternion.setFromRotationMatrix(this.tmpMat4);

        // Hide cars cleanly while deep inside mountain tunnels
        carObj.visible = s.kind !== 'tunnel';

        if (c === 0) {
          train.position.copy(s.pos);
          train.normal.copy(trueUp);
          train.tangent.copy(forward);
          train.currentKind = s.kind;

          const cell = sim.findNearestCell(s.normal);
          train.currentBiome = cell.biome;
          train.currentTemp = cell.temperature;
          train.currentRegion = cell.regionName;

          // Emit charming steam puffs or maglev shimmer particles when outside tunnel
          if (s.kind !== 'tunnel' && this.puffs.length < 95) {
            if (train.kind === 'steam' && Math.random() < dt * 11) {
              const worldOrigin = visual.smokeOriginLocal.clone().applyMatrix4(carObj.matrixWorld);
              const mesh = new THREE.Mesh(this.puffGeo, this.steamMat);
              mesh.position.copy(worldOrigin);
              this.root.add(mesh);
              this.puffs.push({
                mesh,
                vel: trueUp
                  .clone()
                  .multiplyScalar(0.32 + Math.random() * 0.14)
                  .addScaledVector(forward, -0.18),
                age: 0,
                maxAge: 1.35 + Math.random() * 0.45,
              });
            } else if (train.kind === 'maglev' && Math.random() < dt * 14) {
              const mesh = new THREE.Mesh(this.puffGeo, this.maglevSparkMat);
              mesh.scale.setScalar(0.35);
              mesh.position.copy(s.pos).addScaledVector(trueUp, 0.03);
              this.root.add(mesh);
              this.puffs.push({
                mesh,
                vel: trueUp.clone().multiplyScalar(0.1),
                age: 0,
                maxAge: 0.55,
              });
            }
          }
        }
      }
    }

    // Update steam/sparkle particles
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        this.root.remove(p.mesh);
        this.puffs.splice(i, 1);
        continue;
      }
      const k = p.age / p.maxAge;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.scale.setScalar(0.45 + k * 1.35);
    }
  }

  /**
   * Finds a scenic starter route across continents & straits on any random planet seed
   * so the diorama is alive and playable from the very first frame.
   */
  generateStarterRoute(): RailRouteData | null {
    // Search equatorial/temperate belt for a nice land-ocean-land or mountain scenic arc
    let bestPoints: THREE.Vector3[] | null = null;
    let bestScore = -1;

    for (let attempt = 0; attempt < 24; attempt++) {
      const startLon = (attempt / 24) * Math.PI * 2;
      const startLat = ((attempt % 5) - 2) * 0.22;
      const pts: THREE.Vector3[] = [];
      let landHits = 0;
      let waterHits = 0;
      let mountainHits = 0;

      const count = 6;
      for (let k = 0; k < count; k++) {
        const lon = startLon + k * 0.27;
        const lat = startLat + Math.sin(k * 1.15 + attempt) * 0.22;
        const dir = new THREE.Vector3(
          Math.cos(lat) * Math.cos(lon),
          Math.sin(lat),
          Math.cos(lat) * Math.sin(lon)
        ).normalize();
        const elev = this.terrain.sampleElevation(dir);
        if (elev > 0.05) landHits++;
        if (elev < 0.01) waterHits++;
        if (elev > MOUNTAIN_TUNNEL_ELEV * 0.85) mountainHits++;
        pts.push(dir);
      }

      // Ensure both terminals sit cleanly on land so stations appear on shore/meadow
      const startLand = this.terrain.sampleElevation(pts[0]) > 0.06;
      const endLand = this.terrain.sampleElevation(pts[pts.length - 1]) > 0.06;
      if (!startLand || !endLand) continue;

      const score = landHits * 2 + (waterHits >= 1 ? 5 : 0) + (mountainHits >= 1 ? 4 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestPoints = pts;
      }
    }

    if (!bestPoints) {
      // Fallback: pick 4 land points around globe
      bestPoints = [];
      for (let i = 0; i < 40 && bestPoints.length < 4; i++) {
        const lon = (i / 40) * Math.PI * 2;
        const d = new THREE.Vector3(Math.cos(lon), 0.15, Math.sin(lon)).normalize();
        if (this.terrain.sampleElevation(d) > 0.06) bestPoints.push(d);
      }
    }

    if (bestPoints.length >= 2) {
      return this.buildRoute(bestPoints, 'steam', false, 'route-starter', '第一號環陸蒸氣幹線');
    }
    return null;
  }

  serialize(): SerializedRoute[] {
    return this.routes.map((r) => ({
      id: r.id,
      name: r.name,
      trainKind: r.trainKind,
      closed: r.closed,
      controlDirs: r.controlDirs.map((d) => [d.x, d.y, d.z]),
    }));
  }

  loadSerialized(serialized: SerializedRoute[]): void {
    this.clearAll();
    for (const r of serialized) {
      const dirs = r.controlDirs.map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize());
      if (dirs.length >= 2) {
        this.buildRoute(dirs, r.trainKind, r.closed, r.id, r.name);
      }
    }
  }

  clearAll(): void {
    this.clearDraft();
    for (const vis of this.routeVisuals.values()) {
      this.root.remove(vis.group);
    }
    for (const tv of this.trainVisuals.values()) {
      this.root.remove(tv.group);
    }
    for (const p of this.puffs) {
      this.root.remove(p.mesh);
    }
    this.routes.length = 0;
    this.trains.length = 0;
    this.puffs.length = 0;
    this.routeVisuals.clear();
    this.trainVisuals.clear();
    this.hoveredRouteId = null;
    this.nextRouteIndex = 1;
  }
}
