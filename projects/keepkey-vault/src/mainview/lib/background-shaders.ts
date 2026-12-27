/**
 * The moving backgrounds: one small WebGL runner and a fragment shader each.
 * Written for KeepKey Desktop, no library. A shader only answers "which of the
 * style's two art colours, and how much" for a pixel, so every style and light
 * mode work without a palette of their own.
 */
import { backgroundFocus } from './background-focus'

export const MOVING = ['silk', 'ferrofluid', 'aurora', 'chrome', 'iridescence'] as const
export type MovingBackground = typeof MOVING[number]
export const isMoving = (kind: string): kind is MovingBackground => (MOVING as readonly string[]).includes(kind)

const VERTEX = 'attribute vec2 at; void main() { gl_Position = vec4(at, 0.0, 1.0); }'

// p: pixels from the focus, 1.0 = the window's height, y up.
const HEAD = `
precision highp float;
uniform vec2 size, focus, pointer;
uniform vec3 warm, cool;
uniform float time, light;

float hash(vec2 p) { p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float clouds(vec2 p) { return noise(p) * 0.55 + noise(p * 2.1 + 7.3) * 0.3 + noise(p * 4.3 + 19.1) * 0.15; }
vec4 art(vec2 p);
void main() {
  vec2 p = (gl_FragCoord.xy - focus) / size.y;
  vec4 c = art(p);
  // Quieter around the focus, where the amounts and buttons are.
  c.a *= mix(0.45, 1.0, smoothstep(0.08, 0.62, length(p * vec2(0.8, 1.0))));
  // A little grain hides colour banding on dark pages.
  c.a += (hash(gl_FragCoord.xy * 0.017) - 0.5) * 0.012;
  gl_FragColor = vec4(c.rgb, clamp(c.a, 0.0, 1.0));
}
`

const ART: Record<MovingBackground, string> = {
  // Cloth: long folds that a slow wind bends.
  silk: `
vec4 art(vec2 p) {
  p *= mat2(0.82, 0.57, -0.57, 0.82);
  float wind = clouds(p * 1.5 + vec2(time * 0.05, -time * 0.03));
  float fold = p.x * 15.0 + wind * 13.0 + sin(p.y * 2.2 + time * 0.12) * 0.9;
  float sheen = pow(0.5 + 0.5 * sin(fold), 2.4);
  float thread = 0.5 + 0.5 * sin(fold * 2.7 + p.y * 3.0);
  return vec4(mix(cool, warm, smoothstep(0.3, 0.75, wind)), (sheen * 0.26 + thread * sheen * 0.10) * mix(1.0, 0.85, light));
}`,
  // Metal in a magnetic field: thin bright rims that open around the pointer.
  ferrofluid: `
vec4 art(vec2 p) {
  vec2 q = p * 3.1, drift = vec2(time * 0.05, time * 0.09);
  float a = clouds(q + drift + clouds(q * 0.7 - drift) * 1.6);
  float b = clouds(q * 1.15 - drift * 0.8 + 11.0);
  vec2 away = p - pointer;
  float field = min(a, b) + 0.22 * exp(-dot(away, away) * 26.0);
  float rim = smoothstep(0.075, 0.0, abs(field - 0.43));
  float body = smoothstep(0.43, 0.2, field);
  return vec4(mix(cool, warm, smoothstep(-0.12, 0.16, a - b)), rim * rim * 0.42 + body * 0.07);
}`,
  // Curtains of light hanging from the top of the window.
  aurora: `
vec4 art(vec2 p) {
  vec2 uv = gl_FragCoord.xy / size;
  float glow = 0.0, mixed = 0.0;
  for (int i = 0; i < 3; i++) {
    float n = float(i), x = uv.x * (1.5 + n * 0.6) + n * 3.7;
    float hem = 0.56 + n * 0.09 + 0.2 * (noise(vec2(x + time * 0.05, time * 0.07 + n)) - 0.5);
    float rays = 0.55 + 0.45 * noise(vec2(x * 9.0 + time * 0.16, uv.y * 0.7 + n * 5.0));
    float above = uv.y - hem;
    float curtain = smoothstep(-0.05, 0.03, above) * exp(-max(above, 0.0) * 4.2) * rays;
    glow += curtain * (0.36 - n * 0.06);
    mixed += curtain * n * 0.5;
  }
  return vec4(mix(cool, warm, clamp(mixed, 0.0, 1.0)), glow);
}`,
  // Poured metal: broad dark shapes with a narrow highlight on each edge.
  chrome: `
vec4 art(vec2 p) {
  vec2 q = p * 2.6 + (pointer - p) * 0.05;
  for (int i = 1; i < 5; i++) {
    float n = float(i);
    q += 0.55 / n * vec2(sin(q.y * n * 1.3 + time * 0.13 + n), cos(q.x * n * 1.1 - time * 0.11 + n * 2.0));
  }
  float wave = abs(sin((q.x + q.y) * 1.9));
  float edge = pow(1.0 - wave, 5.0), shine = pow(1.0 - wave, 1.4);
  return vec4(mix(cool, warm, 0.5 + 0.5 * sin(q.x * 1.4)), edge * 0.34 + shine * 0.13);
}`,
  // Mother of pearl: wide bands that slide between the two colours.
  iridescence: `
vec4 art(vec2 p) {
  float film = clouds(p * 1.3 + time * 0.025) * 13.0 + length(p) * 4.0 - time * 0.12;
  film += sin(p.x * 1.8 + sin(p.y * 2.4 + time * 0.09)) * 1.1;
  vec3 bands = 0.5 + 0.5 * cos(film + vec3(0.0, 1.4, 2.8));
  vec3 colour = mix(mix(cool, warm, bands.x), mix(warm, cool, 0.5) * 1.15, bands.y * 0.5);
  return vec4(colour, 0.05 + 0.27 * bands.z * bands.z);
}`,
}

