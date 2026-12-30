// MindSheet v2.16 — заметка к теме (ПЛАН-v2 раздел «Версия 2.5»).
//
// Что делает:
//   • Иконку заметки, которую рисует сам движок (`svg.smm-node-note` со своим
//     тултипом), прячет notes.css — у нас маркер и своя подсказка, два значка
//     рядом не нужны.
//   • У темы с `data.note` в DOM появляется маленький янтарный кружок-маркер
//     справа от текста. Класс `.prism-note-marker`, атрибут `data-note-for="<uid>"`.
//     Маркер — обычный <button> в СВОЁМ слое `.prism-notes-layer` поверх карты
//     (position: fixed, pointer-events: none у слоя, auto у маркера), а НЕ внутри
//     <svg>: только так его можно надёжно навести и дважды кликнуть.
//   • Наведение на маркер — свой тултип `#prism-note-tip` с первыми 200 символами.
//   • Двойной клик по маркеру — панель редактирования `#prism-note-editor`
//     (textarea + «Сохранить» / «Удалить»), рядом с маркером, закрытие по Esc
//     и кликом мимо.
//
// ХРАНЕНИЕ: заметка живёт в данных узла движка — `node.nodeData.data.note`.
// ФОРМАТ КАРТЫ НЕ МЕНЯЕТСЯ: это то же поле `data.note`, которое движок
// (`TextEdit`/`Node.innerPaddingLeft`, плагин заметок) уже понимает и которое
// уходит в файл как есть. File-формат обеих веток — `getData(true)` целиком,
// поэтому `note` переживает сохранение без правок library.js/formats.js.
//
// Запись — ТОЛЬКО командой движка `SET_NODE_DATA`:
//   mm.execCommand('SET_NODE_DATA', node, { note: '…' })  → history + data_change
// затем `setNodeDataRender`-подобная перерисовка нужного узла (`node.reRender()`,
// иначе `mm.render()`), чтобы ширина текста пересчиталась под новый отступ
// под маркер. Прямая запись `nodeData.data.note` (как в `renderer.setNodeData`)
// не попадает в историю движка — используем её только как запасной путь.
//
// Публичный API (проверка и отладка):
//   window.__notes = initNotes(mm, { toast })
//   .setNote(nodeOrUid, text) → boolean
//   .getNote(nodeOrUid)       → string
//   .removeNote(nodeOrUid)    → boolean
//   .open(uid) / .save() / .close()
//   .count()                  → количество маркеров в DOM
//   .tipVisible() / .editorOpen() / .tipText() / .markerUids()

const MARKER_CLASS = 'prism-note-marker'
const LAYER_CLASS = 'prism-notes-layer'
const TIP_ID = 'prism-note-tip'
const EDITOR_ID = 'prism-note-editor'
const TIP_CHARS = 200        // «первые 200 символов» для подсказки
const GAP = 5                // зазор между текстом и маркером, px
const MARKER = 7             // диаметр маркера, px (6 px + 1 px обводки)
const PAD_LEFT = 13          // отступ текста слева под маркер (≈ MARKER + GAP)
const HOLD_MS = 220          // не пересчитывать чаще, чем раз в 220 мс
const SAFE = 260             // сколько держать «плохие» размеры вместо последних

let mm = null
let toast = () => {}
let layer = null
let tipEl = null
let tipText = ''
let tipAnchor = null
let holdUntil = 0
let rafId = 0
let lastSig = ''
let hoverUid = null
let openUid = null
let editorEl = null
let editorFor = null      // uid, чью заметку редактирует панель
let unwrapTimers = []

/* ───────────────────────── helpers ───────────────────────── */

