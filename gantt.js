// MindSheet v2.22 — диаграмма Ганта (P1).
//
// Задачи листа — узлы с node.data.prismTask = { done, start, due }
// (start/due — строки 'YYYY-MM-DD'; старые задачи без дат читаются как '').
// Оверлей #gantt-view (по образцу outline): список задач, колонка дат
// (два input[type=date]), таймлайн min(start)…max(due).
//   • клик по названию — переход к теме (GO_TARGET_NODE) и закрыть;
//   • правка даты — SET_NODE_DATA(node, { prismTask: {...old, start, due} })
//     (done и прочие поля не затираются);
//   • полоса: left=(start-min)/days*100%, width=(due-start+1)/days*100%,
//     done — приглушённая; линия «сегодня» — если входит в диапазон;
//   • задачи без дат — секция «Без дат» + кнопка «Даты» (today…today+3);
//   • Esc закрывает; data_change / back_forward / node_tree_render_end —
//     перерисовка с сохранением scroll; при html.is-presenting не показываем.
//
// Публичный API (проверка и отладка):
//   window.__gantt = initGantt(mm, { toast })
//   .open() / .close() / .toggle() / .isOpen() / .render()
//   .rows() / .undated() / .barOf(uid) / .setDate(uid, field, value)
//   .fillDates(uid) / .tasks()

const VIEW_ID = 'gantt-view'
const BODY_ID = 'gantt-body'
const BTN_ID = 'btn-gantt-dock'
const DAY_MS = 86400000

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

function pad2 (n) {
  return n < 10 ? '0' + n : String(n)
}

/** 'YYYY-MM-DD' → номер дня (UTC), либо null. */
function dateToDay (s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''))
  if (!m) return null
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3])
  const t = Date.UTC(y, mo - 1, d)
  const dt = new Date(t)
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return Math.round(t / DAY_MS)
}

function dayToDate (day) {
  const d = new Date(day * DAY_MS)
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
}

function todayDay () {
  const d = new Date()
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
}

function isTaskData (d) {
  return !!(d && d.prismTask && typeof d.prismTask === 'object')
}

/* ───────────────────────── модель ───────────────────────── */

function treeData () {
  try { return mm && typeof mm.getData === 'function' ? mm.getData(false) : null } catch (_) { return null }
}

function findTreeNode (uid) {
  const id = String(uid)
  const tree = treeData()
  const find = n => {
    if (!n) return null
    if (n.data && String(n.data.uid) === id) return n
    const kids = n.children || []
    for (let i = 0; i < kids.length; i++) {
      const f = find(kids[i])
      if (f) return f
    }
    return null
  }
  return tree ? find(tree) : null
}

function nodeOfUid (uid) {
  if (!mm || !mm.renderer) return null
  const id = String(uid)
  try {
    if (typeof mm.renderer.findNodeByUid === 'function') {
      const n = mm.renderer.findNodeByUid(id)
      if (n) return n
    }
  } catch (_) {}
  const out = []
  const walk = n => {
    if (n && n._node) out.push(n._node)
    ;(n && n.children || []).forEach(walk)
  }
  try { walk(mm.renderer.renderTree) } catch (_) {}
  return out.find(n => String(n.uid) === id) || null
}

/** Все задачи листа в порядке обхода: [{uid, text, task:{done,start,due}, order}] */
function collectTasks () {
  const tree = treeData()
  const out = []
  let order = 0
  const walk = n => {
    if (!n || !n.data) return
    if (isTaskData(n.data)) {
      const t = n.data.prismTask
      out.push({
        uid: String(n.data.uid),
        text: plainText(n.data) || 'Без названия',
        task: {
          done: !!t.done,
          start: typeof t.start === 'string' ? t.start : '',
          due: typeof t.due === 'string' ? t.due : ''
        },
        order: order++
      })
    }
    ;(n.children || []).forEach(walk)
  }
  if (tree) walk(tree)
  return out
}

function classify () {
  const all = collectTasks()
  const dated = []
  const undated = []
  all.forEach(t => {
    const s = dateToDay(t.task.start)
    const d = dateToDay(t.task.due)
    if (s != null && d != null) dated.push({ ...t, s, d })
    else undated.push(t)
  })
  dated.sort((a, b) => (a.s - b.s) || (a.d - b.d) || (a.order - b.order))
  return { all, dated, undated }
}

