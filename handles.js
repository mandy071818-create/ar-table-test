import * as THREE from 'three'
import {TABLE} from './furniture.js?v=6'

// 貼在桌子四周地板上的操作標示：
// 前後左右四個箭頭（拖或點，桌子往那個方向移動）、一圈旋轉環（往左往右拖都可以轉）
const R = 0.86, GREEN = 0x285a48, ACTIVE = 0xff5a1f, Y = 0.006

const flat = (pts) => new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)))).rotateX(-Math.PI / 2)

// 直線箭頭，指向 -z；e 是外框多出來的寬度
const arrow = (e) => {
  const L = 0.08 + e * 1.6, b = -0.08 - e, n = 0.005 - e, s = 0.025 + e, h = 0.065 + e * 1.9
  return flat([[-s, b], [s, b], [s, n], [h, n], [0, L], [-h, n], [-s, n]])
}
// 弧形雙向箭頭，中心在角度 a
const arc = (a, e) => {
  const d = 0.17 - e / R, tip = 0.17 + 0.1 + e * 1.6 / R, s = 0.018 + e, h = 0.055 + e * 1.9, p = []
  const at = (r, t) => p.push([Math.cos(a + t) * r, Math.sin(a + t) * r])
  for (let i = 0; i <= 12; i++) at(R + s, -d + d * i / 6)
  at(R + h, d); at(R, tip); at(R - h, d)
  for (let i = 12; i >= 0; i--) at(R - s, -d + d * i / 6)
  at(R - h, -d); at(R, -tip); at(R + h, -d)
  return flat(p)
}

export class Handles {
  constructor(parent) {
    this.parent = parent; this.group = new THREE.Group(); this.group.position.y = Y; this.group.visible = false; parent.add(this.group)
    const mat = (color, opacity = 1) => new THREE.MeshBasicMaterial({color, opacity, transparent: true, depthWrite: false})
    const white = mat(0xffffff, 0.95), add = (g, m, order) => { const o = new THREE.Mesh(g, m); o.renderOrder = order; this.group.add(o); return o }
    add(new THREE.RingGeometry(R - 0.007, R + 0.007, 96).rotateX(-Math.PI / 2), mat(0xffffff, 0.7), 2)
    this.turnMat = mat(GREEN)
    for (let i = 0; i < 4; i++) { const a = Math.PI / 4 + i * Math.PI / 2; add(arc(a, 0.012), white, 3); add(arc(a, 0), this.turnMat, 4) }
    this.moves = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => {
      const m = mat(GREEN), at = new THREE.Vector3(dx * (TABLE.w / 2 + 0.12), Y, dz * (TABLE.d / 2 + 0.2))
      for (const o of [add(arrow(0.012), white, 3), add(arrow(0), m, 4)]) { o.position.set(at.x, 0, at.z); o.rotation.y = Math.atan2(-dx, -dz) }
      return {dx, dz, at, mat: m}
    })
    this.p = new THREE.Vector3()
  }
  // 手指按在哪個標示上；project 把空間中的點換成螢幕座標
  pick(project, cx, cy) {
    if (!this.group.visible) return null
    const near = (v) => { const s = project(this.p.copy(v).applyMatrix4(this.parent.matrixWorld)); return s ? Math.hypot(s[0] - cx, s[1] - cy) : 1e9 }
    let best = null, d = 34
    for (const m of this.moves) { const q = near(m.at); if (q < d) { d = q; best = {kind: 'axis', move: m} } }
    if (best) return best
    const v = new THREE.Vector3(); d = 30
    for (let i = 0; i < 72; i++) { const a = i * Math.PI / 36, q = near(v.set(Math.cos(a) * R, Y, Math.sin(a) * R)); if (q < d) { d = q; best = {kind: 'turn'} } }
    return best
  }
  light(grab) {                                    // 正在拖的標示變橘色
    this.turnMat.color.setHex(grab?.kind === 'turn' ? ACTIVE : GREEN)
    for (const m of this.moves) m.mat.color.setHex(grab?.move === m ? ACTIVE : GREEN)
  }
}
