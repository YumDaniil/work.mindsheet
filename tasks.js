// MindSheet v2.18 — задачи-галочки у тем (ПЛАН-v2.18 §2).
//
// Данные (в узле движка, переживают сохранение как любое поле data):
//   node.data.prismTask = { done: false }  — задача, не выполнена
//   node.data.prismTask = { done: true }   — задача выполнена
//   нет prismTask                          — узел не задача
//   Прогресс done/total по поддереву — ВЫЧИСЛЯЕТСЯ, не хранится.
//
// Рисование — по образцу notes.js: свой HTML-слой ПОВЕРХ карты
// (#prism-task-layer, position: fixed, pointer-events: none), а не внутри <svg>:
//   • кнопка .prism-task-mark[data-task-for="<uid>"] — квадрат 14×14 слева от
//     темы; при done — галочка; клик → SET_NODE_DATA → история + data_change,
//     stopPropagation, чтобы тема не выделялась;
//   • бейдж .prism-task-progress[data-progress-for="<uid>"] — «2/5» справа от
//     темы, если в поддереве есть задачи (только чтение).
// Пересчёт — node_tree_render_end, data_change, back_forward, scale,
// view_data_change, resize (как в notes.js).
//
// Публичный API (проверка и отладка):
//   window.__tasks = initTasks(mm)
//   .toggle(uid) / .setTask(uid, done) / .removeTask(uid)
//   .isTask(uid) / .done(uid) / .progress(uid)
//   .sync() / .count() / .markerUids() / .badgeUids()

const MARKER_CLASS = 'prism-task-mark'
const BADGE_CLASS = 'prism-task-progress'
const LAYER_ID = 'prism-task-layer'
const MARKER = 14               // сторона квадрата-маркера, px
const GAP = 6                   // зазор между маркером и темой, px
const BADGE_H = 16
const HOLD_MS = 220
const SAFE = 260

let mm = null
let layer = null
let holdUntil = 0
let rafId = 0
let lastSig = ''

/* ───────────────────────── helpers ───────────────────────── */

