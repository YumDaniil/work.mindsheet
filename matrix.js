// MindSheet v2.23 — «Матрица» (L2): вид-таблица ветвей, НЕ раскладка канваса.
//
// В движке нет layout-класса «matrix» (в бандле слово встречается только в
// MathJax/svg.js; registerLayout/addLayout отсутствуют), поэтому в 2.23 это
// честный ВИД по образцу outline/Ганта — данные карты не меняются:
//   • колонки = ветви 1-го уровня (root.children);
//   • строки  = дети ветвей (до максимума детей у самой длинной ветви);
//   • ячейка (i, j) = columns[i].children[j]; пустых — «—»;
//   • клик по шапке/ячейке — переход к теме (GO_TARGET_NODE) и закрыть;
//   • Esc — закрыть; html.is-presenting / is-pitch — вид скрыт (product.css).
//
// Публичный API (проверка и отладка):
//   window.__matrix = initMatrix(mm, { toast })
//   .open() / .close() / .toggle() / .isOpen() / .render()
//   .counts() → { columns, rows, cells, filled, topics }
//   .columnUids() / .cellUids() / .clickColumn(i) / .clickCell(col, row)

const VIEW_ID = 'matrix-view'
const BODY_ID = 'matrix-body'
const BTN_ID = 'btn-matrix-dock'

let mm = null
let toast = () => {}
let view = null
let bodyEl = null
let btn = null
let countEl = null
let openState = false
let rafId = 0

/* ───────────────────────── helpers ───────────────────────── */

function plainText (data) {
  const raw = data && data.text != null ? String(data.text) : ''
  if (!raw) return ''
  if (data && data.richText === false) return raw
  if (raw.indexOf('<') === -1 && raw.indexOf('&') === -1) return raw
  const d = document.createElement('div')
  d.innerHTML = raw
  return (d.textContent || '').replace(/\s+/g, ' ').trim()
}

function nodeOfUid (uid) {
  if (!mm || !mm.renderer || typeof mm.renderer.findNodeByUid !== 'function') return null
  try { return mm.renderer.findNodeByUid(String(uid)) } catch (_) { return null }
}

function plural (n, one, few, many) {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return many
  if (b > 1 && b < 5) return few
  if (b === 1) return one
  return many
}

/** Модель таблицы из живого дерева: колонки-ветви и их дети. */
function buildModel () {
  let tree = null
  try { tree = mm ? mm.getData(false) : null } catch (_) { tree = null }
  const branches = (tree && tree.children) || []
  const columns = branches.map(b => ({
    uid: String(b.data && b.data.uid),
    title: plainText(b.data),
    children: (b.children || []).map(c => ({
      uid: String(c.data && c.data.uid),
      title: plainText(c.data)
    }))
  }))
  const rows = columns.reduce((m, c) => Math.max(m, c.children.length), 0)
  let filled = 0
  columns.forEach(c => { filled += c.children.length })
  return { columns, rows, filled }
}

/* ───────────────────────── рендер ───────────────────────── */

function renderNow () {
  if (!openState || !bodyEl || !mm) return 0
  const model = buildModel()
  const scroll = bodyEl.scrollTop
  bodyEl.innerHTML = ''

  if (!model.columns.length) {
    const empty = document.createElement('div')
    empty.className = 'mx-empty'
    empty.textContent = 'В этой карте нет ветвей — матрицу не из чего собрать.'
    bodyEl.appendChild(empty)
    if (countEl) countEl.textContent = '0 ветвей'
    return 0
  }

  const table = document.createElement('table')
  table.className = 'mx-table'
  table.setAttribute('role', 'grid')
  table.setAttribute('aria-label', 'Матрица: ветви по столбцам')

  const thead = document.createElement('thead')
  const headRow = document.createElement('tr')
  model.columns.forEach((col, i) => {
    const th = document.createElement('th')
    th.className = 'mx-th mx-col'
    th.scope = 'col'
    th.dataset.col = String(i)
    th.dataset.uid = col.uid
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'mx-col-btn'
    b.dataset.uid = col.uid
    b.title = col.title + ' — перейти к ветви'
    const label = document.createElement('span')
    label.className = 'mx-col-title'
    label.textContent = col.title || 'Без названия'
    const num = document.createElement('span')
    num.className = 'mx-col-n'
    num.textContent = String(col.children.length)
    b.append(label, num)
    th.appendChild(b)
    headRow.appendChild(th)
  })
  thead.appendChild(headRow)
  table.appendChild(thead)

  const tbody = document.createElement('tbody')
  for (let r = 0; r < model.rows; r++) {
    const tr = document.createElement('tr')
    tr.className = 'mx-row'
    tr.dataset.row = String(r)
    model.columns.forEach((col, i) => {
      const td = document.createElement('td')
      td.className = 'mx-td mx-cell'
      td.dataset.col = String(i)
      td.dataset.row = String(r)
      const child = col.children[r]
      if (child) {
        td.dataset.uid = child.uid
        td.classList.add('is-filled')
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'mx-cell-btn'
        b.dataset.uid = child.uid
        b.title = child.title + ' — перейти к теме'
        b.textContent = child.title || 'Без названия'
        td.appendChild(b)
      } else {
        td.classList.add('is-empty')
        const dash = document.createElement('span')
        dash.className = 'mx-dash'
        dash.setAttribute('aria-hidden', 'true')
        dash.textContent = '—'
        td.appendChild(dash)
      }
      tr.appendChild(td)
    })
    tbody.appendChild(tr)
  }
  table.appendChild(tbody)
  bodyEl.appendChild(table)
  bodyEl.scrollTop = scroll
  if (countEl) {
    countEl.textContent = model.columns.length + ' ' + plural(model.columns.length, 'ветвь', 'ветви', 'ветвей') +
      ' · ' + model.filled + ' ' + plural(model.filled, 'тема', 'темы', 'тем')
  }
  return model.filled
}

