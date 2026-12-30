import {TABLE} from './furniture.js?v=14'

// 三維版的看法：桌子固定在中間，手指改變的是「從哪裡看」。
// 轉動等於 AR 裡繞著桌子走，放大等於走近；桌子、光線和影子都和 AR 版是同一份
const NEAR = 0.9, FAR = 1.35, TOP = 1.5      // 最近幾公尺、最遠是一開始的幾倍、上下各能轉多少（弧度，約 86 度：正上方和正下方都看得到，桌子不會上下顛倒）
const FRONT = {yaw: 0, tilt: 0.42}                        // 一開始從正面、站著的高度看，和 AR 剛放好時一樣
const INTRO = 6000, SWING = 0.4                           // 開場示範：幾毫秒、左右各轉多少（弧度）
const RISE = 0.055                                        // 桌子比畫面正中間高一點，對話打開時才不會蓋到桌腳
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

export class Viewer {
  // use(kind)：手指真的轉動或縮放過，放開時呼叫
  constructor(camera, touch, intro, use) {
    Object.assign(this, {camera, touch, intro, use, on: false, fingers: new Map(), hand: intro.querySelector('.hand')})
    touch.addEventListener('pointerdown', (e) => this.down(e))
    touch.addEventListener('pointermove', (e) => this.move(e))
    for (const t of ['pointerup', 'pointercancel']) touch.addEventListener(t, (e) => this.up(e))
    touch.addEventListener('touchstart', (e) => { if (this.on) e.preventDefault() }, {passive: false})   // 從螢幕邊緣開始拖時，不要變成 Safari 的「上一頁」
  }
  get busy() { return this.fingers.size > 0 }
  start() {
    this.on = true; this.fingers.clear(); this.kind = ''; this.introT = 0; this.last = 0
    this.want = {...FRONT, zoom: 1}; this.now = {...this.want}; this.intro.hidden = false
  }
  stop() { this.on = false; this.fingers.clear(); this.intro.hidden = true }
  // 整張桌子不管轉到哪個角度，都放得進畫面、左右留一點空白的距離
  get fit() { return Math.hypot(TABLE.w, TABLE.d) / 2 * 1.17 / Math.sin(Math.atan(Math.tan(this.camera.fov * Math.PI / 360) * Math.min(1, this.camera.aspect))) }

  down(e) {
    if (!this.on || this.fingers.size > 1) return
    try { this.touch.setPointerCapture(e.pointerId) } catch { /* 模擬的觸控不能鎖定 */ }
    this.fingers.set(e.pointerId, {x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY})
  }
  move(e) {
    const f = this.fingers.get(e.pointerId); if (!f) return
    const gap = () => { const [a, b] = [...this.fingers.values()]; return Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }
    const two = this.fingers.size === 2, g = two && gap(), dx = e.clientX - f.x, dy = e.clientY - f.y
    if (!this.kind && !two && Math.hypot(e.clientX - f.x0, e.clientY - f.y0) < 8) return      // 只是點一下，不算轉動
    f.x = e.clientX; f.y = e.clientY; this.endIntro()
    if (two) { this.kind = 'zoom'; this.want.zoom = clamp(this.want.zoom * gap() / g, 1 / FAR, this.fit / NEAR) }
    else if (this.kind !== 'zoom') {                      // 縮放完先抬起一指時，剩下那指不會讓桌子突然轉一下
      this.kind = 'turn'; const k = Math.PI / innerWidth  // 手指橫越整個畫面，剛好轉半圈
      this.want.yaw -= dx * k; this.want.tilt = clamp(this.want.tilt + dy * k, -TOP, TOP)
    }
  }
  up(e) {
    if (!this.fingers.delete(e.pointerId) || this.busy || !this.kind) return
    const kind = this.kind; this.kind = ''; this.use(kind)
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
    now.yaw += (want.yaw - swing - now.yaw) * k; now.tilt += (want.tilt - now.tilt) * k; now.zoom += (want.zoom - now.zoom) * k
    const d = Math.max(NEAR, this.fit / now.zoom), y = TABLE.h / 2, flat = Math.cos(now.tilt) * d
    c.position.set(Math.sin(now.yaw) * flat, y + Math.sin(now.tilt) * d, Math.cos(now.yaw) * flat); c.lookAt(0, y, 0)
    c.setViewOffset(innerWidth, innerHeight, 0, innerHeight * RISE, innerWidth, innerHeight)
  }
}