function barFor (t, min, days) {
  const s = Math.min(t.s, t.d)
  const d = Math.max(t.s, t.d)
  const left = Math.max(0, Math.min(100, ((s - min) / days) * 100))
  const width = Math.max(0, Math.min(100 - left, ((d - s + 1) / days) * 100))
  return { left, width }
}

/* ───────────────────────── запись ───────────────────────── */

function updateDate (uid, field, value) {
  const found = findTreeNode(uid)
  if (!found || !isTaskData(found.data)) return false
  const old = found.data.prismTask
  const next = Object.assign({}, old, { [field]: String(value == null ? '' : value) })
  const s = dateToDay(next.start)
  const d = dateToDay(next.due)
  /* Срок раньше начала — подтянуть вторую дату, чтобы полоса не была отрицательной. */
  if (s != null && d != null) {
    if (field === 'start' && s > d) next.due = next.start
    if (field === 'due' && d < s) next.start = next.due
  }
  if (String(old.start || '') === String(next.start || '') &&
      String(old.due || '') === String(next.due || '') &&
      String(old[field] || '') === String(next[field] || '')) {
    return false
  }
  const node = nodeOfUid(uid)
  if (!node) return false
  try {
    mm.execCommand('SET_NODE_DATA', node, { prismTask: next })
  } catch (err) {
    if (toast) toast('Дата: ' + (err && err.message ? err.message : err))
    return false
  }
  scheduleRender()
  return true
}

function fillDates (uid) {
  const found = findTreeNode(uid)
  if (!found || !isTaskData(found.data)) return false
  const old = found.data.prismTask
  const today = todayDay()
  const next = Object.assign({}, old, { start: dayToDate(today), due: dayToDate(today + 3) })
  const node = nodeOfUid(uid)
  if (!node) return false
  try {
    mm.execCommand('SET_NODE_DATA', node, { prismTask: next })
  } catch (err) {
    if (toast) toast('Даты: ' + (err && err.message ? err.message : err))
    return false
  }
  scheduleRender()
  return true
}

/* ───────────────────────── рендер ───────────────────────── */

function makeEl (tag, cls, text) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text != null) n.textContent = text
  return n
}

