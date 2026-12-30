// MindSheet 2.32 — окно конфликта карты (ПЛАН-v2.32-клиент §7).
//
// Показывается поверх приложения, когда после синхронизации есть конфликты:
// две миниатюры (renderThumb) — этот Mac и другой Mac, три кнопки решения.
// «Оставить обе карты» — основная (primary, фокус по умолчанию).
// Несколько конфликтов — по одному: после решения открывается следующий.
//
// Модуль сам создаёт разметку и стили (один файл), подключается из router.js.

import { renderThumb } from './thumbnails.js'
import { branchesFor } from './theme-prism.js'

const STYLE_ID = 'sync-conflict-style'

const CSS = `
.sync-conflict[hidden] { display: none !important; }
.sync-conflict {
  position: fixed; inset: 0; z-index: 140;
  display: flex; align-items: center; justify-content: center;
  padding: 24px;
}
.sync-conflict-scrim {
  position: absolute; inset: 0;
  background: rgba(15, 14, 12, .42);
  -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px);
}
.sync-conflict-card {
  position: relative; z-index: 1;
  width: min(600px, calc(100vw - 48px));
  max-height: calc(100vh - 48px); overflow: auto;
  background: var(--panel, #fbfaf7); color: var(--ink, #2a2723);
  border: 1px solid var(--line, #e5e0d7);
  border-radius: 16px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, .28);
  padding: 24px 24px 20px;
  font-family: var(--font-body, -apple-system, BlinkMacSystemFont, sans-serif);
  animation: sync-conflict-in .18s ease-out;
}
@keyframes sync-conflict-in {
  from { opacity: 0; transform: translateY(8px) scale(.985); }
  to { opacity: 1; transform: none; }
}
.sync-conflict-close {
  position: absolute; top: 12px; right: 12px;
  width: 30px; height: 30px; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid transparent; border-radius: 8px;
  background: transparent; color: var(--ink-2, #6f6a61);
  font: inherit; font-size: 16px; line-height: 1; cursor: pointer;
}
.sync-conflict-close:hover { background: var(--panel-2, #f1ede5); color: var(--ink, #2a2723); }
.sync-conflict-close:focus-visible { outline: 2px solid var(--amber, #c98a4b); outline-offset: 2px; }
.sync-conflict-title {
  margin: 0 32px 18px 0;
  font-size: 16px; font-weight: 600; line-height: 1.35;
  color: var(--ink, #2a2723);
}
.sync-conflict-cols {
  display: grid; grid-template-columns: 1fr 1fr; gap: 16px;
  margin-bottom: 16px;
}
.sync-conflict-col { min-width: 0; }
.sync-conflict-thumb {
  display: flex; align-items: center; justify-content: center;
  min-height: 112px; padding: 10px;
  background: var(--panel-2, #f1ede5);
  border: 1px solid var(--line, #e5e0d7);
  border-radius: 10px;
}
.sync-conflict-thumb canvas {
  width: 184px; height: 92px; max-width: 100%;
  display: block;
}
.sync-conflict-cap {
  margin-top: 8px;
  font-size: 12px; line-height: 1.35;
  color: var(--ink-2, #6f6a61);
  overflow-wrap: anywhere;
}
.sync-conflict-note {
  margin: 0 0 10px;
  font-size: 12px; line-height: 1.4;
  color: var(--ink-2, #6f6a61);
}
.sync-conflict-actions {
  display: flex; flex-wrap: wrap; gap: 10px; align-items: center;
}
.sync-conflict-actions .btn { height: 34px; }
.sync-conflict-msg {
  margin: 10px 0 0; min-height: 16px;
  font-size: 12px; line-height: 1.4;
  color: var(--danger, #b4573f);
}
/* 2.34: просмотр обеих карт целиком */
.sync-conflict-card.is-viewing { width: min(820px, calc(100vw - 48px)); }
.sync-conflict-viewrow { margin: 0 0 12px; display: flex; }
.sync-conflict-view[hidden] { display: none !important; }
.sync-conflict-view { margin: 0 0 14px; }
.sync-view-tabs { display: flex; gap: 6px; margin-bottom: 8px; }
.sync-view-tab {
  height: 30px; padding: 0 12px;
  border: 1px solid var(--line, #e5e0d7); border-radius: 8px;
  background: var(--panel-2, #f1ede5); color: var(--ink-2, #6f6a61);
  font: inherit; font-size: 12px; cursor: pointer;
}
.sync-view-tab:hover { color: var(--ink, #2a2723); }
.sync-view-tab.is-active {
  background: var(--panel, #fbfaf7); color: var(--ink, #2a2723);
  border-color: var(--amber, #c98a4b); font-weight: 600;
}
.sync-view-tab:focus-visible { outline: 2px solid var(--amber, #c98a4b); outline-offset: 2px; }
.sync-view-meta {
  margin: 0 0 6px;
  font-size: 12px; line-height: 1.4;
  color: var(--ink-2, #6f6a61); overflow-wrap: anywhere;
}
.sync-view-scroll {
  max-height: 46vh; overflow: auto;
  padding: 8px;
  background: var(--panel-2, #f1ede5);
  border: 1px solid var(--line, #e5e0d7);
  border-radius: 10px;
}
.sync-view-scroll:focus-visible { outline: 2px solid var(--amber, #c98a4b); outline-offset: 2px; }
.sync-view-scroll canvas { display: block; }
`

