import {
  AdditiveBlending,
  AmbientLight,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  IcosahedronGeometry,
  MathUtils,
  MeshStandardMaterial,
  Mesh,
  Object3D,
  Points,
  PointsMaterial,
  SRGBColorSpace,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import { createRng } from '../core/rng';
import { PLANET_RADIUS } from '../world/constants';
import { sunUniform } from './materials';

/** 螢幕空間的柔和漸層背景（像攝影棚的布幕，而不是一片死黑的太空） */
export function createBackdrop(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 512;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#141c33');
  grad.addColorStop(0.55, '#1f2a47');
  grad.addColorStop(1, '#33395a');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 512);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export function createStars(): Points {
  const rng = createRng('stars');
  const count = 1800;
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const v = new Vector3();
  for (let i = 0; i < count; i++) {
    v.set(rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1);
    if (v.lengthSq() > 1 || v.lengthSq() < 0.01) {
      i--;
      continue;
    }
    v.normalize().multiplyScalar(300 + rng() * 100);
    pos.set([v.x, v.y, v.z], i * 3);
    const warm = rng();
    const b = 0.45 + rng() * 0.55;
    col.set([b * (0.85 + warm * 0.15), b * 0.9, b * (1 - warm * 0.15)], i * 3);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('color', new BufferAttribute(col, 3));
  const mat = new PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false });
  const pts = new Points(geo, mat);
  pts.name = 'stars';
  return pts;
}

/** 大氣光暈：邊緣發光，向陽面較亮 */
export function createAtmosphere(): Mesh {
  const geo = new SphereGeometry(PLANET_RADIUS * 1.1, 96, 64);
  const mat = new ShaderMaterial({
    uniforms: { uSunDir: sunUniform, uColor: { value: new Color('#7cc0ff') } },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vWorld;
      void main() {
        vNormal = normalize( mat3( modelMatrix ) * normal );
        vec4 w = modelMatrix * vec4( position, 1.0 );
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uColor;
      varying vec3 vNormal;
      varying vec3 vWorld;
      void main() {
        vec3 viewDir = normalize( cameraPosition - vWorld );
        float rim = 1.0 - abs( dot( vNormal, viewDir ) );
        float glow = pow( clamp( rim, 0.0, 1.0 ), 2.6 );
        // 內側（背面）只有在邊緣可見
        float day = smoothstep( -0.35, 0.6, dot( normalize( vWorld ), uSunDir ) );
        vec3 col = mix( vec3( 0.25, 0.3, 0.6 ), uColor, day );
        gl_FragColor = vec4( col * glow * ( 0.25 + 0.95 * day ), glow );
      }`,
    side: BackSide,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const mesh = new Mesh(geo, mat);
  mesh.name = 'atmosphere';
  return mesh;
}

/** 日光、月光與環境光。太陽繞星球自轉軸旋轉形成晝夜。 */
export class Lighting {
  readonly group = new Group();
  readonly sun: DirectionalLight;
  readonly moon: DirectionalLight;
  readonly ambient: AmbientLight;
  private target = new Object3D();
  private shadowExtent = 0;

  constructor() {
    this.sun = new DirectionalLight(new Color('#fff0d8'), 2.9);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.015;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 80;
    this.sun.target = this.target;
    this.moon = new DirectionalLight(new Color('#8fa8ff'), 0.75);
    this.ambient = new AmbientLight(new Color('#a9bbe3'), 0.75);
    this.group.add(this.sun, this.moon, this.ambient, this.target);
  }

  /** dayFraction：0 = 太陽在 +X 經度的正午 */
  update(dayFraction: number, focus: Vector3, shadowExtent: number): void {
    const ang = dayFraction * Math.PI * 2;
    // 季節感：太陽略微偏離赤道
    const sunDir = new Vector3(Math.cos(ang), 0.28, Math.sin(ang)).normalize();
    sunUniform.value.copy(sunDir);
    this.target.position.copy(focus);
    this.sun.position.copy(focus).addScaledVector(sunDir, 40);
    this.moon.position.copy(sunDir).multiplyScalar(-40);
    const ext = Math.round(shadowExtent * 4) / 4;
    if (ext !== this.shadowExtent) {
      this.shadowExtent = ext;
      const cam = this.sun.shadow.camera;
      cam.left = -ext;
      cam.right = ext;
      cam.top = ext;
      cam.bottom = -ext;
      cam.updateProjectionMatrix();
    }
  }
}

/** 遠景才看得到的蓬鬆雲朵，緩慢繞行星球；拉近時淡出不擋視線 */
export class Clouds {
  readonly group = new Group();
  private mat = new MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true, transparent: true, opacity: 0.9, emissive: new Color('#8899bb'), emissiveIntensity: 0.25 });
  private axes: Vector3[] = [];
  private speeds: number[] = [];

  constructor(seed: string) {
    const rng = createRng(`${seed}:clouds`);
    const puff = new IcosahedronGeometry(1, 0);
    for (let i = 0; i < 16; i++) {
      const cloud = new Group();
      const n = 3 + Math.floor(rng() * 4);
      for (let k = 0; k < n; k++) {
        const m = new Mesh(puff, this.mat);
        const s = 0.22 + rng() * 0.22;
        m.scale.set(s * 1.3, s * 0.8, s);
        m.position.set((k - n / 2) * 0.3 + rng() * 0.12, rng() * 0.1, (rng() - 0.5) * 0.25);
        cloud.add(m);
      }
      const dir = new Vector3(rng() * 2 - 1, (rng() * 2 - 1) * 0.8, rng() * 2 - 1).normalize();
      const pos = dir.clone().multiplyScalar(PLANET_RADIUS + 1.6 + rng() * 0.5);
      cloud.position.copy(pos);
      cloud.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), dir);
      const holder = new Group();
      holder.add(cloud);
      this.group.add(holder);
      this.axes.push(new Vector3(rng() * 0.4 - 0.2, 1, rng() * 0.4 - 0.2).normalize());
      this.speeds.push(0.006 + rng() * 0.01);
    }
  }

  update(dt: number, zoom: number): void {
    const fade = 1 - MathUtils.smoothstep(zoom, 0.3, 0.5);
    this.group.visible = fade > 0.01;
    this.mat.opacity = 0.9 * fade;
    this.group.children.forEach((holder, i) => holder.rotateOnWorldAxis(this.axes[i], this.speeds[i] * dt));
  }
}
