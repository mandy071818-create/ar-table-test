import * as THREE from 'three'
import {hull, area, inside} from './room.js?v=6'

// 自動感測家具：手機每一格往十幾個方向探測表面，把「哪裡有東西、多高」記在 5 公分的格子裡。
// 有東西的格子做成看不見的柱子，後面的桌子就不會畫出來。
const S = 0.05, MAX = 8000
const key = (i, j) => (i + 2048) * 4096 + (j + 2048)
const at = (v) => Math.floor(v / S)

// 包住一組點、面積最小的長方形（床、櫃子、桌子大多是長方形）
const rect = (poly) => {
  let best = null
  for (let n = 0; n < poly.length; n++) {
    const a = poly[n], b = poly[(n + 1) % poly.length], L = Math.hypot(b.x - a.x, b.z - a.z); if (L < 1e-6) continue
    const ux = (b.x - a.x) / L, uz = (b.z - a.z) / L; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9
    for (const p of poly) { const u = p.x * ux + p.z * uz, v = p.z * ux - p.x * uz; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v) }
    const A = (u1 - u0) * (v1 - v0)
    if (!best || A < best.A) best = {A, p: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => ({x: u * ux - v * uz, z: u * uz + v * ux}))}
  }
  return best
}

export class Sensor {
  constructor(scene, mat, tint) {
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    this.mesh = new THREE.InstancedMesh(box, mat, MAX); this.mesh.renderOrder = -1
    this.tint = new THREE.InstancedMesh(box, tint, MAX); this.tint.instanceMatrix = this.mesh.instanceMatrix
    for (const m of [this.mesh, this.tint]) { m.count = 0; m.frustumCulled = false; scene.add(m) }
    this.tint.visible = false; this.reset()
  }
  reset() { this.cells = new Map(); this.low = new Map(); this.built = new Map(); this.dirty = false; this.builtAt = 0; this.mesh.count = this.tint.count = 0 }
  show(on) { this.tint.visible = on }

  // 一條探測線：從鏡頭 e 打到表面上的 p；side 表示打到的是側面（牆、櫃子門）
  add(e, p, floorY, side = false) {
    const dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z, len = Math.hypot(dx, dy, dz)
    if (len < 0.25 || len > 5) return
    // 線經過的地方一定是空的：比線還高的格子是誤判，慢慢移除
    for (let s = 0.2; s < len - 0.12; s += S) {
      const t = s / len, h = e.y + dy * t - floorY; if (h > 1.7) continue
      const k = key(at(e.x + dx * t), at(e.z + dz * t)), c = this.cells.get(k)
      if (h < 1.2 && !(this.low.get(k) <= h)) this.low.set(k, h)        // 這一格從 h 以上都是空的
      if (c && c.h > h + 0.06) { c.n -= 0.5; if (c.n <= 0) this.cells.delete(k); this.dirty = true }
    }
    const i = at(p.x), j = at(p.z), k = key(i, j), h = p.y - floorY; let c = this.cells.get(k)
    if (h < 0.05) { if (c) { c.n -= 1; if (c.n <= 0) this.cells.delete(k); this.dirty = true } this.low.set(k, 0); return }
    if (h < 0.08 || h > 1.7) return
    if (!c) this.cells.set(k, c = {i, j, n: 0, h, side})
    c.side &&= side; c.n = Math.min(c.n + 1, 20)
    if (h > c.h) c.h += (h - c.h) * 0.5; else if (c.h - h < 0.06) c.h += (h - c.h) * 0.1
    if (c.n >= 2 && this.low.get(k) < c.h) this.low.set(k, c.h)
    this.dirty = true
  }

  build(now, floorY) {
    if (!this.dirty || now - this.builtAt < 500) return
    this.dirty = false; this.builtAt = now
    const on = new Map()
    for (const [k, c] of this.cells) if (c.n >= 2) on.set(k, {i: c.i, j: c.j, h: c.h, side: c.side})
    // 兩個高度相近的格子中間沒看過地板，就當成同一件家具補起來（最多 40 公分）
    for (const [di, dj] of [[1, 0], [0, 1], [1, 0]]) for (const a of [...on.values()]) {
      for (let g = 1; g <= 8; g++) {
        const k = key(a.i + di * g, a.j + dj * g)
        if (this.low.get(k) < a.h - 0.06) break
        const b = on.get(k); if (!b) continue
        if (g > 1 && Math.abs(a.h - b.h) < 0.15) for (let q = 1; q < g; q++) {
          const i = a.i + di * q, j = a.j + dj * q; on.set(key(i, j), {i, j, h: a.h + (b.h - a.h) * q / g, side: a.side && b.side})
        }
        break
      }
    }
    this.complete(on)
    const arr = this.mesh.instanceMatrix.array; let n = 0
    for (const c of on.values()) {
      if (n >= MAX) break
      arr.fill(0, n * 16, n * 16 + 16); const o = n * 16
      arr[o] = arr[o + 10] = S * 1.02; arr[o + 5] = c.h; arr[o + 15] = 1
      arr[o + 12] = (c.i + 0.5) * S; arr[o + 13] = floorY; arr[o + 14] = (c.j + 0.5) * S; n++
    }
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.count = this.tint.count = n; this.built = on
  }

  // 把相連、高度相近的格子當成一件家具，補滿沒掃到的角落；確認過是空的地方不補
  complete(on) {
    const seen = new Set()
    for (const [k0, c0] of [...on]) {
      if (c0.side || seen.has(k0)) continue
      const group = [c0]; seen.add(k0)
      for (let q = 0; q < group.length; q++) for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
        const k = key(group[q].i + di, group[q].j + dj), b = on.get(k)
        if (b && !b.side && !seen.has(k) && Math.abs(b.h - group[q].h) < 0.12) { seen.add(k); group.push(b) }
      }
      if (group.length < 12) continue
      const pts = group.flatMap((c) => [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => ({x: c.i + a, z: c.j + b})))
      const H = hull(pts), R = rect(H), shape = area(H) / R.A > 0.8 ? R.p : H
      // 從已知的格子往外擴，高度跟著最近的格子
      for (let q = 0; q < group.length && group.length < 4000; q++) for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const i = group[q].i + di, j = group[q].j + dj, k = key(i, j)
        if (on.has(k) || this.low.get(k) < group[q].h - 0.06 || !inside(shape, i + 0.5, j + 0.5)) continue
        const c = {i, j, h: group[q].h, side: false}; on.set(k, c); seen.add(k); group.push(c)
      }
    }
  }

  // 桌子的範圍裡有幾格是家具
  overlap(p, r, w, d) {
    const c = Math.cos(r), s = Math.sin(r); let n = 0
    for (let u = -w / 2; u <= w / 2; u += S) for (let v = -d / 2; v <= d / 2; v += S) {   // 牆只有一格厚，要每 5 公分檢查一次
      if (this.built.has(key(at(p.x + u * c + v * s), at(p.z - u * s + v * c)))) n++
    }
    return n
  }
}
