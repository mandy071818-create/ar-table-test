import * as THREE from 'three'

// 房間裡的家具：用手機偵測到的平面（或 LiDAR 網格）做成看不見的遮擋物，
// 擋住後面的桌子，也用來判斷桌子會不會撞到床或櫃子
export const inside = (poly, x, z) => {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j]
    if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) c = !c
  }
  return c
}

// 高起的平面（床面、桌面）往下延伸到地板，變成一個方塊
const prism = (poly, down) => {
  const n = poly.length, v = []
  for (const p of poly) v.push(p.x, 0, p.z)
  for (const p of poly) v.push(p.x, -down, p.z)
  const idx = THREE.ShapeUtils.triangulateShape(poly.map((p) => new THREE.Vector2(p.x, p.z)), []).flat()
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(i, j, n + i, j, n + j, n + i) }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.setIndex(idx)
  return g
}

// 外圍輪廓：手指圈得歪歪的、有重疊也沒關係
export const hull = (pts) => {
  const p = [...pts].sort((a, b) => a.x - b.x || a.z - b.z), half = (list) => {
    const h = []
    for (const q of list) {
      while (h.length > 1) {
        const a = h[h.length - 2], b = h[h.length - 1]
        if ((b.x - a.x) * (q.z - a.z) - (b.z - a.z) * (q.x - a.x) > 0) break
        h.pop()
      }
      h.push(q)
    }
    h.pop(); return h
  }
  return [...half(p), ...half([...p].reverse())]
}
export const area = (p) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a.x * b.z - b.x * a.z }, 0)) / 2

