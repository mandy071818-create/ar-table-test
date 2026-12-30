import * as THREE from 'three'
import {hull, area, inside} from './room.js?v=15'

// 自動感測家具：手機每一格往十幾個方向探測表面，把「哪裡有東西、多高」記在 5 公分的格子裡。
// 相連的格子再整理成輪廓平直的家具（shapes），交給 mask.js 去遮後面的桌子。
const S = 0.05, MAX = 8000
const key = (i, j) => (i + 2048) * 4096 + (j + 2048)
const at = (v) => Math.floor(v / S)

// 包住一組點的長方形（床、櫃子、桌子大多是長方形），每個方向一個，從面積小的排起
const rects = (poly) => {
  const dirs = [], all = []
  for (let n = 0; n < poly.length; n++) {
    const a = poly[n], b = poly[(n + 1) % poly.length], L = Math.hypot(b.x - a.x, b.z - a.z); if (L > 1e-6) dirs.push([(b.x - a.x) / L, (b.z - a.z) / L])
  }
  for (let a = 0; a < 90; a += 3) dirs.push([Math.cos(a * Math.PI / 180), Math.sin(a * Math.PI / 180)])
  for (const [ux, uz] of dirs) {
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9
    for (const p of poly) { const u = p.x * ux + p.z * uz, v = p.z * ux - p.x * uz; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v) }
    all.push({A: (u1 - u0) * (v1 - v0), p: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => ({x: u * ux - v * uz, z: u * uz + v * ux}))})
  }
  return all.sort((a, b) => a.A - b.A)
}

