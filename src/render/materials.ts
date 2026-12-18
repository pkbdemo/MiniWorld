import { Color, MeshStandardMaterial, Vector3, type MeshStandardMaterialParameters } from 'three';

/** 全域共用的太陽方向（世界座標），所有夜間發光材質都讀這個。 */
export const sunUniform = { value: new Vector3(1, 0.3, 0.2).normalize() };

/**
 * 「夜燈」材質：幾何上 glow=1 的面（窗戶、車燈）在星球背光面會亮起暖光。
 * 透過 onBeforeCompile 注入，同時支援 InstancedMesh。
 */
export function createGlowMaterial(params: MeshStandardMaterialParameters = {}, glowColor = new Color(1.0, 0.78, 0.42), strength = 2.2): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, ...params });
  const glowUniform = { value: glowColor.clone().multiplyScalar(strength) };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = sunUniform;
    shader.uniforms.uGlowColor = glowUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float glow;
varying float vGlow;
varying float vNight;
uniform vec3 uSunDir;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
{
  vec4 wpos = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    wpos = instanceMatrix * wpos;
  #endif
  wpos = modelMatrix * wpos;
  float sunDot = dot( normalize( wpos.xyz ), uSunDir );
  vNight = smoothstep( 0.12, -0.12, sunDot );
  // 每棟房子的燈不是同時亮：以位置雜湊做出零星的暗窗
  float h = fract( sin( dot( floor( wpos.xyz * 40.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
  vGlow = glow * step( 0.18, h );
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vGlow;
varying float vNight;
uniform vec3 uGlowColor;`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance += uGlowColor * vGlow * vNight;`
      );
  };
  mat.customProgramCacheKey = () => `glow-${glowColor.getHexString()}-${strength}`;
  return mat;
}
