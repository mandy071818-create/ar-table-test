import * as THREE from 'three'
import {makeTable, makeA4} from './furniture.js'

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

const setGhost = (on) => table.traverse((o) => {   // 還沒放下時半透明
  if (o.material) { o.material.transparent = on; o.material.opacity = on ? 0.6 : 1; o.material.needsUpdate = true }
})

// ---------- 狀態 ----------
let xr = null, hitSource = null, viewerSpace = null
let mode = 'table'            // table 或 a4
let placing = true            // 物件跟著畫面中央移動，按「放在這裡」才固定
let hasHit = false, tracked = true, chatShown = false, placedAt = 0, runT = 0
const target = () => (mode === 'a4' ? a4 : furniture)

const setStatus = () => {
  $('status').textContent = !tracked ? '追蹤不穩，請放慢移動'
    : placing && !hasHit ? '對著地板，慢慢左右移動手機'
    : placing ? (mode === 'a4' ? '把橘框移到想放的位置' : '把桌子移到想放的位置')
    : mode === 'a4' ? '把真的 A4 紙放進橘框裡比對' : '可以繞著桌子走走看'
  $('placeBtn').hidden = !placing; $('placeBtn').disabled = !hasHit
  $('tools').hidden = placing
  $('a4Btn').classList.toggle('on', mode === 'a4')
  $('a4Btn').textContent = mode === 'a4' ? '回到桌子' : 'A4 對照'
  $('chatBtn').hidden = mode === 'a4'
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
const startPlacing = () => { placing = true; hasHit = false; target().visible = false; $('chat').hidden = true; if (mode === 'table') setGhost(true); setStatus() }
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

// ---------- 每格更新 ----------
const eye = new THREE.Vector3(), m4 = new THREE.Matrix4(), pos = new THREE.Vector3(), up = new THREE.Vector3()
let frames = 0, fpsT = 0, lastLog = 0
const onFrame = (now, frame) => {
  if (frame && xr) {
    const space = renderer.xr.getReferenceSpace(), pose = space && frame.getViewerPose(space)
    const ok = !!pose
    if (ok !== tracked) { tracked = ok; log('tracking', {ok}); setStatus() }
    if (pose) { const e = pose.transform.position; eye.set(e.x, e.y, e.z) }
    if (placing && hitSource && pose) follow(frame, space)
    if (placedAt && !chatShown && !placing && mode === 'table' && Date.now() - placedAt > CHAT_DELAY * 1000) openChat('auto')
    stats(now)
  }
  renderer.render(scene, camera)
}
const follow = (frame, space) => {
  let found = false
  for (const h of frame.getHitTestResults(hitSource)) {
    const p = h.getPose(space); if (!p) continue
    m4.fromArray(p.transform.matrix); pos.setFromMatrixPosition(m4); up.setFromMatrixColumn(m4, 1)
    // 只接受朝上的平面，而且要比手機低 40 公分以上，避免放到牆上或天花板
    if (up.y < 0.9 || eye.y - pos.y < 0.4 || pos.distanceTo(eye) > 6) continue
    const o = target()
    if (!o.visible) { o.visible = true; o.rotation.y = Math.atan2(eye.x - pos.x, eye.z - pos.z); o.position.copy(pos) }
    else o.position.lerp(pos, 0.35)
    found = true; break
  }
  if (found && !hasHit) { hasHit = true; log('hit'); setStatus() }
}
const stats = (now) => {
  frames++
  if (now - fpsT < 1000) return
  const fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now
  const s = Math.floor((performance.now() - runT) / 1000), h = target().visible ? eye.y - target().position.y : null
  $('diag').textContent = `${fps} FPS｜手機離地 ${h === null ? '—' : Math.round(h * 100) + ' 公分'}｜${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  if (now - lastLog > 10000) { lastLog = now; log('perf', {fps, camHeight: h === null ? null : +h.toFixed(3), placing}) }
}

// ---------- 開始與結束 ----------
const clip = `https://appclip.needle.tools/ar?url=${encodeURIComponent(location.href)}`
const start = async () => {
  $('startMsg').textContent = ''; $('startBtn').disabled = true
  try {
    $('overlay').hidden = false
    xr = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay'], domOverlay: {root: $('overlay')},
    })
    xr.addEventListener('end', onEnd)
    await renderer.xr.setSession(xr)
    renderer.xr.getReferenceSpace().addEventListener?.('reset', () => {   // 手機換了一套座標：原本的位置不能再用
      log('reset'); mode = 'table'; a4.visible = false; startPlacing(); $('status').textContent = '位置跑掉了，請重新擺放'
    })
    viewerSpace = await xr.requestReferenceSpace('viewer')
    hitSource = await xr.requestHitTestSource({space: viewerSpace})
    document.documentElement.classList.add('xr'); $('start').hidden = true
    runT = performance.now(); mode = 'table'; placedAt = 0; startPlacing()
    log('ar_started', {overlay: xr.domOverlayState?.type || null, blend: xr.environmentBlendMode || null})
  } catch (e) {
    log('error', {msg: 'start: ' + (e?.message || e)})
    if (xr) xr.end().catch(() => {}); else onEnd()
    $('startMsg').textContent = '沒辦法開啟 AR。請確認有允許使用相機，再試一次。'
  }
}
const onEnd = () => {
  log('ar_ended'); hitSource?.cancel?.(); hitSource = null; xr = null
  furniture.visible = a4.visible = false; $('chat').hidden = true
  document.documentElement.classList.remove('xr')
  $('overlay').hidden = true; $('start').hidden = false; $('startBtn').disabled = false
}
$('exitBtn').onclick = () => xr?.end()
document.addEventListener('visibilitychange', () => log('visibility', {state: document.visibilityState}))
addEventListener('resize', () => { if (!xr) { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight) } })
renderer.setAnimationLoop(onFrame)

const setup = async () => {
  const b = $('startBtn')
  const ok = await Promise.resolve(navigator.xr?.isSessionSupported('immersive-ar')).catch(() => false)
  log('support', {ok: !!ok, ua: navigator.userAgent})
  if (ok) { b.textContent = '開啟 AR'; b.onclick = start; b.disabled = false }
  else if (/iPhone|iPad/.test(navigator.userAgent)) { b.textContent = '開啟 AR'; b.onclick = () => { log('to_clip'); location.href = clip }; b.disabled = false }
  else b.textContent = '請用 iPhone 開啟'
}
setup()