const colour = (value: string): [number, number, number] => {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim())
  const number = hex ? parseInt(hex[1], 16) : 0x808080
  return [(number >> 16) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255]
}

export interface Painter {
  /** Read the style's colours again. */
  restyle: () => void
  /** Draw one frame. `seconds` is the shader's clock; the pointer is in CSS pixels. */
  draw: (seconds: number, pointer?: readonly [number, number]) => void
  dispose: () => void
}

/** Null when this computer cannot run it. An ornament must never throw. */
export function createPainter(canvas: HTMLCanvasElement, kind: MovingBackground, centred?: boolean): Painter | null {
  const gl = canvas.getContext('webgl', { antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'low-power', preserveDrawingBuffer: centred })
  if (!gl) return null
  const dispose = () => gl.getExtension('WEBGL_lose_context')?.loseContext()
  const program = gl.createProgram()
  if (!program) return dispose(), null
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, HEAD + ART[kind]]] as const) {
    const shader = gl.createShader(type)
    if (!shader) return dispose(), null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('[background]', kind, gl.getShaderInfoLog(shader))
      return dispose(), null
    }
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return dispose(), null
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const at = gl.getAttribLocation(program, 'at')
  gl.enableVertexAttribArray(at)
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0)
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const [size, focus, pointerAt, time, warm, cool, light] = ['size', 'focus', 'pointer', 'time', 'warm', 'cool', 'light'].map(uniform)

  const restyle = () => {
    const css = getComputedStyle(canvas)
    gl.uniform3fv(warm, colour(css.getPropertyValue('--art-warm')))
    gl.uniform3fv(cool, colour(css.getPropertyValue('--art-cool')))
    gl.uniform1f(light, document.documentElement.dataset.mode === 'light' ? 1 : 0)
  }
  restyle()
  return {
    restyle, dispose,
    draw(seconds, pointer) {
      const { width, height } = canvas
      const [fx, fy] = centred ? [0.5, 0.5] : backgroundFocus()
      gl.viewport(0, 0, width, height)
      gl.uniform2f(size, width, height)
      gl.uniform2f(focus, fx * width, (1 - fy) * height)
      gl.uniform1f(time, seconds)
      // Without a pointer it rests far outside the window.
      if (pointer) gl.uniform2f(pointerAt, (pointer[0] / innerWidth - fx) * width / height, 1 - pointer[1] / innerHeight - (1 - fy))
      else gl.uniform2f(pointerAt, 9, 9)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}
