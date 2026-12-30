import * as THREE from 'three'
import {TABLE, makeTable, makeA4} from './furniture.js?v=15'
import {Room} from './room.js?v=15'
import {Sensor} from './sense.js?v=15'
import {Handles} from './handles.js?v=15'
import {Mask} from './mask.js?v=15'
import {Viewer} from './viewer.js?v=15'

// ---------- 可調整的設定 ----------
const VERSION = 15
const params = new URLSearchParams(location.search)
const FLAT = params.get('view') === '3d'               // 三維版：?view=3d；沒加就是 AR 版。暫時的參數，A–D 對應哪一組還沒決定
const DEBUG = params.has('debug')                     // 研究者模式：數據列、看感測、A4 對照
const CHAT_DELAY = Number(params.get('delay') ?? 25)  // 可以自由看桌子後幾秒，對話自動出現
const CHAT_STAY = Number(params.get('stay') ?? 7)     // 出現後停留幾秒，自動縮成一行
const SCRIPT = {                                      // 測試用的替代腳本，不是正式內容
  open: '這張桌子寬 120、深 60、高 74 公分。',            // 20 字以內，縮小後剛好一行
  topics: {
    '空間': '椅子後方一般會再預留約 75 公分，方便拉開與走動。',
    '材質': '桌面是橡木貼皮，桌腳是實木，表面為霧面塗裝。',
    '日常使用': '平常用擰乾的濕布擦拭即可，桌腳底部有保護墊。',
  },
}

const $ = (id) => document.getElementById(id)
const startedAt = Date.now()
const session0 = 'xr-' + new Date().toISOString().replace(/[:.]/g, '-')

// ---------- 紀錄：只有從自己的 Mac 提供網頁時才會送出 ----------
const canLog = !/github\.io$/.test(location.hostname)
const log = (type, data = {}) => {
  const row = {t: ((Date.now() - startedAt) / 1000).toFixed(1), type, ...data}
  console.log('[test]', JSON.stringify(row))
  if (canLog) fetch('/log', {method: 'POST', body: JSON.stringify({session: session0, ...row}), keepalive: true}).catch(() => {})
}
addEventListener('error', (e) => log('error', {msg: String(e.message), at: `${e.filename}:${e.lineno}`}))
addEventListener('unhandledrejection', (e) => log('error', {msg: String(e.reason?.message || e.reason)}))

// ---------- 場景 ----------
const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true})
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight)
renderer.shadowMap.enabled = true
renderer.xr.enabled = true
renderer.xr.setReferenceSpaceType('local')
renderer.localClippingEnabled = true
document.body.prepend(renderer.domElement)
const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.01, 30)
scene.add(new THREE.HemisphereLight(0xffffff, 0x9a8f80, 2.0))

// 桌子和它的影子放在同一組：影子貼在桌子底下的地面
const mask = new Mask(), furniture = new THREE.Group(), table = makeTable(mask)
const sun = new THREE.DirectionalLight(0xffffff, 1.6)
sun.position.set(1.2, 4, 1.5); sun.castShadow = true
sun.shadow.mapSize.set(1024, 1024); sun.shadow.radius = 6
Object.assign(sun.shadow.camera, {left: -1.5, right: 1.5, top: 1.5, bottom: -1.5, near: 0.5, far: 8})
furniture.add(table, mask.shadow(), sun, sun.target); furniture.visible = false
const a4 = makeA4(); a4.visible = false
scene.add(furniture, a4)
const room = new Room(scene), sensor = new Sensor(scene, room.tint), handles = new Handles(furniture, mask)

let look0 = ''
const paint = (ghost, bad) => {                    // 還沒放下或放不下時半透明；放不下時變紅
  if (look0 === (look0 = `${ghost}${bad}`)) return
  table.traverse((o) => {
    const m = o.material; if (!m) return
    m.userData.color ??= m.color.getHex(); m.color.setHex(bad ? 0xe0402a : m.userData.color)
    m.opacity = ghost ? 0.6 : 1; m.emissive.setHex(bad ? 0x9a1200 : 0)
  })
}

// ---------- 狀態 ----------
let xr = null, hitSource = null, viewerSpace = null
let mode = 'table'            // table 或 a4
let placing = true            // 物件跟著畫面中央移動，按「放在這裡」才固定
let probes = [], goodRays = 0, floorAt = 0        // 往不同方向的探測線
let floorY = null, seekAt = 0, lowSince = 0, scan = null    // 地板高度；第一步先對著腳邊的地板找出來
let erasing = false, eraseAt = 0, raised = null, stroke = null, addedAt = -1e9   // 「擦掉」模式：圈出會擋住桌子的家具
let hasHit = false, block = '', tracked = true, chatShown = false, chatStay = 0, chatAt = 0, placedAt = 0, runT = 0
const target = () => (mode === 'a4' ? a4 : furniture)
let drag = null, shownAt = -1e9, adjusted = false      // 手指正在拖什麼、操作標示何時出現、有沒有自己調過
let jam = false, jamAt = 0, stuck = ''       // 放好的桌子其實放不下（後來才認出家具）；拖到放不下的地方時的提示
let note = '', noteTill = 0, oddAt = 0, outAt = 0
const hint = (text, ms = 2500) => { note = text; noteTill = performance.now() + ms; setStatus() }   // 暫時的提示

