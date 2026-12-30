// MindSheet v2.21 — вид списком (outline, N1).
//
// Та же карта активного листа в виде иерархического списка:
//   • отступы по глубине (--ol-depth), ветки сворачиваются локально
//     (Set uid'ов, expand движка не меняется);
//   • клик по строке — переход к теме на карте (GO_TARGET_NODE) и закрытие;
//   • двойной клик по тексту — правка inline → SET_NODE_TEXT (история/undo);
//   • бейджи: задача ☑/☐, теги «#N», заметка «•», обобщение «∑N».
//
// Данные — mm.getData(false): { data:{uid,text,expand,tag,note,prismTask,
// generalization,…}, children:[…] }. Перерисовка по data_change,
// back_forward, node_tree_render_end — с сохранением scrollTop.
//
// Публичный API (проверка и отладка):
//   window.__outline = initOutline(mm, { toast })
//   .open() / .close() / .toggle() / .isOpen() / .render()
//   .count() / .uids() / .toggleRow(uid) / .clickRow(uid) / .editRow(uid, text)

const VIEW_ID = 'outline-view'
const TREE_ID = 'outline-tree'
const BTN_ID = 'btn-outline-dock'

let mm = null
let toast = () => {}
let view = null
let treeEl = null
let btn = null
let countEl = null
let openState = false
let rafId = 0
let editingUid = null
let editingSpan = null
let editingOld = ''
let clickTimer = 0
let collapsed = new Set()   // локально свёрнутые
let expanded = new Set()    // локально развёрнутые (если движок свернул)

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

function tagCount (data) {
  const t = data && data.tag
  if (Array.isArray(t)) return t.length
  return t ? 1 : 0
}

function genCount (data) {
  const g = data && data.generalization
  if (Array.isArray(g)) return g.length
  return g ? 1 : 0
}

function isOpenNode (node) {
  const uid = String(node.data.uid)
  if (collapsed.has(uid)) return false
  if (expanded.has(uid)) return true
  return node.data.expand !== false
}

function badgesFor (data) {
  const out = []
  if (data && data.prismTask && typeof data.prismTask === 'object') {
    out.push({ cls: 'ol-badge ol-task' + (data.prismTask.done ? ' is-done' : ''), text: data.prismTask.done ? '☑' : '☐' })
  }
  const tc = tagCount(data)
  if (tc) out.push({ cls: 'ol-badge ol-tag', text: '#' + tc })
  if (data && typeof data.note === 'string' && data.note.trim()) {
    out.push({ cls: 'ol-badge ol-note', text: '•' })
  }
  const gc = genCount(data)
  if (gc) out.push({ cls: 'ol-badge ol-gen', text: '∑' + gc })
  return out
}

function nodeOfUid (uid) {
  if (!mm || !mm.renderer || typeof mm.renderer.findNodeByUid !== 'function') return null
  try { return mm.renderer.findNodeByUid(String(uid)) } catch (_) { return null }
}

/* ───────────────────────── рендер ───────────────────────── */

function renderNow () {
  if (!openState || !treeEl || !mm) return 0
  if (editingUid) return 0 // не рвать правку
  let data = null
  try { data = mm.getData(false) } catch (_) { data = null }
  const scroll = treeEl.scrollTop
  const frag = document.createDocumentFragment()
  let rows = 0

  const makeRow = (node, depth) => {
    const d = node.data || {}
    const uid = String(d.uid)
    const kids = node.children || []
    const hasKids = kids.length > 0
    const open = hasKids && isOpenNode(node)

    const row = document.createElement('div')
    row.className = 'ol-row' + (depth === 0 ? ' is-root' : '')
    row.dataset.uid = uid
    row.style.setProperty('--ol-depth', String(depth))
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-level', String(depth + 1))
    if (hasKids) row.setAttribute('aria-expanded', open ? 'true' : 'false')

    if (hasKids) {
      const caret = document.createElement('button')
      caret.type = 'button'
      caret.className = 'ol-caret' + (open ? '' : ' is-collapsed')
      caret.setAttribute('aria-label', open ? 'Свернуть' : 'Развернуть')
      caret.tabIndex = -1
      caret.textContent = '▾'
      row.appendChild(caret)
    } else {
      const sp = document.createElement('span')
      sp.className = 'ol-caret-spacer'
      row.appendChild(sp)
    }

    const text = document.createElement('span')
    text.className = 'ol-text'
    text.textContent = plainText(d) || 'Без названия'
    text.dataset.olText = text.textContent
    row.appendChild(text)

    badgesFor(d).forEach(b => {
      const s = document.createElement('span')
      s.className = b.cls
      s.textContent = b.text
      row.appendChild(s)
    })

    frag.appendChild(row)
    rows++
    if (hasKids && open) kids.forEach(c => makeRow(c, depth + 1))
  }

  if (data && data.data) makeRow(data, 0)
  treeEl.innerHTML = ''
  treeEl.appendChild(frag)
  treeEl.scrollTop = scroll
  if (countEl) countEl.textContent = rows ? String(rows) : ''
  return rows
}