function renderNow () {
  if (!openState || !bodyEl || !mm) return 0
  if (document.documentElement.classList.contains('is-presenting')) return 0
  const scroll = bodyEl.scrollTop
  const { dated, undated } = classify()

  let min = Infinity
  let max = -Infinity
  dated.forEach(t => {
    if (t.s < min) min = t.s
    if (t.d > max) max = t.d
  })
  let days = dated.length ? (max - min + 1) : 0
  if (!(days > 0)) days = 1
  const today = todayDay()
  const todayIn = dated.length > 0 && today >= min && today <= max
  const todayLeft = todayIn ? Math.max(0, Math.min(100, ((today - min) / days) * 100)) : null

  const frag = document.createDocumentFragment()

  if (dated.length) {
    const head = makeEl('div', 'gantt-row gantt-headrow')
    head.appendChild(makeEl('div', 'gantt-col gantt-col-name', 'Задача'))
    head.appendChild(makeEl('div', 'gantt-col gantt-col-dates', 'Даты'))
    const trackHead = makeEl('div', 'gantt-col gantt-col-track',
      dayToDate(min) + ' — ' + dayToDate(max) + ' · ' + days + ' дн.' + (days > 60 ? ' · сжато' : ''))
    head.appendChild(trackHead)
    frag.appendChild(head)

    dated.forEach(t => {
      const row = makeEl('div', 'gantt-row is-dated' + (t.task.done ? ' is-done' : ''))
      row.dataset.uid = t.uid

      const name = makeEl('button', 'gantt-name', t.text)
      name.type = 'button'
      name.dataset.uid = t.uid
      name.title = 'Перейти к теме'
      row.appendChild(name)

      const dates = makeEl('div', 'gantt-col gantt-col-dates')
      const start = document.createElement('input')
      start.type = 'date'
      start.className = 'gantt-date gantt-start'
      start.dataset.uid = t.uid
      start.setAttribute('aria-label', 'Начало: ' + t.text)
      start.title = 'Начало'
      start.value = dateToDay(t.task.start) != null ? t.task.start : ''
      const due = document.createElement('input')
      due.type = 'date'
      due.className = 'gantt-date gantt-due'
      due.dataset.uid = t.uid
      due.setAttribute('aria-label', 'Срок: ' + t.text)
      due.title = 'Срок'
      due.value = dateToDay(t.task.due) != null ? t.task.due : ''
      dates.appendChild(start)
      dates.appendChild(due)
      row.appendChild(dates)

      const track = makeEl('div', 'gantt-col gantt-col-track')
      const bar = makeEl('div', 'gantt-bar' + (t.task.done ? ' is-done' : ''))
      const b = barFor(t, min, days)
      bar.style.left = b.left.toFixed(3) + '%'
      bar.style.width = b.width.toFixed(3) + '%'
      bar.dataset.left = b.left.toFixed(3)
      bar.dataset.width = b.width.toFixed(3)
      bar.title = t.text + ' · ' + t.task.start + ' — ' + t.task.due + (t.task.done ? ' · готово' : '')
      track.appendChild(bar)
      if (todayIn) {
        const mark = makeEl('span', 'gantt-today')
        mark.style.left = todayLeft.toFixed(3) + '%'
        mark.title = 'Сегодня'
        track.appendChild(mark)
      }
      row.appendChild(track)
      frag.appendChild(row)
    })
  } else {
    frag.appendChild(makeEl('div', 'gantt-empty', 'Задач с датами нет'))
  }

  if (undated.length) {
    const sec = makeEl('div', 'gantt-sec')
    sec.appendChild(makeEl('div', 'gantt-sec-title', 'Без дат (' + undated.length + ')'))
    undated.forEach(t => {
      const row = makeEl('div', 'gantt-row is-undated')
      row.dataset.uid = t.uid

      const name = makeEl('button', 'gantt-name', t.text)
      name.type = 'button'
      name.dataset.uid = t.uid
      name.title = 'Перейти к теме'
      row.appendChild(name)

      row.appendChild(makeEl('div', 'gantt-col gantt-col-dates gantt-dates-empty', '—'))

      const track = makeEl('div', 'gantt-col gantt-col-track')
      const fill = makeEl('button', 'gantt-fill', 'Даты')
      fill.type = 'button'
      fill.dataset.uid = t.uid
      fill.title = 'Поставить даты: сегодня — через 3 дня'
      track.appendChild(fill)
      row.appendChild(track)

      sec.appendChild(row)
    })
    frag.appendChild(sec)
  }

  bodyEl.innerHTML = ''
  bodyEl.appendChild(frag)
  bodyEl.scrollTop = scroll
  if (countEl) {
    countEl.textContent = dated.length
      ? String(dated.length) + ' задач' + (undated.length ? ' · ' + undated.length + ' без дат' : '')
      : ''
  }
  return dated.length
}

function scheduleRender () {
  if (!openState || rafId) return
  rafId = (window.requestAnimationFrame || setTimeout)(() => {
    rafId = 0
    renderNow()
  })
}

/* ───────────────────────── открыть / закрыть ───────────────────────── */

function syncButton () {
  if (!btn) return
  btn.setAttribute('aria-pressed', openState ? 'true' : 'false')
  btn.classList.toggle('is-active', openState)
}

function openGantt () {
  if (!view) return false
  if (document.documentElement.classList.contains('is-presenting')) return false
  if (openState) return true
  try {
    if (window.__aiChat && typeof window.__aiChat.isOpen === 'function' && window.__aiChat.isOpen()) {
      window.__aiChat.close('view')
    }
  } catch (_) {}
  openState = true
  view.hidden = false
  document.documentElement.classList.add('gantt-open')
  syncButton()
  renderNow()
  if (window.__extras && typeof window.__extras.sync === 'function') {
    try { window.__extras.sync() } catch (_) {}
  }
  return true
}