const setStatus = () => {
  $('status').classList.toggle('warn', tracked && !erasing && mode === 'table' && !!(stuck || jam || (placing && block && floorY !== null)))
  $('chat').hidden = !chatShown || placing || erasing || mode === 'a4'      // 對話由系統先主動出現；重新擺放時先收起來，放好再回來
  if (erasing) return setEraseStatus()
  $('status').textContent = !tracked ? '追蹤不穩，請放慢移動'
    : stuck ? stuck
    : performance.now() < noteTill ? note
    : floorY === null ? (performance.now() - seekAt > 7000 ? '還在找地板，請對著有花紋或接縫的地方' : '請把手機朝下，對著地板慢慢移動')
    : placing && block === 'high' ? '這裡有床或家具，請移到空的地板'
    : placing && block === 'hit' ? '這裡放不下，請換個位置'
    : jam && mode === 'table' ? '這裡放不下，請把桌子拖到空的地方'
    : placing && performance.now() - floorAt < 5000 ? '慢慢掃過四周，讓手機認識家具'
    : placing ? (mode === 'a4' ? '把橘框移到想放的位置' : '手機對著想放的地方，也可以用手指拖桌子')
    : mode === 'a4' ? '把真的 A4 紙放進橘框裡比對'
    : FLAT ? (!adjusted ? '單指拖曳可以旋轉，兩指放大想看的地方' : '放大後，兩指一起拖可以移動畫面')
    : !adjusted ? '拖桌子可以移動，拖桌面的圓圈可以旋轉' : '可以繞著桌子走走看，也能再拖動調整'
  $('placeBtn').hidden = !placing; $('placeBtn').disabled = !hasHit
  $('placeBtn').textContent = floorY === null ? '正在找地板…' : block ? '這裡放不下' : '放在這裡'
  $('tools').hidden = placing || !DEBUG || FLAT; $('erase').hidden = $('draw').hidden = $('cross').hidden = true
  $('a4Btn').classList.toggle('on', mode === 'a4')
  $('a4Btn').textContent = mode === 'a4' ? '回到桌子' : 'A4 對照'
  $('a4Btn').hidden = !DEBUG; $('eraseBtn').hidden = !DEBUG || mode === 'a4'
}

// ---------- 對話 ----------
// 系統主動帶出開場句和三個主題，停留幾秒後縮成一行；使用者自己點過就不再自動縮小
const fold = (on, by) => {
  chatStay = 0; $('chat').classList.toggle('fold', on); $('chatBar').setAttribute('aria-expanded', !on); log('chat_fold', {on, by})
}
const topics = Object.entries(SCRIPT.topics).map(([name, text]) => {
  const item = document.createElement('div'), b = document.createElement('button'), more = document.createElement('div'), p = document.createElement('p')
  item.className = 'topic'; b.textContent = name; b.className = 'chev'; more.className = 'more'; p.textContent = text
  more.append(p); item.append(b, more); $('topics').append(item)
  const show = (on) => { item.classList.toggle('on', on); b.setAttribute('aria-expanded', on) }
  b.onclick = () => {                            // 一次只開一個
    const on = !item.classList.contains('on'); chatStay = 0
    for (const t of topics) t(false)
    show(on); log('chat_topic', {name, on})
  }
  show(false); return show
})
$('chatText').textContent = SCRIPT.open
$('chatBar').onclick = () => fold(!$('chat').classList.contains('fold'), 'user')
const openChat = () => {
  chatShown = true; for (const t of topics) t(false)
  fold(false, 'auto'); chatStay = CHAT_STAY * 1000; log('chat_open', {after: Math.round((Date.now() - placedAt) / 1000)}); setStatus()
}
const chatTick = (now, busy) => {                // busy：手指還在操作，等放開才出現
  if (placedAt && !chatShown && !busy && Date.now() - placedAt > CHAT_DELAY * 1000) openChat()
  // 停留的秒數只算對話真的看得到的時間
  const dt = Math.min(now - chatAt, 200); chatAt = now
  if (chatStay > 0 && !$('chat').hidden && (chatStay -= dt) <= 0) fold(true, 'auto')
}

// ---------- 擺放 ----------
const startPlacing = () => {
  placing = true; hasHit = false; block = stuck = ''; jam = false; drag = null; handles.light(null)
  target().visible = false; setStatus()
}
const place = (by) => {
  placing = false; shownAt = performance.now(); if (mode === 'table') placedAt ||= Date.now()
  const p = target().position
  log('place', {what: mode, by, x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3), camHeight: +(eye.y - p.y).toFixed(3)})
  setStatus()
}
$('placeBtn').onclick = () => { if (hasHit) place('button') }
$('bringBtn').onclick = () => { log('bring'); startPlacing() }      // 走遠了，把桌子叫到眼前

