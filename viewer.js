import * as THREE from 'three'
import {TABLE} from './furniture.js?v=15'

// 三維版的看法：桌子不會動，手指改變的是「從哪裡看、看哪裡」。
// 轉動等於 AR 裡繞著桌子走，放大等於走近手指指的地方，兩指一起拖等於往旁邊看；桌子、光線和影子都和 AR 版是同一份
const NEAR = 0.35, FAR = 1.35, TOP = 1.5                  // 離桌子表面最近幾公尺、最遠是一開始的幾倍、上下各能轉多少（弧度，約 86 度：正上方和正下方都看得到，桌子不會上下顛倒）
const FRONT = {yaw: 0, tilt: 0.42}                        // 一開始從正面、站著的高度看，和 AR 剛放好時一樣
const INTRO = 6000, SWING = 0.4                           // 開場示範：幾毫秒、左右各轉多少（弧度）
const RISE = 0.055                                        // 桌子比畫面正中間高一點，對話打開時才不會蓋到桌腳
const GAP = 0.15                                          // 轉動時鏡頭穿進桌面或桌腳，就退到外面幾公尺
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const HALF = new THREE.Vector3(TABLE.w / 2, TABLE.h / 2, TABLE.d / 2), MID = new THREE.Vector3(0, TABLE.h / 2, 0)

// 一個視角：看著 at 這一點，從 yaw、tilt 的方向、離它 dist 公尺。f 前、r 右、u 上
const view = (at, yaw, tilt, dist) => ({at: at.clone(), yaw, tilt, dist})
const axes = ({yaw, tilt}) => {
  const a = Math.sin(yaw), b = Math.cos(yaw), c = Math.sin(tilt), d = Math.cos(tilt)
  return {f: new THREE.Vector3(-a * d, -c, -b * d), r: new THREE.Vector3(b, 0, -a), u: new THREE.Vector3(-a * c, d, -b * c)}
}
// 桌子正中間離鏡頭多深；把注視點往前或往後移，畫面不會變，只改變轉動時繞著哪裡轉
const depth = (v, f = axes(v).f) => v.dist + MID.clone().sub(v.at).dot(f)
const slide = (v, s) => { v.at.addScaledVector(axes(v).f, s); v.dist += s }

export class Viewer {
  // use(kind)：手指真的轉動或縮放過，放開時呼叫
  constructor(camera, table, touch, intro, use) {
    Object.assign(this, {camera, table, touch, intro, use, on: false, fingers: new Map(), hand: intro.querySelector('.hand'), ray: new THREE.Raycaster()})
    touch.addEventListener('pointerdown', (e) => this.down(e))
    touch.addEventListener('pointermove', (e) => this.move(e))
    for (const t of ['pointerup', 'pointercancel']) touch.addEventListener(t, (e) => this.up(e))
    touch.addEventListener('touchstart', (e) => { if (this.on) e.preventDefault() }, {passive: false})   // 從螢幕邊緣開始拖時，不要變成 Safari 的「上一頁」
  }
  get busy() { return this.fingers.size > 0 }
  start() {
    this.on = true; this.fingers.clear(); this.kind = ''; this.introT = 0; this.last = 0
    this.want = view(MID, FRONT.yaw, FRONT.tilt, this.fit); this.now = view(MID, FRONT.yaw, FRONT.tilt, this.fit); this.push = 0; this.intro.hidden = false
  }
  stop() { this.on = false; this.fingers.clear(); this.intro.hidden = true }
  // 整張桌子不管轉到哪個角度，都放得進畫面、左右留一點空白的距離
  get fit() { return Math.hypot(TABLE.w, TABLE.d) / 2 * 1.17 / Math.sin(Math.atan(Math.tan(this.camera.fov * Math.PI / 360) * Math.min(1, this.camera.aspect))) }