function scheduleRender () {
  if (!openState) return
  if (rafId) return
  rafId = requestAnimationFrame(() => {
    rafId = 0
    renderNow()
  })
}

/* ───────────────────────── переход и открытие ───────────────────────── */

function goToUid (uid) {
  if (!mm) return false
  const id = String(uid)
  closeMatrix()
  let done = false
  const finish = () => {
    if (done) return
    done = true
    setTimeout(() => {
      const inst = nodeOfUid(id)
      if (!inst) return
      try {
        if (typeof inst.active === 'function' && (mm.renderer.activeNodeList || []).indexOf(inst) === -1) inst.active()
      } catch (_) {}
      try {
        if (mm.renderer && typeof mm.renderer.moveNodeToCenter === 'function') mm.renderer.moveNodeToCenter(inst)
      } catch (_) {}
    }, 60)
  }
  try {
    mm.execCommand('GO_TARGET_NODE', id, finish)
  } catch (_) {}
  setTimeout(finish, 250)
  return true
}

function syncButton () {
  if (!btn) return
  btn.classList.toggle('is-active', openState)
  btn.setAttribute('aria-pressed', openState ? 'true' : 'false')
}

function closeMatrix () {
  if (!openState) return false
  openState = false
  if (view) view.hidden = true
  syncButton()
  return true
}

function openMatrix () {
  if (!mm || !view) return false
  if (openState) { renderNow(); return true }
  try { if (window.__gantt && typeof window.__gantt.isOpen === 'function' && window.__gantt.isOpen()) window.__gantt.close() } catch (_) {}
  try { if (window.__outline && typeof window.__outline.isOpen === 'function' && window.__outline.isOpen()) window.__outline.close() } catch (_) {}
  try {
    if (window.__aiChat && typeof window.__aiChat.isOpen === 'function' && window.__aiChat.isOpen()) {
      window.__aiChat.close('view')
    }
  } catch (_) {}
  openState = true
  view.hidden = false
  syncButton()
  renderNow()
  return true
}

function toggleMatrix () {
  return openState ? closeMatrix() : openMatrix()
}

/* ───────────────────────── события ───────────────────────── */

function onBodyClick (ev) {
  const target = ev.target
  if (!target || !target.closest) return
  const cell = target.closest('.mx-cell-btn')
  if (cell) {
    ev.preventDefault()
    goToUid(String(cell.dataset.uid || ''))
    return
  }
  const col = target.closest('.mx-col-btn')
  if (col) {
    ev.preventDefault()
    goToUid(String(col.dataset.uid || ''))
  }
}

function onDocKeyDown (ev) {
  if (!openState) return
  if (ev.key !== 'Escape' && ev.keyCode !== 27) return
  const t = ev.target
  if (t && t.closest && t.closest('#settings, #search-pop, #prism-extras-pop, #prism-note-editor')) return
  const s = document.getElementById('settings')
  if (s && !s.hidden) return
  ev.preventDefault()
  ev.stopPropagation()
  closeMatrix()
}

/* ───────────────────────── init ───────────────────────── */

export function initMatrix (map, opts = {}) {
  mm = map
  toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  view = document.getElementById(VIEW_ID)
  bodyEl = document.getElementById(BODY_ID)
  btn = document.getElementById(BTN_ID)
  countEl = document.getElementById('matrix-count')
  if (!view || !bodyEl) return null

  openState = false

  if (btn) btn.addEventListener('click', ev => {
    ev.preventDefault()
    toggleMatrix()
  })
  const closeBtn = document.getElementById('matrix-close')
  if (closeBtn) closeBtn.addEventListener('click', ev => {
    ev.preventDefault()
    closeMatrix()
  })
  bodyEl.addEventListener('click', onBodyClick)
  window.addEventListener('keydown', onDocKeyDown, true)

  try {
    mm.on('data_change', () => scheduleRender())
    mm.on('back_forward', () => scheduleRender())
    mm.on('node_tree_render_end', () => scheduleRender())
  } catch (_) {}

  const api = {
    open: openMatrix,
    close: closeMatrix,
    toggle: toggleMatrix,
    isOpen: () => openState,
    render: () => renderNow(),
    counts: () => {
      const model = buildModel()
      return {
        columns: model.columns.length,
        rows: model.rows,
        cells: model.columns.length * model.rows,
        filled: model.filled,
        topics: model.filled
      }
    },
    columnUids: () => buildModel().columns.map(c => c.uid),
    cellUids: () => {
      const model = buildModel()
      const out = []
      for (let r = 0; r < model.rows; r++) {
        model.columns.forEach(c => { if (c.children[r]) out.push(c.children[r].uid) })
      }
      return out
    },
    title: () => {
      const el = bodyEl && bodyEl.querySelector('.mx-col-title')
      return el ? el.textContent : ''
    },
    clickColumn: i => {
      const el = bodyEl && bodyEl.querySelector('.mx-col-btn')
      const list = bodyEl ? bodyEl.querySelectorAll('.mx-col-btn') : []
      const b = list[Number(i)]
      if (!b) return false
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return !!el
    },
    clickCell: (col, row) => {
      const b = bodyEl && bodyEl.querySelector(
        '.mx-cell[data-col="' + Number(col) + '"][data-row="' + Number(row) + '"] .mx-cell-btn')
      if (!b) return false
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return true
    },
    view: () => view
  }
  window.__matrix = api
  syncButton()
  return api
}

export default initMatrix
