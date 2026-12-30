// MindSheet v2.21 — презентация (демонстрация по шагам, N2).
// MindSheet v2.22 — плюс Pitch-слайды по ветвям (V1).
//
// Движок уже несёт плагин demonstrate: enter(), exit(), prev(), next(),
// jump(i), isInDemonstrate; сам слушает ←/→/Esc и шлёт exit_demonstrate /
// demonstrate_jump. Беда движка: enter() зовёт устаревший
// requestFullScreen (заглавная S) и ждёт fullscreenchange — в современном
// Chromium/Electron его нет, поэтому _enter() не запускается.
// Здесь: вызываем enter(); если за ~150 мс демонстрация не началась —
// запускаем _enter() напрямую (без fullscreen), UI всё равно скрываем
// классом html.is-presenting. Выход — Esc (плагин) → exit_demonstrate.
//
// V1 (Pitch): кнопка «Слайды» (#btn-pitch-dock) — слайды = ветви 1-го уровня
// (root.children). Вход: html.is-presenting + html.is-pitch; GO_TARGET_NODE
// на ветвь, всё вне её поддерева гаснет (.prism-dim на node.group.node),
// подсказка #pitch-hint «Слайд i/n · ← → · Esc». ←/→ — другая ветвь,
// Esc — выход (классы сняты, UI вернулся). Демонстрацию (2.21, ▶) не трогаем.
//
// Публичный API (проверка и отладка):
//   window.__present = initPresent(mm, { toast })
//   .enter() / .exit() / .toggle() / .isPresenting() / .available()
//   .pitch = { enter, exit, toggle, isOn, next, prev, index, count, slideUids,
//              dimCount, go }

let mm = null
let toast = () => {}
let btn = null
let hint = null
let available = false
let starting = false

/* ── 2.22 (V1): Pitch-слайды ── */
let btnPitch = null
let pitchHint = null
let pitchCaption = null
let pitchOn = false
let pitchIndex = 0
let pitchSlides = []
let pitchRaf = 0
let pitchTweening = false

function applyOn () {
  document.documentElement.classList.add('is-presenting')
  if (hint) {
    hint.textContent = '← → — шаги · Esc — выход'
    hint.hidden = false
  }
  if (btn) {
    btn.classList.add('is-active')
    btn.setAttribute('aria-pressed', 'true')
  }
  syncOverlays()
}

function applyOff () {
  document.documentElement.classList.remove('is-presenting')
  if (hint) hint.hidden = true
  if (btn) {
    btn.classList.remove('is-active')
    btn.setAttribute('aria-pressed', 'false')
  }
  syncOverlays()
}

function syncOverlays () {
  try { if (window.__extras && typeof window.__extras.sync === 'function') window.__extras.sync() } catch (_) {}
  try { if (window.__notes && typeof window.__notes.sync === 'function') window.__notes.sync() } catch (_) {}
  try { if (window.__tasks && typeof window.__tasks.sync === 'function') window.__tasks.sync() } catch (_) {}
}

function isPresenting () {
  return !!(mm && mm.demonstrate && mm.demonstrate.isInDemonstrate)
}

function exitPresent () {
  if (!mm || !mm.demonstrate) return false
  try { mm.demonstrate.exit() } catch (_) {}
  applyOff()
  return true
}

/* 2.24: чат — хром интерфейса, в презентации ему не место; закрываем до
   входа, чтобы после выхода фокус не остался в скрытом поле ввода. */
function closeChatForView () {
  try {
    if (window.__aiChat && typeof window.__aiChat.isOpen === 'function' && window.__aiChat.isOpen()) {
      window.__aiChat.close('view')
    }
  } catch (_) {}
}

