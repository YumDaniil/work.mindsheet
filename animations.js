// MindSheet v1.5 — анимации тем и ветвей (ПЛАН-v1.5 §4–§8).
//
// Как узнаём «что появилось»: у движка нет событий «тема создана» — есть только
// node_tree_render_end. Сравниваем СНИМОК uid узлов до и после. Удаление
// перехватываем ДО выполнения команды (после перерисовки элемента уже нет).
//
// Что замерено в браузере (на этом держится код):
//   • renderTree.children[]._node.uid       — стабильный uid каждого узла;
//   • _node.group.node                      — живой <g class="smm-node">;
//   • _node._lines[i].node                  — <path> ВХОДЯЩЕЙ ветви этого узла
//                                             (parentNode.className === 'smm-line-container');
//   • _node._lines[i].length()              — длина кривой (для dash-рисования);
//   • _node._left/_top                      — абсолютные координаты в системе холста;
//   • у g.smm-node и у ВСЕХ его детей есть атрибут transform — поэтому CSS-анимация
//     transform на живом узле подменяет атрибут и узел прыгает (замеры: −262…−500 px).
//     Масштаб играет только КЛОН — с 1.5.1 он лежит в g.prism-ghost-group внутри
//     живого <svg> карты (§3.3, подход Б): те же координаты, что у живой темы.
//
// Экспорт: initAnimations(map). Публичный API для проверки: window.__anim (§8.2).

/* 2.26: тот же предикат раскладок, что включает режим в theme-prism.js, —
   резервный путь underLineNow() без обращения к живому themeConfig. */
import { isUnderLineLayout } from './theme-prism.js'

const APPEAR_CLASS = 'prism-node-appear'   // живой узел: только проявление
const ENTER_CLASS = 'prism-ghost-enter'    // клон: масштаб + перелёт
const GHOST_CLASS = 'prism-node-ghost'     // клон: удаление
const EDGE_CLASS = 'prism-edge-appear'
const COLLAPSE_CLASS = 'prism-node-collapsing'
const EDGE_COLLAPSE_CLASS = 'prism-edge-collapse'

const DUR_NODE = 420
const DUR_EDGE = 620
const DUR_OUT = 300
const DUR_COLLAPSE = 300
const STAGGER = 28
const STAGGER_MAX = 240

let mm = null
let prevIds = null
let primed = false
let lastAppeared = []
let lastRemoved = []

/* ───────────── утилиты ───────────── */

function enabled() {
  return !document.documentElement.classList.contains('anim-off')
}

function prefersReduced() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch (_) { return false }
}

function canAnimate() {
  return enabled() && !prefersReduced()
}

/* 2.34: можно ли анимировать движение (зум, переезд узлов). Тот же гейт,
   что у появления/удаления: «Анимации» выключены или reduced-motion. */
export function motionAllowed() {
  return canAnimate()
}

/* ───────────── 2.34: плавный зум ─────────────
   Движок пишет transform АТРИБУТОМ на g.smm-container (замерено: draw.node
   === g.smm-container, вид matrix(1,0,0,1,x,y)). Chrome плавно интерполирует
   смену этого атрибута, если на элемент навешен transition: transform
   (проверено: enlarge() даёт промежуточные scale 1.04…1.13 на пути к 1.15).
   Класс живёт только на время программного зума (кнопки, колесо с Ctrl/⌘);
   пан/жест/драг снимают его мгновенно, чтобы камера не отставала от мыши. */
const ZOOM_CLASS = 'prism-zoom-anim'
const ZOOM_HOLD = 240       // снять класс после кнопочного зума (transition 200ms)
const ZOOM_WHEEL_HOLD = 210 // снять класс через ~210ms после последнего wheel-зума
let zoomTimer = 0

function zoomContainer() {
  return document.querySelector('#map g.smm-container')
}

export function zoomAnimStart(hold) {
  if (!canAnimate()) return false
  const el = zoomContainer()
  if (!el) return false
  el.classList.add(ZOOM_CLASS)
  clearTimeout(zoomTimer)
  zoomTimer = setTimeout(zoomAnimEnd, hold || ZOOM_HOLD)
  return true
}

