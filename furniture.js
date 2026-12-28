import * as THREE from 'three'

export const TABLE = {w: 1.20, d: 0.60, h: 0.74}   // 公尺

const woodTexture = () => {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512
  const g = c.getContext('2d')
  g.fillStyle = '#c49a6c'; g.fillRect(0, 0, 1024, 512)
  for (let i = 0; i < 260; i++) {
    const y = Math.random() * 512
    g.strokeStyle = `rgba(${90 + Math.random() * 40},${58 + Math.random() * 25},28,${0.05 + Math.random() * 0.14})`
    g.lineWidth = 0.5 + Math.random() * 2
    g.beginPath(); g.moveTo(0, y)
    g.bezierCurveTo(340, y + Math.random() * 16 - 8, 680, y + Math.random() * 16 - 8, 1024, y + Math.random() * 10 - 5)
    g.stroke()
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
  return t
}

export const makeTable = (mask) => {
  const g = new THREE.Group(), T = 0.03
  const top = new THREE.Mesh(new THREE.BoxGeometry(TABLE.w, T, TABLE.d),
    new THREE.MeshStandardMaterial({map: woodTexture(), roughness: 0.7}))
  top.position.y = TABLE.h - T / 2
  const legMat = new THREE.MeshStandardMaterial({color: 0xa97c50, roughness: 0.75})
  const legGeo = new THREE.CylinderGeometry(0.022, 0.015, TABLE.h - T, 20)
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, legMat)
    leg.position.set(x * (TABLE.w / 2 - 0.06), (TABLE.h - T) / 2, z * (TABLE.d / 2 - 0.06))
    g.add(leg)
  }
  g.add(top); g.traverse((o) => { o.castShadow = o.receiveShadow = true }); for (const m of [top.material, legMat]) mask.apply(m)
  return g
}

export const makeA4 = () => {   // 外框的「內緣」等於 A4：21 × 29.7 公分
  const g = new THREE.Group(), m = new THREE.MeshBasicMaterial({color: 0xff5a1f}), t = 0.003, W = 0.21, H = 0.297
  const bar = (w, d, x, z) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, 0.001, d), m); b.position.set(x, 0.001, z); g.add(b)
  }
  bar(W + 2 * t, t, 0, -(H + t) / 2); bar(W + 2 * t, t, 0, (H + t) / 2)
  bar(t, H, -(W + t) / 2, 0); bar(t, H, (W + t) / 2, 0)
  return g
}