function enterPresent () {
  if (!mm || !mm.demonstrate || !available) return false
  const d = mm.demonstrate
  if (d.isInDemonstrate) { exitPresent(); return true }
  if (pitchOn) exitPitch()
  closeChatForView()
  if (starting) return true
  starting = true

  try { d.enter() } catch (err) {
    starting = false
    applyOff()
    toast('Презентация недоступна')
    return false
  }

  /* Устаревшего requestFullScreen (заглавная S) в Chromium/Electron нет —
     тогда enter() молча ничего не делает. Запускаем _enter() сразу, без
     полноэкранного режима. Если устаревший API всё же есть — ждём
     fullscreenchange до ~800 мс, затем запасной _enter(). */
  const el = mm.el || document.documentElement
  const hasLegacy = typeof el.requestFullScreen === 'function' ||
    typeof el.webkitRequestFullScreen === 'function'
  const fallback = (afterMs) => {
    try { if (typeof d._enter === 'function') d._enter() } catch (_) {}
    setTimeout(() => {
      starting = false
      if (d.isInDemonstrate) applyOn()
      else { applyOff(); toast('Презентация недоступна') }
    }, afterMs == null ? 120 : afterMs)
  }
  if (!hasLegacy) {
    fallback(100)
    return true
  }
  const waitStart = (tries) => {
    if (d.isInDemonstrate) { starting = false; applyOn(); return }
    if (tries <= 0) { fallback(120); return }
    setTimeout(() => waitStart(tries - 1), 50)
  }
  waitStart(document.fullscreenElement === mm.el ? 16 : 12)
  return true
}

function togglePresent () {
  return isPresenting() ? exitPresent() : enterPresent()
}

/* ───────────────────────── 2.22 (V1) + 2.23: Pitch ─────────────────────────
   2.23 (V1): модель слайдов = титульный (корень) + ветви 1-го уровня;
   подпись #pitch-caption, tween камеры ~300 мс, Home/End/Space. */

function plainText (data) {
  const raw = data && data.text != null ? String(data.text) : ''
  if (!raw) return ''
  if (data && data.richText === false) return raw
  if (raw.indexOf('<') === -1 && raw.indexOf('&') === -1) return raw
  const d = document.createElement('div')
  d.innerHTML = raw
  return (d.textContent || '').replace(/\s+/g, ' ').trim()
}

function noteText (data) {
  const raw = data && data.note != null ? String(data.note) : ''
  if (!raw) return ''
  if (raw.indexOf('<') === -1 && raw.indexOf('&') === -1) return raw.replace(/\s+/g, ' ').trim()
  const d = document.createElement('div')
  d.innerHTML = raw
  return (d.textContent || '').replace(/\s+/g, ' ').trim()
}

function plural (n, one, few, many) {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return many
  if (b > 1 && b < 5) return few
  if (b === 1) return one
  return many
}

function liveNodes () {
  const out = []
  const rt = mm && mm.renderer && mm.renderer.renderTree
  if (!rt) return out
  const walk = n => {
    if (n && n._node) out.push(n._node)
    ;(n && n.children || []).forEach(walk)
  }
  try { walk(rt) } catch (_) {}
  return out
}

function pitchTree () {
  try { return mm && typeof mm.getData === 'function' ? mm.getData(false) : null } catch (_) { return null }
}

function subtreeUids (rootUid) {
  const uids = new Set()
  const tree = pitchTree()
  const find = n => {
    if (!n) return null
    if (n.data && String(n.data.uid) === String(rootUid)) return n
    const kids = n.children || []
    for (let i = 0; i < kids.length; i++) {
      const f = find(kids[i])
      if (f) return f
    }
    return null
  }
  const top = find(tree)
  if (!top) return uids
  const collect = n => {
    if (!n) return
    if (n.data && n.data.uid != null) uids.add(String(n.data.uid))
    ;(n.children || []).forEach(collect)
  }
  collect(top)
  return uids
}

function clearPitchDim () {
  liveNodes().forEach(n => {
    if (n.group && n.group.node) n.group.node.classList.remove('prism-dim')
  })
}

/** Затемнить всё вне поддерева текущего слайда; вернуть число погашенных. */
function applyPitchDim () {
  if (!pitchOn || !pitchSlides.length) return 0
  const slide = pitchSlides[pitchIndex]
  if (!slide) return 0
  const keep = subtreeUids(slide.uid)
  let dim = 0
  liveNodes().forEach(n => {
    const g = n.group && n.group.node
    if (!g) return
    const inSlide = keep.has(String(n.uid))
    g.classList.toggle('prism-dim', !inSlide)
    if (!inSlide) dim++
  })
  return dim
}

