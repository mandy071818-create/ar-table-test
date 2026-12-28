import * as THREE from 'three'
import {TABLE, makeTable, makeA4} from './furniture.js?v=5'
import {Room} from './room.js?v=5'
import {Sensor} from './sense.js?v=5'

// ---------- 可調整的設定 ----------
const params = new URLSearchParams(location.search)
const CHAT_DELAY = Number(params.get('delay') ?? 8)   // 放好桌子後幾秒，對話自動出現
const SCRIPT = {                                      // 測試用的替代腳本，不是正式內容
  open: '這張桌子寬 120 公分、深 60 公分、高 74 公分，桌面為橡木貼皮。',
  replies: {
    '材質怎麼樣？': '桌面是橡木貼皮，桌腳是實木，表面為霧面塗裝。',
    '還需要多少空間？': '椅子後方一般會再預留約 75 公分，方便拉開與走動。',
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

// 桌子和它的影子放在同一組：影子貼在桌腳的地面上
const furniture = new THREE.Group(), table = makeTable()
const sun = new THREE.DirectionalLight(0xffffff, 1.6)
sun.position.set(1.2, 4, 1.5); sun.castShadow = true
sun.shadow.mapSize.set(1024, 1024); sun.shadow.radius = 6
Object.assign(sun.shadow.camera, {left: -1.5, right: 1.5, top: 1.5, bottom: -1.5, near: 0.5, far: 8})
const shade = new THREE.Mesh(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({opacity: 0.28}))
shade.receiveShadow = true
furniture.add(table, shade, sun, sun.target); furniture.visible = false
const a4 = makeA4(); a4.visible = false
scene.add(furniture, a4)
const room = new Room(scene), sensor = new Sensor(scene, room.mat, room.tint)

const setGhost = (on) => table.traverse((o) => {   // 還沒放下時半透明
  if (o.material) { o.material.transparent = on; o.material.opacity = on ? 0.6 : 1; o.material.needsUpdate = true }
})

// ---------- 狀態 ----------
let xr = null, hitSource = null, viewerSpace = null
let mode = 'table'            // table 或 a4
let placing = true            // 物件跟著畫面中央移動，按「放在這裡」才固定
let probes = [], goodRays = 0, floorAt = 0        // 往不同方向的探測線
let floorY = null, lowSince = 0, scan = null    // 地板高度；第一步先對著腳邊的地板找出來
let erasing = false, eraseAt = 0, raised = null, stroke = null, addedAt = -1e9   // 「擦掉」模式：圈出會擋住桌子的家具
let hasHit = false, block = '', validAt = 0, tracked = true, chatShown = false, placedAt = 0, runT = 0
const target = () => (mode === 'a4' ? a4 : furniture)

const setStatus = () => {
  if (erasing) return setEraseStatus()
  $('status').textContent = !tracked ? '追蹤不穩，請放慢移動'
    : floorY === null ? (block === 'high' ? '這裡太高了，請對著腳邊的地板' : '先對著腳邊的地板，慢慢移動手機')
    : placing && block === 'high' ? '這裡有床或家具，請移到空的地板'
    : placing && block === 'hit' ? '桌子會碰到旁邊的家具，請移開一點'
    : placing && performance.now() - floorAt < 5000 ? '慢慢掃過四周，讓手機認識家具'
    : placing && !hasHit ? '慢慢移動手機，對著空的地板'
    : placing ? (mode === 'a4' ? '把橘框移到想放的位置' : '把桌子移到想放的位置')
    : mode === 'a4' ? '把真的 A4 紙放進橘框裡比對' : '可以繞著桌子走走看'
  $('placeBtn').hidden = !placing; $('placeBtn').disabled = !hasHit
  $('tools').hidden = placing; $('erase').hidden = $('draw').hidden = $('cross').hidden = true
  $('a4Btn').classList.toggle('on', mode === 'a4')
  $('a4Btn').textContent = mode === 'a4' ? '回到桌子' : 'A4 對照'
  $('chatBtn').hidden = $('eraseBtn').hidden = mode === 'a4'
}

// ---------- 對話 ----------
const say = (text, me) => {
  const d = document.createElement('div'); d.className = me ? 'msg me' : 'msg'; d.textContent = text
  $('msgs').append(d); $('msgs').scrollTop = 1e6
}
const openChat = (by) => {
  $('chat').hidden = false; log('chat_open', {by})
  if (chatShown) return
  chatShown = true; say(SCRIPT.open)
  for (const [q, a] of Object.entries(SCRIPT.replies)) {
    const b = document.createElement('button'); b.textContent = q
    b.onclick = () => { b.remove(); say(q, true); log('chat_reply', {q}); setTimeout(() => say(a), 700) }
    $('replies').append(b)
  }
}
$('chatBtn').onclick = () => { if ($('chat').hidden) openChat('user'); else $('chat').hidden = true }
$('chatClose').onclick = () => { $('chat').hidden = true }

// ---------- 擺放 ----------
const startPlacing = () => { placing = true; hasHit = false; block = ''; target().visible = false; $('chat').hidden = true; if (mode === 'table') setGhost(true); setStatus() }
$('placeBtn').onclick = () => {
  if (!hasHit) return
  placing = false; if (mode === 'table') { setGhost(false); placedAt ||= Date.now() }
  const p = target().position
  log('place', {what: mode, x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3), camHeight: +(eye.y - p.y).toFixed(3)})
  setStatus()
}
$('moveBtn').onclick = () => { log('move', {what: mode}); startPlacing() }
$('turnBtn').onclick = () => { target().rotation.y += Math.PI / 12 }     // 每次 15 度
$('a4Btn').onclick = () => {
  mode = mode === 'a4' ? 'table' : 'a4'; log('mode', {mode})
  $('chat').hidden = true; furniture.visible = mode === 'table'; a4.visible = false
  if (mode === 'a4') startPlacing(); else { placing = false; setStatus() }   // 桌子留在原位
}

// ---------- 擦掉：用手指圈出家具，後面的桌子就不畫出來 ----------
const topY = (now = performance.now()) => raised && now - raised.t < 1200 ? raised.y : null
const setEraseStatus = () => {
  const n = room.blocks.length, late = performance.now() - eraseAt > 5000
  $('status').textContent = !tracked ? '追蹤不穩，請放慢移動'
    : stroke ? '圈完就放開手指'
    : n && performance.now() - addedAt < 4000 ? '橘色後面的桌子會被擦掉，可以調高低'
    : !n && sensor.mesh.count ? '橘色是手機感測到的家具，漏掉的可以自己圈'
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
  $('trail').setAttribute('points', ''); $('chat').hidden = true; room.show(on); sensor.show(on)
  log('erase', {on, blocks: room.blocks.length}); setStatus()
}
const inv = new THREE.Matrix4(), v3 = new THREE.Vector3()
const rayAt = (cx, cy) => {                    // 螢幕上的點 → 從鏡頭射出去的線
  const xc = renderer.xr.getCamera(), c = xc.cameras?.[0] || xc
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
let frames = 0, fpsT = 0, lastLog = 0
const onFrame = (now, frame) => {
  if (frame && xr) {
    const space = renderer.xr.getReferenceSpace(), pose = space && frame.getViewerPose(space)
    const ok = !!pose
    if (ok !== tracked) { tracked = ok; log('tracking', {ok}); setStatus() }
    if (pose) { const e = pose.transform.position; eye.set(e.x, e.y, e.z) }
    if (pose) room.update(frame, space, floorY)
    if (hitSource && pose) { aim(frame, space, now); if (floorY !== null) sense(frame, space, pose, now) }
    if (placedAt && !chatShown && !placing && !erasing && mode === 'table' && Date.now() - placedAt > CHAT_DELAY * 1000) openChat('auto')
    stats(now)
  }
  renderer.render(scene, camera)
}
// 每條探測線打到的表面都記下來
const local = new THREE.Vector3()
const sense = (frame, space, pose, now) => {
  m4.fromArray(pose.transform.matrix).invert(); let good = 0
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
const aim = (frame, space, now) => {
  let y = null, was = block + hasHit + (floorY === null)
  for (const h of frame.getHitTestResults(hitSource)) {
    const p = h.getPose(space); if (!p) continue
    m4.fromArray(p.transform.matrix); up.setFromMatrixColumn(m4, 1); if (up.y < 0.9) continue   // 牆面、天花板
    pos.setFromMatrixPosition(m4); if (pos.distanceTo(eye) > 6) continue
    y = pos.y; break
  }
  if (erasing) {
    const had = topY(now) !== null
    if (y !== null && y > floorY + 0.1 && !stroke) raised = {y, t: now}
    if (had !== (topY(now) !== null)) setStatus()
    return
  }
  if (floorY === null) {                       // 第一步：同一個高度持續 0.7 秒，而且比手機低 90 公分以上
    block = y !== null && eye.y - y < 0.9 ? 'high' : ''
    if (y === null || block) scan = null
    else if (!scan || Math.abs(y - scan.y) > 0.05) scan = {y, t: now}
    else if (now - scan.t > 700) { floorY = y; floorAt = now; log('floor', {drop: +(eye.y - y).toFixed(3)}) }
  } else if (!(y !== null && y < floorY - 0.08 && eye.y - y < 2.3)) lowSince = 0
  else if (!lowSince) lowSince = now
  else if (now - lowSince > 500) {             // 持續看到更低的面，表示剛才把床或桌子認成地板
    lowSince = 0; log('floor_lower', {by: +(floorY - y).toFixed(3)}); floorY = y; sensor.reset()
    if (!placing) { startPlacing(); was = null }   // 強制更新按鈕狀態
  }
  if (floorY !== null && placing) {
    const o = target()
    if (y !== null && y > floorY + 0.1) block = 'high'
    else if (y !== null) {
      pos.y = floorY
      if (!o.visible) { o.visible = true; o.rotation.y = Math.atan2(eye.x - pos.x, eye.z - pos.z); o.position.copy(pos) }
      else o.position.lerp(pos, 0.35)
      validAt = now
      block = mode === 'table' && (room.collides(o.position, o.rotation.y, TABLE.w, TABLE.d) || sensor.overlap(o.position, o.rotation.y, TABLE.w, TABLE.d) > 4) ? 'hit' : ''
    }
    hasHit = !block && o.visible && now - validAt < 600
  }
  if (was !== block + hasHit + (floorY === null)) { if (block) log('block', {block}); setStatus() }
}
const stats = (now) => {
  frames++
  if (now - fpsT < 1000) return
  if (erasing) setStatus()
  const fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now
  const s = Math.floor((performance.now() - runT) / 1000), h = target().visible ? eye.y - target().position.y : null
  $('diag').textContent = `第 5 版｜${fps} FPS｜離地 ${h === null ? '—' : Math.round(h * 100) + ' 公分'}｜${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}｜探測 ${1 + Math.round(goodRays)} 線 ${sensor.mesh.count} 格`
  if (now - lastLog > 10000) { lastLog = now; log('perf', {fps, ...room.seen, rays: 1 + Math.round(goodRays), cells: sensor.mesh.count, camHeight: h === null ? null : +h.toFixed(3), placing}) }
}

// ---------- 開始與結束 ----------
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
      log('reset'); mode = 'table'; a4.visible = false; erasing = false; floorY = scan = null; room.reset(); sensor.reset(); sensor.show(false); startPlacing(); $('status').textContent = '位置跑掉了，請重新擺放'
    })
    viewerSpace = await xr.requestReferenceSpace('viewer')
    hitSource = await xr.requestHitTestSource({space: viewerSpace}); probes = []; goodRays = 0
    makeProbes().catch((e) => log('error', {msg: 'probes: ' + e.message}))
    document.documentElement.classList.add('xr'); $('start').hidden = true
    runT = performance.now(); mode = 'table'; placedAt = 0; erasing = false; floorY = scan = null; room.reset(); sensor.reset(); sensor.show(false); startPlacing()
    log('ar_started', {overlay: xr.domOverlayState?.type || null, blend: xr.environmentBlendMode || null})
  } catch (e) {
    log('error', {msg: 'start: ' + (e?.message || e)})
    if (xr) xr.end().catch(() => {}); else onEnd()
    $('startMsg').textContent = '沒辦法開啟 AR。請確認有允許使用相機，再試一次。'
  }
}
const onEnd = () => {
  log('ar_ended'); for (const s of [hitSource, ...probes.map((p) => p.src)]) s?.cancel?.()
  hitSource = null; probes = []; xr = null
  furniture.visible = a4.visible = false; $('chat').hidden = true
  document.documentElement.classList.remove('xr')
  $('overlay').hidden = true; $('start').hidden = false; $('startBtn').disabled = false
}
$('exitBtn').onclick = () => xr?.end()
document.addEventListener('visibilitychange', () => log('visibility', {state: document.visibilityState}))
addEventListener('resize', () => { if (!xr) { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight) } })
renderer.setAnimationLoop(onFrame)
if (params.has('debug')) window.dbg = {room, sensor, rayAt, renderer}

const setup = async () => {
  const b = $('startBtn')
  const ok = await Promise.resolve(navigator.xr?.isSessionSupported('immersive-ar')).catch(() => false)
  log('support', {ok: !!ok, ua: navigator.userAgent})
  if (ok) { b.textContent = '開啟 AR'; b.onclick = start; b.disabled = false }
  else if (/iPhone|iPad/.test(navigator.userAgent)) { b.textContent = '開啟 AR'; b.onclick = () => { log('to_clip'); location.href = clip }; b.disabled = false }
  else b.textContent = '請用 iPhone 開啟'
}
setup()