export function zoomAnimEnd() {
  clearTimeout(zoomTimer)
  zoomTimer = 0
  document.querySelectorAll('#map g.smm-container.' + ZOOM_CLASS)
    .forEach(el => el.classList.remove(ZOOM_CLASS))
}

/* ───────────── 2.34: плавный переезд узлов ─────────────
   При перестройке раскладки (свернуть/развернуть, добавить/удалить) движок
   перерисовывает дерево, ПЕРЕИСПОЛЬЗУЯ живые g.smm-node (замерено: 12 из 15
   групп те же) и меняя их transform-атрибут. Пока на #map висит
   prism-nodes-moving, CSS переход transform ведёт узел из старой позиции в
   новую (проверено: y 242.5 → 268.8 → 286). Новые узлы (новая группа без
   прежнего стиля) просто появляются на месте — их анимирует animateAppear.
   Клон-слой g.prism-ghost-group лежит глубже, под селектор не попадает. */
const NODES_MOVING_CLASS = 'prism-nodes-moving'
const NODES_MOVING_HOLD = 380
let nodesMovingTimer = 0

export function nodesMovingEnd() {
  clearTimeout(nodesMovingTimer)
  nodesMovingTimer = 0
  const mapEl = document.getElementById('map')
  if (mapEl) mapEl.classList.remove(NODES_MOVING_CLASS)
}

function nodesMovingStart() {
  if (!canAnimate()) return false
  const mapEl = document.getElementById('map')
  if (!mapEl) return false
  mapEl.classList.add(NODES_MOVING_CLASS)
  clearTimeout(nodesMovingTimer)
  nodesMovingTimer = setTimeout(nodesMovingEnd, NODES_MOVING_HOLD)
  return true
}

/* Панорамирование, пинч и драг узла не должны отставать от мыши: на
   pointerdown/mousedown/touchstart внутри #map переходы снимаются сразу.
   Колесо с Ctrl/⌘ (и режим ZOOM движка) — это зум, ему переход нужен;
   колесо без модификатора двигает холст — там переход тоже снимаем. */
function bindMotionGuards() {
  const mapEl = document.getElementById('map')
  if (!mapEl) return
  const inside = e => {
    const t = e.target
    return !!t && (t === mapEl || (mapEl.contains && mapEl.contains(t)))
  }
  const cancel = e => {
    if (!inside(e)) return
    zoomAnimEnd()
    nodesMovingEnd()
  }
  ;['pointerdown', 'mousedown', 'touchstart'].forEach(type => {
    window.addEventListener(type, cancel, { capture: true, passive: true })
  })
  window.addEventListener('wheel', e => {
    if (!inside(e)) return
    const zoom = e.ctrlKey || e.metaKey || !!(mm && mm.opt && mm.opt.mousewheelAction === 'zoom')
    if (zoom) {
      zoomAnimStart(ZOOM_WHEEL_HOLD)
    } else {
      zoomAnimEnd()
      nodesMovingEnd()
    }
  }, { capture: true, passive: true })
}

function delayFor(i) {
  return Math.min(i * STAGGER, STAGGER_MAX)
}

/* ───────────── §4.3 снимок ───────────── */

function snapshotNodeIds() {
  const ids = new Set()
  if (!mm) return ids
  let root = null
  try { root = mm.getData(true).root } catch (_) { return ids }
  const walk = n => {
    if (n && n.data && n.data.uid != null) ids.add(n.data.uid)
    ;(n.children || []).forEach(walk)
  }
  walk(root)
  return ids
}

function rendererNodes() {
  const out = []
  const rt = mm && mm.renderer && mm.renderer.renderTree
  if (!rt) return out
  const walk = n => {
    const node = n && n._node
    if (node && node.uid != null) out.push(node)
    ;(n.children || []).forEach(walk)
  }
  walk(rt)
  return out
}

/* §4.4: сама группа движка по uid. renderTree быстрее и точнее; запасной путь —
   по data-uid, если другая сборка движка их проставит. */
function nodeById(uid) {
  if (!mm || uid == null) return null
  return rendererNodes().find(n => n.uid === uid) || null
}