/** Слайды: [{ uid, isRoot, title, sub }] — корень первым. */
function refreshSlides () {
  const tree = pitchTree()
  const list = []
  if (tree && tree.data && tree.data.uid != null) {
    list.push({
      uid: String(tree.data.uid),
      isRoot: true,
      title: plainText(tree.data) || 'Карта',
      kids: (tree.children || []).length,
      note: noteText(tree.data)
    })
  }
  ;((tree && tree.children) || []).forEach(c => {
    if (!c || !c.data || c.data.uid == null) return
    list.push({
      uid: String(c.data.uid),
      isRoot: false,
      title: plainText(c.data) || 'Без названия',
      kids: (c.children || []).length,
      note: noteText(c.data)
    })
  })
  pitchSlides = list.map(s => {
    let sub = ''
    if (s.isRoot) {
      sub = 'Карта · ' + s.kids + ' ' + plural(s.kids, 'ветвь', 'ветви', 'ветвей')
    } else if (s.kids > 0) {
      sub = s.kids + ' ' + plural(s.kids, 'подтема', 'подтемы', 'подтем')
    } else {
      sub = s.note ? s.note.slice(0, 120) : 'Ветвь карты'
    }
    return { uid: s.uid, isRoot: s.isRoot, title: s.title, sub }
  })
  if (!pitchSlides.length) pitchIndex = 0
  else if (pitchIndex >= pitchSlides.length) pitchIndex = pitchSlides.length - 1
  return pitchSlides
}

/* ── tween камеры: 300 мс, ease-in-out; reduced-motion → сразу ── */

function snapView () {
  const v = mm && mm.view
  if (!v) return null
  const num = k => (Number.isFinite(v[k]) ? v[k] : 0)
  return { x: num('x'), y: num('y'), scale: num('scale') || 1 }
}

function applyView (s) {
  const v = mm && mm.view
  if (!v || !s) return false
  v.x = s.x
  v.y = s.y
  v.scale = s.scale
  try {
    if (typeof v.transform === 'function') v.transform()
  } catch (_) { return false }
  return true
}

function cancelPitchTween () {
  if (pitchRaf) {
    try { cancelAnimationFrame(pitchRaf) } catch (_) {}
    pitchRaf = 0
  }
  pitchTweening = false
}

function reducedMotion () {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) } catch (_) { return false }
}

/** Плавно ведём камеру from → to; возвращает true, если твин запущен. */
function tweenView (from, to) {
  if (!from || !to) return false
  const v = mm && mm.view
  if (!v || typeof v.transform !== 'function') return false
  if (reducedMotion()) return false
  const dur = 300
  const ease = t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2)
  let t0 = 0
  pitchTweening = true
  applyView(from)
  const step = now => {
    if (!pitchOn) { cancelPitchTween(); return }
    if (!t0) t0 = now
    const p = Math.min(1, (now - t0) / dur)
    const e = ease(p)
    applyView({
      x: from.x + (to.x - from.x) * e,
      y: from.y + (to.y - from.y) * e,
      scale: from.scale + (to.scale - from.scale) * e
    })
    if (p < 1) {
      pitchRaf = requestAnimationFrame(step)
    } else {
      pitchRaf = 0
      pitchTweening = false
      applyView(to)
    }
  }
  pitchRaf = requestAnimationFrame(step)
  return true
}

function updateCaption () {
  if (!pitchCaption) return
  if (!pitchOn || !pitchSlides.length) {
    pitchCaption.hidden = true
    pitchCaption.classList.remove('is-on')
    return
  }
  const slide = pitchSlides[pitchIndex]
  const kicker = pitchCaption.querySelector('.pitch-caption-kicker')
  const title = pitchCaption.querySelector('.pitch-caption-title')
  const sub = pitchCaption.querySelector('.pitch-caption-sub')
  if (kicker) kicker.textContent = 'Слайд ' + (pitchIndex + 1) + ' / ' + pitchSlides.length
  if (title) title.textContent = slide.title
  if (sub) sub.textContent = slide.sub
  if (pitchCaption.hidden) {
    pitchCaption.hidden = false
    pitchCaption.classList.remove('is-on')
    requestAnimationFrame(() => { if (pitchOn) pitchCaption.classList.add('is-on') })
  }
}