function ensureStyles () {
  if (document.getElementById(STYLE_ID)) return
  const st = document.createElement('style')
  st.id = STYLE_ID
  st.textContent = CSS
  document.head.appendChild(st)
}

function fmtDate (ms) {
  if (!ms) return '-'
  try {
    const d = new Date(ms)
    const date = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })
    const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    return date + ', ' + time
  } catch (_) {
    return ''
  }
}

/* ── 2.34: карта целиком (вкладки «Этот Mac» / «Другой Mac») ─────────
   Простая раскладка дерева как в thumbnails.js, но крупнее: узлы с текстом,
   связи цветами ветвей, весь лист в прокручиваемой области. */

const VIEW_MAX_NODES = 400
const VIEW_NODE_H = 40
const VIEW_GAP_X = 64
const VIEW_GAP_Y = 12
const VIEW_MIN_W = 92
const VIEW_MAX_W = 280

function mapRootInfo (data) {
  if (!data || !Array.isArray(data.sheets) || !data.sheets.length) return null
  const sheet = data.sheets.find(s => s.id === data.activeSheetId) || data.sheets[0]
  const root = (sheet && sheet.data && sheet.data.root) || null
  return { root, sheetTitle: String((sheet && sheet.title) || ''), sheets: data.sheets.length }
}

