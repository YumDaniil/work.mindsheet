// MindSheet v2.22 — история версий (P2).
//
// Снапшоты карты — файлы data/history/<mapId>/<YYYYMMDD-HHMMSS>.mindsheet
// (JSON-текст data карты, как в maps/<id>.mindsheet). Через prismShell.fs:
// write / list / read / remove — все возвращают { ok, ... }.
//
// Политика (autosave.js зовёт maybeAutoSnapshot() после успешного сохранения):
//   • если с последнего снапшота прошло ≥ 10 мин и контент изменился → писать;
//   • хранить последние 20, старые удалять.
// Плюс ручное «Сохранить версию сейчас» в диалоге истории.
//
// UI: обзор → меню «…» карточки → «История версий…» → #history-dialog
// (browser.js вызывает open(mapId)); список: время, размер, узлов;
// «Восстановить» (перед заменой сохраняем текущую версию), «Удалить».
// Восстановление: fs.read → JSON → library.save + reload открытой карты
// (или переход #/map/<id> из обзора).
//
// Публичный API (проверка и отладка):
//   window.__history = { open, close, isOpen, list, names, count, save, saveNow,
//                        restore, remove, maybeAutoSnapshot, dataForMap }
//   saveSnapshot(mapId, data) / restoreSnapshot(mapId, name) / …

import * as lib from './library.js'

const DIR = 'history'
const MAX_SNAPSHOTS = 20
const AUTO_GAP_MS = 10 * 60 * 1000
const DIALOG_ID = 'history-dialog'

const state = {
  mapId: null,
  list: [],
  busy: false
}
let bound = false

/* ───────────────────────── helpers ───────────────────────── */

function fsApi () {
  if (typeof window === 'undefined') return null
  return (window.prismShell && window.prismShell.fs) || null
}

function pad2 (n) {
  return n < 10 ? '0' + n : String(n)
}

function stampOf (ms) {
  const d = new Date(ms)
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds())
}

function parseStamp (name) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.mindsheet$/.exec(String(name || ''))
  if (!m) return 0
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6])).getTime()
}

function dirOf (mapId) {
  return DIR + '/' + String(mapId)
}

function pathOf (mapId, name) {
  return dirOf(mapId) + '/' + String(name)
}

function byteLen (text) {
  try { return new TextEncoder().encode(text).length } catch (_) { return String(text).length }
}

function countTree (n) {
  if (!n) return 0
  let total = 1
  ;(n.children || []).forEach(c => { total += countTree(c) })
  return total
}

function countNodes (data) {
  let total = 0
  try {
    ;((data && data.sheets) || []).forEach(s => {
      const root = s && s.data && s.data.root
      if (root) total += countTree(root)
    })
  } catch (_) {}
  return total
}

function fmtTime (ms) {
  const d = new Date(ms)
  return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
}

function fmtSize (n) {
  if (n < 1024) return String(n) + ' Б'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace('.', ',') + ' КБ'
  return (n / (1024 * 1024)).toFixed(1).replace('.', ',') + ' МБ'
}

function showToast (msg) {
  const t = document.getElementById('toast')
  if (!t) return
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(t._timer)
  t._timer = setTimeout(() => t.classList.remove('show'), 1600)
}

/* ───────────────────────── файлы ───────────────────────── */

async function listNames (mapId) {
  const api = fsApi()
  if (!api || !mapId) return []
  try {
    const r = await api.list(dirOf(mapId))
    if (!r || !r.ok) return []
    return (r.files || []).filter(n => /\.mindsheet$/.test(n)).sort((a, b) => {
      const ta = parseStamp(a); const tb = parseStamp(b)
      if (ta !== tb) return tb - ta
      return a < b ? 1 : (a > b ? -1 : 0)
    })
  } catch (_) {
    return []
  }
}