  down(e) {
    if (!this.on || this.fingers.size > 1) return
    try { this.touch.setPointerCapture(e.pointerId) } catch { /* 模擬的觸控不能鎖定 */ }
    this.fingers.set(e.pointerId, {x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY})
    if (this.fingers.size === 2) {                        // 兩指按下：以手指之間的那個地方為準
      this.endIntro(); for (const v of [this.want, this.now]) v.dist += this.push
      this.push = 0; const m = this.pinch(); this.focus(this.hit(m.x, m.y) ?? this.hit(0, 0) ?? depth(this.want))
    }
  }
  // 兩指中間在畫面的哪裡（離鏡頭 1 公尺時，偏右、偏上幾公尺）、兩指距離多少
  pinch() {
    const [a, b] = [...this.fingers.values()], T = Math.tan(this.camera.fov * Math.PI / 360)
    return {x: ((a.x + b.x) / innerWidth - 1) * T * innerWidth / innerHeight, y: (1 - (a.y + b.y) / innerHeight - 2 * RISE) * T, gap: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y))}
  }
  // 從鏡頭往畫面上的 (x, y) 看出去，碰到桌子的地方有多深；沒碰到是 null
  hit(x, y) {
    const v = this.want, {f, r, u} = axes(v), d = f.clone().addScaledVector(r, x).addScaledVector(u, y), L = d.length()
    this.ray.set(v.at.clone().addScaledVector(f, -v.dist), d.divideScalar(L)); this.ray.far = Infinity
    const h = this.ray.intersectObject(this.table, true)[0]; return h ? h.distance / L : null
  }
  focus(deep) { const s = deep - this.want.dist; for (const v of [this.want, this.now]) slide(v, s) }
  move(e) {
    const f = this.fingers.get(e.pointerId); if (!f) return
    const two = this.fingers.size === 2, m = two && this.pinch(), dx = e.clientX - f.x, dy = e.clientY - f.y
    if (!this.kind && !two && Math.hypot(e.clientX - f.x0, e.clientY - f.y0) < 8) return      // 只是點一下，不算轉動
    f.x = e.clientX; f.y = e.clientY; this.endIntro()
    if (two) {                                            // 手指按著的那個地方一直留在手指底下：撐開就靠近它，一起拖就跟著移動
      this.kind = 'zoom'; const v = this.want, n = this.pinch(), {f, r, u} = axes(v), d = v.dist
      v.dist = clamp(d * m.gap / n.gap, Math.min(NEAR, d), Math.max(d, d + this.fit * FAR - depth(v, f)))
      v.at.addScaledVector(r, m.x * d - n.x * v.dist).addScaledVector(u, m.y * d - n.y * v.dist)
    } else if (this.kind !== 'zoom') {                      // 縮放完先抬起一指時，剩下那指不會讓桌子突然轉一下
      this.kind = 'turn'; const k = Math.PI / innerWidth  // 手指橫越整個畫面，剛好轉半圈
      this.want.yaw -= dx * k; this.want.tilt = clamp(this.want.tilt + dy * k, -TOP, TOP)
    }
  }
  up(e) {
    if (!this.fingers.delete(e.pointerId) || this.busy || !this.kind) return
    const kind = this.kind; this.kind = ''
    // 之後轉動要繞著哪裡：看整張桌子時繞著正中間，靠近看時繞著畫面中央的那個地方
    if (kind === 'zoom') { const c = depth(this.want), h = this.hit(0, 0) ?? this.want.dist; this.focus(c + (h - c) * clamp((0.9 - c / this.fit) / 0.4, 0, 1)) }
    this.use(kind)
  }
  // 視線最多移到桌子的邊緣；縮小到看得到整張桌子時，慢慢回到正中間
  center(dt) {
    const v = this.want, {f, r, u} = axes(v), k = clamp((this.fit - depth(v, f)) / (0.4 * this.fit), 0, 1), off = v.at.clone().sub(MID), ease = 1 - Math.exp(-dt / 120)
    for (const a of [r, u]) {
      const now = off.dot(a), max = k * (Math.abs(a.x) * HALF.x + Math.abs(a.y) * HALF.y + Math.abs(a.z) * HALF.z)
      v.at.addScaledVector(a, (clamp(now, -max, max) - now) * ease)
    }
  }
  // 靠很近時轉動，鏡頭可能轉進桌面裡：算要再退多少才會到外面
  clear(v, f) {
    if (v.dist > 1.5) return 0
    const far = v.dist + GAP, back = f.clone().negate(), end = far + 3, near = []
    this.ray.set(v.at, back); this.ray.far = far; for (const h of this.ray.intersectObject(this.table, true)) near.push([h.object, h.distance])
    this.ray.set(v.at.clone().addScaledVector(back, end), f); this.ray.far = end; let out = 0
    for (const h of this.ray.intersectObject(this.table, true)) {
      const t = end - h.distance, from = Math.max(0, ...near.filter(([o, d]) => o === h.object && d < t).map(([, d]) => d))
      if (t > 0.01 && v.dist > from - GAP && v.dist < t + GAP) out = Math.max(out, t + GAP - v.dist)
    }
    return out
  }

  // 開場示範：手的圖示左右滑，桌子跟著轉。幾秒後消失；自己開始轉就馬上停在現在的角度
  endIntro() { if (this.introT >= INTRO) return; this.introT = INTRO; this.want.yaw = this.now.yaw }
  demo(dt) {
    if (this.introT < INTRO && !this.busy) this.introT += dt
    const left = INTRO - this.introT, s = left > 0 ? Math.sin(this.introT / INTRO * Math.PI * 4) : 0
    this.intro.classList.toggle('on', left > 400)
    if (left > 0) this.hand.style.transform = `translate(${s * 52}px, ${-s * s * 15}px)`
    return s * SWING
  }

  update(t) {
    const dt = Math.min(t - (this.last || t), 100); this.last = t
    const {now, want, camera: c} = this, k = 1 - Math.exp(-dt / 45), swing = this.demo(dt)
    this.center(dt)
    now.yaw += (want.yaw - swing - now.yaw) * k; now.tilt += (want.tilt - now.tilt) * k; now.dist += (want.dist - now.dist) * k; now.at.lerp(want.at, k)
    const {f} = axes(now); this.push += (this.clear(now, f) - this.push) * (1 - Math.exp(-dt / 90))
    c.position.copy(now.at).addScaledVector(f, -now.dist - this.push); c.lookAt(now.at)
    c.setViewOffset(innerWidth, innerHeight, 0, innerHeight * RISE, innerWidth, innerHeight)
  }
}