function plainNodeText (node) {
  const raw = node && node.data && typeof node.data.text === 'string' ? node.data.text : ''
  return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

function countMapNodesAll (data) {
  let n = 0
  const walk = node => {
    if (!node) return
    n++
    const kids = Array.isArray(node.children) ? node.children : []
    for (const c of kids) walk(c)
  }
  for (const s of (data && Array.isArray(data.sheets) ? data.sheets : [])) {
    const root = s && s.data && s.data.root
    if (root) walk(root)
  }
  return n
}

function fitText (ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? text.slice(0, lo) + '…' : '…'
}

function layoutBigMap (root, ctx) {
  const depthW = []
  let seen = 0
  function build (node, depth, color, parent) {
    if (!node || seen >= VIEW_MAX_NODES) return null
    seen++
    const text = plainNodeText(node)
    ctx.font = (depth === 0 ? '600 ' : '') + '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    const w = Math.min(VIEW_MAX_W, Math.max(VIEW_MIN_W, Math.ceil(ctx.measureText(text || ' ').width) + 24))
    if (!depthW[depth] || w > depthW[depth]) depthW[depth] = w
    const item = { depth, color, w, text, parent, children: [], x: 0, y: 0 }
    const kids = Array.isArray(node.children) ? node.children : []
    for (let i = 0; i < kids.length; i++) {
      const child = build(kids[i], depth + 1, depth === 0 ? i : color, item)
      if (child) item.children.push(child)
    }
    return item
  }
  const rootItem = build(root, 0, 0, null)
  if (!rootItem) return null
  const xs = []
  let acc = 0
  for (let d = 0; d < depthW.length; d++) {
    xs[d] = acc
    acc += (depthW[d] || VIEW_MIN_W) + VIEW_GAP_X
  }
  let cursor = 0
  const items = []
  function place (item) {
    item.x = xs[item.depth] || 0
    if (!item.children.length) {
      item.y = cursor + VIEW_NODE_H / 2
      cursor += VIEW_NODE_H + VIEW_GAP_Y
    } else {
      for (const ch of item.children) place(ch)
      const first = item.children[0]
      const last = item.children[item.children.length - 1]
      item.y = (first.y + last.y) / 2
    }
    items.push(item)
  }
  place(rootItem)
  return {
    items,
    totalW: Math.max(0, acc - VIEW_GAP_X),
    totalH: Math.max(0, cursor - VIEW_GAP_Y),
    root: rootItem
  }
}

/** Нарисовать карту целиком. Возвращает { nodes, drawn, sheets, sheetTitle }. */
function drawBigMap (canvas, data) {
  const info = mapRootInfo(data)
  const total = countMapNodesAll(data)
  const ctx = canvas.getContext('2d')
  if (!info || !info.root) {
    canvas.width = 520
    canvas.height = 96
    canvas.style.width = '520px'
    canvas.style.height = '96px'
    if (ctx) {
      ctx.clearRect(0, 0, 520, 96)
      ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
      ctx.fillStyle = '#6f6a61'
      ctx.fillText('Карта пуста или не читается', 16, 52)
    }
    return { nodes: total, drawn: 0, sheets: info ? info.sheets : 0, sheetTitle: info ? info.sheetTitle : '' }
  }
  const lay = layoutBigMap(info.root, ctx)
  const pad = 24
  const W = Math.max(360, Math.ceil(lay.totalW + pad * 2))
  const H = Math.max(120, Math.ceil(lay.totalH + pad * 2))
  const dpr = Math.max(1, Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1))
  canvas.width = Math.round(W * dpr)
  canvas.height = Math.round(H * dpr)
  canvas.style.width = W + 'px'
  canvas.style.height = H + 'px'
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  const dark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
  const scheme = (data && data.scheme === 'dark') ? 'dark'
    : ((data && data.scheme === 'light') ? 'light' : (dark ? 'dark' : 'light'))
  const branches = branchesFor(scheme)
  const nodeBg = dark ? '#2e2b27' : '#fbfaf7'
  const nodeLine = dark ? '#4a453d' : '#dcd6cb'

  ctx.lineCap = 'round'
  for (const n of lay.items) {
    const p = n.parent
    if (!p) continue
    const col = branches[n.color % branches.length] || branches[0]
    const x1 = pad + p.x + p.w
    const y1 = pad + p.y
    const x2 = pad + n.x
    const y2 = pad + n.y
    const mx = (x1 + x2) / 2
    ctx.strokeStyle = col.stroke
    ctx.globalAlpha = 0.85
    ctx.lineWidth = n.depth === 1 ? 2 : 1.5
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  for (const n of lay.items) {
    const col = branches[n.color % branches.length] || branches[0]
    const x = pad + n.x
    const y = pad + n.y - VIEW_NODE_H / 2
    const r = 9
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, n.w, VIEW_NODE_H, r)
    else ctx.rect(x, y, n.w, VIEW_NODE_H)
    if (n.depth === 0) {
      ctx.fillStyle = dark ? '#f1ede5' : '#2a2723'
      ctx.fill()
    } else if (n.depth === 1) {
      ctx.fillStyle = col.stroke
      ctx.fill()
    } else {
      ctx.fillStyle = nodeBg
      ctx.fill()
      ctx.strokeStyle = nodeLine
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.font = (n.depth === 0 ? '600 ' : '') + '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    ctx.fillStyle = n.depth === 0 ? (dark ? '#2a2723' : '#fbfaf7') : (n.depth === 1 ? '#fbfaf7' : (dark ? '#e6e1d8' : '#2a2723'))
    ctx.textBaseline = 'middle'
    ctx.fillText(fitText(ctx, n.text || 'Без текста', n.w - 20), x + 10, y + VIEW_NODE_H / 2 + 0.5)
  }
  return { nodes: total, drawn: lay.items.length, sheets: info.sheets, sheetTitle: info.sheetTitle }
}

function buildModal () {
  const root = document.createElement('div')
  root.id = 'sync-conflict'
  root.className = 'sync-conflict'
  root.hidden = true
  root.innerHTML = [
    '<div class="sync-conflict-scrim" data-sync-close></div>',
    '<div class="sync-conflict-card" role="dialog" aria-modal="true" aria-labelledby="sync-conflict-title">',
    '  <button type="button" class="sync-conflict-close" id="sync-conflict-close" aria-label="Закрыть" data-sync-close>✕</button>',
    '  <h2 class="sync-conflict-title" id="sync-conflict-title"></h2>',
    '  <div class="sync-conflict-cols">',
    '    <div class="sync-conflict-col">',
    '      <div class="sync-conflict-thumb"><canvas id="sync-thumb-local" width="184" height="92" aria-label="Карта на этом Mac"></canvas></div>',
    '      <div class="sync-conflict-cap" id="sync-cap-local"></div>',
    '    </div>',
    '    <div class="sync-conflict-col">',
    '      <div class="sync-conflict-thumb"><canvas id="sync-thumb-remote" width="184" height="92" aria-label="Карта на другом Mac"></canvas></div>',
    '      <div class="sync-conflict-cap" id="sync-cap-remote"></div>',
    '    </div>',
    '  </div>',
    '  <div class="sync-conflict-viewrow">',
    '    <button type="button" class="btn" id="sync-view-both" aria-expanded="false" aria-controls="sync-view-panel">Посмотреть обе</button>',
    '  </div>',
    '  <div class="sync-conflict-view" id="sync-view-panel" hidden>',
    '    <div class="sync-view-tabs" role="tablist" aria-label="Какая карта показана">',
    '      <button type="button" class="sync-view-tab is-active" id="sync-view-tab-local" role="tab" aria-selected="true">Этот Mac</button>',
    '      <button type="button" class="sync-view-tab" id="sync-view-tab-remote" role="tab" aria-selected="false">Другой Mac</button>',
    '    </div>',
    '    <p class="sync-view-meta" id="sync-view-meta"></p>',
    '    <div class="sync-view-scroll" id="sync-view-scroll" tabindex="0" aria-label="Карта целиком"><canvas id="sync-view-canvas"></canvas></div>',
    '  </div>',
    '  <p class="sync-conflict-note" id="sync-conflict-note"></p>',
    '  <div class="sync-conflict-actions">',
    '    <button type="button" class="btn" id="sync-choice-local">Оставить с этого Mac</button>',
    '    <button type="button" class="btn" id="sync-choice-remote">Оставить с другого Mac</button>',
    '    <button type="button" class="btn btn-primary" id="sync-choice-both">Оставить обе карты</button>',
    '  </div>',
    '  <p class="sync-conflict-msg" id="sync-conflict-msg" role="status" aria-live="polite"></p>',
    '</div>'
  ].join('')
  document.body.appendChild(root)
  return root
}

/**
 * @param {object} [opts]
 *   toast(msg) — необязательная заметка для пользователя
 * @returns {{open:Function, openNext:Function, close:Function, isOpen:Function}}
 */
export function initSyncUI (opts = {}) {
  if (typeof window !== 'undefined' && window.__syncUI) return window.__syncUI
  const api = typeof window !== 'undefined' && window.prismShell && window.prismShell.sync
    ? window.prismShell.sync
    : null
  if (!api) {
    const noop = { open () {}, openNext () {}, close () {}, isOpen: () => false }
    if (typeof window !== 'undefined') window.__syncUI = noop
    return noop
  }

  ensureStyles()
  const root = document.getElementById('sync-conflict') || buildModal()
  const $ = id => root.querySelector('#' + id)
  const elTitle = $('sync-conflict-title')
  const elCapLocal = $('sync-cap-local')
  const elCapRemote = $('sync-cap-remote')
  const elNote = $('sync-conflict-note')
  const elMsg = $('sync-conflict-msg')
  const cLocal = $('sync-thumb-local')
  const cRemote = $('sync-thumb-remote')
  const btnLocal = $('sync-choice-local')
  const btnRemote = $('sync-choice-remote')
  const btnBoth = $('sync-choice-both')
  const btnView = $('sync-view-both')
  const viewPanel = $('sync-view-panel')
  const viewCanvas = $('sync-view-canvas')
  const viewMeta = $('sync-view-meta')
  const viewScroll = $('sync-view-scroll')
  const tabLocal = $('sync-view-tab-local')
  const tabRemote = $('sync-view-tab-remote')
  const cardEl = root.querySelector('.sync-conflict-card')
  const buttons = [btnLocal, btnRemote, btnBoth, btnView]

  let current = null // { id, preview }
  let busy = false
  let viewOpen = false
  let viewSide = 'local'

  function isOpen () {
    return !root.hidden
  }

  function setMsg (text) {
    elMsg.textContent = text || ''
  }

  function setButtonsDisabled (on) {
    for (const b of buttons) if (b) b.disabled = !!on
  }

  function renderView () {
    if (!current) return
    const pv = current.preview
    const isLocal = viewSide === 'local'
    const data = isLocal ? pv.localData : pv.remoteData
    const at = isLocal ? pv.localAt : pv.remoteAt
    const cap = isLocal ? 'Этот Mac' : (pv.remoteDeviceName || 'Другой Mac')
    if (tabLocal) {
      tabLocal.classList.toggle('is-active', isLocal)
      tabLocal.setAttribute('aria-selected', String(isLocal))
    }
    if (tabRemote) {
      tabRemote.textContent = pv.remoteDeviceName || 'Другой Mac'
      tabRemote.classList.toggle('is-active', !isLocal)
      tabRemote.setAttribute('aria-selected', String(!isLocal))
    }
    const info = drawBigMap(viewCanvas, data)
    if (viewMeta) {
      const parts = [pv.title || 'Карта', cap, fmtDate(at)]
      if (info.sheetTitle && info.sheetTitle !== pv.title) parts.push('лист: ' + info.sheetTitle)
      let count = 'узлов: ' + info.nodes
      if (info.drawn < info.nodes) count += ' (показано ' + info.drawn + ')'
      parts.push(count)
      if (info.sheets > 1) parts.push('листов: ' + info.sheets)
      viewMeta.textContent = parts.join(' · ')
    }
    if (viewScroll) viewScroll.scrollTop = 0
  }

  function setViewOpen (on) {
    viewOpen = !!on
    if (viewPanel) viewPanel.hidden = !viewOpen
    if (btnView) btnView.setAttribute('aria-expanded', viewOpen ? 'true' : 'false')
    if (cardEl) cardEl.classList.toggle('is-viewing', viewOpen)
    if (viewOpen) renderView()
  }

  function close () {
    root.hidden = true
    current = null
    busy = false
    setViewOpen(false)
    setMsg('')
    setButtonsDisabled(false)
  }

  function paint (pv) {
    elTitle.textContent = 'Карта „' + (pv.title || '') + '“ изменена на двух Mac'
    const remoteName = pv.remoteDeviceName || 'Другой Mac'
    elCapLocal.textContent = 'Этот Mac · ' + fmtDate(pv.localAt)
    elCapRemote.textContent = remoteName + ' · ' + fmtDate(pv.remoteAt)
    const names = pv.names || { local: (pv.title || 'Карта') + ' 1', remote: (pv.title || 'Карта') + ' 2' }
    elNote.textContent = 'Будут созданы: „' + names.local + '“ и „' + names.remote + '“'
    viewSide = 'local'
    setViewOpen(false)
    if (tabRemote) tabRemote.textContent = remoteName
    requestAnimationFrame(() => {
      try { renderThumb(cLocal, pv.localData) } catch (_) {}
      try { renderThumb(cRemote, pv.remoteData) } catch (_) {}
    })
  }

  async function showConflict (id) {
    let pv
    try {
      pv = await api.conflictPreview(id)
    } catch (err) {
      pv = { ok: false, message: String((err && err.message) || err) }
    }
    if (!pv || !pv.ok) {
      busy = false
      const msg = (pv && (pv.message || pv.error)) || 'не удалось открыть конфликт'
      if (typeof opts.toast === 'function') { try { opts.toast('Конфликт: ' + msg) } catch (_) {} }
      return
    }
    current = { id, preview: pv }
    paint(pv)
    setMsg('')
    setButtonsDisabled(false)
    root.hidden = false
    busy = false
    requestAnimationFrame(() => {
      try { btnBoth.focus() } catch (_) {}
    })
  }

  async function openNext () {
    if (isOpen() || busy) return
    busy = true
    let list
    try {
      list = await api.conflicts()
    } catch (err) {
      busy = false
      return
    }
    const items = (list && Array.isArray(list.items)) ? list.items : []
    if (!items.length) { busy = false; return }
    await showConflict(items[0].id)
  }

  async function choose (choice) {
    if (!current || busy) return
    busy = true
    setMsg('')
    setButtonsDisabled(true)
    let res
    try {
      res = await api.resolve(current.id, choice)
    } catch (err) {
      res = { ok: false, message: String((err && err.message) || err) }
    }
    if (res && res.ok) {
      root.hidden = true
      current = null
      busy = false
      setViewOpen(false)
      setButtonsDisabled(false)
      // Следующий конфликт — по одному.
      setTimeout(() => { openNext() }, 180)
      return
    }
    busy = false
    setButtonsDisabled(false)
    setMsg((res && (res.message || res.error)) || 'не удалось сохранить выбор')
  }

  root.addEventListener('click', ev => {
    const t = ev.target
    if (t && t.closest && t.closest('[data-sync-close]')) { close(); return }
    if (t && t.closest && t.closest('#sync-view-both')) { setViewOpen(!viewOpen); return }
    if (t && t.closest && t.closest('#sync-view-tab-local')) { viewSide = 'local'; if (viewOpen) renderView(); return }
    if (t && t.closest && t.closest('#sync-view-tab-remote')) { viewSide = 'remote'; if (viewOpen) renderView(); return }
    if (t && t.closest && t.closest('#sync-choice-local')) { choose('local'); return }
    if (t && t.closest && t.closest('#sync-choice-remote')) { choose('remote'); return }
    if (t && t.closest && t.closest('#sync-choice-both')) { choose('both'); return }
  })

  document.addEventListener('keydown', ev => {
    if (!isOpen()) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      close()
    }
  }, true)

  api.onChanged(st => {
    if (!st || typeof st !== 'object') return
    if (!st.conflicts) return
    if (isOpen() || busy) return
    // Окно, закрытое крестиком, не исчезает насовсем: при следующей
    // синхронизации/старте (новом sync:changed с конфликтами) оно откроется снова.
    openNext()
  })

  // На старте: если конфликты уже накопились — показать окно.
  try {
    Promise.resolve(api.status()).then(st => {
      if (st && st.conflicts > 0) setTimeout(() => openNext(), 350)
    }).catch(() => {})
  } catch (_) {}

  const ui = {
    open: () => openNext(),
    openNext,
    close,
    isOpen
  }
  window.__syncUI = ui
  return ui
}

export default initSyncUI
