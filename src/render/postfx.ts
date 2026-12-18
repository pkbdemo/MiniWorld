import { HalfFloatType, Vector2, WebGLRenderTarget, type Camera, type Scene, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/** 可變半徑的單向高斯模糊，模糊量隨畫面與對焦帶的距離增加（移軸攝影） */
const TiltShiftShader = {
  uniforms: {
    tDiffuse: { value: null },
    uDir: { value: new Vector2(1, 0) },
    uResolution: { value: new Vector2(1, 1) },
    uFocus: { value: 0.5 },
    uBand: { value: 0.16 },
    uAmount: { value: 0 },
    uSaturation: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uDir;
    uniform vec2 uResolution;
    uniform float uFocus;
    uniform float uBand;
    uniform float uAmount;
    uniform float uSaturation;
    varying vec2 vUv;
    void main() {
      float d = abs( vUv.y - uFocus );
      float blur = smoothstep( uBand, uBand + 0.32, d ) * uAmount;
      vec2 stepUv = uDir / uResolution * blur;
      vec4 sum = texture2D( tDiffuse, vUv ) * 0.2270270270;
      sum += texture2D( tDiffuse, vUv + stepUv * 1.3846153846 ) * 0.3162162162;
      sum += texture2D( tDiffuse, vUv - stepUv * 1.3846153846 ) * 0.3162162162;
      sum += texture2D( tDiffuse, vUv + stepUv * 3.2307692308 ) * 0.0702702703;
      sum += texture2D( tDiffuse, vUv - stepUv * 3.2307692308 ) * 0.0702702703;
      float l = dot( sum.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
      sum.rgb = mix( vec3( l ), sum.rgb, uSaturation );
      gl_FragColor = sum;
    }`,
};

export class PostFX {
  readonly composer: EffectComposer;
  private h: ShaderPass;
  private v: ShaderPass;
  private h2: ShaderPass;
  private v2: ShaderPass;
  enabled = true;

  constructor(private renderer: WebGLRenderer, scene: Scene, camera: Camera) {
    const size = renderer.getDrawingBufferSize(new Vector2());
    const target = new WebGLRenderTarget(size.x, size.y, { type: HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    const mk = (x: number, y: number) => {
      const p = new ShaderPass(TiltShiftShader);
      p.uniforms.uDir.value.set(x, y);
      this.composer.addPass(p);
      return p;
    };
    this.h = mk(1, 0);
    this.v = mk(0, 1);
    // 第二輪較大半徑，讓大面積散景更柔順
    this.h2 = mk(1.7, 0);
    this.v2 = mk(0, 1.7);
    this.composer.addPass(new OutputPass());
  }

  setSize(w: number, h: number): void {
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    for (const p of [this.h, this.v, this.h2, this.v2]) p.uniforms.uResolution.value.copy(size);
  }

  /** strength 0~1；focusY 為對焦帶在畫面上的位置（0 底、1 頂） */
  configure(strength: number, focusY: number): void {
    const amount = this.enabled ? strength * 2.0 * this.renderer.getPixelRatio() : 0;
    const active = amount > 0.05;
    for (const p of [this.h, this.v, this.h2, this.v2]) {
      p.enabled = active;
      p.uniforms.uAmount.value = amount;
      p.uniforms.uFocus.value = focusY;
      p.uniforms.uBand.value = 0.1 + (1 - strength) * 0.12;
      p.uniforms.uSaturation.value = p === this.v2 ? 1 + strength * 0.1 : 1;
    }
  }

  render(): void {
    this.composer.render();
  }
}
