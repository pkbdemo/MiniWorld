import * as THREE from 'three';
import { EcoSimulation } from '../sim/ecoSim';
import { PlanetTerrain } from '../sim/planetGen';
import { PLANET_RADIUS, SEA_LEVEL } from '../types';
import { createMiniatureGeometryKit, MiniatureGeometryKit } from './models/AssetRegistry';

const ATMOSPHERE_VERTEX = `
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ATMOSPHERE_FRAGMENT = `
  uniform vec3 uColorHealthy;
  uniform vec3 uColorHaze;
  uniform float uHaze;
  uniform vec3 uSunDir;
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  void main() {
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float rim = pow(1.0 - max(0.0, dot(normalize(vWorldPos), viewDir)), 3.2);
    float sunFactor = smoothstep(-0.35, 0.6, dot(normalize(vWorldPos), normalize(uSunDir)));
    vec3 col = mix(uColorHealthy, uColorHaze, uHaze);
    float alpha = rim * (0.28 + sunFactor * 0.48 + uHaze * 0.22);
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.82));
  }
`;

const OCEAN_VERTEX = `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const OCEAN_FRAGMENT = `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform float uHaze;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    // Subtle procedural wave sparkle for tabletop resin-water miniature look
    float waveA = sin(vWorldPos.x * 5.2 + uTime * 1.1) * cos(vWorldPos.z * 4.8 - uTime * 0.9);
    float waveB = sin(vWorldPos.y * 6.5 - uTime * 0.85) * 0.5;
    vec3 perturbedN = normalize(N + vec3(waveA, waveB, -waveA) * 0.028);

    float ndl = max(0.0, dot(perturbedN, L));
    float nightMask = smoothstep(-0.25, 0.25, dot(N, L));
    vec3 H = normalize(L + V);
    float spec = pow(max(0.0, dot(perturbedN, H)), 72.0) * 0.72 * nightMask;
    float fresnel = pow(1.0 - max(0.0, dot(N, V)), 2.8);

    vec3 deepDay = vec3(0.11, 0.41, 0.59);
    vec3 shallowDay = vec3(0.21, 0.64, 0.76);
    vec3 nightCol = vec3(0.04, 0.11, 0.22);

    vec3 baseWater = mix(deepDay, shallowDay, fresnel * 0.65 + waveA * 0.08);
    baseWater = mix(baseWater, vec3(0.28, 0.44, 0.50), uHaze * 0.35);

    vec3 lit = mix(nightCol, baseWater * (0.45 + ndl * 0.72), nightMask);
    lit += vec3(1.0, 0.94, 0.80) * spec;
    lit += vec3(0.42, 0.78, 0.95) * fresnel * (0.14 + nightMask * 0.24);

    gl_FragColor = vec4(lit, 0.88);
  }
`;

interface CloudItem {
  group: THREE.Group;
  axis: THREE.Vector3;
  speed: number;
}

interface SmokePuff {
  mesh: THREE.Mesh;
  origin: THREE.Vector3;
  normal: THREE.Vector3;
  age: number;
  maxAge: number;
}

export class PlanetRenderer {
  readonly root = new THREE.Group();
  readonly terrainMesh: THREE.Mesh;
  readonly hitSphere: THREE.Mesh;

  private terrain: PlanetTerrain;
  private oceanMat: THREE.ShaderMaterial;
  private atmoMat: THREE.ShaderMaterial;
  private clouds: CloudItem[] = [];
  private cloudMat: THREE.MeshStandardMaterial;
  private starField: THREE.Points;

  private baseDirs: Float32Array;
  private baseElevs: Float32Array;
  private colorRefreshTimer = 0;

  // Instanced miniature diorama props
  private kit: MiniatureGeometryKit;
  private propMeshes: {
    pine: THREE.InstancedMesh;
    eco: THREE.InstancedMesh;
    palm: THREE.InstancedMesh;
    farm: THREE.InstancedMesh;
    village: THREE.InstancedMesh;
    town: THREE.InstancedMesh;
    city: THREE.InstancedMesh;
    factory: THREE.InstancedMesh;
    nightGlow: THREE.InstancedMesh;
  };
  private visualScale: Float32Array;
  private factorySmoke: SmokePuff[] = [];
  private smokeGeo = new THREE.IcosahedronGeometry(0.055, 0);
  private smokeMat = new THREE.MeshStandardMaterial({
    color: 0xd8dce0,
    roughness: 1,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
  });

