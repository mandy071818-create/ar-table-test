import * as THREE from 'three'
import {TABLE} from './furniture.js?v=12'

// 柔邊遮擋：把感測到的家具畫成一張俯視圖（離邊緣多遠、多高），
// 桌子上的每個點往鏡頭看回去，中間有家具就變透明。邊緣是平順的線，不會出現格子的鋸齒。
// 俯視圖分兩層：RG 是輪廓明確的大件家具，BA 是零散的表面和牆
const S = 0.05, N = 160, FAR = 0.16, TALL = 2.55
const LOW = 0.15, TOP = TABLE.h - 0.04     // 桌子占的範圍裡，只有矮家具（床、矮櫃）會擋住桌腳；牆的感測誤差不算

const GLSL = `
uniform sampler2D occMap; uniform vec4 occBox; uniform float occTop; uniform vec3 occEye; uniform mat4 occKeep; varying vec3 vOcc;
float occIn(vec3 p, vec3 l) {
  vec4 m = texture2D(occMap, (p.xz - occBox.xy) * occBox.z); float y = p.y - occBox.w;
  float a = min((m.r - 0.5) * ${(FAR * 2).toFixed(2)}, m.g * ${TALL} - y), b = min((m.b - 0.5) * ${(FAR * 2).toFixed(2)}, m.a * ${TALL} - y);
  if (abs(l.x) < ${(TABLE.w / 2 + 0.02).toFixed(3)} && abs(l.z) < ${(TABLE.d / 2 + 0.02).toFixed(3)}) {
    b = -1.0; if (m.g * ${TALL} > ${TOP.toFixed(3)} || m.g * ${TALL} < ${LOW}) a = -1.0;
  }
  return max(a, b);
}
float seen() {
  if (occTop <= 0.0) return 1.0;
  vec3 d = occEye - vOcc; float L = length(d); d /= L;
  float rise = occTop - (vOcc.y - occBox.w), T = L - 0.15;
  if (rise <= 0.0 && d.y >= 0.0) return 1.0;
  if (d.y > 0.001) T = min(T, rise / d.y);
  if (T <= 0.0) return 1.0;
  vec3 l = (occKeep * vec4(vOcc, 1.0)).xyz, e = mat3(occKeep) * d;
  float w = T / 32.0, best = -1.0, at = 0.0;
  for (int i = 0; i < 32; i++) { float t = (float(i) + 0.5) * w, f = occIn(vOcc + d * t, l + e * t); if (f > best) { best = f; at = t; } }
  if (best <= -0.12) return 1.0;
  for (int i = 0; i < 6; i++) {            // 在最接近邊緣的地方再找細一點
    w *= 0.5; float u = at + w, v = max(at - w, 0.0), f = occIn(vOcc + d * u, l + e * u), g = occIn(vOcc + d * v, l + e * v);
    if (f > best) { best = f; at = u; } if (g > best) { best = g; at = v; }
  }
  return 1.0 - smoothstep(-0.003, 0.011, best);
}
`

// 點到凸多邊形邊緣的距離，裡面是負的
const edge = (poly) => {
  const n = poly.length; let A = 0
  for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n]; A += a.x * b.z - b.x * a.z }
  const s = A > 0 ? 1 : -1, E = []
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], L = Math.hypot(b.x - a.x, b.z - a.z); if (L < 1e-5) continue
    const nx = s * (b.z - a.z) / L, nz = -s * (b.x - a.x) / L; E.push([nx, nz, nx * a.x + nz * a.z])
  }
  return (x, z) => { let d = -1e9; for (const [nx, nz, c] of E) d = Math.max(d, nx * x + nz * z - c); return d }
}

