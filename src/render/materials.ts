import {
  Color,
  DataTexture,
  FloatType,
  MeshStandardMaterial,
  NearestFilter,
  RGBAFormat,
  Vector3,
  Vector4,
  type MeshStandardMaterialParameters,
} from 'three';

/** 全域共用的太陽方向（世界座標），所有夜間發光材質都讀這個。 */
export const sunUniform = { value: new Vector3(1, 0.3, 0.2).normalize() };

export const MAX_CELLS = 20;
export const WEATHER_TEX = 64;

function dataTexture(): DataTexture {
  const tex = new DataTexture(new Float32Array(WEATHER_TEX * WEATHER_TEX * 4), WEATHER_TEX, WEATHER_TEX, RGBAFormat, FloatType);
  tex.magFilter = NearestFilter;
  tex.minFilter = NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 天氣共用 uniform：
 * - uWState：每格 (積雪, 濕度, 降水, 溫度)
 * - uWWind：每格 (風向量 xyz, 風速)
 * - uCells / uCellCover / uCellRain：雲團（方向＋半徑、遮蔽量、降雨量）
 */
export const weatherUniforms = {
  uWState: { value: dataTexture() },
  uWWind: { value: dataTexture() },
  uTime: { value: 0 },
  uCells: { value: Array.from({ length: MAX_CELLS }, () => new Vector4(0, 1, 0, 0)) },
  uCellCover: { value: new Array<number>(MAX_CELLS).fill(0) },
  uCellRain: { value: new Array<number>(MAX_CELLS).fill(0) },
};

export interface SurfaceOptions {
  /** 頂面積雪 */
  snow?: boolean;
  /** 雨後變暗、變亮滑 */
  wet?: boolean;
  /** 隨風擺動的幅度（依模型局部高度平方） */
  sway?: number;
  /** 風吹草浪的明暗 */
  wave?: boolean;
  /** 被積雪掩埋（草叢） */
  bury?: boolean;
  /** 地面上的雲影 */
  cloudShadow?: boolean;
  /** 夜燈：glow=1 的頂點在背光面發光 */
  glow?: { color: Color; strength: number };
}

const GLSL_COMMON = /* glsl */ `
uniform sampler2D uWState;
uniform sampler2D uWWind;
uniform float uTime;
vec4 wFetch( sampler2D t, float tile ) {
  return texelFetch( t, ivec2( int( mod( tile, ${WEATHER_TEX}.0 ) ), int( tile / ${WEATHER_TEX}.0 ) ), 0 );
}
`;

const GLSL_NOISE = /* glsl */ `
float wHash( vec3 p ) { return fract( sin( dot( p, vec3( 127.1, 311.7, 74.7 ) ) ) * 43758.5453 ); }
float wNoise( vec3 p ) {
  vec3 i = floor( p ); vec3 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  float n000 = wHash( i ), n100 = wHash( i + vec3( 1, 0, 0 ) ), n010 = wHash( i + vec3( 0, 1, 0 ) ), n110 = wHash( i + vec3( 1, 1, 0 ) );
  float n001 = wHash( i + vec3( 0, 0, 1 ) ), n101 = wHash( i + vec3( 1, 0, 1 ) ), n011 = wHash( i + vec3( 0, 1, 1 ) ), n111 = wHash( i + vec3( 1, 1, 1 ) );
  return mix( mix( mix( n000, n100, f.x ), mix( n010, n110, f.x ), f.y ), mix( mix( n001, n101, f.x ), mix( n011, n111, f.x ), f.y ), f.z );
}
`;

/**
 * 標準材質＋天氣：在 three.js 內建著色器中注入積雪、濕潤、風擺、雲影與夜燈。
 * 幾何需要 aTile 屬性（一般或 instanced 皆可）才能讀到所在地塊的天氣。
 */
export function surfaceMaterial(params: MeshStandardMaterialParameters, opts: SurfaceOptions): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, ...params });
  const glowUniform = { value: opts.glow ? opts.glow.color.clone().multiplyScalar(opts.glow.strength) : new Color() };
  const usesWeather = !!(opts.snow || opts.wet || opts.sway || opts.wave || opts.bury);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, weatherUniforms, { uSunDir: sunUniform, uGlowColor: glowUniform });
    const defines = [
      opts.snow ? '#define W_SNOW' : '',
      opts.wet ? '#define W_WET' : '',
      opts.sway ? `#define W_SWAY ${opts.sway.toFixed(4)}` : '',
      opts.wave ? '#define W_WAVE' : '',
      opts.bury ? '#define W_BURY' : '',
      opts.cloudShadow ? '#define W_CLOUDS' : '',
      opts.glow ? '#define W_GLOW' : '',
      usesWeather ? '#define W_TILE' : '',
    ].join('\n');

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
${defines}
${GLSL_COMMON}
uniform vec3 uSunDir;
varying vec3 vWPos;
varying vec4 vWState;
varying float vWave;
#ifdef W_TILE
attribute float aTile;
#endif
#ifdef W_GLOW
attribute float glow;
varying float vGlow;
varying float vNight;
#endif`
      )
      .replace(
        '#include <project_vertex>',
        `#ifdef W_BURY
  transformed *= 1.0 - 0.9 * smoothstep( 0.25, 0.85, wFetch( uWState, aTile ).x );
#endif
vec4 wp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  wp = instanceMatrix * wp;
#endif
wp = modelMatrix * wp;
vWState = vec4( 0.0 );
vWave = 0.0;
#ifdef W_TILE
  vWState = wFetch( uWState, aTile );
#endif
#ifdef W_SWAY
{
  vec4 wind = wFetch( uWWind, aTile );
  float hgt = max( 0.0, transformed.y );
  float phase = dot( wp.xyz, vec3( 3.1, 2.7, 4.3 ) );
  float wave = 0.5;
  #ifdef W_WAVE
    vec3 wdir = wind.xyz / max( 0.0001, wind.w );
    wave = 0.5 + 0.5 * sin( dot( wp.xyz, wdir ) * 22.0 - uTime * ( 2.0 + 3.5 * wind.w ) );
    vWave = wave * min( 1.0, wind.w );
  #endif
  float gust = 0.55 + 0.45 * sin( uTime * 1.3 + phase ) * wave + 0.5 * wave;
  float flutter = sin( uTime * ( 5.0 + wind.w * 4.0 ) + phase * 2.3 ) * 0.18;
  wp.xyz += wind.xyz * hgt * hgt * W_SWAY * ( gust + flutter );
}
#endif
#ifdef W_GLOW
{
  float sunDot = dot( normalize( wp.xyz ), uSunDir );
  vNight = smoothstep( 0.12, -0.12, sunDot );
  float h = fract( sin( dot( floor( wp.xyz * 40.0 ), vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
  vGlow = glow * step( 0.18, h );
}
#endif
vWPos = wp.xyz;
vec4 mvPosition = viewMatrix * wp;
gl_Position = projectionMatrix * mvPosition;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${defines}
${GLSL_NOISE}
varying vec3 vWPos;
varying vec4 vWState;
varying float vWave;
uniform vec4 uCells[ ${MAX_CELLS} ];
uniform float uCellCover[ ${MAX_CELLS} ];
uniform vec3 uGlowColor;
#ifdef W_GLOW
varying float vGlow;
varying float vNight;
#endif`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float wCover = 0.0;
float wWet = 0.0;
{
  vec3 wUp = normalize( vWPos );
  vec3 fN = normalize( cross( dFdx( vWPos ), dFdy( vWPos ) ) );
  if ( dot( fN, wUp ) < 0.0 ) fN = -fN;
  float upness = dot( fN, wUp );
  #ifdef W_SNOW
    float n = wNoise( vWPos * 9.0 ) * 0.65 + wNoise( vWPos * 27.0 ) * 0.35;
    wCover = smoothstep( n - 0.1, n + 0.06, vWState.x * 1.2 - 0.1 ) * smoothstep( 0.3, 0.7, upness );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.93, 0.95, 0.99 ), wCover );
  #endif
  #ifdef W_WET
    wWet = vWState.y * ( 1.0 - wCover );
    diffuseColor.rgb *= 1.0 - 0.3 * wWet;
  #endif
  #ifdef W_WAVE
    diffuseColor.rgb *= 0.92 + 0.2 * vWave;
  #endif
  #ifdef W_CLOUDS
    float shade = 0.0;
    for ( int i = 0; i < ${MAX_CELLS}; i++ ) {
      float a = acos( clamp( dot( wUp, uCells[ i ].xyz ), -1.0, 1.0 ) );
      shade = max( shade, uCellCover[ i ] * ( 1.0 - smoothstep( uCells[ i ].w * 0.35, uCells[ i ].w, a ) ) );
    }
    diffuseColor.rgb *= 1.0 - 0.32 * shade;
  #endif
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix( roughnessFactor, 0.32, wWet * 0.85 );
roughnessFactor = mix( roughnessFactor, 0.95, wCover );`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
#ifdef W_GLOW
totalEmissiveRadiance += uGlowColor * vGlow * vNight;
#endif`
      );
  };
  mat.customProgramCacheKey = () =>
    `surface-${opts.snow ? 1 : 0}${opts.wet ? 1 : 0}${opts.sway ?? 0}${opts.wave ? 1 : 0}${opts.bury ? 1 : 0}${opts.cloudShadow ? 1 : 0}-${opts.glow ? glowUniform.value.getHexString() : ''}`;
  return mat;
}

/**
 * 「夜燈」材質：幾何上 glow=1 的面（窗戶、車燈）在星球背光面會亮起暖光。
 */
export function createGlowMaterial(params: MeshStandardMaterialParameters = {}, glowColor = new Color(1.0, 0.78, 0.42), strength = 2.2): MeshStandardMaterial {
  return surfaceMaterial(params, { glow: { color: glowColor, strength } });
}