function updatePitchUI () {
  const n = pitchSlides.length
  if (pitchHint) {
    pitchHint.textContent = n
      ? 'Слайд ' + (pitchIndex + 1) + '/' + n + ' · ← → · Esc'
      : 'Нет ветвей · Esc'
    pitchHint.hidden = !pitchOn
  }
  if (btnPitch) {
    btnPitch.classList.toggle('is-active', pitchOn)
    btnPitch.setAttribute('aria-pressed', pitchOn ? 'true' : 'false')
  }
  updateCaption()
}

function goSlide (i) {
  if (!pitchOn) return false
  if (!pitchSlides.length) refreshSlides()
  const n = pitchSlides.length
  if (!n) return false
  const next = ((i % n) + n) % n
  pitchIndex = next
  const uid = pitchSlides[pitchIndex].uid
  cancelPitchTween()
  let done = false
  const finish = () => {
    if (done) return
    done = true
    setTimeout(() => {
      if (!pitchOn) return
      const inst = (mm.renderer && typeof mm.renderer.findNodeByUid === 'function')
        ? mm.renderer.findNodeByUid(uid)
        : null
      if (!inst) { applyPitchDim(); updatePitchUI(); return }
      try {
        if (typeof inst.active === 'function' && (mm.renderer.activeNodeList || []).indexOf(inst) === -1) inst.active()
      } catch (_) {}
      /* 2.23: снимаем камеру до и после центрирования и ведём её твином.
         Для титульного слайда (корень) центрирование даёт общий вид карты. */
      const from = snapView()
      try {
        if (mm.renderer && typeof mm.renderer.moveNodeToCenter === 'function') mm.renderer.moveNodeToCenter(inst)
      } catch (_) {}
      const to = snapView()
      if (!tweenView(from, to)) applyView(to)
      applyPitchDim()
      updatePitchUI()
    }, 60)
  }
  try {
    mm.execCommand('GO_TARGET_NODE', uid, finish)
  } catch (_) {}
  setTimeout(finish, 250)
  applyPitchDim()
  updatePitchUI()
  return true
}

function nextSlide () {
  if (!pitchOn) return false
  return goSlide(pitchIndex + 1)
}

function prevSlide () {
  if (!pitchOn) return false
  return goSlide(pitchIndex - 1)
}

function firstSlide () {
  if (!pitchOn) return false
  return goSlide(0)
}

function lastSlide () {
  if (!pitchOn) return false
  return goSlide(pitchSlides.length - 1)
}

function enterPitch () {
  if (!mm) return false
  if (pitchOn) return true
  if (isPresenting()) exitPresent()
  try { if (window.__gantt && typeof window.__gantt.isOpen === 'function' && window.__gantt.isOpen()) window.__gantt.close() } catch (_) {}
  try { if (window.__outline && typeof window.__outline.isOpen === 'function' && window.__outline.isOpen()) window.__outline.close() } catch (_) {}
  try { if (window.__matrix && typeof window.__matrix.isOpen === 'function' && window.__matrix.isOpen()) window.__matrix.close() } catch (_) {}
  closeChatForView()
  try { if (window.__focus && typeof window.__focus.on === 'function' && window.__focus.on()) window.__focus.set(false) } catch (_) {}

  pitchIndex = 0
  refreshSlides()
  if (!pitchSlides.length) {
    toast('Нет ветвей для слайдов')
    return false
  }
  pitchOn = true
  document.documentElement.classList.add('is-presenting', 'is-pitch')
  syncOverlays()
  if (hint) hint.hidden = true
  updatePitchUI()
  goSlide(0)
  return true
}

function exitPitch () {
  if (!pitchOn) return false
  cancelPitchTween()
  pitchOn = false
  clearPitchDim()
  document.documentElement.classList.remove('is-presenting', 'is-pitch')
  if (pitchHint) pitchHint.hidden = true
  updatePitchUI()
  if (pitchCaption) {
    pitchCaption.hidden = true
    pitchCaption.classList.remove('is-on')
  }
  syncOverlays()
  return true
}

function togglePitch () {
  return pitchOn ? exitPitch() : enterPitch()
}