// 桌子放在 (x, z)、角度 r 會不會碰到家具；四邊各留 4 公分的感測誤差
const goal = new THREE.Vector3(), goalA4 = new THREE.Vector3(); const LOOSE = 2                            // 容許幾格誤判
let slack = LOOSE, stray = false
const hits = (x, z, r) => sensor.overlap({x, z}, r, TABLE.w - 0.08, TABLE.d - 0.08)
const free = (x, z, r) => hits(x, z, r) <= slack && !room.collides({x, z}, r, TABLE.w - 0.08, TABLE.d - 0.08)
// 找最近放得下的位置（預設 60 公分內），靠牆時會自動貼齊牆邊
const fit = (x, z, r, max = 0.6) => {
  if (free(x, z, r)) return {x, z}
  for (let d = 0.05; d < max + 0.01; d += 0.05) for (let a = 0; a < 16; a++) {
    const ux = Math.cos(a * Math.PI / 8), uz = Math.sin(a * Math.PI / 8)
    if (!free(x + ux * d, z + uz * d, r)) continue
    let lo = d - 0.05, hi = d
    for (let i = 0; i < 3; i++) { const m = (lo + hi) / 2; if (free(x + ux * m, z + uz * m, r)) hi = m; else lo = m }
    return {x: x + ux * hi, z: z + uz * hi}
  }
  return null
}
// 從現在的位置一小步一小步移到 (x, z)：碰到家具就沿著邊緣滑，不會穿牆。回傳還差多遠
const travel = (x, z, r) => {
  for (let i = 0; i < 160; i++) {
    const dx = x - goal.x, dz = z - goal.z, L = Math.hypot(dx, dz); if (L < 0.003) return 0
    const a = Math.atan2(dz, dx); let ok = false
    for (const t of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2]) {
      const st = Math.min(0.04, L) * Math.cos(t), nx = goal.x + Math.cos(a + t) * st, nz = goal.z + Math.sin(a + t) * st
      if (free(nx, nz, r)) { goal.x = nx; goal.z = nz; if (slack > LOOSE) slack = Math.max(LOOSE, hits(nx, nz, r)); ok = true; break }   // 往外移之後就不能再擠回去
    }
    if (!ok) break
  }
  return Math.hypot(x - goal.x, z - goal.z)
}