function cssUid(uid) {
  return String(uid).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Текст узла без HTML (RichText хранит `data.text` как `<p>…</p>`). */
function plainText(text) {
  if (!text) return ''
  if (String(text).indexOf('<') === -1) return String(text)
  const d = document.createElement('div')
  d.innerHTML = String(text)
  return (d.textContent || '').replace(/\s+/g, ' ').trim()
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

function noteOf(node) {
  const d = dataOf(node)
  const note = d && d.note
  return typeof note === 'string' ? note : ''
}

/** Заметка у узла с этим uid — по живому дереву (а не по DOM). */
function hasNote(uid) {
  const n = nodeOf(uid)
  return !!noteOf(n)
}

/* ───────────────────────── слой и маркеры ───────────────────────── */

function ensureLayer() {
  if (layer && layer.isConnected) return layer
  layer = document.createElement('div')
  layer.className = LAYER_CLASS
  document.body.appendChild(layer)
  return layer
}

function ensureTip() {
  if (tipEl && tipEl.isConnected) return tipEl
  tipEl = document.createElement('div')
  tipEl.id = TIP_ID
  tipEl.setAttribute('role', 'tooltip')
  tipEl.hidden = true
  document.body.appendChild(tipEl)
  return tipEl
}

/** Позиция маркера для живого узла: справа от текста внутри темы. */
function anchorFor(node) {
  const fo = node.group && node.group.node &&
    node.group.node.querySelector('foreignObject')
  let r = fo ? fo.getBoundingClientRect() : null
  if (!r || !(r.width > 1 && r.height > 1)) {
    const g = node.group && node.group.node
    r = g ? g.getBoundingClientRect() : null
  }
  if (!r || !(r.width > 0 || r.height > 0)) {
    // размер недоступен (свёрнутая/скрытая тема) — берём собственные
    // координаты узла: left/top/width/height в системе холста.
    const m = (mm && mm.draw && typeof mm.draw.transform === 'function')
      ? mm.draw.transform() : { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0 }
    const w = Number(node.width) || 0
    const h = Number(node.height) || 0
    r = {
      left: (Number(node._left) || 0) * m.scaleX + m.translateX,
      top: (Number(node._top) || 0) * m.scaleY + m.translateY,
      width: w * m.scaleX,
      height: h * m.scaleY
    }
  }
  return {
    x: r.left + r.width + GAP,
    y: r.top + r.height / 2
  }
}

function visibleMarker(uid) {
  return layer && layer.querySelector('.' + MARKER_CLASS +
    '[data-note-for="' + cssUid(uid) + '"]')
}

/** Перерисовать маркеры — по текущему дереву движка. */
function sync(force) {
  if (!mm || !document.body) return 0
  /* 2.21 (N2): в презентации слой заметок не показываем. */
  if (mm.demonstrate && mm.demonstrate.isInDemonstrate) {
    try { ensureLayer().style.display = 'none' } catch (_) {}
    return 0
  }
  const host = ensureLayer()
  if (layer && layer.style.display === 'none') layer.style.display = ''
  const wanted = []
  let sig = ''
  liveNodes().forEach(node => {
    const note = noteOf(node)
    if (!note) return
    const uid = String(node.uid)
    const p = anchorFor(node)
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return
    const x = Math.round(p.x)
    const y = Math.round(p.y)
    wanted.push({ uid, x, y, note })
    sig += uid + ':' + x + ',' + y + ':' + note.length + ';'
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
      el.setAttribute('data-note-for', item.uid)
      el.setAttribute('aria-label', 'Заметка к теме')
      el.tabIndex = -1
      bindMarker(el)
      host.appendChild(el)
    }
    el.style.left = (item.x - MARKER / 2) + 'px'
    el.style.top = (item.y - MARKER / 2) + 'px'
    el._prismNote = item.note
  })
  // убрать маркеры тем, у которых заметки больше нет (или тема исчезла)
  host.querySelectorAll('.' + MARKER_CLASS).forEach(el => {
    if (!seen.has(el.getAttribute('data-note-for'))) el.remove()
  })
  window.__noteMarkerCount = wanted.length
  return wanted.length
}

/** Отложенная синхронизация после перерисовки дерева. */
function syncSoon() {
  if (rafId) return
  rafId = (window.requestAnimationFrame || setTimeout)(() => {
    rafId = 0
    sync(false)
  })
}

/* ───────────────────────── отступ под маркер ───────────────────────── */

/**
 * Текст темы получает отступ слева — иначе маркер ложится поверх первой
 * буквы (у RichText foreignObject шириной в текст и не больше).
 * Меняем только padding-left/right, полей uвходных стилей движка не трогаем.
 */
function notePadding(uids) {
  const saved = []
  uids.forEach(uid => {
    const node = nodeOf(uid)
    const nodeEl = node && node.group && node.group.node
    const fo = nodeEl && nodeEl.querySelector('foreignObject')
    const inner = fo && (fo.firstElementChild || fo)
    if (!inner || !inner.style) return
    saved.push([inner, inner.style.paddingLeft, inner.style.paddingRight])
    inner.style.paddingLeft = PAD_LEFT + 'px'
    inner.style.paddingRight = GAP + 'px'
  })
  return saved
}

function withNotePadding(uids, fn) {
  const saved = notePadding(uids)
  try {
    return fn()
  } finally {
    saved.forEach(([el, l, r]) => {
      if (l) el.style.paddingLeft = l; else el.style.removeProperty('padding-left')
      if (r) el.style.paddingRight = r; else el.style.removeProperty('padding-right')
    })
  }
}

/** Окружность всего поддерева с отступом у темы (меряем ширину заново). */
function rerenderNode(node) {
  if (!node) return
  if (typeof node.reRender === 'function' && node.reRender()) return
  if (typeof mm.render === 'function') mm.render()
}

/* ───────────────────────── тултип ───────────────────────── */

function tipTextFor(note) {
  const s = String(note).replace(/\r\n/g, '\n').trim()
  if (s.length <= TIP_CHARS) return s
  return s.slice(0, TIP_CHARS).replace(/\s+$/, '') + '…'
}

function showTip(el) {
  const note = el._prismNote || ''
  if (!note) return
  const t = ensureTip()
  tipText = tipTextFor(note)
  t.textContent = tipText
  t.hidden = false
  placeTip(el)
  el.classList.add('is-open')
}

function placeTip(el) {
  const t = ensureTip()
  const r = el.getBoundingClientRect()
  const tr = t.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const maxW = Math.min(320, Math.max(180, vw - 32))
  t.style.maxWidth = maxW + 'px'
  t.style.width = 'max-content'
  let x = r.right + 10
  if (x + tr.width > vw - 12) x = Math.max(12, r.left - tr.width - 10)
  let y = r.top + r.height / 2 - tr.height / 2
  y = Math.max(12, Math.min(y, vh - tr.height - 12))
  t.style.left = Math.round(x) + 'px'
  t.style.top = Math.round(y) + 'px'
}

function hideTip() {
  if (tipEl) tipEl.hidden = true
  if (tipAnchor) tipAnchor.classList.remove('is-open')
  tipAnchor = null
  tipText = ''
  hoverUid = null
}

/* ───────────────────────── редактор ───────────────────────── */

function ensureEditor() {
  if (editorEl && editorEl.isConnected) return editorEl
  const root = document.createElement('div')
  root.id = EDITOR_ID
  root.hidden = true
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', 'Заметка к теме')
  root.innerHTML =
    '<div class="pne-head">' +
      '<span class="pne-title">Заметка</span>' +
      '<button type="button" class="pne-close" title="Закрыть (Esc)" aria-label="Закрыть">✕</button>' +
    '</div>' +
    '<textarea class="pne-area" spellcheck="true" rows="6" ' +
      'placeholder="Текст заметки — он не попадёт на карту"></textarea>' +
    '<div class="pne-foot">' +
      '<button type="button" class="pne-btn pne-delete">Удалить</button>' +
      '<span class="pne-spacer"></span>' +
      '<button type="button" class="pne-btn pne-save pne-primary">Сохранить</button>' +
    '</div>'
  document.body.appendChild(root)

  root.querySelector('.pne-close').addEventListener('click', () => close())
  root.querySelector('.pne-save').addEventListener('click', () => save())
  root.querySelector('.pne-delete').addEventListener('click', () => removeNote(editorFor))
  // Esc внутри textarea: поймать до движка и закрыть панель
  root.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' || ev.keyCode === 27) {
      ev.preventDefault()
      ev.stopPropagation()
      close()
    }
  })
  // клик мимо панели (по карте, по слою) — закрыть
  document.addEventListener('pointerdown', ev => {
    if (root.hidden) return
    if (root.contains(ev.target)) return
    close()
  }, true)
  // маркер убран из DOM или тема исчезла — панель закрывается
  editorEl = root
  return root
}