export class Room {
  constructor(scene) {
    this.group = new THREE.Group(); scene.add(this.group)
    this.cut = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e3)     // 地板以下和貼近地板的部分不遮擋
    this.mat = new THREE.MeshBasicMaterial({colorWrite: false, side: THREE.DoubleSide, clippingPlanes: [this.cut]})
    // 桌子占的範圍一定是空的：落在裡面的遮擋物不算，桌子靠牆或靠床時邊緣才不會被切成鋸齒
    this.keep = {inv: {value: new THREE.Matrix4()}, half: {value: new THREE.Vector2(0, 0)}}
    this.mat.onBeforeCompile = (s) => {
      s.uniforms.keepInv = this.keep.inv; s.uniforms.keepHalf = this.keep.half
      s.vertexShader = 'varying vec3 vKeep;\n' + s.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        vec4 kp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          kp = instanceMatrix * kp;
        #endif
        vKeep = (modelMatrix * kp).xyz;`)
      s.fragmentShader = 'uniform mat4 keepInv; uniform vec2 keepHalf; varying vec3 vKeep;\n' + s.fragmentShader.replace('void main() {', `void main() {
        vec3 kq = (keepInv * vec4(vKeep, 1.0)).xyz;
        if (abs(kq.x) < keepHalf.x && abs(kq.z) < keepHalf.y) discard;`)
    }
    this.tint = new THREE.MeshBasicMaterial({color: 0xff5a1f, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false})
    this.blocks = []; this.showing = false        // 使用者用手指圈出來的「橡皮擦方塊」
    this.items = new Map(); this.floorY = null; this.seen = {planes: null, meshes: null}
  }
  reset() { for (const it of this.items.values()) this.drop(it); this.items.clear(); this.floorY = null; while (this.blocks.length) this.undo() }
  keepOut(o, w, d) { this.keep.half.value.set(o.visible ? w / 2 : 0, o.visible ? d / 2 : 0); if (o.visible) this.keep.inv.value.copy(o.matrixWorld).invert() }
  drop(it) { if (it.mesh) { this.group.remove(it.mesh); it.mesh.geometry.dispose() } }
  update(frame, space, floorY) {
    const redo = floorY !== this.floorY
    this.floorY = floorY; this.cut.constant = floorY === null ? 1e3 : -(floorY + 0.05)
    this.group.visible = floorY !== null
    const live = new Set()
    let planes, meshes
    try { planes = frame.detectedPlanes; meshes = frame.detectedMeshes } catch { /* 這支手機或服務沒有提供 */ }
    this.seen = {planes: planes ? planes.size : null, meshes: meshes ? meshes.size : null}
    for (const [set, kind] of [[planes, 'plane'], [meshes, 'mesh']]) for (const o of set || []) {
      live.add(o)
      const pose = frame.getPose(kind === 'plane' ? o.planeSpace : o.meshSpace, space); if (!pose) continue
      let it = this.items.get(o)
      if (!it) this.items.set(o, it = {kind, m: new THREE.Matrix4()})
      it.m.fromArray(pose.transform.matrix)
      if (redo || it.changed !== o.lastChangedTime) { it.changed = o.lastChangedTime; this.build(it, o) }
      if (it.mesh) { it.mesh.matrix.copy(it.m); it.mesh.matrixWorldNeedsUpdate = true }
    }
    for (const [o, it] of this.items) if (!live.has(o)) { this.drop(it); this.items.delete(o) }
  }
  build(it, o) {
    this.drop(it); it.mesh = null; it.world = null
    let g
    if (it.kind === 'mesh') {
      g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(o.vertices), 3)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(o.indices), 1))
    } else {
      const e = it.m.elements, rise = this.floorY === null ? 0 : e[13] - this.floorY
      if (e[5] < 0.9 || rise < 0.1 || rise > 1.3 || o.polygon.length < 3) return   // 只處理床、桌子、櫃子這種高起的水平面
      it.world = o.polygon.map((p) => new THREE.Vector3(p.x, 0, p.z).applyMatrix4(it.m))
      g = prism(o.polygon, rise)
    }
    it.mesh = new THREE.Mesh(g, this.mat); it.mesh.matrixAutoUpdate = false
    it.mesh.frustumCulled = false; it.mesh.renderOrder = -1; this.group.add(it.mesh)
  }
  // rays：手指經過的每個點，從鏡頭射出去的線；和高度 y 的平面相交，就是家具上緣的輪廓
  addBlock(rays, y) {
    const b = {rays, y, mesh: null, tint: null, world: null}
    if (!this.shape(b)) return false
    this.blocks.push(b); return true
  }
  shape(b) {
    const pts = []
    for (const r of b.rays) {
      const t = (b.y - r.o.y) / r.d.y
      if (t > 0 && t < 6) pts.push({x: r.o.x + r.d.x * t, z: r.o.z + r.d.z * t})
    }
    const poly = pts.length > 2 ? hull(pts) : []
    if (poly.length < 3 || area(poly) < 0.02) return false
    this.clear(b); b.world = poly
    const g = prism(poly, b.y - this.floorY)
    b.mesh = new THREE.Mesh(g, this.mat); b.mesh.renderOrder = -1
    b.tint = new THREE.Mesh(g, this.tint); b.tint.visible = this.showing
    for (const m of [b.mesh, b.tint]) { m.position.y = b.y; m.frustumCulled = false; this.group.add(m) }
    return true
  }
  clear(b) { if (b.mesh) { this.group.remove(b.mesh, b.tint); b.mesh.geometry.dispose() } }
  undo() { const b = this.blocks.pop(); if (b) this.clear(b) }
  raise(by) {                                     // 調整最後一塊的高度
    const b = this.blocks[this.blocks.length - 1]; if (!b) return
    const old = b.y; b.y = Math.max(this.floorY + 0.1, b.y + by)
    if (!this.shape(b)) { b.y = old; this.shape(b) }
  }
  show(on) { this.showing = on; for (const b of this.blocks) b.tint.visible = on }
  // 桌子的範圍（寬 w、深 d、角度 r）有沒有碰到高起的家具
  collides(p, r, w, d) {
    const c = Math.cos(r), s = Math.sin(r)
    for (const it of [...this.items.values(), ...this.blocks]) if (it.world) {
      for (let i = -2; i <= 2; i++) for (let j = -1; j <= 1; j++) {
        const x = i / 4 * w, z = j / 2 * d
        if (inside(it.world, p.x + x * c + z * s, p.z - x * s + z * c)) return true
      }
    }
    return false
  }
}