// ---------- 用手指移動和旋轉桌子 ----------
const lens = () => { const xc = renderer.xr.getCamera(); return xc.cameras?.[0] || xc }     // 真正用來畫畫面的鏡頭
const project = (p) => {                       // 空間中的點 → 螢幕座標
  const c = lens()
  v3.copy(p).applyMatrix4(inv.copy(c.matrixWorld).invert()); if (v3.z > -0.05) return null
  v3.applyMatrix4(c.projectionMatrix); return [(v3.x + 1) / 2 * innerWidth, (1 - v3.y) / 2 * innerHeight]
}
const onPlane = (cx, cy, y) => {               // 手指指到高度 y 的哪一點
  const {o, d} = rayAt(cx, cy), t = (y - o.y) / d.y; if (!(t > 0.05) || !isFinite(t)) return null
  const L = Math.hypot(d.x, d.z) * t, k = L > 5 ? 5 / L : 1
  return {x: o.x + d.x * t * k, z: o.z + d.z * t * k}
}
const ray = new THREE.Ray(), box = new THREE.Box3()
const touchTable = (cx, cy, pad, low = 0) => { // 手指有沒有按在桌子上（從高度 low 到桌面），回傳按到的點
  const {o, d} = rayAt(cx, cy); furniture.updateMatrixWorld()
  ray.set(o, d).applyMatrix4(m4.copy(furniture.matrixWorld).invert())
  box.min.set(-TABLE.w / 2 - pad, low, -TABLE.d / 2 - pad); box.max.set(TABLE.w / 2 + pad, TABLE.h + pad, TABLE.d / 2 + pad)
  const p = ray.intersectBox(box, new THREE.Vector3()); return p && p.applyMatrix4(furniture.matrixWorld)
}
const touch = $('touch')
touch.addEventListener('pointerdown', (e) => {
  if (FLAT || drag || erasing || mode !== 'table' || floorY === null || !furniture.visible) return
  const cx = e.clientX, cy = e.clientY, now = performance.now()
  const o = furniture, top = o.position.y + TABLE.h, q = eye.y > top + 0.05 && onPlane(cx, cy, top)      // 先看有沒有按在桌面的旋轉圈上
  if (q) o.worldToLocal(corner.set(q.x, top, q.z))
  const kind = q && handles.onRing(corner.x, corner.z) ? 'turn' : 'body', at = kind === 'turn' ? q : touchTable(cx, cy, 0.03) || touchTable(cx, cy, 0.1)
  if (!at) { if (!placing) shownAt = -1e9; return }
  try { touch.setPointerCapture(e.pointerId) } catch { /* 模擬的觸控不能鎖定 */ }
  if (placing) { const bad = !!block; place('touch'); jam = bad }      // 紅色時硬放：直接算放不下，移到空地才恢復
  goal.copy(o.position); slack = LOOSE
  if (!free(goal.x, goal.z, o.rotation.y)) {     // 本來就碰到東西：先退到旁邊；退不開才放寬，讓它能移出來
    const f = fit(goal.x, goal.z, o.rotation.y, 0.15)
    if (f) { goal.x = f.x; goal.z = f.z } else if (kind === 'body') slack = hits(goal.x, goal.z, o.rotation.y)
  }
  drag = {id: e.pointerId, kind, cx, cy, x0: cx, y0: cy, y: kind === 'turn' ? top : at.y, moved: false,
    from: goal.clone(), rot: o.rotation.y, off: {x: goal.x - at.x, z: goal.z - at.z}, a0: Math.atan2(at.x - goal.x, at.z - goal.z)}
  shownAt = now; handles.light(kind)
})
touch.addEventListener('pointermove', (e) => {
  if (drag?.id !== e.pointerId) return
  drag.cx = e.clientX; drag.cy = e.clientY
  if (Math.hypot(drag.cx - drag.x0, drag.cy - drag.y0) > 8) drag.moved = true
})
const dragTable = (now) => {                   // 每格更新一次：手指按著走動時，桌子也會跟著
  shownAt = now
  const p = drag.moved && onPlane(drag.cx, drag.cy, drag.y); if (!p) return
  const r = furniture.rotation.y; let left = 0
  if (drag.kind === 'body') left = travel(p.x + drag.off.x, p.z + drag.off.z, r)
  else if (Math.hypot(p.x - drag.from.x, p.z - drag.from.z) > 0.05) {
    const want = drag.rot + Math.atan2(p.x - drag.from.x, p.z - drag.from.z) - drag.a0, f = fit(drag.from.x, drag.from.z, want, 0.45)
    if (f) { furniture.rotation.y = want; goal.x = f.x; goal.z = f.z } else left = 1
  }
  const was = stuck; stuck = left > 0.12 ? (drag.kind === 'turn' ? '這裡太窄，轉不過去' : '這裡放不下，請換個位置') : ''; if (was !== stuck) setStatus()
}
const drop = (e) => {
  if (drag?.id !== e.pointerId) return
  const d = drag; drag = null; stuck = ''; handles.light(null); shownAt = performance.now()
  slack = LOOSE; const r = furniture.rotation.y, f = fit(goal.x, goal.z, r, 0.15); if (f) { goal.x = f.x; goal.z = f.z }     // 差一點就貼齊；差很多就不硬擠，由 judge 提示放不下
  if (d.moved) adjusted = true
  log('adjust', {kind: d.kind, moved: d.moved, x: +goal.x.toFixed(3), z: +goal.z.toFixed(3), deg: Math.round(r * 180 / Math.PI)}); setStatus()
}
for (const t of ['pointerup', 'pointercancel']) touch.addEventListener(t, drop)

// 放好以後手機才認出家具，發現桌子其實卡在裡面：不硬擠、不自己搬走，變紅並提示放不下。
// 四邊各讓 8 公分，還要持續 0.8 秒才算，避免感測誤差造成誤報
const judge = (now) => {
  const n = placing || mode !== 'table' || floorY === null ? 0 : sensor.overlap(goal, furniture.rotation.y, TABLE.w - 0.16, TABLE.d - 0.16, TABLE.h), want = jam ? n > 4 : n > 8
  if (want === jam) { jamAt = 0; return }
  jamAt ||= now; if (want && now - jamAt < 800) return
  jam = want; jamAt = 0; log('jam', {on: jam, cells: n}); setStatus()
}