function open(uid) {
  const node = nodeOf(uid)
  if (!node) return false
  const root = ensureEditor()
  editorFor = String(uid)
  openUid = editorFor
  hideTip()
  const area = root.querySelector('.pne-area')
  area.value = noteOf(node)
  const has = !!area.value
  root.querySelector('.pne-delete').disabled = !has
  root.hidden = false
  placeEditor(root, visibleMarker(uid))
  root.classList.add('is-open')
  setTimeout(() => {
    try {
      area.focus()
      area.setSelectionRange(area.value.length, area.value.length)
    } catch (_) {}
  }, 0)
  return true
}

function placeEditor(root, markerEl) {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const w = Math.min(340, Math.max(240, vw - 32))
  root.style.width = w + 'px'
  const r = markerEl ? markerEl.getBoundingClientRect() : null
  const er = root.getBoundingClientRect()
  let x = r ? r.right + 12 : vw / 2 - w / 2
  let y = r ? r.top - 10 : vh / 2 - er.height / 2
  x = Math.max(12, Math.min(x, vw - w - 12))
  y = Math.max(12, Math.min(y, vh - (er.height || 220) - 12))
  root.style.left = Math.round(x) + 'px'
  root.style.top = Math.round(y) + 'px'
}

function close() {
  if (!editorEl || editorEl.hidden) { openUid = null; return false }
  editorEl.hidden = true
  editorEl.classList.remove('is-open')
  editorFor = null
  openUid = null
  return true
}