function nextStampName (files) {
  const taken = new Set(files || [])
  let ms = Date.now()
  let name = stampOf(ms) + '.mindsheet'
  // две версии в одну секунду (ручное «Сохранить версию» подряд) — сдвигаем
  // метку на секунду, формат имени остаётся YYYYMMDD-HHMMSS.mindsheet
  while (taken.has(name)) {
    ms += 1000
    name = stampOf(ms) + '.mindsheet'
  }
  return { ms, name }
}

async function writeSnapshot (mapId, text, files) {
  const api = fsApi()
  if (!api) return { ok: false, error: 'нет файлового хранилища' }
  if (!mapId) return { ok: false, error: 'нет id карты' }
  const { ms, name } = nextStampName(files && files.length ? files : await listNames(mapId))
  const res = await api.write(pathOf(mapId, name), text)
  if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'не записан' }
  // политика: последние MAX_SNAPSHOTS, старые удаляем
  const all = await listNames(mapId)
  const extra = all.slice(MAX_SNAPSHOTS)
  for (const old of extra) {
    try { await api.remove(pathOf(mapId, old)) } catch (_) {}
  }
  return { ok: true, name, ts: ms, removed: extra.length }
}

export async function listSnapshots (mapId) {
  const api = fsApi()
  if (!api || !mapId) return []
  const files = await listNames(mapId)
  const out = []
  for (const name of files) {
    let r = null
    try { r = await api.read(pathOf(mapId, name)) } catch (_) {}
    if (!r || !r.ok) continue
    const text = String(r.text || '')
    let nodes = 0
    try { nodes = countNodes(JSON.parse(text)) } catch (_) {}
    out.push({ name, ts: parseStamp(name), size: byteLen(text), nodes })
  }
  out.sort((a, b) => (b.ts - a.ts) || (a.name < b.name ? 1 : -1))
  return out
}

export async function saveSnapshot (mapId, data) {
  const api = fsApi()
  if (!api) return { ok: false, error: 'нет файлового хранилища' }
  if (!mapId || !data) return { ok: false, error: 'нет данных' }
  const text = typeof data === 'string' ? data : JSON.stringify(data)
  const files = await listNames(mapId)
  return writeSnapshot(mapId, text, files)
}