// 桌子不在畫面裡時，告訴使用者它在哪裡，也可以叫它過來
const corner = new THREE.Vector3(), fwd = new THREE.Vector3()
const locate = (now) => {
  let out = !placing && !drag && !erasing && mode === 'table' && furniture.visible
  if (out && eye.distanceTo(furniture.position) < 5) for (let i = 0; i < 18 && out; i++) {
    const s = project(corner.set((i % 3 - 1) * TABLE.w / 2, i < 9 ? 0 : TABLE.h, (Math.floor(i / 3) % 3 - 1) * TABLE.d / 2).applyMatrix4(furniture.matrixWorld))
    if (s && s[0] > 0 && s[0] < innerWidth && s[1] > 0 && s[1] < innerHeight) out = false
  }
  if (!out) outAt = 0; else outAt ||= now
  const on = out && now - outAt > 800
  $('find').hidden = $('bringBtn').hidden = !on; if (!on) return
  const c = lens(), p = furniture.position
  fwd.set(0, 0, -1).transformDirection(c.matrixWorld); if (Math.hypot(fwd.x, fwd.z) < 0.3) fwd.set(0, 1, 0).transformDirection(c.matrixWorld)
  const dx = p.x - eye.x, dz = p.z - eye.z, a = Math.atan2(fwd.x * dz - fwd.z * dx, fwd.x * dx + fwd.z * dz) * 180 / Math.PI   // 右邊是正的
  const tall = eye.y - p.y, side = Math.abs(a) < 45 ? '前面' : Math.abs(a) > 135 ? '後面' : a > 0 ? '右邊' : '左邊'
  $('findArrow').style.transform = `rotate(${Math.round(a)}deg)`
  $('findArrow').hidden = tall < 0.05 || tall > 2.4
  $('findText').textContent = $('findArrow').hidden ? '桌子還在剛才的房間' : `桌子在${side}，約 ${Math.hypot(dx, dz).toFixed(1)} 公尺`
}
$('a4Btn').onclick = () => {
  mode = mode === 'a4' ? 'table' : 'a4'; log('mode', {mode})
  furniture.visible = mode === 'table'; a4.visible = false
  if (mode === 'a4') startPlacing(); else { placing = false; setStatus() }   // 桌子留在原位
}

// ---------- 擦掉：用手指圈出家具，後面的桌子就不畫出來 ----------
const topY = (now = performance.now()) => raised && now - raised.t < 1200 ? raised.y : null
const setEraseStatus = () => {
  const n = room.blocks.length, late = performance.now() - eraseAt > 5000
  $('status').textContent = !tracked ? '追蹤不穩，請放慢移動'
    : stroke ? '圈完就放開手指'
    : n && performance.now() - addedAt < 4000 ? '橘色後面的桌子會被擦掉，可以調高低'
    : !n && sensor.tint.count ? '橘色是手機感測到的家具，漏掉的可以自己圈'
    : topY() !== null ? (n ? '還有別的家具，也可以圈起來' : '用手指圈出家具的上緣')
    : n ? '圈好了就按「完成」'
    : late ? '抓不到高度，可以先圈，再調高低' : '把床或家具對到畫面中央的十字'
  $('placeBtn').hidden = $('tools').hidden = true
  $('erase').hidden = $('draw').hidden = $('cross').hidden = false
  $('cross').classList.toggle('on', topY() !== null)
  for (const id of ['undoBtn', 'lowBtn', 'highBtn']) $(id).disabled = !n
}
const setErase = (on) => {
  erasing = on; stroke = null; eraseAt = performance.now(); raised = null
  $('trail').setAttribute('points', ''); room.show(on); sensor.show(on)
  log('erase', {on, blocks: room.blocks.length}); setStatus()
}
const inv = new THREE.Matrix4(), v3 = new THREE.Vector3()
const rayAt = (cx, cy) => {                    // 螢幕上的點 → 從鏡頭射出去的線
  const c = lens()
  inv.copy(c.projectionMatrix).invert()
  v3.set(cx / innerWidth * 2 - 1, 1 - cy / innerHeight * 2, 0.5).applyMatrix4(inv).applyMatrix4(c.matrixWorld)
  const o = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld)
  return {o, d: v3.clone().sub(o).normalize()}
}
$('draw').addEventListener('pointerdown', (e) => {
  if (stroke || floorY === null) return
  try { $('draw').setPointerCapture(e.pointerId) } catch { /* 模擬的觸控不能鎖定，不影響圈選 */ }
  stroke = {id: e.pointerId, y: topY() ?? floorY + 0.5, found: topY() !== null, rays: [], pts: []}; addPoint(e); setStatus()
})
const addPoint = (e) => {
  const l = stroke.pts[stroke.pts.length - 1]
  if (l && Math.hypot(l[0] - e.clientX, l[1] - e.clientY) < 6) return
  stroke.pts.push([e.clientX, e.clientY]); stroke.rays.push(rayAt(e.clientX, e.clientY))
  $('trail').setAttribute('points', stroke.pts.map((p) => p.join(',')).join(' '))
}
$('draw').addEventListener('pointermove', (e) => { if (stroke?.id === e.pointerId) addPoint(e) })
const endStroke = (e) => {
  if (stroke?.id !== e.pointerId) return
  const s = stroke; stroke = null; $('trail').setAttribute('points', '')
  const ok = e.type === 'pointerup' && room.addBlock(s.rays, s.y)
  if (ok) addedAt = performance.now()
  log('block_add', {ok, found: s.found, height: +(s.y - floorY).toFixed(3), points: s.rays.length}); setStatus()
  if (!ok) $('status').textContent = '圈的範圍太小，請再圈一次'   // 下一秒會恢復一般提示
}
for (const t of ['pointerup', 'pointercancel']) $('draw').addEventListener(t, endStroke)
$('eraseBtn').onclick = () => setErase(true)
$('doneBtn').onclick = () => setErase(false)
$('undoBtn').onclick = () => { room.undo(); setStatus() }
$('lowBtn').onclick = () => room.raise(-0.05)
$('highBtn').onclick = () => room.raise(0.05)