/* ───────────────────────── запись заметки ───────────────────────── */

/**
 * Записать заметку в данные узла. Пустая строка = удалить.
 * Пишем командой движка SET_NODE_DATA (история + data_change), затем
 * перерисовываем узел — уже с новым отступом под маркер.
 */
function setNote(nodeOrUid, text) {
  const node = nodeOf(nodeOrUid)
  if (!node) return false
  const uid = String(node.uid)
  const value = String(text == null ? '' : text).replace(/\r\n/g, '\n')
  const prev = noteOf(node)
  if (value === prev) { sync(true); return true }

  const write = () => {
    if (value) {
      try {
        mm.execCommand('SET_NODE_DATA', node, { note: value })
      } catch (_) {
        const d = dataOf(node)
        if (!d) return
        d.note = value
      }
      if (noteOf(node) !== value) {
        const d = dataOf(node)
        if (d) d.note = value
      }
    } else if (dataOf(node)) {
      // удаление: ключ убираем совсем, чтобы в файле не осталось `note: ''`
      try {
        mm.execCommand('SET_NODE_DATA', node, { note: '' })
      } catch (_) {}
      delete dataOf(node).note
    }
    rerenderNode(node)
  }

  // Добавление: перерисовать узел УЖЕ с отступом (иначе маркер ляжет на текст).
  // Удаление: заметка ушла из данных, отступ снимает sync() — тема вернётся
  // к прежней ширине следующей перерисовкой движка.
  withNotePadding(value ? [uid] : [], write)
  sync(true)
  return noteOf(node) === value
}

function getNote(nodeOrUid) {
  return noteOf(nodeOf(nodeOrUid))
}

function removeNote(nodeOrUid) {
  const node = nodeOf(nodeOrUid)
  if (!node) return false
  const uid = String(node.uid)
  // отступ убираем вместе с перерисовкой — тема снова занимает ту же ширину
  if (dataOf(node)) {
    try { mm.execCommand('SET_NODE_DATA', node, { note: '' }) } catch (_) {}
    delete dataOf(node).note
    rerenderNode(node)
  }
  if (editorFor === uid) close()
  sync(true)
  return !dataOf(node) || dataOf(node).note === undefined
}

function save() {
  if (!editorEl || editorEl.hidden || !editorFor) return false
  const uid = editorFor
  const area = editorEl.querySelector('.pne-area')
  const text = area ? area.value : ''
  const ok = setNote(uid, text)
  if (ok) {
    close()
    if (toast) toast(text.trim() ? 'Заметка сохранена' : 'Заметка удалена')
  } else if (toast) {
    toast('Не удалось сохранить заметку')
  }
  return ok
}