function onPitchKey (ev) {
  if (!pitchOn) return
  const key = ev.key
  if (key === 'Escape' || ev.keyCode === 27) {
    ev.preventDefault()
    ev.stopPropagation()
    exitPitch()
    return
  }
  if (key === 'ArrowRight' || key === 'PageDown') {
    ev.preventDefault()
    ev.stopPropagation()
    nextSlide()
    return
  }
  if (key === 'ArrowLeft' || key === 'PageUp') {
    ev.preventDefault()
    ev.stopPropagation()
    prevSlide()
    return
  }
  /* 2.23 (V1): Home/End — первый/последний, Space — следующий,
     Shift+Space — предыдущий. */
  if (key === 'Home') {
    ev.preventDefault()
    ev.stopPropagation()
    firstSlide()
    return
  }
  if (key === 'End') {
    ev.preventDefault()
    ev.stopPropagation()
    lastSlide()
    return
  }
  if (key === ' ' || key === 'Spacebar' || ev.code === 'Space') {
    ev.preventDefault()
    ev.stopPropagation()
    if (ev.shiftKey) prevSlide()
    else nextSlide()
  }
}

/* ───────────────────────── init ───────────────────────── */

export function initPresent (map, opts = {}) {
  mm = map
  toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  btn = document.getElementById('btn-present-dock')
  hint = document.getElementById('present-hint')
  btnPitch = document.getElementById('btn-pitch-dock')
  pitchHint = document.getElementById('pitch-hint')
  pitchCaption = document.getElementById('pitch-caption')
  pitchOn = false
  pitchIndex = 0
  pitchSlides = []
  pitchRaf = 0
  pitchTweening = false

  available = !!(mm && mm.demonstrate && typeof mm.demonstrate.enter === 'function')
  if (btn) btn.hidden = true

  if (btn && available) {
    btn.hidden = false
    btn.addEventListener('click', ev => {
      ev.preventDefault()
      togglePresent()
    })
  }

  if (btnPitch) {
    btnPitch.hidden = false
    btnPitch.addEventListener('click', ev => {
      ev.preventDefault()
      togglePitch()
    })
  }

  window.addEventListener('keydown', onPitchKey, true)

  try {
    mm.on('exit_demonstrate', () => { starting = false; applyOff() })
  } catch (_) {}
  /* V1: перерисовка дерева/правка во время слайдов — затемнение заново */
  try {
    mm.on('node_tree_render_end', () => { if (pitchOn) applyPitchDim() })
    mm.on('data_change', () => { if (pitchOn) applyPitchDim() })
    mm.on('back_forward', () => { if (pitchOn) applyPitchDim() })
  } catch (_) {}

  const pitchApi = {
    enter: enterPitch,
    exit: exitPitch,
    toggle: togglePitch,
    isOn: () => pitchOn,
    next: nextSlide,
    prev: prevSlide,
    go: goSlide,
    first: firstSlide,
    last: lastSlide,
    index: () => pitchIndex,
    count: () => pitchSlides.length,
    slideUids: () => pitchSlides.map(s => s.uid),
    slides: () => pitchSlides.map(s => ({ uid: s.uid, isRoot: s.isRoot, title: s.title, sub: s.sub })),
    caption: () => {
      const q = sel => {
        const el = pitchCaption && pitchCaption.querySelector(sel)
        return el ? el.textContent : ''
      }
      return {
        hidden: pitchCaption ? pitchCaption.hidden : true,
        on: pitchCaption ? pitchCaption.classList.contains('is-on') : false,
        kicker: q('.pitch-caption-kicker'),
        title: q('.pitch-caption-title'),
        sub: q('.pitch-caption-sub')
      }
    },
    tweening: () => pitchTweening,
    dimCount: () => document.querySelectorAll('#map g.smm-node.prism-dim').length
  }

  const api = {
    enter: enterPresent,
    exit: exitPresent,
    toggle: togglePresent,
    isPresenting,
    available: () => available,
    hint: () => hint,
    pitch: pitchApi,
    enterPitch,
    exitPitch,
    togglePitch,
    isPitchOn: () => pitchOn
  }
  window.__present = api
  document.documentElement.classList.remove('is-presenting')
  if (hint) hint.hidden = true
  if (pitchHint) pitchHint.hidden = true
  if (pitchCaption) {
    pitchCaption.hidden = true
    pitchCaption.classList.remove('is-on')
  }
  updatePitchUI()
  return api
}

export default initPresent