// ---------- 每格更新 ----------
const eye = new THREE.Vector3(), m4 = new THREE.Matrix4(), pos = new THREE.Vector3(), up = new THREE.Vector3()
let frames = 0, fpsT = 0, lastLog = 0, gap = 0      // gap：手機回報的位置和畫面鏡頭最多差多少（研究者模式看）
const onFrame = (now, frame) => {
  if (frame && xr) {
    const space = renderer.xr.getReferenceSpace(), pose = space && frame.getViewerPose(space)
    const ok = !!pose
    if (ok !== tracked) { tracked = ok; log('tracking', {ok}); setStatus() }
    if (pose) {                                  // 手機位置一律用畫面實際的鏡頭。從 iPhone 截圖推測 pose.transform 有時和畫面對不起來，桌子因此被誤切、誤判樓層
      const c = lens(), e = pose.transform.position; c.matrixWorld.copy(c.matrix); eye.setFromMatrixPosition(c.matrixWorld); look.set(0, 0, -1).transformDirection(c.matrixWorld)
      gap = Math.max(gap, Math.hypot(e.x - eye.x, e.y - eye.y, e.z - eye.z))
    }
    if (pose) room.update(frame, space, floorY)
    if (hitSource && pose) { aim(frame, space, now); if (floorY !== null) sense(frame, space, now) }
    if (drag) dragTable(now)
    if (!placing && furniture.visible) furniture.position.lerp(goal, 0.45)
    furniture.updateMatrixWorld(); room.keepOut(furniture, TABLE.w + 0.04, TABLE.d + 0.04); judge(now); const bad = jam || (placing && !!block); mask.update(sensor, furniture, eye, floorY, bad); paint(placing || jam, bad || !!stuck)
    handles.fit(eye.distanceTo(furniture.position)); handles.group.visible = mode === 'table' && !erasing && eye.y > furniture.position.y + TABLE.h + 0.05 && (!placing || hasHit); handles.dim(!placing && !drag && now - shownAt > 6000)
    locate(now)
    chatTick(now, drag || placing || erasing || mode !== 'table')
    stats(now)
  } else if (viewer.on) { viewer.update(now); eye.copy(camera.position); chatTick(now, viewer.busy); stats(now) }
  renderer.render(scene, camera)
}
// 每條探測線打到的表面都記下來
const local = new THREE.Vector3()
const sense = (frame, space, now) => {
  m4.copy(lens().matrixWorld).invert(); let good = 0
  for (const s of [{src: hitSource, dir: null}, ...probes]) {
    let p; try { p = frame.getHitTestResults(s.src)[0]?.getPose(space) } catch { continue }
    if (!p) continue
    pos.set(p.transform.position?.x ?? p.transform.matrix[12], p.transform.position?.y ?? p.transform.matrix[13], p.transform.position?.z ?? p.transform.matrix[14])
    if (s.dir && local.copy(pos).applyMatrix4(m4).normalize().dot(s.dir) > 0.995) good++   // 真的往指定的方向探測
    sensor.add(eye, pos, floorY, Math.abs(p.transform.matrix[5]) < 0.6)
  }
  goodRays += (good - goodRays) * 0.05
  sensor.build(now, floorY)
}
const makeProbes = async () => {
  const Ray = window.XRRay || function (o, d) { this.origin = o; this.direction = d }
  const list = []
  for (const x of [-0.28, 0, 0.28]) for (const y of [-0.55, -0.28, 0, 0.28, 0.55]) if (x || y) list.push(new THREE.Vector3(x, y, -1).normalize())
  const got = await Promise.allSettled(list.map(async (dir) => ({dir,
    src: await xr.requestHitTestSource({space: viewerSpace, offsetRay: new Ray({x: 0, y: 0, z: 0, w: 1}, {x: dir.x, y: dir.y, z: dir.z, w: 0})})})))
  probes = got.filter((g) => g.status === 'fulfilled' && g.value.src).map((g) => g.value)
  log('probes', {ask: list.length, got: probes.length, native: !!window.XRRay})
}

