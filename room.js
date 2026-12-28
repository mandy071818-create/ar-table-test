import * as THREE from 'three'

// 房間裡的家具：用手機偵測到的平面（或 LiDAR 網格）做成看不見的遮擋物，
// 擋住後面的桌子，也用來判斷桌子會不會撞到床或櫃子
const inside = (poly, x, z) => {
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

export class Room {
  constructor(scene) {
    this.group = new THREE.Group(); scene.add(this.group)
    this.cut = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e3)     // 地板以下和貼近地板的部分不遮擋
    this.mat = new THREE.MeshBasicMaterial({colorWrite: false, side: THREE.DoubleSide, clippingPlanes: [this.cut]})
    this.items = new Map(); this.floorY = null; this.seen = {planes: null, meshes: null}
  }
  reset() { for (const it of this.items.values()) this.drop(it); this.items.clear(); this.floorY = null }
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
  // 桌子的範圍（寬 w、深 d、角度 r）有沒有碰到高起的家具
  collides(p, r, w, d) {
    const c = Math.cos(r), s = Math.sin(r)
    for (const it of this.items.values()) if (it.world) {
      for (let i = -2; i <= 2; i++) for (let j = -1; j <= 1; j++) {
        const x = i / 4 * w, z = j / 2 * d
        if (inside(it.world, p.x + x * c + z * s, p.z - x * s + z * c)) return true
      }
    }
    return false
  }
}