export class Mask {
  constructor() {
    this.bytes = new Uint8Array(N * N * 4); this.want = new Float32Array(N * N * 4); this.cur = new Float32Array(N * N * 4)
    this.tex = new THREE.DataTexture(this.bytes, N, N); this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter
    this.u = {occMap: {value: this.tex}, occBox: {value: new THREE.Vector4(0, 0, 1 / (N * S), 0)}, occTop: {value: 0}, occEye: {value: new THREE.Vector3()}, occKeep: {value: new THREE.Matrix4()}}
    this.i0 = this.j0 = 0; this.moving = 0; this.from = null; this.top = 0
  }
  // 讓一般材質會被家具擋住
  apply(mat) {
    mat.transparent = true
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.u)
      s.vertexShader = 'varying vec3 vOcc;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvOcc = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      s.fragmentShader = GLSL + s.fragmentShader.replace('#include <opaque_fragment>', 'float vis = seen(); if (vis < 0.01) discard; diffuseColor.a *= vis;\n#include <opaque_fragment>')
    }
  }
  // 桌子底下的影子：集中在桌子下方，到邊緣就淡掉，不會畫到牆或家具上
  shadow() {
    const m = new THREE.ShaderMaterial({transparent: true, depthWrite: false, uniforms: this.u,
      vertexShader: 'varying vec3 vOcc; varying vec2 q; void main() { q = position.xz; vOcc = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: GLSL + `varying vec2 q;
        void main() {
          vec2 h = vec2(${TABLE.w / 2}, ${TABLE.d / 2}), b = abs(q) - h + 0.2; float d = length(max(b, 0.0)) + min(max(b.x, b.y), 0.0) - 0.2;
          vec2 leg = abs(q) - h + 0.06; float r = length(leg);
          float a = 0.13 * (1.0 - smoothstep(-0.30, 0.12, d)) + 0.20 * exp(-r * r / 0.0011);     // 室內光線柔和，影子要淡；桌腳旁稍深一點，桌子才不會像浮著
          if (a < 0.004) discard;
          gl_FragColor = vec4(0.0, 0.0, 0.0, a * seen());
        }`})
    const o = new THREE.Mesh(new THREE.PlaneGeometry(TABLE.w + 0.3, TABLE.d + 0.3).rotateX(-Math.PI / 2), m)
    o.position.y = 0.002; o.renderOrder = -0.5; return this.shade = o
  }

  // 每一格更新：桌子走遠了就重畫，內容改變時慢慢過渡，不會一跳一跳
  update(sensor, table, eye, floorY, off = false) {     // off：放不下的時候，整張桌子都畫出來
    this.u.occEye.value.copy(eye); this.u.occKeep.value.copy(table.matrixWorld).invert()
    if (floorY === null) { this.u.occTop.value = 0; this.from = null; return }
    this.u.occBox.value.w = floorY; this.shade.visible = !off
    const i = Math.floor(table.position.x / S) - N / 2, j = Math.floor(table.position.z / S) - N / 2
    const jump = !this.from || Math.max(Math.abs(i - this.i0), Math.abs(j - this.j0)) > 16
    if (jump) { this.i0 = i; this.j0 = j; this.u.occBox.value.x = i * S; this.u.occBox.value.y = j * S }
    if (jump || this.from !== sensor.built) { this.from = sensor.built; this.draw(sensor.built, sensor.shapes); this.moving = 40 }
    this.u.occTop.value = off ? 0 : this.top
    if (!this.moving) return
    const k = jump ? 1 : 0.14, c = this.cur, w = this.want, b = this.bytes; this.moving--
    for (let n = 0; n < c.length; n++) { c[n] += (w[n] - c[n]) * (this.moving ? k : 1); b[n] = c[n] * 255 + 0.5 }
    this.tex.needsUpdate = true
  }

  draw(built, shapes) {
    const {i0, j0, want} = this; let top = 0
    want.fill(0)
    const put = (n, layer, sd, h) => {        // 同一層重疊時，留比較靠裡面的那一個
      const v = Math.min(1, Math.max(0, 0.5 - sd / (2 * FAR))), o = n * 4 + layer
      if (v > want[o]) { want[o] = v; want[o + 1] = Math.min(h / TALL, 1); top = Math.max(top, Math.min(h, TALL)) }
    }
    const list = shapes.map((s) => ({...s, sd: edge(s.poly)})).sort((a, b) => b.keys.size - a.keys.size), big = []
    for (const s of list) {
      const close = big.some((o) => s.poly.some((p) => o.sd(p.x, p.z) < FAR) || o.poly.some((p) => s.sd(p.x, p.z) < FAR))
      const layer = close ? 2 : 0; if (!close) big.push(s)
      const X = s.poly.map((p) => p.x / S - i0), Z = s.poly.map((p) => p.z / S - j0), lim = (v) => Math.min(N - 2, Math.max(1, v))
      for (let j = lim(Math.floor(Math.min(...Z)) - 4); j <= lim(Math.ceil(Math.max(...Z)) + 4); j++) for (let i = lim(Math.floor(Math.min(...X)) - 4); i <= lim(Math.ceil(Math.max(...X)) + 4); i++) {
        const sd = s.sd((i0 + i + 0.5) * S, (j0 + j + 0.5) * S); if (sd < FAR) put(j * N + i, layer, sd, s.height(i0 + i, j0 + j))
      }
    }
    // 不屬於大件家具的零散格子：鄰近的格子平均一下，邊緣就會變平順；單獨一格的多半是誤判，不畫
    const cov = new Float32Array(N * N), sum = new Float32Array(N * N)
    for (const [k, c] of built) {
      const i = c.i - i0, j = c.j - j0; if (i < 2 || j < 2 || i > N - 3 || j > N - 3) continue
      const x = (c.i + 0.5) * S, z = (c.j + 0.5) * S
      if (!c.side && c.lo > 0.8) continue          // 只在半空中打到過（掛著的衣服、電扇頭）：下面可能是空的，不拿來遮
      if (list.some((s) => s.keys.has(k) || (s.sd(x, z) < 0.07 && c.h < s.height(c.i, c.j) + 0.05))) continue
      let near = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if ((a || b) && built.has(k + a * 4096 + b)) near++
      if (near < 2) continue
      const h = c.side && c.h > 1.3 ? TALL : c.h      // 側面又很高：牆或衣櫃，當成到天花板
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const w = (2 - Math.abs(a)) * (2 - Math.abs(b)) / 16, n = (j + b) * N + i + a; cov[n] += w; sum[n] += w * h }
    }
    for (let n = 0; n < cov.length; n++) if (cov[n]) put(n, 2, (0.2 - cov[n]) * 0.15, sum[n] / cov[n])
    this.top = top
  }
}