function nodeElById(uid) {
  const n = nodeById(uid)
  if (n && n.group && n.group.node) return n.group.node
  return document.querySelector('#map g.smm-node[data-uid="' + String(uid).replace(/"/g, '\\"') + '"]')
}

/* ───────────── §4.5 откуда «вырастает» тема ─────────────
   Ветка входит со стороны родителя: правая ветвь — левый край (0% 50%),
   левая — правый (100% 50%). Значение уходит в CSS-переменную --prism-origin
   (CSS: transform-origin: var(--prism-origin)). */
function originFor(uid) {
  const n = nodeById(uid)
  if (!n || !n.parent) return '0% 50%'
  let dir = n.dir
  if (dir !== 'left' && dir !== 'right') {
    const nx = Number.isFinite(n._left) ? n._left : 0
    const px = Number.isFinite(n.parent._left) ? n.parent._left : nx
    dir = nx < px ? 'left' : 'right'
  }
  return dir === 'left' ? '100% 50%' : '0% 50%'
}

/* ───────────── слой клонов (1.5.1 §3.3, подход Б) ─────────────
   Клон рисуется ВНУТРИ живого <svg> карты в собственной группе
   <g class="prism-ghost-group" pointer-events="none">.

   Почему не отдельный <svg> (как было в 1.5): копия снимала inline-стили
   камеры (translate/scale), но оставляла viewBox — и узел с атрибутом
   transform="matrix(...)" в координатах карты оказывался в левом верхнем
   углу окна. В группе внутри живого SVG координаты те же, что у настоящей
   темы, поэтому смещения нет в принципе. */
const SVG_NS = 'http://www.w3.org/2000/svg'
const GHOST_GROUP = 'prism-ghost-group'

function ghostLayer() {
  const mapEl = document.getElementById('map')
  const srcSvg = mapEl && mapEl.querySelector('svg')
  if (!srcSvg) return null
  // Группа кладётся в ТОТ ЖЕ контейнер, где живут узлы движка
  // (g.smm-node-container), а не прямо в <svg>: узел позиционируется
  // атрибутом transform в координатах холста, и только общий предок с
  // узлами даёт клону одинаковую с живой темой систему координат.
  const host = srcSvg.querySelector('g.smm-node-container') || srcSvg
  let g = host.querySelector(':scope > g.' + GHOST_GROUP)
  if (!g) {
    g = document.createElementNS(SVG_NS, 'g')
    g.setAttribute('class', GHOST_GROUP)
    g.setAttribute('pointer-events', 'none')
    host.appendChild(g)
  }
  return { layer: host, svg: g }
}

/* Группа живёт, пока в ней есть клоны; пустую — убираем, чтобы не
   засорять SVG движка. */
function cleanupLayer() {
  document.querySelectorAll('g.' + GHOST_GROUP).forEach(g => {
    if (!g.querySelector('g.smm-node')) g.remove()
  })
}

let cleanupTimer = 0
function scheduleCleanup(ms) {
  clearTimeout(cleanupTimer)
  cleanupTimer = setTimeout(cleanupLayer, ms)
}

/* ───────────── §6 ветки ───────────── */

/* 2.26 (§2.8): включён ли режим «линия под текстом». Источник — ЖИВАЯ тема
   движка: она собрана по фактической раскладке (ui.js formatWithActualLayout),
   поэтому значение не расходится с тем, что нарисовано. Резерв — настройки и
   тот же предикат раскладок, что в theme-prism.js. */
function underLineNow() {
  try {
    const cfg = mm && mm.themeConfig
    if (cfg && typeof cfg.nodeUseLineStyle === 'boolean') return cfg.nodeUseLineStyle
  } catch (_) {}
  try {
    const s = window.__prism && window.__prism.settings && window.__prism.settings()
    const f = s && s.format
    return !!(f && f.line && f.line.underText && isUnderLineLayout(f.layout))
  } catch (_) { return false }
}

function safeLen(line) {
  try { const v = line.length(); return Number.isFinite(v) && v > 0 ? Math.round(v) : 0 } catch (_) { return 0 }
}

/* Ветви держит РОДИТЕЛЬ: parent._lines[i].node — <path> связи с i-м ребёнком
   (замерено: конец кривой root._lines[i] точно совпадает с краем i-го ребёнка).
   У самого нового узла _lines ещё пуст, поэтому связь ищем у родителя:
   берём линию, чей конец попадает в край узла, — или по индексу ребёнка. */
function edgePathsOf(uid) {
  const n = nodeById(uid)
  const out = []
  if (!n || !n.parent || !Array.isArray(n.parent._lines)) return out
  const lines = n.parent._lines
  const idx = (n.parent.children || []).indexOf(n)
  const candidates = []
  if (idx >= 0 && lines[idx]) candidates.push(lines[idx])
  lines.forEach(line => { if (line && candidates.indexOf(line) === -1) candidates.push(line) })
  const wanted = childAnchor(n)
  for (const line of candidates) {
    const el = line && line.node
    if (!el || el.tagName !== 'path') continue
    const len = safeLen(line)
    if (wanted && !lineEndsAt(line, wanted)) continue
    out.push({ el, len })
    break
  }
  return out
}

/* Точка на краю узла, к которой подходит ветвь (в системе холста).
   Замерено (2.25): без «под текстом» кривая родителя кончается на БЛИЖНЕМ к
   родителю краю ребёнка — для правой ветви это n._left, для левой — правый
   край, и `y` = центр бокса.
   2.26 (§2.8): в режиме «под текстом» путь кончается НЕ на ближнем краю, а в
   правом нижнем углу бокса — там, где кончился хвост (` L child.right,y`).
   Поэтому якорь — ДАЛЬНИЙ край по x и низ бокса по y; иначе edgePathsOf не
   находит путь (допуск lineEndsAt ±3 px) и анимируется весь слой линий. */
function childAnchor(n) {
  if (!n || !Number.isFinite(n._left) || !Number.isFinite(n._top)) return null
  const dir = n.dir === 'left' ? 'left' : 'right'
  const under = underLineNow()               // формат «под текстом» + горизонтальная раскладка
  return {
    x: dir === 'left' ? n._left : n._left + n.width,   // конец хвоста, а не ближний край
    y: under ? n._top + n.height : n._top + n.height / 2
  }
}

function lineEndsAt(line, pt) {
  try {
    const p = line.node.getPointAtLength(line.length())
    return Math.abs(p.x - pt.x) <= 3 && Math.abs(p.y - pt.y) <= 3
  } catch (_) { return false }
}

function animateEdges(uids, delayBase) {
  const container = document.querySelector('#map .smm-line-container')
  let touched = 0
  uids.forEach((uid, i) => {
    const delay = delayBase + delayFor(i)
    edgePathsOf(uid).forEach(({ el, len }) => {
      if (len) el.style.setProperty('--prism-len', String(len))
      el.style.setProperty('--prism-delay', delay + 'ms')
      el.classList.add(EDGE_CLASS)
      setTimeout(() => {
        if (!el.isConnected) return
        el.classList.remove(EDGE_CLASS)
        el.style.removeProperty('--prism-len')
        el.style.removeProperty('--prism-delay')
      }, DUR_EDGE + delay + 80)
      touched++
    })
  })
  // §6.3 запасной вариант: у новых узлов связей не нашлось — проигрываем слой целиком
  if (!touched && container) {
    container.querySelectorAll(':scope > path').forEach(p => {
      p.style.setProperty('--prism-delay', delayBase + 'ms')
      p.classList.add(EDGE_CLASS)
      setTimeout(() => {
        if (!p.isConnected) return
        p.classList.remove(EDGE_CLASS)
        p.style.removeProperty('--prism-delay')
      }, DUR_EDGE + delayBase + 80)
    })
  }
  return touched
}

/* ───────────── §4.5 появление ───────────── */

function animateAppear(uids) {
  if (!uids || !uids.length) {
    lastAppeared = (uids || []).slice()
    return 0
  }
  lastAppeared = uids.slice()
  if (!canAnimate()) return 0
  if (!ghostLayer()) return 0     // живого SVG ещё нет — только живое проявление

  // Слой клонов нужен на весь полёт: со стажем, который начинается сразу,
  // как только движок собрал этот узел.
  const group = ghostLayer().svg
  let played = 0

  uids.forEach((uid, i) => {
    const el = nodeElById(uid)
    if (!el) return
    const delay = delayFor(i)
    const origin = originFor(uid)

    // 1) живой узел: проявление (масштаб НЕ трогаем — позиция движка цела)
    el.style.setProperty('--prism-delay', delay + 'ms')
    el.classList.add(APPEAR_CLASS)
    const clearLive = () => {
      if (!el.isConnected) return
      el.classList.remove(APPEAR_CLASS)
      el.style.removeProperty('--prism-delay')
    }
    el.addEventListener('animationend', clearLive, { once: true })
    setTimeout(clearLive, DUR_NODE + delay + 140)

    // 2) клон: масштаб 0.72 → 1.035 → 1 с ростом из точки крепления ветви
    const clone = el.cloneNode(true)
    clone.removeAttribute('data-uid')
    clone.classList.remove(APPEAR_CLASS)
    clone.classList.add(ENTER_CLASS)
    clone.style.setProperty('--prism-origin', origin)
    clone.style.setProperty('--prism-delay', delay + 'ms')
    group.appendChild(clone)
    played++
    {
      const kill = () => {
        clone.remove()
        scheduleCleanup(60)
      }
      clone.addEventListener('animationend', kill, { once: true })
      setTimeout(kill, DUR_NODE + delay + 200)
    }
  })

  // 3) ветки «вырастают»
  animateEdges(uids, 0)
  return played
}

/* ───────────── §5.2 удаление ───────────── */

function animateRemove(uids, onDone) {
  const list = (uids || []).slice()
  const done = typeof onDone === 'function' ? onDone : () => {}
  lastRemoved = list
  if (!list.length || !canAnimate()) {
    done()
    return 0
  }
  // §3.3 (подход Б): группа клонов живёт в живом SVG карты. Раньше (1.5) новый
  // узел, которого ещё нет в renderTree, искался по data-uid — но у живых
  // групп движка этого атрибута нет. Теперь клон берётся напрямую из «живого»
  // дерева: только что созданный узел даёт группу в renderTree чуть позже.
  const group = ghostLayer() ? ghostLayer().svg : null
  const fromTree = rendererNodes()
  let played = 0
  if (group) {
    list.forEach((uid, i) => {
      const el = liveElByUid(uid, fromTree)
      if (!el) return
      const clone = el.cloneNode(true)
      clone.removeAttribute('data-uid')
      clone.classList.remove(APPEAR_CLASS, ENTER_CLASS)
      clone.classList.add(GHOST_CLASS)
      clone.style.setProperty('--prism-delay', Math.min(i * 22, 120) + 'ms')
      group.appendChild(clone)
      played++
      const kill = () => {
        clone.remove()
        cleanupLayer()
      }
      clone.addEventListener('animationend', kill, { once: true })
      setTimeout(kill, DUR_OUT + 400)   // R3: страховка, если событие не придёт
    })
    if (played) setTimeout(cleanupLayer, DUR_OUT + 600)
  }

  // ветки удаляемых узлов гаснут в тон
  list.forEach(uid => {
    edgePathsOf(uid).forEach(({ el }) => {
      el.classList.add(EDGE_COLLAPSE_CLASS)
      setTimeout(() => el.isConnected && el.classList.remove(EDGE_COLLAPSE_CLASS), DUR_OUT + 120)
    })
  })

  done()
  return played
}

/* Живой <g class="smm-node"> узла: сначала renderTree живого движка, потом
   data-uid (другая сборка движка может их проставлять). */
function liveElByUid(uid, treeNodes) {
  if (uid == null) return null
  const found = (treeNodes || rendererNodes()).find(n => n.uid === uid)
  if (found && found.group && found.group.node && found.group.node.isConnected) return found.group.node
  return document.querySelector('#map g.smm-node[data-uid="' + String(uid).replace(/"/g, '\\"') + '"]')
}

/* ───────────── §7 сворачивание ветви ───────────── */

function descendantsOf(uid) {
  const n = nodeById(uid)
  const out = []
  const walk = node => {
    if (node && node.uid != null) out.push(node.uid)
    ;((node && node.children) || []).forEach(walk)
  }
  if (n && n.children) n.children.forEach(walk)
  return out
}

/* §7: подтемы «уезжают к родителю» — каждый узел сдвигается по X в сторону
   родителя. Для правой ветви это минус, для левой — плюс. */
function shiftToParentFor(uid) {
  const n = nodeById(uid)
  if (!n || !n.parent) return -40
  let dir = n.dir
  if (dir !== 'left' && dir !== 'right') {
    const nx = Number.isFinite(n._left) ? n._left : 0
    const px = Number.isFinite(n.parent._left) ? n.parent._left : nx
    dir = nx < px ? 'left' : 'right'
  }
  return dir === 'left' ? 40 : -40
}

function animateCollapse(uid) {
  if (!canAnimate() || uid == null) return 0
  const kids = descendantsOf(uid)
  kids.forEach((kid, i) => {
    const el = nodeElById(kid)
    if (!el) return
    el.style.setProperty('--prism-delay', Math.min(i * 12, 90) + 'ms')
    el.classList.add(COLLAPSE_CLASS)
    setTimeout(() => {
      if (!el.isConnected) return
      el.classList.remove(COLLAPSE_CLASS)
      el.style.removeProperty('--prism-delay')
    }, DUR_COLLAPSE + 160)
  })
  return kids.length
}

/* ───────────── §4.3 сворачивание подтем КЛОНОМ ─────────────
   Движок в обработчике кнопки сначала делает execCommand('SET_NODE_EXPAND')
   (это mindMap.render()), и только потом испускает expand_btn_click — то есть
   к моменту события подтем в DOM уже нет. Поэтому снимок детей берём ДО
   команды: оборачиваем execCommand и при сворачивании узла с детьми
   раскладываем их клоны в g.prism-ghost-group. Клоны сами «съезжают в
   родителя» и гаснут, пока движок перерисовывает дерево. */
function snapshotChildren(uid) {
  const n = nodeById(uid)
  if (!n || !Array.isArray(n.children) || !n.children.length) return []
  return n.children.map(child => {
    const el = child && child.group && child.group.node
    if (!el || !el.isConnected) return null
    return { el, scroll: el.getBoundingClientRect() }
  }).filter(Boolean)
}

function playChildCollapse(parentUid) {
  if (!canAnimate()) return 0
  const snaps = snapshotChildren(parentUid)
  if (!snaps.length) return 0
  const made = ghostLayer()
  if (!made) return 0
  let played = 0
  snaps.forEach(({ el }, i) => {
    const clone = el.cloneNode(true)
    clone.removeAttribute('data-uid')
    clone.classList.remove(APPEAR_CLASS, ENTER_CLASS, GHOST_CLASS)
    clone.classList.add(COLLAPSE_CLASS)
    const uid = nodeIdOfEl(el)
    const n = uid != null ? nodeById(uid) : null
    // позиция живой темы в координатах холста — см. комментарий к
    // @keyframes prism-child-collapse в animations.css
    const pos = n && Number.isFinite(n._top) ? n._top + 'px' : '0px'
    clone.style.setProperty('--prism-pos', pos)
    clone.style.setProperty('--prism-to-parent', shiftToParentFor(uid) + 'px')
    clone.style.setProperty('--prism-delay', Math.min(i * STAGGER, STAGGER_MAX) + 'ms')
    clone.style.setProperty('--prism-origin', originFor(uid))
    made.svg.appendChild(clone)
    played++
    const kill = () => {
      clone.remove()
      scheduleCleanup(60)
    }
    clone.addEventListener('animationend', kill, { once: true })
    setTimeout(kill, DUR_COLLAPSE + STAGGER_MAX + 220)
  })
  return played
}

/* uid живого <g class="smm-node"> — обратный поиск по renderTree */
function nodeIdOfEl(el) {
  const found = rendererNodes().find(n => n.group && n.group.node === el)
  return found ? found.uid : null
}

/* ───────────── подписка на движок ───────────── */

function afterRender() {
  if (!mm) return
  const now = snapshotNodeIds()
  if (!prevIds) {          // R6: первый рендер — только снимок, без анимаций
    prevIds = now
    primed = true
    return
  }
  const added = [...now].filter(id => !prevIds.has(id))
  const removed = [...prevIds].filter(id => !now.has(id))
  prevIds = now
  if (removed.length) lastRemoved = removed
  if (added.length) animateAppear(added)
}

/* Перехват удаления: клонируем, пока элемент ещё в DOM (§5.2). Обёртка ставится
   один раз и ничего не делает, если анимации выключены.
   1.5.1 §4.3: здесь же — снимок подтем ДО сворачивания (движок испускает
   expand_btn_click уже после перерисовки дерева). */
function patchRemoveCommand() {
  if (!mm || mm.__animPatched) return
  mm.__animPatched = true
  const orig = mm.execCommand.bind(mm)
  mm.execCommand = function (cmd, ...rest) {
    if (cmd === 'REMOVE_NODE' && canAnimate()) {
      const active = (mm.renderer && mm.renderer.activeNodeList) || []
      const uids = active.filter(n => n && !n.isRoot).map(n => n.uid)
      if (uids.length) animateRemove(uids)
    }
    if (cmd === 'SET_NODE_EXPAND' && canAnimate()) {
      const node = rest[0]
      const next = rest[1]
      // expand бывает undefined у корневых данных — «не false» и есть «открыт»
      const wasExpanded = node && typeof node.getData === 'function' ? node.getData('expand') !== false : true
      if (node && node.uid != null && wasExpanded && next === false) {
        lastCollapsePlayed = playChildCollapse(node.uid)
      }
    }
    return orig(cmd, ...rest)
  }
}

let lastCollapsePlayed = 0

function bindCollapse() {
  if (!mm || typeof mm.on !== 'function') return
  // Движок сначала перерисовывает дерево и только потом испускает событие —
  // поэтому клоны подтем уже разложены в patchRemoveCommand (§4.3).
  mm.on('expand_btn_click', node => {
    if (!node || !node.uid) return
    const expanded = typeof node.getData === 'function' ? node.getData('expand') !== false : node.isExpand !== false
    if (expanded) return          // раскрытие — штатное появление новых узлов (§4.5)
    // ветви к детям гаснут в тон, если узел-родитель ещё жив
    node._lines && node._lines.forEach(line => {
      const el = line && line.node
      if (el && el.tagName === 'path') el.classList.add(EDGE_COLLAPSE_CLASS)
    })
  })
}

export function initAnimations(map) {
  if (!map) return null
  mm = map
  prevIds = snapshotNodeIds()   // снимок до первого render_end: R6
  primed = true
  try {
    mm.on('node_tree_render_end', afterRender)
  } catch (err) {
    console.error('[MindSheet] initAnimations: подписка не удалась', err)
    return null
  }
  patchRemoveCommand()
  bindCollapse()
  // 2.34: переезд узлов при перестройке раскладки + снятие переходов на драг/пан
  try { mm.on('node_tree_render_start', nodesMovingStart) } catch (_) {}
  try { mm.on('node_dragging', nodesMovingEnd) } catch (_) {}
  try { bindMotionGuards() } catch (_) {}

  window.__anim = {
    appear: uids => animateAppear(uids),
    remove: uids => animateRemove(uids),
    collapse: uid => animateCollapse(uid),
    collapseChildren: uid => playChildCollapse(uid),
    lastCollapse: () => lastCollapsePlayed,
    lastAppeared: () => lastAppeared.slice(),
    lastRemoved: () => lastRemoved.slice(),
    enabled: () => enabled(),
    primed: () => primed,
    ghosts: () => document.querySelectorAll('g.' + GHOST_GROUP + ' g.smm-node').length,
    zoomActive: () => {
      const el = zoomContainer()
      return !!(el && el.classList.contains(ZOOM_CLASS))
    },
    nodesMoving: () => {
      const el = document.getElementById('map')
      return !!(el && el.classList.contains(NODES_MOVING_CLASS))
    },
    setEnabled: on => {
      document.documentElement.classList.toggle('anim-off', !on)
      if (!on) {
        document.querySelectorAll('#map g.' + APPEAR_CLASS).forEach(el => {
          el.classList.remove(APPEAR_CLASS)
          el.style.removeProperty('--prism-delay')
        })
        document.querySelectorAll('g.' + GHOST_GROUP).forEach(g => g.remove())
        zoomAnimEnd()
        nodesMovingEnd()
      }
      return enabled()
    }
  }
  return window.__anim
}

export default initAnimations