// 畫面中央對到的平面：先找地板，之後只准放在地板上
const aimed = new THREE.Vector3(), look = new THREE.Vector3()
const aim = (frame, space, now) => {
  let y = null, reach = 3, first = true, was = block + hasHit + (floorY === null)
  for (const h of frame.getHitTestResults(hitSource)) {
    const p = h.getPose(space); if (!p) continue
    m4.fromArray(p.transform.matrix); up.setFromMatrixColumn(m4, 1); pos.setFromMatrixPosition(m4)
    if (first) { first = false; if (up.y < 0.9) reach = Math.hypot(pos.x - eye.x, pos.z - eye.z) - 0.35 }   // 前面是牆，桌子不要放到牆後面
    if (up.y < 0.9) continue                   // 牆面、天花板
    if (pos.distanceTo(eye) > 6) continue
    y = pos.y; break
  }
  if (erasing) {
    const had = topY(now) !== null
    if (y !== null && y > floorY + 0.1 && !stroke) raised = {y, t: now}
    if (had !== (topY(now) !== null)) setStatus()
    return
  }
  if (floorY === null) {                       // 第一步：同一個高度持續 0.7 秒就當成地板；離手機不到 90 公分的可能是床或桌子，多看 2 秒，還是一樣就接受，不要卡住
    seekAt ||= now
    if (y === null || eye.y - y < 0.3) scan = null
    else if (!scan || Math.abs(y - scan.y) > 0.05) scan = {y, t: now}
    else if (now - scan.t > (eye.y - y < 0.9 ? 2700 : 700)) { floorY = y; floorAt = now; seekAt = 0; log('floor', {drop: +(eye.y - y).toFixed(3)}) }
  } else if (!(y !== null && y < floorY - 0.08 && eye.y - y < 2.3)) lowSince = 0
  else if (!lowSince) lowSince = now
  else if (now - lowSince > 500) {             // 持續看到更低的面，表示剛才把床或桌子認成地板
    const before = floorY, p = furniture.position
    lowSince = 0; log('floor_lower', {by: +(floorY - y).toFixed(3)}); floorY = y; sensor.reset()
    // 看到的地板就在桌子旁邊，桌子才跟著降下去；走到別的樓層時桌子留在原位
    if (!placing && Math.abs(p.y - before) < 0.02 && Math.hypot(pos.x - p.x, pos.z - p.z) < 1.5) goal.y = y
  }
  // 手機的高度和記得的地板對不起來（例如走到另一層樓）：重新認地板
  const tall = floorY === null ? 1 : eye.y - floorY
  if (tall > 0.05 && tall < 2.4) oddAt = 0
  else if (!oddAt) oddAt = now
  else if (now - oddAt > 1000) {
    const back = eye.y - furniture.position.y; oddAt = 0; log('floor_odd', {tall: +tall.toFixed(2), placing})
    if (placing) { floorY = scan = null; seekAt = 0; room.reset(); sensor.reset(); target().visible = hasHit = false; block = '' }
    else if (back > 0.05 && back < 2.4) { floorY = furniture.position.y; sensor.reset() }     // 走回原本的樓層
  }
  if (floorY !== null && placing) {
    const table = mode === 'table', o = target(), g = table ? goal : goalA4
    if (y !== null) aimed.set(pos.x, floorY, pos.z)
    else {                                     // 暫時看不到地板：用已知的地板高度，桌子留在眼前不消失
      const t = look.y < -0.1 ? (floorY - eye.y) / look.y : 1e3, L = Math.hypot(look.x, look.z) || 1e-6
      const far = Math.max(0.8, Math.min(reach, 3, t * L > 3 ? 2 : t * L))
      aimed.set(eye.x + look.x / L * far, floorY, eye.z + look.z / L * far)
    }
    if (!o.visible) { o.visible = true; o.rotation.y = Math.atan2(eye.x - aimed.x, eye.z - aimed.z); o.position.copy(aimed); g.copy(aimed) }
    if (y !== null && y > floorY + 0.1) {      // 對到床上：桌子先停在旁邊，離太遠才跟過來（紅色，不能放）
      block = 'high'; if (stray || g.distanceTo(aimed) > 1) { stray = true; g.copy(aimed) }
    } else {
      stray = false
      const f = table ? fit(aimed.x, aimed.z, o.rotation.y) : aimed
      block = f ? '' : 'hit'; g.set((f || aimed).x, floorY, (f || aimed).z)
    }
    o.position.lerp(g, 0.35); hasHit = !block
  }
  if (was !== block + hasHit + (floorY === null)) { if (block) log('block', {block}); setStatus() }
}
const stats = (now) => {
  frames++
  if (now - fpsT < 1000) return
  setStatus()
  const fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now
  const s = Math.floor((performance.now() - runT) / 1000), h = target().visible ? eye.y - target().position.y : null
  if (DEBUG) $('diag').textContent = FLAT ? `第 ${VERSION} 版｜${fps} FPS｜距離 ${eye.length().toFixed(1)} 公尺｜${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `第 ${VERSION} 版｜${fps} FPS｜離地 ${h === null ? '—' : Math.round(h * 100) + ' 公分'}｜${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}｜探測 ${1 + Math.round(goodRays)} 線 ${sensor.tint.count} 格｜位置差 ${Math.round(gap * 100)} 公分`
  if (now - lastLog > 10000) { lastLog = now; log('perf', {fps, ...room.seen, rays: 1 + Math.round(goodRays), cells: sensor.tint.count, camHeight: h === null ? null : +h.toFixed(3), placing}) }
}

// ---------- 開始與結束 ----------
const fresh = () => { runT = performance.now(); placedAt = chatStay = 0; chatShown = adjusted = false }      // 每次開始都重新計時
// 三維版：桌子直接出現在畫面中間，從這時候開始算對話的秒數
const viewer = new Viewer(camera, table, $('touch'), $('intro'), (kind) => {
  adjusted = true; log('view', {kind, deg: Math.round(viewer.want.yaw * 180 / Math.PI), tilt: Math.round(viewer.want.tilt * 180 / Math.PI), dist: +viewer.want.dist.toFixed(2), at: viewer.want.at.toArray().map((v) => +v.toFixed(2))}); setStatus()
})
const start3d = () => {
  fresh(); placing = false; floorY = 0; furniture.visible = true; placedAt = Date.now()
  $('start').hidden = true; $('overlay').hidden = false; viewer.start(); setStatus(); log('3d_started', {w: innerWidth, h: innerHeight})
}
const clip = `https://appclip.needle.tools/ar?url=${encodeURIComponent(location.href)}`
const start = async () => {
  $('startMsg').textContent = ''; $('startBtn').disabled = true
  try {
    $('overlay').hidden = false
    xr = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay', 'plane-detection', 'mesh-detection'], domOverlay: {root: $('overlay')},
    })
    xr.addEventListener('end', onEnd)
    await renderer.xr.setSession(xr)
    renderer.xr.getReferenceSpace().addEventListener?.('reset', () => {   // 手機換了一套座標：原本的位置不能再用
      log('reset'); mode = 'table'; a4.visible = false; erasing = false; floorY = scan = null; room.reset(); sensor.reset(); sensor.show(false); startPlacing(); hint('位置跑掉了，請重新擺放', 4000)
    })
    viewerSpace = await xr.requestReferenceSpace('viewer')
    hitSource = await xr.requestHitTestSource({space: viewerSpace}); probes = []; goodRays = 0
    makeProbes().catch((e) => log('error', {msg: 'probes: ' + e.message}))
    document.documentElement.classList.add('xr'); $('start').hidden = true
    fresh(); seekAt = gap = 0; mode = 'table'; noteTill = oddAt = 0; slack = LOOSE; erasing = false; floorY = scan = null; room.reset(); sensor.reset(); sensor.show(false); startPlacing()
    log('ar_started', {overlay: xr.domOverlayState?.type || null, blend: xr.environmentBlendMode || null})
  } catch (e) {
    log('error', {msg: 'start: ' + (e?.message || e)})
    if (xr) xr.end().catch(() => {}); else onEnd()
    $('startMsg').textContent = '沒辦法開啟 AR。請確認有允許使用相機，再試一次。'
  }
}
const onEnd = () => {
  log(FLAT ? '3d_ended' : 'ar_ended'); viewer.stop(); for (const s of [hitSource, ...probes.map((p) => p.src)]) s?.cancel?.()
  hitSource = null; probes = []; xr = null
  furniture.visible = a4.visible = false; $('chat').hidden = true
  document.documentElement.classList.remove('xr')
  $('overlay').hidden = true; $('start').hidden = false; $('startBtn').disabled = false
}
$('exitBtn').onclick = () => { if (FLAT) onEnd(); else xr?.end() }
document.addEventListener('visibilitychange', () => log('visibility', {state: document.visibilityState}))
addEventListener('resize', () => { if (!xr) { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight) } })
renderer.setAnimationLoop(onFrame)
if (DEBUG) window.dbg = {room, sensor, mask, handles, viewer, furniture, goal, rayAt, project, renderer}
$('ver').textContent = `測試版 第 ${VERSION} 版`

const setup = async () => {
  const b = $('startBtn')
  $('startTitle').textContent = FLAT ? '在螢幕上看這張桌子' : '在你的空間看這張桌子'
  $('startText').textContent = FLAT ? '可以用手指轉動，從各個角度看。' : '請站在光線充足的地方，旁邊留一塊空的地板。'
  document.documentElement.classList.toggle('flat', FLAT)
  if (FLAT) { b.textContent = '開始'; b.onclick = start3d; b.disabled = false; return }
  const ok = await Promise.resolve(navigator.xr?.isSessionSupported('immersive-ar')).catch(() => false)
  log('support', {ok: !!ok, ua: navigator.userAgent})
  if (ok) { b.textContent = '開啟 AR'; b.onclick = start; b.disabled = false }
  else if (/iPhone|iPad/.test(navigator.userAgent)) { b.textContent = '開啟 AR'; b.onclick = () => { log('to_clip'); location.href = clip }; b.disabled = false }
  else b.textContent = '請用 iPhone 開啟'
}
setup()