function scheduleOutline () {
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

function openOutline () {
  if (!view) return false
  if (openState) return true
  /* 2.24: панель чата закрывала бы правый край таблицы — закрываем её */
  try {
    if (window.__aiChat && typeof window.__aiChat.isOpen === 'function' && window.__aiChat.isOpen()) {
      window.__aiChat.close('view')
    }
  } catch (_) {}
  openState = true
  view.hidden = false
  document.documentElement.classList.add('outline-open')
  syncButton()
  renderNow()
  if (window.__extras && typeof window.__extras.sync === 'function') {
    try { window.__extras.sync() } catch (_) {}
  }
  return true
}

function closeOutline () {
  if (!openState) return false
  if (clickTimer) { clearTimeout(clickTimer); clickTimer = 0 }
  cancelEdit()
  openState = false
  if (view) view.hidden = true
  document.documentElement.classList.remove('outline-open')
  syncButton()
  if (window.__extras && typeof window.__extras.sync === 'function') {
    try { window.__extras.sync() } catch (_) {}
  }
  return true
}

function toggleOutline () {
  return openState ? closeOutline() : openOutline()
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
  closeOutline()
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
  setTimeout(finish, 250) // страховка, если команда не позвала callback
  return true
}

/* ───────────────────────── правка текста ───────────────────────── */

function cancelEdit () {
  if (!editingUid) return
  if (editingSpan) {
    editingSpan.textContent = editingOld
    editingSpan.contentEditable = 'false'
    editingSpan.removeAttribute('contenteditable')
  }
  const row = treeEl && treeEl.querySelector('.ol-row.is-editing')
  if (row) row.classList.remove('is-editing')
  editingUid = null
  editingSpan = null
  editingOld = ''
}

function commitEdit (uid, value) {
  if (editingUid !== String(uid)) return false
  const span = editingSpan
  const old = editingOld
  const text = String(value == null ? (span ? span.textContent : '') : value).replace(/\s+/g, ' ').trim()
  editingUid = null
  editingSpan = null
  editingOld = ''
  if (span) {
    span.contentEditable = 'false'
    span.removeAttribute('contenteditable')
  }
  const row = treeEl && treeEl.querySelector('.ol-row.is-editing')
  if (row) row.classList.remove('is-editing')
  if (!text || text === old) {
    if (span) span.textContent = old
    scheduleOutline()
    return false
  }
  const inst = nodeOfUid(uid)
  if (!inst) {
    if (span) span.textContent = old
    scheduleOutline()
    return false
  }
  try {
    /* 2.21: 3-й аргумент — richText-флаг (setNodeText(t,e,i,n)); false —
       простой текст, как в outline. История/undo — внутри команды. */
    mm.execCommand('SET_NODE_TEXT', inst, text, false)
    return true
  } catch (err) {
    if (span) span.textContent = old
    scheduleOutline()
    return false
  }
}

function beginEdit (row) {
  if (!row || editingUid) return false
  const uid = String(row.dataset.uid || '')
  const span = row.querySelector('.ol-text')
  if (!uid || !span) return false
  editingUid = uid
  editingSpan = span
  editingOld = span.dataset.olText || span.textContent || ''
  row.classList.add('is-editing')
  span.contentEditable = 'true'
  span.spellcheck = false
  span.focus()
  try {
    const range = document.createRange()
    range.selectNodeContents(span)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  } catch (_) {}
  return true
}

/* ───────────────────────── события ───────────────────────── */

function rowFromTarget (target) {
  return target && target.closest ? target.closest('.ol-row') : null
}

function onTreeClick (ev) {
  const row = rowFromTarget(ev.target)
  if (!row) return
  if (editingUid) return
  const uid = String(row.dataset.uid)
  if (ev.target.closest('.ol-caret')) {
    ev.preventDefault()
    ev.stopPropagation()
    toggleRow(uid)
    return
  }
  if (ev.target.closest('.ol-text') && ev.target.closest('.ol-text').isContentEditable) return
  /* 2.21: клик и двойной клик различаем таймером — иначе первый click
     успевал закрыть список до dblclick (правка текста). */
  if (clickTimer) clearTimeout(clickTimer)
  clickTimer = setTimeout(() => {
    clickTimer = 0
    goToUid(uid)
  }, 220)
}

function onTreeDblClick (ev) {
  const row = rowFromTarget(ev.target)
  if (!row) return
  if (ev.target.closest('.ol-caret')) return
  if (clickTimer) { clearTimeout(clickTimer); clickTimer = 0 }
  ev.preventDefault()
  const span = ev.target.closest('.ol-text') || row.querySelector('.ol-text')
  if (span && !editingUid) {
    beginEdit(row)
    // поставить каретку в конец после выделения всего (по dblclick выделено слово)
    try {
      const range = document.createRange()
      range.selectNodeContents(span)
      range.collapse(false)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
    } catch (_) {}
  }
}

function onTreeKeyDown (ev) {
  if (!editingUid) return
  if (ev.key === 'Enter') {
    ev.preventDefault()
    ev.stopPropagation()
    const uid = editingUid
    const text = editingSpan ? editingSpan.textContent : ''
    commitEdit(uid, text)
  } else if (ev.key === 'Escape') {
    ev.preventDefault()
    ev.stopPropagation()
    cancelEdit()
    scheduleOutline()
  }
}

function onTreeFocusOut (ev) {
  if (!editingUid) return
  const span = editingSpan
  if (span && ev.target === span) {
    const uid = editingUid
    commitEdit(uid, span.textContent || '')
  }
}

function onDocKeyDown (ev) {
  if (!openState) return
  if (ev.key !== 'Escape' && ev.keyCode !== 27) return
  if (editingUid) return // Esc в правке обрабатывает onTreeKeyDown
  const t = ev.target
  if (t && t.closest && t.closest('#settings, #search-pop, #prism-extras-pop, #prism-note-editor')) return
  const s = document.getElementById('settings')
  if (s && !s.hidden) return
  ev.preventDefault()
  ev.stopPropagation()
  closeOutline()
}

function toggleRow (uid) {
  const id = String(uid)
  const data = (() => { try { return mm.getData(false) } catch (_) { return null } })()
  const find = (n) => {
    if (!n || !n.data) return null
    if (String(n.data.uid) === id) return n
    const kids = n.children || []
    for (let i = 0; i < kids.length; i++) {
      const f = find(kids[i])
      if (f) return f
    }
    return null
  }
  const node = data && data.data ? find(data) : null
  const hasKids = !!(node && node.children && node.children.length)
  if (!hasKids) return false
  const open = isOpenNode(node)
  if (open) {
    collapsed.add(id)
    expanded.delete(id)
  } else {
    collapsed.delete(id)
    expanded.add(id)
  }
  renderNow()
  return true
}

/* ───────────────────────── init ───────────────────────── */

export function initOutline (map, opts = {}) {
  mm = map
  toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  view = document.getElementById(VIEW_ID)
  treeEl = document.getElementById(TREE_ID)
  btn = document.getElementById(BTN_ID)
  countEl = document.getElementById('outline-count')
  if (!view || !treeEl) return null

  collapsed = new Set()
  expanded = new Set()
  editingUid = null
  editingSpan = null
  editingOld = ''
  openState = false

  if (btn) btn.addEventListener('click', ev => {
    ev.preventDefault()
    toggleOutline()
  })
  const closeBtn = document.getElementById('outline-close')
  if (closeBtn) closeBtn.addEventListener('click', ev => {
    ev.preventDefault()
    closeOutline()
  })
  treeEl.addEventListener('click', onTreeClick)
  treeEl.addEventListener('dblclick', onTreeDblClick)
  treeEl.addEventListener('keydown', onTreeKeyDown)
  treeEl.addEventListener('focusout', onTreeFocusOut)
  window.addEventListener('keydown', onDocKeyDown, true)

  try {
    mm.on('data_change', () => scheduleOutline())
    mm.on('back_forward', () => scheduleOutline())
    mm.on('node_tree_render_end', () => scheduleOutline())
  } catch (_) {}

  const api = {
    open: openOutline,
    close: closeOutline,
    toggle: toggleOutline,
    isOpen: () => openState,
    render: () => { renderNow(); return treeEl ? treeEl.querySelectorAll('.ol-row').length : 0 },
    count: () => (treeEl ? treeEl.querySelectorAll('.ol-row').length : 0),
    uids: () => Array.from(treeEl ? treeEl.querySelectorAll('.ol-row') : []).map(r => String(r.dataset.uid)),
    toggleRow,
    clickRow: uid => {
      const row = treeEl && treeEl.querySelector('.ol-row[data-uid="' + String(uid).replace(/"/g, '\\"') + '"]')
      if (!row) return false
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return true
    },
    editRow: (uid, text) => {
      const row = treeEl && treeEl.querySelector('.ol-row[data-uid="' + String(uid).replace(/"/g, '\\"') + '"]')
      if (!row) return false
      const span = row.querySelector('.ol-text')
      if (!span) return false
      if (!editingUid) beginEdit(row)
      span.textContent = String(text == null ? '' : text)
      return commitEdit(String(uid), span.textContent)
    },
    editing: () => editingUid,
    collapsedCount: () => collapsed.size,
    view: () => view
  }
  window.__outline = api
  syncButton()
  return api
}

export default initOutline
