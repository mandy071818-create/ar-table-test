import * as THREE from 'three'
import {TABLE} from './furniture.js?v=10'

// 桌面正中間的小控制盤：中間的四向箭頭表示可以拖著移動，外圈往左往右拖可以旋轉。
// 只占桌面一小塊，不會擋到桌子四周的家具和地板
const R = 0.15, GREEN = 0x285a48, ACTIVE = 0xff5a1f

const flat = (pts) => new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)))).rotateX(-Math.PI / 2)

// 四向箭頭；e 是外框多出來的寬度
const cross = (e) => {
  const s = 0.007 + e, n = 0.045 - e, h = 0.021 + e * 2, L = 0.072 + e * 1.5, p = []
  for (let q = 0; q < 4; q++) { const c = [1, 0, -1, 0][q], d = [0, 1, 0, -1][q]; for (const [x, y] of [[s, s], [s, n], [h, n], [0, L], [-h, n], [-s, n]]) p.push([x * c - y * d, x * d + y * c]) }
  return flat(p)
}
// 弧形雙向箭頭，中心在角度 a
const arc = (a, e) => {
  const d = 0.92 - e / R, tip = 0.92 + (0.04 + e * 1.5) / R, s = 0.007 + e, h = 0.021 + e * 2, p = []
  const at = (r, t) => p.push([Math.cos(a + t) * r, Math.sin(a + t) * r])
  for (let i = 0; i <= 24; i++) at(R + s, -d + d * i / 12)
  at(R + h, d); at(R, tip); at(R - h, d)
  for (let i = 24; i >= 0; i--) at(R - s, -d + d * i / 12)
  at(R - h, -d); at(R, -tip); at(R + h, -d)
  return flat(p)
}

export class Handles {
  constructor(parent, mask) {
    this.group = new THREE.Group(); this.group.position.y = TABLE.h + 0.002; this.group.visible = false; parent.add(this.group)
    this.mats = []
    const mat = (color) => { const m = new THREE.MeshBasicMaterial({color, transparent: true, depthWrite: false, depthTest: false}); mask.apply(m); this.mats.push(m); return m }   // 桌子被牆擋住時，標示也跟著不見
    const white = mat(0xffffff), add = (g, m, order) => { const o = new THREE.Mesh(g, m); o.renderOrder = order; this.group.add(o) }
    this.moveMat = mat(GREEN); this.turnMat = mat(GREEN)
    add(cross(0.006), white, 6); add(cross(0), this.moveMat, 7)
    for (const a of [0, Math.PI]) { add(arc(a, 0.006), white, 6); add(arc(a, 0), this.turnMat, 7) }
  }
  // 離得遠時放大一點，手指才按得到；最大也不超出桌面
  fit(distance) { this.group.scale.setScalar(Math.min(1.45, Math.max(0.85, distance / 1.8))) }
  // (x, z) 是手指按在桌面上的位置，以桌子中心為原點；按在左右兩段弧線上是旋轉，前後的缺口算移動
  onRing(x, z) { const r = Math.hypot(x, z) / (R * this.group.scale.x); return this.group.visible && r > 0.66 && r < 1.45 && Math.atan2(Math.abs(z), Math.abs(x)) < 1.25 }
  // 一直都在：剛碰過時清楚，放著不動就變淡，不搶走桌子的畫面
  dim(on) { for (const m of this.mats) m.opacity += ((on ? 0.55 : 1) - m.opacity) * 0.15 }
  light(kind) { this.turnMat.color.setHex(kind === 'turn' ? ACTIVE : GREEN); this.moveMat.color.setHex(kind === 'body' ? ACTIVE : GREEN) }
}
