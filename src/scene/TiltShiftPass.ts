import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/**
 * Miniature Tilt-Shift Macro Lens Post-Processing Shader.
 * Creates an authentic diorama focal band with golden-angle disc bokeh blur
 * above and below the focal plane, paired with gentle tabletop saturation & vignette.
 */
export const TiltShiftShader = {
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uFocusY: { value: 0.5 },
    uFocusWidth: { value: 0.16 },
    uBlurStrength: { value: 0.55 },
    uSaturation: { value: 1.16 },
    uVignette: { value: 0.24 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uFocusY;
    uniform float uFocusWidth;
    uniform float uBlurStrength;
    uniform float uSaturation;
    uniform float uVignette;
    varying vec2 vUv;

    void main() {
      float dist = abs(vUv.y - uFocusY);
      float coc = smoothstep(uFocusWidth, 0.52, dist) * uBlurStrength;

      vec4 color = texture2D(tDiffuse, vUv);

      if (coc > 0.004) {
        vec2 texel = 1.0 / uResolution;
        float radius = coc * 11.5;
        vec3 acc = color.rgb;
        float total = 1.0;

        // 12-tap golden-angle spiral bokeh kernel for silky miniature blur
        const float GOLDEN = 2.39996323;
        for (int i = 1; i <= 12; i++) {
          float fi = float(i);
          float r = sqrt(fi / 12.0) * radius;
          float a = fi * GOLDEN;
          vec2 offset = vec2(cos(a), sin(a)) * r * texel;
          vec3 sampleCol = texture2D(tDiffuse, clamp(vUv + offset, 0.001, 0.999)).rgb;
          // Bright night lights get slightly higher bokeh weight for miniature sparkle
          float luma = dot(sampleCol, vec3(0.299, 0.587, 0.114));
          float w = 1.0 + smoothstep(0.68, 1.0, luma) * 0.75;
          acc += sampleCol * w;
          total += w;
        }
        color.rgb = acc / total;
      }

      // Gentle miniature model vibrancy boost
      float gray = dot(color.rgb, vec3(0.299, 0.587, 0.114));
      color.rgb = mix(vec3(gray), color.rgb, uSaturation);

      // Soft warm lens vignette
      vec2 centered = vUv - 0.5;
      float vig = 1.0 - dot(centered, centered) * uVignette * 2.1;
      color.rgb *= clamp(vig, 0.65, 1.0);

      gl_FragColor = color;
    }
  `,
};

export function createTiltShiftPass(width: number, height: number): ShaderPass {
  const pass = new ShaderPass(TiltShiftShader);
  pass.uniforms.uResolution.value.set(width, height);
  return pass;
}