export class Sensor {
  constructor(scene, tint) {
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    this.tint = new THREE.InstancedMesh(box, tint, MAX); this.tint.frustumCulled = false; this.tint.visible = false; scene.add(this.tint)   // 研究者模式才看得到
    this.reset()
  }
  reset() { this.cells = new Map(); this.low = new Map(); this.built = new Map(); this.shapes = []; this.dirty = false; this.builtAt = 0; this.tint.count = 0 }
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
    if (!c) this.cells.set(k, c = {i, j, n: 0, h, lo: h, side, x: p.x, z: p.z})
    c.side &&= side; c.lo = Math.min(c.lo, h); c.n = Math.min(c.n + 1, 20); c.x += (p.x - c.x) / c.n; c.z += (p.z - c.z) / c.n     // 這一格裡實際打到的平均位置
    if (h > c.h) c.h += (h - c.h) * 0.5; else if (c.h - h < 0.06) c.h += (h - c.h) * 0.1
    if (c.n >= 2 && this.low.get(k) < c.h) this.low.set(k, c.h)
    this.dirty = true
  }

  // 只打到一次的格子：旁邊有兩格以上差不多高，才算數（手機掃得快時，很多地方只會打到一次）
  backed(c) {
    let n = 0
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) if (a || b) { const o = this.cells.get(key(c.i + a, c.j + b)); if (o && Math.abs(o.h - c.h) < 0.07 && ++n > 1) return true }
    return false
  }
  // 長方形裡有多少面積確認過是空的（平方公尺）
  empty(p, h, on) {
    const X = p.map((q) => q.x), Z = p.map((q) => q.z); let n = 0
    for (let i = at(Math.min(...X)); i <= at(Math.max(...X)); i++) for (let j = at(Math.min(...Z)); j <= at(Math.max(...Z)); j++) {
      const k = key(i, j); if (this.low.get(k) < h - 0.06 && !on.has(k) && inside(p, (i + 0.5) * S, (j + 0.5) * S)) n++
    }
    return n * S * S
  }
  // 大件家具的邊緣常常沒掃到：每一邊往外推，碰到確認是空的地方、側面或別的東西就停，最多 max 公尺
  grow(p, h, on, max, share) {
    const len = (a, b) => Math.hypot(b.x - a.x, b.z - a.z), W = len(p[0], p[1]), D = len(p[1], p[2]); if (W * D < 0.5) return p
    const u = {x: (p[1].x - p[0].x) / W, z: (p[1].z - p[0].z) / W}, v = {x: (p[2].x - p[1].x) / D, z: (p[2].z - p[1].z) / D}, out = p.map((q) => ({...q}))
    for (const [a, b, n, s] of [[0, 1, v, -1], [1, 2, u, 1], [2, 3, v, 1], [3, 0, u, -1]]) {
      const L = len(p[a], p[b]), m = Math.ceil(L / S); let d = 0
      for (; d < max - 0.001; d += 0.025) {
        let stop = 0
        for (let i = 0; i <= m; i++) {
          const x = p[a].x + (p[b].x - p[a].x) * i / m + n.x * s * (d + 0.025), z = p[a].z + (p[b].z - p[a].z) * i / m + n.z * s * (d + 0.025), k = key(at(x), at(z)), c = on.get(k)
          if (this.low.get(k) < h - 0.025 || (c && (c.side || Math.abs(c.h - h) > 0.12))) stop++
        }
        if (stop > m * share) break
      }
      for (const i of [a, b]) { out[i].x += n.x * s * d; out[i].z += n.z * s * d }
    }
    return out
  }

  build(now, floorY) {
    if (!this.dirty || now - this.builtAt < 500) return
    this.dirty = false; this.builtAt = now
    const on = new Map()
    for (const [k, c] of this.cells) if (c.n >= 2 || this.backed(c)) on.set(k, {i: c.i, j: c.j, h: c.h, lo: c.lo, side: c.side, x: c.x, z: c.z, hit: true})
    // 兩個高度相近的格子中間沒看過地板，就當成同一件家具補起來（最多 40 公分）
    for (const [di, dj] of [[1, 0], [0, 1], [1, 0]]) for (const a of [...on.values()]) {
      for (let g = 1; g <= 8; g++) {
        const k = key(a.i + di * g, a.j + dj * g)
        if (this.low.get(k) < a.h - 0.06) break
        const b = on.get(k); if (!b) continue
        if (g > 1 && Math.abs(a.h - b.h) < 0.15) for (let q = 1; q < g; q++) {
          const i = a.i + di * q, j = a.j + dj * q; on.set(key(i, j), {i, j, h: a.h + (b.h - a.h) * q / g, lo: Math.max(a.lo, b.lo), side: a.side && b.side, x: (i + 0.5) * S, z: (j + 0.5) * S})
        }
        break
      }
    }
    this.complete(on)
    const arr = this.tint.instanceMatrix.array; let n = 0
    for (const c of on.values()) {
      if (n >= MAX) break
      arr.fill(0, n * 16, n * 16 + 16); const o = n * 16
      arr[o] = arr[o + 10] = S * 1.02; arr[o + 5] = c.h; arr[o + 15] = 1
      arr[o + 12] = (c.i + 0.5) * S; arr[o + 13] = floorY; arr[o + 14] = (c.j + 0.5) * S; n++
    }
    this.tint.instanceMatrix.needsUpdate = true; this.tint.count = n; this.built = on
  }

  // 把相連、高度相近的格子當成一件家具，補滿沒掃到的角落；確認過是空的地方不補
  complete(on) {
    const seen = new Set(); this.shapes = []
    for (const [k0, c0] of [...on]) {
      if (c0.side || seen.has(k0)) continue
      const group = [c0], keys = new Set([k0]); seen.add(k0)
      for (let q = 0; q < group.length; q++) for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
        const k = key(group[q].i + di, group[q].j + dj), b = on.get(k)
        if (b && !b.side && !seen.has(k) && Math.abs(b.h - group[q].h) < 0.12) { seen.add(k); keys.add(k); group.push(b) }
      }
      if (group.length < 12) continue
      // 旁邊沒什麼同伴的格子多半是雜訊，不拿來決定輪廓
      const firm = group.filter((c) => { let n = 0; for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) if (keys.has(key(c.i + a, c.j + b))) n++; return n > 3 })
      const H = firm.length > 5 ? hull(firm) : [], all = H.length > 2 ? rects(H) : []; let R = all[0]; if (!R) continue
      const tops = group.filter((c) => c.hit).map((c) => c.h).sort((a, b) => a - b), pick = (f) => tops[Math.floor((tops.length - 1) * f)], mid = pick(0.6), even = tops.filter((h) => Math.abs(h - mid) < 0.07).length > tops.length * 0.7     // 床緣會打到側面，高度偏低，不能要求全部一樣高
      // 又大又平的（床、桌子）：常有一角沒掃到，選一個最小、又不蓋到空地的長方形補滿
      let full = area(H) / R.A > 0.8
      if (even && area(H) > 0.4) {
        let best = null
        for (const r of all) { if (best && r.A >= best.cost) break; const e = this.empty(r.p, mid, on), cost = r.A + e * 4; if (!best || cost < best.cost) best = {r, e, cost} }
        if (best.e < best.r.A * 0.05 && area(H) / best.r.A > 0.55) { R = best.r; full = true }
      }
      const box = full && even, shape = box ? this.grow(R.p, mid, on, 0.15, 0.15) : full ? R.p : H, seen0 = box ? this.grow(R.p, mid, on, 0.05, 0.05) : shape       // shape 用來判斷放不放得下；seen0 用來遮擋，要更有把握才往外補
      // 從已知的格子往外擴，高度跟著最近的格子
      for (let q = 0; q < group.length && group.length < 4000; q++) for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const i = group[q].i + di, j = group[q].j + dj, k = key(i, j)
        if (on.has(k) || this.low.get(k) < group[q].h - 0.06 || !inside(shape, (i + 0.5) * S, (j + 0.5) * S)) continue
        const c = {i, j, h: group[q].h, lo: group[q].lo, side: false}; on.set(k, c); seen.add(k); keys.add(k); group.push(c)
      }
      // 太細、或裡面有不少地方確認是空的（例如 L 形），就不當成一整塊
      const [a, b, c] = R.p; if (Math.min(Math.hypot(b.x - a.x, b.z - a.z), Math.hypot(c.x - b.x, c.z - b.z)) < 0.08) continue
      if (keys.size * S * S < area(shape) * 0.85) continue
      this.shapes.push({poly: seen0, keys, height: even ? () => mid : (i, j) => {     // 頂面平的用同一個高度，不平的取附近平均
        let w = 0, h = 0
        for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) { const c = keys.has(key(i + a, j + b)) && on.get(key(i + a, j + b)); if (c) { const v = 1 / (1 + a * a + b * b); w += v; h += v * c.h } }
        return w ? h / w : mid
      }})
    }
  }

  // 桌子的範圍裡有幾格是家具；只算在高度 top 以下打到過的（掛在牆上的衣服比桌子高，不算）
  overlap(p, r, w, d, top = 9) {
    const c = Math.cos(r), s = Math.sin(r); let n = 0
    for (let u = -w / 2; u <= w / 2; u += S) for (let v = -d / 2; v <= d / 2; v += S) {   // 牆只有一格厚，要每 5 公分檢查一次
      if (this.built.get(key(at(p.x + u * c + v * s), at(p.z - u * s + v * c)))?.lo < top) n++
    }
    return n
  }
}