export async function removeSnapshot (mapId, name) {
  const api = fsApi()
  if (!api) return { ok: false, error: 'нет файлового хранилища' }
  try {
    const r = await api.remove(pathOf(mapId, name))
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'не удалён' }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

/** Текущие данные карты: из редактора (если она открыта) или с диска. */
export async function dataForMap (mapId) {
  try {
    const st = window.__router && typeof window.__router.state === 'function' ? window.__router.state() : null
    if (st && st.currentId === mapId && typeof window.__router.snapshot === 'function' && window.__sheets) {
      const d = window.__router.snapshot()
      if (d) return d
    }
  } catch (_) {}
  await lib.preloadMap(mapId)
  return lib.load(mapId)
}

/** Политика автоснапшота: ≥ 10 мин с прошлого и контент изменился. */
export async function maybeAutoSnapshot () {
  const api = fsApi()
  if (!api) return { ok: false, reason: 'no-api' }
  let mapId = null
  try {
    const st = window.__router && typeof window.__router.state === 'function' ? window.__router.state() : null
    mapId = st && st.currentId
  } catch (_) {}
  if (!mapId) return { ok: false, reason: 'no-map' }
  let data = null
  try { data = window.__router.snapshot() } catch (_) {}
  if (!data) return { ok: false, reason: 'no-data' }
  const text = JSON.stringify(data)
  const files = await listNames(mapId)
  if (files.length) {
    const lastTs = parseStamp(files[0])
    if (lastTs && Date.now() - lastTs < AUTO_GAP_MS) return { ok: false, reason: 'interval' }
    let prev = null
    try { prev = await api.read(pathOf(mapId, files[0])) } catch (_) {}
    if (prev && prev.ok && String(prev.text || '') === text) return { ok: false, reason: 'same' }
  }
  return writeSnapshot(mapId, text, files)
}

/** Восстановление: снапшот → library.save → открытая карта/обзор. */
export async function restoreSnapshot (mapId, name) {
  const api = fsApi()
  if (!api) return { ok: false, error: 'нет файлового хранилища' }
  let r = null
  try { r = await api.read(pathOf(mapId, name)) } catch (_) {}
  if (!r || !r.ok) return { ok: false, error: 'снапшот не прочитан' }
  let data = null
  try { data = JSON.parse(r.text) } catch (_) { return { ok: false, error: 'битый JSON' } }
  if (!data || !Array.isArray(data.sheets) || !data.sheets.length) {
    return { ok: false, error: 'в снапшоте нет листов' }
  }

  // страховка: текущую версию — в историю перед заменой
  try {
    const cur = await dataForMap(mapId)
    if (cur) await saveSnapshot(mapId, cur)
  } catch (_) {}

  // сначала файл карты (await), потом индекс библиотеки
  try {
    await api.write('maps/' + mapId + '.mindsheet', JSON.stringify(data))
  } catch (_) {}
  if (typeof lib.save === 'function') {
    try { await lib.preloadMap(mapId) } catch (_) {}
    if (!lib.save(mapId, data)) return { ok: false, error: 'library.save не прошёл' }
  }

  let applied = false
  try {
    const st = window.__router && typeof window.__router.state === 'function' ? window.__router.state() : null
    if (st && st.currentId === mapId && window.__sheets && typeof window.__sheets.loadFrom === 'function') {
      applied = window.__sheets.loadFrom(data.sheets, data.activeSheetId) !== false
      if (applied && window.__router.saveNow) window.__router.saveNow()
    }
  } catch (_) {}

  if (!applied) {
    const want = '#/map/' + encodeURIComponent(mapId)
    try {
      if (location.hash !== want) location.hash = want
    } catch (_) {}
  }
  return { ok: true, applied }
}

/* ───────────────────────── диалог ───────────────────────── */

function dialogEl () {
  return document.getElementById(DIALOG_ID)
}

function setBusy (on) {
  state.busy = !!on
  const d = dialogEl()
  if (!d) return
  const btn = d.querySelector('#history-save-now')
  if (btn) btn.disabled = !!on
}

function closeDialog () {
  const d = dialogEl()
  if (!d || d.hidden) return false
  d.hidden = true
  document.documentElement.classList.remove('ms-modal-open')
  state.mapId = null
  state.list = []
  return true
}

function renderList () {
  const d = dialogEl()
  if (!d) return 0
  const listEl = d.querySelector('#history-list')
  const countEl = d.querySelector('#history-count')
  const nameEl = d.querySelector('#history-map-name')
  const map = state.mapId ? lib.get(state.mapId) : null
  if (nameEl) nameEl.textContent = map ? 'Карта «' + (map.title || 'Без названия') + '»' : ''
  if (countEl) countEl.textContent = state.list.length ? String(state.list.length) + ' версий' : ''
  if (!listEl) return 0
  listEl.innerHTML = ''

  if (!state.list.length) {
    const empty = document.createElement('div')
    empty.className = 'ms-empty'
    empty.textContent = 'Сохранённых версий пока нет. Нажмите «Сохранить версию сейчас».'
    listEl.appendChild(empty)
    return 0
  }

  state.list.forEach(s => {
    const row = document.createElement('div')
    row.className = 'hist-row'
    row.dataset.name = s.name

    const info = document.createElement('div')
    info.className = 'hist-info'
    const time = document.createElement('div')
    time.className = 'hist-time'
    time.textContent = fmtTime(s.ts || parseStamp(s.name))
    const meta = document.createElement('div')
    meta.className = 'hist-meta'
    meta.textContent = fmtSize(s.size) + ' · ' + s.nodes + ' ' + pluralNodes(s.nodes)
    info.appendChild(time)
    info.appendChild(meta)
    row.appendChild(info)

    const acts = document.createElement('div')
    acts.className = 'hist-acts'

    const restore = document.createElement('button')
    restore.type = 'button'
    restore.className = 'ms-btn hist-restore'
    restore.dataset.name = s.name
    restore.textContent = 'Восстановить'
    restore.addEventListener('click', () => { onRestore(s.name) })
    acts.appendChild(restore)

    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'ms-btn ms-btn-ghost hist-remove'
    del.dataset.name = s.name
    del.textContent = 'Удалить'
    del.addEventListener('click', () => { onRemove(s.name) })
    acts.appendChild(del)

    row.appendChild(acts)
    listEl.appendChild(row)
  })
  return state.list.length
}

function pluralNodes (n) {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return 'узлов'
  if (b === 1) return 'узел'
  if (b >= 2 && b <= 4) return 'узла'
  return 'узлов'
}

async function refreshList () {
  if (!state.mapId) return []
  state.list = await listSnapshots(state.mapId)
  renderList()
  return state.list
}

async function onSaveNow () {
  if (!state.mapId || state.busy) return false
  setBusy(true)
  try {
    const data = await dataForMap(state.mapId)
    if (!data) { showToast('Карта не найдена'); return false }
    const res = await saveSnapshot(state.mapId, data)
    showToast(res.ok ? 'Версия сохранена' : 'Не удалось сохранить версию')
    await refreshList()
    return !!res.ok
  } finally {
    setBusy(false)
  }
}

async function onRestore (name) {
  if (!state.mapId || state.busy) return false
  const mapId = state.mapId
  setBusy(true)
  try {
    const res = await restoreSnapshot(mapId, name)
    if (!res.ok) {
      showToast('Не удалось восстановить: ' + (res.error || ''))
      return false
    }
    showToast('Версия восстановлена')
    closeDialog()
    return true
  } finally {
    setBusy(false)
  }
}

async function onRemove (name) {
  if (!state.mapId || state.busy) return false
  setBusy(true)
  try {
    const res = await removeSnapshot(state.mapId, name)
    if (!res.ok) showToast('Не удалось удалить версию')
    await refreshList()
    return !!res.ok
  } finally {
    setBusy(false)
  }
}

function bindDialog () {
  if (bound) return
  const d = dialogEl()
  if (!d) return
  bound = true
  const closeBtn = d.querySelector('#history-close')
  const doneBtn = d.querySelector('#history-done')
  const saveBtn = d.querySelector('#history-save-now')
  const scrim = d.querySelector('.ms-modal-scrim')
  if (closeBtn) closeBtn.addEventListener('click', ev => { ev.preventDefault(); closeDialog() })
  if (doneBtn) doneBtn.addEventListener('click', ev => { ev.preventDefault(); closeDialog() })
  if (scrim) scrim.addEventListener('click', ev => { ev.preventDefault(); closeDialog() })
  if (saveBtn) saveBtn.addEventListener('click', ev => { ev.preventDefault(); onSaveNow() })
  window.addEventListener('keydown', ev => {
    if (d.hidden) return
    if (ev.key !== 'Escape' && ev.keyCode !== 27) return
    ev.preventDefault()
    ev.stopPropagation()
    closeDialog()
  }, true)
}

export async function openHistoryDialog (mapId) {
  const d = dialogEl()
  if (!d) return false
  if (!mapId) return false
  bindDialog()
  state.mapId = String(mapId)
  state.list = []
  d.hidden = false
  document.documentElement.classList.add('ms-modal-open')
  renderList()
  await refreshList()
  return true
}

function isOpen () {
  const d = dialogEl()
  return !!(d && !d.hidden)
}

export const historyApi = {
  open: openHistoryDialog,
  close: closeDialog,
  isOpen,
  list: listSnapshots,
  names: () => state.list.map(s => s.name),
  count: () => state.list.length,
  save: saveSnapshot,
  saveNow: async mapId => saveSnapshot(mapId, await dataForMap(mapId)),
  restore: restoreSnapshot,
  remove: removeSnapshot,
  maybeAutoSnapshot,
  dataForMap,
  refresh: refreshList,
  onSaveNow
}

if (typeof window !== 'undefined') window.__history = historyApi

export default historyApi