/* ───────────────────────── привязки ───────────────────────── */

function bindMarker(el) {
  el.addEventListener('pointerenter', () => {
    if (editorEl && !editorEl.hidden && editorFor === el.getAttribute('data-note-for')) return
    hideTip()
    tipAnchor = el
    hoverUid = el.getAttribute('data-note-for')
    showTip(el)
  })
  el.addEventListener('pointerleave', () => {
    if (tipAnchor === el) hideTip()
  })
  el.addEventListener('click', ev => {
    // одиночный клик ничего не делает — только наведение
    ev.preventDefault()
    ev.stopPropagation()
  })
  el.addEventListener('dblclick', ev => {
    ev.preventDefault()
    ev.stopPropagation()
    open(el.getAttribute('data-note-for'))
  })
}

function bindMap() {
  // та же точка, что у анимаций в ui.js: после перерисовки дерева
  mm.on('node_tree_render_end', () => syncSoon())
  mm.on('data_change', () => syncSoon())
  mm.on('back_forward', () => syncNow())
  mm.on('scale', () => syncNow())
  mm.on('view_data_change', () => syncNow())
}

/** Камера/масштаб двигаются на каждый кадр — маркеры следуют, но не чаще HOLD_MS. */
function syncNow() {
  const now = Date.now()
  if (now < holdUntil) { syncSoon(); return }
  holdUntil = now + HOLD_MS
  sync(false)
}

function bindWindow() {
  window.addEventListener('resize', () => { holdUntil = 0; sync(true) })
  window.addEventListener('scroll', () => syncNow(), true)
  document.addEventListener('keydown', ev => {
    if ((ev.key === 'Escape' || ev.keyCode === 27) && editorEl && !editorEl.hidden) {
      ev.preventDefault()
      ev.stopPropagation()
      close()
    }
  }, true)
}

/** Снять отступ под маркер со всех тем (когда заметок нет вовсе). */
function clearPadding() {
  unwrapTimers.forEach(t => clearTimeout(t))
  unwrapTimers = []
  document.querySelectorAll('#map foreignObject [style*="padding-left"]').forEach(el => {
    if (el.style.paddingLeft === PAD_LEFT + 'px' && el.style.paddingRight === GAP + 'px') {
      el.style.removeProperty('padding-left')
      el.style.removeProperty('padding-right')
    }
  })
}

/* ───────────────────────── init ───────────────────────── */

export function initNotes(map, opts) {
  if (!map) return null
  mm = map
  toast = (opts && opts.toast) || (() => {})
  lastSig = ''
  holdUntil = 0

  bindMap()
  bindWindow()
  // первый рендер мог уже пройти до подписки — синхронизируемся сейчас и после
  sync(true)
  syncSoon()

  const api = {
    setNote,
    getNote,
    removeNote,
    hasNote,
    open,
    save,
    close,
    sync: () => sync(true),
    count: () => (layer ? layer.querySelectorAll('.' + MARKER_CLASS).length : 0),
    markerUids: () => (layer
      ? [...layer.querySelectorAll('.' + MARKER_CLASS)].map(el => el.getAttribute('data-note-for'))
      : []),
    markerFor: uid => !!visibleMarker(String(uid)),
    tipVisible: () => !!(tipEl && !tipEl.hidden),
    tipText: () => (tipEl && !tipEl.hidden ? tipEl.textContent : ''),
    hover: uid => {
      const el = visibleMarker(String(uid))
      if (!el) return false
      if (tipAnchor) tipAnchor.classList.remove('is-open')
      tipAnchor = el
      hoverUid = String(uid)
      showTip(el)
      return true
    },
    unhover: () => { hideTip(); return true },
    editorOpen: () => !!(editorEl && !editorEl.hidden),
    editorFor: () => editorFor,
    editorText: () => (editorEl ? editorEl.querySelector('.pne-area').value : ''),
    clearPadding,
    nodes: () => liveNodes().length
  }
  window.__notes = api
  return api
}

export default initNotes