  private tmpDummy = new THREE.Object3D();
  private tmpUp = new THREE.Vector3(0, 1, 0);
  private tmpQuat = new THREE.Quaternion();
  private tmpSpinQuat = new THREE.Quaternion();
  private tmpDir = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  constructor(terrain: PlanetTerrain, sim: EcoSimulation) {
    this.terrain = terrain;
    this.kit = createMiniatureGeometryKit();
    this.visualScale = new Float32Array(sim.cells.length);

    // 1. Displaced Vertex-Colored Miniature Terrain Sphere
    const terrainGeo = new THREE.IcosahedronGeometry(PLANET_RADIUS, 38);
    const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
    const count = posAttr.count;
    this.baseDirs = new Float32Array(count * 3);
    this.baseElevs = new Float32Array(count);
    const colors = new Float32Array(count * 3);

    for (let i = 0; i < count; i++) {
      this.tmpDir.fromBufferAttribute(posAttr, i).normalize();
      this.baseDirs[i * 3] = this.tmpDir.x;
      this.baseDirs[i * 3 + 1] = this.tmpDir.y;
      this.baseDirs[i * 3 + 2] = this.tmpDir.z;

      const elev = terrain.sampleElevation(this.tmpDir);
      this.baseElevs[i] = elev;

      const radius = PLANET_RADIUS + elev;
      posAttr.setXYZ(i, this.tmpDir.x * radius, this.tmpDir.y * radius, this.tmpDir.z * radius);

      terrain.computeVertexColor(this.tmpDir, elev, 0, 0, 0, this.tmpColor);
      colors[i * 3] = this.tmpColor.r;
      colors[i * 3 + 1] = this.tmpColor.g;
      colors[i * 3 + 2] = this.tmpColor.b;
    }
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    terrainGeo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.04,
      flatShading: true,
    });
    this.terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.castShadow = true;
    this.root.add(this.terrainMesh);

    // Smooth invisible raycast sphere for reliable pointer interaction over land & sea
    this.hitSphere = new THREE.Mesh(
      new THREE.SphereGeometry(PLANET_RADIUS + 0.06, 32, 24),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    this.root.add(this.hitSphere);

    // 2. Shimmering Miniature Ocean Sphere
    this.oceanMat = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERTEX,
      fragmentShader: OCEAN_FRAGMENT,
      transparent: true,
      depthWrite: true,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(1, 0.5, 0.7).normalize() },
        uHaze: { value: 0 },
      },
    });
    const oceanMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(SEA_LEVEL + 0.015, 28), this.oceanMat);
    this.root.add(oceanMesh);

    // 3. Atmospheric Fresnel Glow Halo
    this.atmoMat = new THREE.ShaderMaterial({
      vertexShader: ATMOSPHERE_VERTEX,
      fragmentShader: ATMOSPHERE_FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      depthWrite: false,
      uniforms: {
        uColorHealthy: { value: new THREE.Color(0x69c6ff) },
        uColorHaze: { value: new THREE.Color(0xd99e5b) },
        uHaze: { value: 0 },
        uSunDir: { value: new THREE.Vector3(1, 0.5, 0.7).normalize() },
      },
    });
    const atmoMesh = new THREE.Mesh(new THREE.SphereGeometry(PLANET_RADIUS * 1.155, 40, 32), this.atmoMat);
    this.root.add(atmoMesh);

    // 4. Drifting Miniature Puffy Clouds
    this.cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      transparent: true,
      opacity: 0.84,
      flatShading: true,
    });
    this.initClouds();

    // 5. Deep Space Starfield
    this.starField = this.createStarfield();
    this.root.add(this.starField);

    // 6. Instanced Miniature Diorama Props Layer
    const maxCells = sim.cells.length;
    const propMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.06,
      flatShading: true,
    });
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xffd570,
      transparent: true,
      opacity: 0.95,
    });

    const makePool = (geo: THREE.BufferGeometry, mat: THREE.Material, castShadow = true) => {
      const m = new THREE.InstancedMesh(geo, mat, maxCells);
      m.count = 0;
      m.castShadow = castShadow;
      m.receiveShadow = castShadow;
      m.frustumCulled = false;
      this.root.add(m);
      return m;
    };

    this.propMeshes = {
      pine: makePool(this.kit.pineTree, propMat),
      eco: makePool(this.kit.ecoTree, propMat),
      palm: makePool(this.kit.palmTree, propMat),
      farm: makePool(this.kit.farm, propMat),
      village: makePool(this.kit.village, propMat),
      town: makePool(this.kit.town, propMat),
      city: makePool(this.kit.city, propMat),
      factory: makePool(this.kit.factory, propMat),
      nightGlow: makePool(this.kit.nightGlowDot, glowMat, false),
    };

    // Initialize visual scale for natural forests immediately
    for (let i = 0; i < sim.cells.length; i++) {
      this.visualScale[i] = sim.cells[i].biome === 'forest' ? 1 : 0;
    }
    this.syncProps(sim, 0.016);
  }

  private initClouds(): void {
    const puffGeo = new THREE.IcosahedronGeometry(0.32, 1);
    const cloudCount = 22;

    for (let i = 0; i < cloudCount; i++) {
      const cluster = new THREE.Group();
      const puffs = 3 + (i % 2);
      for (let p = 0; p < puffs; p++) {
        const m = new THREE.Mesh(puffGeo, this.cloudMat);
        m.position.set((p - 1) * 0.27, (p % 2) * 0.07, ((p * 37) % 10 - 5) * 0.03);
        const s = p === 1 ? 1.05 : 0.72;
        m.scale.set(s * 1.25, s * 0.52, s * 0.9);
        cluster.add(m);
      }

      const phi = Math.acos(1 - (2 * (i + 0.5)) / cloudCount);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      const dir = new THREE.Vector3(
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta)
      ).normalize();

      const alt = PLANET_RADIUS + 1.85 + (i % 4) * 0.14;
      cluster.position.copy(dir).multiplyScalar(alt);
      cluster.quaternion.setFromUnitVectors(this.tmpUp, dir);

      const pivot = new THREE.Group();
      pivot.add(cluster);
      this.root.add(pivot);

      const axis = new THREE.Vector3(
        Math.sin(i * 1.7) * 0.35,
        1.0,
        Math.cos(i * 2.3) * 0.35
      ).normalize();

      this.clouds.push({
        group: pivot,
        axis,
        speed: 0.015 + (i % 5) * 0.0045,
      });
    }
  }

  private createStarfield(): THREE.Points {
    const count = 1400;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const palette = [
      new THREE.Color(0xffffff),
      new THREE.Color(0xcce6ff),
      new THREE.Color(0xffe9c4),
      new THREE.Color(0xd7d1ff),
    ];

    for (let i = 0; i < count; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const r = 95 + Math.random() * 75;

      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      const col = palette[i % palette.length];
      const bright = 0.55 + Math.random() * 0.45;
      colors[i * 3] = col.r * bright;
      colors[i * 3 + 1] = col.g * bright;
      colors[i * 3 + 2] = col.b * bright;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.PointsMaterial({
      size: 0.72,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
      depthWrite: false,
    });

    return new THREE.Points(geo, mat);
  }

  update(dt: number, elapsed: number, sunDir: THREE.Vector3, sim: EcoSimulation): void {
    const haze = THREE.MathUtils.clamp((sim.carbonIndex - 15) / 70, 0, 1);

    this.oceanMat.uniforms.uTime.value = elapsed;
    this.oceanMat.uniforms.uSunDir.value.copy(sunDir);
    this.oceanMat.uniforms.uHaze.value = haze;

    this.atmoMat.uniforms.uSunDir.value.copy(sunDir);
    this.atmoMat.uniforms.uHaze.value = haze;

    // Clouds slowly drift and gently tint slightly grayer under carbon haze
    this.cloudMat.color.setRGB(
      THREE.MathUtils.lerp(1.0, 0.84, haze * 0.6),
      THREE.MathUtils.lerp(0.99, 0.82, haze * 0.65),
      THREE.MathUtils.lerp(0.98, 0.76, haze * 0.7)
    );
    for (const c of this.clouds) {
      c.group.rotateOnAxis(c.axis, c.speed * dt);
    }

    // Periodically refresh terrain vertex colors so polar melt, greening & desertification show smoothly
    this.colorRefreshTimer += dt;
    if (this.colorRefreshTimer >= 0.75) {
      this.colorRefreshTimer = 0;
      this.refreshTerrainColors(sim);
    }

    this.syncProps(sim, dt);
    this.updateFactorySmoke(sim, dt);
  }

  private refreshTerrainColors(sim: EcoSimulation): void {
    const colorAttr = this.terrainMesh.geometry.attributes.color as THREE.BufferAttribute;
    const count = colorAttr.count;
    const warming = sim.warmingC;

    // Collect notable eco_forest & polluted cells for fast localized surface tinting
    const hotCells = sim.cells.filter((c) => c.carbon > 0.16 || c.ecoForestPower > 0.2);

    for (let i = 0; i < count; i++) {
      this.tmpDir.set(this.baseDirs[i * 3], this.baseDirs[i * 3 + 1], this.baseDirs[i * 3 + 2]);
      const elev = this.baseElevs[i];
      let localCarbon = 0;
      let ecoBoost = 0;

      if (elev > 0.01 && hotCells.length > 0) {
        for (let h = 0; h < hotCells.length; h++) {
          const hc = hotCells[h];
          const dot = hc.dir.dot(this.tmpDir);
          if (dot > 0.965) {
            const w = (dot - 0.965) / 0.035;
            localCarbon = Math.max(localCarbon, hc.carbon * w);
            ecoBoost = Math.max(ecoBoost, hc.ecoForestPower * w);
          }
        }
      }

      this.terrain.computeVertexColor(this.tmpDir, elev, warming, localCarbon, ecoBoost, this.tmpColor);
      colorAttr.setXYZ(i, this.tmpColor.r, this.tmpColor.g, this.tmpColor.b);
    }
    colorAttr.needsUpdate = true;
  }

  private syncProps(sim: EcoSimulation, dt: number): void {
    const counts = {
      pine: 0,
      eco: 0,
      palm: 0,
      farm: 0,
      village: 0,
      town: 0,
      city: 0,
      factory: 0,
      nightGlow: 0,
    };

    const setInstance = (
      mesh: THREE.InstancedMesh,
      index: number,
      pos: THREE.Vector3,
      normal: THREE.Vector3,
      spin: number,
      scale: number
    ) => {
      this.tmpQuat.setFromUnitVectors(this.tmpUp, normal);
      this.tmpSpinQuat.setFromAxisAngle(normal, spin);
      this.tmpDummy.position.copy(pos);
      this.tmpDummy.quaternion.copy(this.tmpSpinQuat).multiply(this.tmpQuat);
      this.tmpDummy.scale.setScalar(scale);
      this.tmpDummy.updateMatrix();
      mesh.setMatrixAt(index, this.tmpDummy.matrix);
    };

    for (let i = 0; i < sim.cells.length; i++) {
      const cell = sim.cells[i];
      if (cell.elevation <= 0.03) continue;

      let targetScale = 0;
      if (cell.stage === 'eco_forest') {
        targetScale = 0.85 + cell.growth * 0.45;
      } else if (cell.stage !== 'wild') {
        targetScale = 0.72 + cell.growth * 0.48;
      } else if (cell.biome === 'forest') {
        targetScale = 0.75 + cell.seedOffset * 0.45;
      } else if (cell.biome === 'desert' && cell.moisture > 0.24 && cell.seedOffset > 0.62) {
        targetScale = 0.75 + cell.seedOffset * 0.35;
      }

      // Smooth miniature spring-like pop-in
      this.visualScale[i] = THREE.MathUtils.lerp(this.visualScale[i], targetScale, Math.min(1, dt * 4.5));
      const s = this.visualScale[i];
      if (s < 0.04) continue;

      const spin = cell.seedOffset * Math.PI * 2;
      const pos = cell.surfacePos;
      const normal = cell.dir;

      if (cell.stage === 'eco_forest') {
        setInstance(this.propMeshes.eco, counts.eco++, pos, normal, spin, s * 1.42);
      } else if (cell.stage === 'farm') {
        setInstance(this.propMeshes.farm, counts.farm++, pos, normal, spin, s * 1.48);
      } else if (cell.stage === 'village') {
        setInstance(this.propMeshes.village, counts.village++, pos, normal, spin, s * 1.56);
      } else if (cell.stage === 'town') {
        setInstance(this.propMeshes.town, counts.town++, pos, normal, spin, s * 1.66);
      } else if (cell.stage === 'city') {
        setInstance(this.propMeshes.city, counts.city++, pos, normal, spin, s * 1.75);
      } else if (cell.stage === 'factory') {
        setInstance(this.propMeshes.factory, counts.factory++, pos, normal, spin, s * 1.52);
      } else if (cell.biome === 'forest') {
        setInstance(this.propMeshes.pine, counts.pine++, pos, normal, spin, s * 1.32);
      } else if (cell.biome === 'desert') {
        setInstance(this.propMeshes.palm, counts.palm++, pos, normal, spin, s * 1.28);
      }

      // Warm glowing night lights over lit settlements & factories
      if (cell.lightLevel > 0.05) {
        const glowScale =
          (cell.stage === 'city' ? 2.15 : cell.stage === 'town' ? 1.75 : 1.32) *
          (0.45 + cell.lightLevel * 0.85);
        setInstance(this.propMeshes.nightGlow, counts.nightGlow++, pos, normal, spin, glowScale);
      }
    }

    (Object.keys(counts) as Array<keyof typeof counts>).forEach((key) => {
      const m = this.propMeshes[key];
      m.count = counts[key];
      m.instanceMatrix.needsUpdate = true;
    });
  }

  private updateFactorySmoke(sim: EcoSimulation, dt: number): void {
    // Spawn gentle smoke puffs over active factories
    if (this.factorySmoke.length < 28 && Math.random() < dt * 7) {
      const factories = sim.cells.filter((c) => c.stage === 'factory' && c.growth > 0.25);
      if (factories.length > 0) {
        const f = factories[Math.floor(Math.random() * factories.length)];
        const mesh = new THREE.Mesh(this.smokeGeo, this.smokeMat);
        const origin = f.surfacePos.clone().addScaledVector(f.dir, 0.28);
        mesh.position.copy(origin);
        this.root.add(mesh);
        this.factorySmoke.push({
          mesh,
          origin,
          normal: f.dir.clone(),
          age: 0,
          maxAge: 2.2 + Math.random() * 1.1,
        });
      }
    }

    for (let i = this.factorySmoke.length - 1; i >= 0; i--) {
      const p = this.factorySmoke[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        this.root.remove(p.mesh);
        this.factorySmoke.splice(i, 1);
        continue;
      }
      const t = p.age / p.maxAge;
      p.mesh.position.copy(p.origin).addScaledVector(p.normal, t * 0.65);
      p.mesh.scale.setScalar(0.55 + t * 1.4);
    }
  }

  dispose(): void {
    this.terrainMesh.geometry.dispose();
    (this.terrainMesh.material as THREE.Material).dispose();
    this.oceanMat.dispose();
    this.atmoMat.dispose();
    this.cloudMat.dispose();
    this.smokeGeo.dispose();
    this.smokeMat.dispose();
    Object.values(this.propMeshes).forEach((m) => {
      m.geometry.dispose();
    });
    for (const p of this.factorySmoke) {
      this.root.remove(p.mesh);
    }
  }
}