function cssUid(uid) {
  return String(uid).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Все живые узлы движка (инстансы Node) в порядке дерева. */
function liveNodes() {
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

function treeNodes() {
  const out = []
  const rt = mm && mm.renderer && mm.renderer.renderTree
  if (!rt) return out
  const walk = n => {
    if (!n) return
    out.push(n)
    ;(n.children || []).forEach(walk)
  }
  try { walk(rt) } catch (_) {}
  return out
}

function nodeOf(nodeOrUid) {
  if (!nodeOrUid) return null
  if (typeof nodeOrUid === 'object') return nodeOrUid
  const uid = String(nodeOrUid)
  if (mm.renderer && typeof mm.renderer.findNodeByUid === 'function') {
    try {
      const n = mm.renderer.findNodeByUid(uid)
      if (n) return n
    } catch (_) {}
  }
  return liveNodes().find(n => String(n.uid) === uid) || null
}

function dataOf(node) {
  return (node && node.nodeData && node.nodeData.data) || null
}

/** { done, start, due } или null, если узл не задача. 2.22 (P1): даты
    хранятся в том же prismTask; старые задачи без дат читаются как ''. */
function taskOf(node) {
  const d = dataOf(node)
  const raw = d && d.prismTask
  if (!raw || typeof raw !== 'object') return null
  return {
    done: !!raw.done,
    start: typeof raw.start === 'string' ? raw.start : '',
    due: typeof raw.due === 'string' ? raw.due : ''
  }
}

function rectOf(node) {
  const g = node && node.group && node.group.node
  let r = g ? g.getBoundingClientRect() : null
  if (!r || !(r.width > 0.5 && r.height > 0.5)) {
    const m = (mm && mm.draw && typeof mm.draw.transform === 'function')
      ? mm.draw.transform() : { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0 }
    const w = Number(node && node.width) || 0
    const h = Number(node && node.height) || 0
    if (!(w > 0 && h > 0)) return null
    r = {
      left: (Number(node && node._left) || 0) * m.scaleX + m.translateX,
      top: (Number(node && node._top) || 0) * m.scaleY + m.translateY,
      width: w * m.scaleX,
      height: h * m.scaleY
    }
  }
  if (!(r.width > 0.5 && r.height > 0.5)) return null
  return r
}

/* ───────────────────────── прогресс ───────────────────────── */

/** Для каждого узла дерева: { total, done } задач в его ПОДДЕРЕВЕ (без себя). */
function progressMap() {
  const map = new Map()
  const visit = n => {
    const d = n.data || {}
    let total = 0
    let done = 0
    ;(n.children || []).forEach(c => {
      const sub = visit(c)
      total += sub.total
      done += sub.done
      const cd = c.data || {}
      if (cd.prismTask && typeof cd.prismTask === 'object') {
        total++
        if (cd.prismTask.done) done++
      }
    })
    if (d.uid) map.set(String(d.uid), { total, done })
    return { total, done }
  }
  const rt = mm && mm.renderer && mm.renderer.renderTree
  if (rt) visit(rt)
  return map
}

/* ───────────────────────── слой ───────────────────────── */

function ensureLayer() {
  if (layer && layer.isConnected) return layer
  layer = document.getElementById(LAYER_ID)
  if (layer && layer.isConnected) return layer
  layer = document.createElement('div')
  layer.id = LAYER_ID
  layer.className = 'prism-task-layer'
  document.body.appendChild(layer)
  return layer
}

function visibleMarker(uid) {
  return layer && layer.querySelector('.' + MARKER_CLASS +
    '[data-task-for="' + cssUid(uid) + '"]')
}

function visibleBadge(uid) {
  return layer && layer.querySelector('.' + BADGE_CLASS +
    '[data-progress-for="' + cssUid(uid) + '"]')
}

function sync(force) {
  if (!mm || !document.body) return 0
  /* 2.21 (N2): в презентации слой задач/прогресса не показываем. */
  if (mm.demonstrate && mm.demonstrate.isInDemonstrate) {
    try { ensureLayer().style.display = 'none' } catch (_) {}
    return 0
  }
  const host = ensureLayer()
  if (layer && layer.style.display === 'none') layer.style.display = ''
  const wanted = []
  const badges = []
  let sig = ''

  const prog = progressMap()
  liveNodes().forEach(node => {
    const uid = String(node.uid)
    const g = node.group && node.group.node
    const task = taskOf(node)
    if (g) g.classList.toggle('prism-task-done', !!(task && task.done))
    if (!task) return
    const r = rectOf(node)
    if (!r) return
    const x = Math.round(r.left - GAP - MARKER)
    const y = Math.round(r.top + r.height / 2 - MARKER / 2)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    wanted.push({ uid, x, y, done: task.done })
    sig += 'm' + uid + ':' + x + ',' + y + ':' + (task.done ? 1 : 0) + ';'
  })

  // бейджи прогресса — у узлов, в поддереве которых есть задачи
  prog.forEach((p, uid) => {
    if (!p.total) return
    const node = nodeOf(uid)
    if (!node || !node.group || !node.group.node) return
    const r = rectOf(node)
    if (!r) return
    // бейдж — над темой по центру: не ложится на линии и маркер заметки
    const x = Math.round(r.left + r.width / 2 - 14)
    const y = Math.round(r.top - BADGE_H - 3)
    badges.push({ uid, x, y, text: p.done + '/' + p.total, all: p.done === p.total })
    sig += 'p' + uid + ':' + x + ',' + y + ':' + p.done + '/' + p.total + ';'
  })

  if (!force && sig === lastSig) return wanted.length
  lastSig = sig

  const seen = new Set()
  wanted.forEach(item => {
    seen.add(item.uid)
    let el = visibleMarker(item.uid)
    if (!el) {
      el = document.createElement('button')
      el.type = 'button'
      el.className = MARKER_CLASS
      el.setAttribute('data-task-for', item.uid)
      el.setAttribute('aria-label', 'Задача')
      el.tabIndex = -1
      bindMarker(el)
      host.appendChild(el)
    }
    el.classList.toggle('is-done', item.done)
    el.setAttribute('aria-pressed', item.done ? 'true' : 'false')
    el.title = item.done ? 'Задача выполнена' : 'Отметить задачу'
    el.style.left = item.x + 'px'
    el.style.top = item.y + 'px'
  })
  host.querySelectorAll('.' + MARKER_CLASS).forEach(el => {
    if (!seen.has(el.getAttribute('data-task-for'))) el.remove()
  })

  const seenB = new Set()
  badges.forEach(item => {
    seenB.add(item.uid)
    let el = visibleBadge(item.uid)
    if (!el) {
      el = document.createElement('span')
      el.className = BADGE_CLASS
      el.setAttribute('data-progress-for', item.uid)
      el.setAttribute('aria-hidden', 'true')
      host.appendChild(el)
    }
    el.textContent = item.text
    el.classList.toggle('is-all', item.all)
    el.style.left = item.x + 'px'
    el.style.top = item.y + 'px'
  })
  host.querySelectorAll('.' + BADGE_CLASS).forEach(el => {
    if (!seenB.has(el.getAttribute('data-progress-for'))) el.remove()
  })

  window.__taskMarkerCount = wanted.length
  return wanted.length
}

function syncSoon() {
  if (rafId) return
  rafId = (window.requestAnimationFrame || setTimeout)(() => {
    rafId = 0
    sync(false)
  })
}

function syncNow() {
  const now = Date.now()
  if (now < holdUntil) { syncSoon(); return }
  holdUntil = now + HOLD_MS
  sync(false)
}

/* ───────────────────────── запись ───────────────────────── */

function writeTask(node, value) {
  if (!node) return false
  /* 2.22 (P1): клик по квадрату меняет только done — даты start/due,
     поставленные в диаграмме Ганта, не затираем. */
  if (value && typeof value === 'object') {
    const d = dataOf(node)
    const raw = d && d.prismTask
    const base = raw && typeof raw === 'object' ? raw : {}
    value = Object.assign({}, base, value)
  }
  try {
    mm.execCommand('SET_NODE_DATA', node, { prismTask: value })
  } catch (_) {
    const d = dataOf(node)
    if (!d) return false
    if (value === undefined) delete d.prismTask
    else d.prismTask = value
  }
  if (value === undefined) {
    const d = dataOf(node)
    if (d) delete d.prismTask
  }
  // prismTask не влияет на ширину текста — движку перерисовывать нечего,
  // слой маркеров обновляем сами.
  sync(true)
  return true
}

function setTask(nodeOrUid, done) {
  const node = nodeOf(nodeOrUid)
  if (!node) return false
  return writeTask(node, { done: !!done })
}

function toggleTask(nodeOrUid) {
  const node = nodeOf(nodeOrUid)
  if (!node) return false
  const cur = taskOf(node)
  if (!cur) return false
  return writeTask(node, { done: !cur.done })
}

function addTask(nodeOrUid) {
  const node = nodeOf(nodeOrUid)
  if (!node) return false
  return writeTask(node, { done: false })
}

function removeTask(nodeOrUid) {
  const node = nodeOf(nodeOrUid)
  if (!node) return false
  if (!taskOf(node)) return true
  return writeTask(node, undefined)
}

/** Переключение «задача / не задача» (кнопка в панели extras). */
function toggleTaskMark(nodeOrUid) {
  const node = nodeOf(nodeOrUid)
  if (!node) return false
  return taskOf(node) ? removeTask(node) : addTask(node)
}

/* ───────────────────────── привязки ───────────────────────── */

function bindMarker(el) {
  const stop = ev => {
    ev.preventDefault()
    ev.stopPropagation()
  }
  el.addEventListener('pointerdown', stop)
  el.addEventListener('mousedown', stop)
  el.addEventListener('click', ev => {
    ev.preventDefault()
    ev.stopPropagation()
    toggleTask(el.getAttribute('data-task-for'))
  })
}

function bindMap() {
  mm.on('node_tree_render_end', () => syncSoon())
  mm.on('data_change', () => syncSoon())
  mm.on('back_forward', () => syncNow())
  mm.on('scale', () => syncNow())
  mm.on('view_data_change', () => syncNow())
}

function bindWindow() {
  window.addEventListener('resize', () => { holdUntil = 0; sync(true) })
  window.addEventListener('scroll', () => syncNow(), true)
}

/* ───────────────────────── init ───────────────────────── */

export function initTasks(map) {
  if (!map) return null
  mm = map
  lastSig = ''
  holdUntil = 0

  bindMap()
  bindWindow()
  sync(true)
  syncSoon()

  const api = {
    toggle: toggleTask,
    toggleMark: toggleTaskMark,
    setTask,
    addTask,
    removeTask,
    isTask: uid => !!taskOf(nodeOf(uid)),
    done: uid => {
      const t = taskOf(nodeOf(uid))
      return t ? t.done : null
    },
    progress: uid => {
      const p = progressMap().get(String(uid))
      return p ? { done: p.done, total: p.total } : null
    },
    sync: () => { lastSig = ''; return sync(true) },
    count: () => (layer ? layer.querySelectorAll('.' + MARKER_CLASS).length : 0),
    badgeCount: () => (layer ? layer.querySelectorAll('.' + BADGE_CLASS).length : 0),
    markerUids: () => (layer
      ? [...layer.querySelectorAll('.' + MARKER_CLASS)].map(el => el.getAttribute('data-task-for'))
      : []),
    markerFor: uid => !!visibleMarker(String(uid)),
    badgeFor: uid => {
      const el = visibleBadge(String(uid))
      return el ? el.textContent : ''
    },
    nodes: () => liveNodes().length
  }
  window.__tasks = api
  return api
}

export default initTasks