function closeGantt () {
  if (!openState) return false
  openState = false
  if (view) view.hidden = true
  document.documentElement.classList.remove('gantt-open')
  syncButton()
  if (window.__extras && typeof window.__extras.sync === 'function') {
    try { window.__extras.sync() } catch (_) {}
  }
  return true
}

function toggleGantt () {
  return openState ? closeGantt() : openGantt()
}

/* ───────────────────────── переход к теме ───────────────────────── */

function centerOn (inst) {
  if (!mm || !inst) return
  try {
    const r = mm.renderer
    if (r && typeof r.moveNodeToCenter === 'function') r.moveNodeToCenter(inst)
  } catch (_) {}
}

function goToUid (uid) {
  if (!mm) return false
  const id = String(uid)
  closeGantt()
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
      centerOn(inst)
    }, 60)
  }
  try {
    mm.execCommand('GO_TARGET_NODE', id, finish)
  } catch (_) {}
  setTimeout(finish, 250)
  return true
}

/* ───────────────────────── события ───────────────────────── */

function onBodyClick (ev) {
  const target = ev.target
  if (!target || !target.closest) return
  const fill = target.closest('.gantt-fill')
  if (fill) {
    ev.preventDefault()
    fillDates(String(fill.dataset.uid || ''))
    return
  }
  const name = target.closest('.gantt-name')
  if (name) {
    ev.preventDefault()
    goToUid(String(name.dataset.uid || ''))
  }
}

function onBodyChange (ev) {
  const target = ev.target
  if (!target || !target.classList) return
  if (!target.classList.contains('gantt-start') && !target.classList.contains('gantt-due')) return
  const row = target.closest ? target.closest('.gantt-row') : null
  const uid = String((row && row.dataset.uid) || target.dataset.uid || '')
  if (!uid) return
  updateDate(uid, target.classList.contains('gantt-start') ? 'start' : 'due', target.value)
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
  closeGantt()
}

/* ───────────────────────── init ───────────────────────── */

export function initGantt (map, opts = {}) {
  mm = map
  toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  view = document.getElementById(VIEW_ID)
  bodyEl = document.getElementById(BODY_ID)
  btn = document.getElementById(BTN_ID)
  countEl = document.getElementById('gantt-count')
  if (!view || !bodyEl) return null

  openState = false

  if (btn) btn.addEventListener('click', ev => {
    ev.preventDefault()
    toggleGantt()
  })
  const closeBtn = document.getElementById('gantt-close')
  if (closeBtn) closeBtn.addEventListener('click', ev => {
    ev.preventDefault()
    closeGantt()
  })
  bodyEl.addEventListener('click', onBodyClick)
  bodyEl.addEventListener('change', onBodyChange)
  window.addEventListener('keydown', onDocKeyDown, true)

  try {
    mm.on('data_change', () => scheduleRender())
    mm.on('back_forward', () => scheduleRender())
    mm.on('node_tree_render_end', () => scheduleRender())
  } catch (_) {}

  const api = {
    open: openGantt,
    close: closeGantt,
    toggle: toggleGantt,
    isOpen: () => openState,
    render: () => { renderNow(); return bodyEl ? bodyEl.querySelectorAll('.gantt-row.is-dated').length : 0 },
    rows: () => (bodyEl ? bodyEl.querySelectorAll('.gantt-row.is-dated').length : 0),
    undated: () => (bodyEl ? bodyEl.querySelectorAll('.gantt-row.is-undated').length : 0),
    tasks: () => collectTasks(),
    barOf: uid => {
      if (!bodyEl) return null
      const row = bodyEl.querySelector('.gantt-row.is-dated[data-uid="' + String(uid).replace(/"/g, '\\"') + '"]')
      const bar = row && row.querySelector('.gantt-bar')
      if (!bar) return null
      return {
        left: parseFloat(bar.style.left),
        width: parseFloat(bar.style.width),
        done: bar.classList.contains('is-done')
      }
    },
    setDate: (uid, field, value) => updateDate(String(uid), field === 'due' ? 'due' : 'start', value),
    fillDates: uid => fillDates(String(uid))
  }
  window.__gantt = api
  syncButton()
  return api
}

export default initGantt
