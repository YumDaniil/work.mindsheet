// MindSheet v2.16 — переходы между экранами (ПЛАН-v2.8 §7).
//
//   #/  или пусто   → обзор (стартовый экран)
//   #/map/<id>      → редактор этой карты
//
// index.html:
//   #browser  — обзор (browser.js), виден по умолчанию
//   #editor   — прежний редактор (ui.js), изначально hidden
//
// Редактор не переписывается: ui.js поднимается при первом переходе в карту
// (динамический import — 60 КБ не грузятся ради обзора), карта открывается
// штатным SheetManager.loadFrom(data).
//
// Сохранение — library.save под id карты: при выходе в обзор и по таймеру 2 с,
// отсчёт от последнего изменения (менеджер листов и события движка перезапускают
// таймер — §7.3). Сам таймер заводит ui.js (autosave.js) и зовёт saveNow().
//
// sheets.js в 1.9 создаётся с noPersist: старый ключ 'mindsheet.sheets' после
// миграции не перезаписывается (страховка R3), данные живут в библиотеке.

import * as lib from './library.js'
import * as browser from './browser.js'
/* 2.32: окно конфликта карты — поднимается сразу, ещё в обзоре */
import { initSyncUI } from './sync-ui.js'
/* 2.34: мост localStorage (чаты и настройки) <-> синхронизация */
import { initSyncLocal } from './sync-local.js'
/* 2.24 (B): session.json «кто и что открыл» — его читает MCP, чтобы не писать
   карту, открытую в приложении. Цикла нет: ai-store импортирует только
   library.js и map-core.js. */
import * as aiStore from './ai-store.js'

export const AUTOSAVE_MS = 2000
const SKIP_PERSIST = '__prismSkipPersist' // читает ui.js в boot()

const state = {
  currentId: null,
  ready: false,
  booting: null,   // Promise запуска редактора
  errors: [],
  lastSaved: 0,
  dirty: false,
  pendingMapId: null
}

let ui = null // { map, sheets, prune } — что отдаёт ui.js после boot

/* ui.js спрашивает, виден ли редактор: пока он скрыт, #map имеет размер 0×0
   и resize движку слать нельзя. Функция ставится здесь, на уровне модуля —
   раньше старта, чтобы ни одно событие resize её не опередило. */
window.__prismEditorVisible = () => {
  const ed = document.getElementById('editor')
  return !!ed && !ed.hidden
}

function parseHash() {
  const h = String(location.hash || '')
  const m = /^#\/map\/(.+)$/.exec(h)
  if (!m) return { screen: 'browser', id: null }
  let id = m[1]
  try {
    id = decodeURIComponent(id)
  } catch (_) {}
  return { screen: 'editor', id }
}

function showBrowserScreen() {
  const ed = document.getElementById('editor')
  if (ed) ed.hidden = true
  browser.setVisible(true)
  document.title = 'MindSheet'
}

function showEditorScreen() {
  const ed = document.getElementById('editor')
  if (ed) ed.hidden = false
  browser.setVisible(false)
}

/* Стартует редактор один раз. ui.js сам импортирует оболочку и поднимает
   движок; готовая точка — window.__prism.uiReady. */
function bootEditor() {
  if (state.booting) return state.booting
  state.booting = (async () => {
    try {
      sessionStorage.setItem(SKIP_PERSIST, '1')
    } catch (_) {}
    await import('./ui.js')
    for (let i = 0; i < 400; i++) {
      if (window.__prism && window.__prism.uiReady) break
      await new Promise(r => setTimeout(r, 50))
    }
    if (!window.__prism || !window.__prism.uiReady) {
      throw new Error('редактор не поднялся (ui.js)')
    }
    ui = {
      map: window.__mm,
      sheets: window.__sheets,
      settings: window.__prism.settings(),
      prune: typeof window.__prism.pruneSheets === 'function' ? window.__prism.pruneSheets : null,
      initialDataUsed: !!(window.__prism.state && window.__prism.state.initialDataUsed)
    }
    return ui
  })()
  state.booting.catch(err => {
    state.errors.push('boot: ' + err.message)
    try { delete window.__prismInitialData } catch (_) { window.__prismInitialData = null }
    // редактор не поднялся — остаёмся в обзоре, а не в пустом окне
    showBrowserScreen()
  })
  return state.booting
}

/* ── снимок карты ──────────────────────────────────── */

/** Текущая карта как data библиотеки. Демо-листы стартера при пустой карте — отбрасываются. */
export function snapshot() {
  const sm = ui && ui.sheets
  if (!sm) return null
  try {
    sm.snapshotActive()
  } catch (_) {}
  const data = {
    app: 'MindSheet',
    version: 2,
    activeSheetId: sm.activeId,
    sheets: sm.sheets.map(s => ({ id: s.id, title: s.title, data: s.data }))
  }
  if (ui.prune) {
    const pruned = ui.prune(data)
    if (pruned) return pruned
  }
  return data
}

/** Сохранить текущую карту в библиотеку под её id. */
export function saveNow() {
  const id = state.currentId
  if (!id) return false
  const data = snapshot()
  if (!data) return false
  const ok = lib.save(id, data)
  if (ok) {
    state.lastSaved = Date.now()
    state.dirty = false
  }
  return ok
}

/* 2.24 (B): та же запись, но с ожиданием ответа диска. Нужна инструментам
   ИИ: после execCommand автосохранение сработает через 2 с, а ответ
   «добавил тему» обязан быть правдой уже сейчас. */
export async function saveNowAsync() {
  const id = state.currentId
  if (!id) return { ok: false, error: 'карта не открыта' }
  const data = snapshot()
  if (!data) return { ok: false, error: 'нет данных карты' }
  const res = await lib.saveMap(id, data)
  if (res && res.ok) {
    state.lastSaved = Date.now()
    state.dirty = false
  }
  return res || { ok: false, error: 'запись не удалась' }
}

/* Вызывается редактором на каждое изменение — только пометка «есть что сохранять»;
   сам таймер живёт в ui.js/autosave.js, чтобы не плодить подписки на движок. */
export function markDirty() {
  if (state.currentId) state.dirty = true
}

/* ── 2.24 (B): session.json — что открыто у пользователя ────────
   Нужен MCP-серверу: он не должен писать карту, открытую в приложении, и по
   нему отвечает get_state, когда приложение запущено. Пишет только страница
   (она знает состояние из router), heartbeat — раз в 5 с, живёт 15 с.
   Ручных вызовов из sheets.js нет: лист берётся из __sheets на каждом ударе. */

let sessionTimer = 0

function sessionSnapshot() {
  const sm = ui && ui.sheets
  const sheetId = sm && sm.activeId ? String(sm.activeId) : null
  return { screen: state.currentId ? 'editor' : 'browser', mapId: state.currentId || null, sheetId }
}

async function writeSessionNow() {
  try {
    const s = sessionSnapshot()
    if (!s.mapId) await aiStore.clearSession()
    else await aiStore.writeSession(s)
  } catch (_) {}
}

function startSessionBeat() {
  stopSessionBeat()
  writeSessionNow()
  sessionTimer = setInterval(writeSessionNow, aiStore.SESSION_BEAT_MS)
}

function stopSessionBeat() {
  if (sessionTimer) {
    clearInterval(sessionTimer)
    sessionTimer = 0
  }
}

/* ── открыть карту ─────────────────────────────────── */

async function openEditor(id) {
  const map = lib.get(id)
  if (!map || map.deleted) {
    // нет карты (удалена, в корзине, битый адрес) — в обзор, без петли
    if (location.hash && location.hash !== '#/') location.hash = '#/'
    else showBrowserScreen()
    return
  }
  // Другая карта: сохранить текущую ПЕРЕД подменой данных
  if (state.currentId && state.currentId !== id) saveNow()

  showEditorScreen()
  state.pendingMapId = id

  /* 2.16 (ПЛАН-v2.16 §1.4 A): читаем карту с диска ДО запуска редактора.
     Раньше preloadMap стоял после bootEditor(): SheetManager поднимался на
     STARTER_SHEETS, демо-дерево успевало отрисоваться за время IPC-чтения,
     и его 12 узлов оставались в DOM поверх загруженной карты. Теперь данные
     передаются в редактор до import('./ui.js') через window.__prismInitialData. */
  let data = null
  try {
    await lib.preloadMap(id)
    data = lib.load(id)
  } catch (err) {
    state.errors.push('preloadMap: ' + err.message)
  }
  const sheets = data && Array.isArray(data.sheets) ? data.sheets : []
  if (sheets.length) {
    window.__prismInitialData = { sheets, activeSheetId: data.activeSheetId }
  }

  const alreadyBooted = !!ui
  await bootEditor()
  if (alreadyBooted) {
    // редактор уже поднят: initialData ему не достанется — не оставляем глобал
    try { delete window.__prismInitialData } catch (_) { window.__prismInitialData = null }
  }
  const sm = ui && ui.sheets
  if (!sm) return

  state.currentId = id
  if (sheets.length) {
    if (!alreadyBooted && ui.initialDataUsed) {
      /* 2.16: SheetManager уже стартовала с этими данными (ui.js boot) —
         повторный setFullData не нужен и не запускает лишний рендер. */
    } else {
      sm.loadFrom(sheets, data.activeSheetId)
    }
  }
  state.pendingMapId = null
  state.dirty = false
  /* 2.24 (B): сообщаем MCP, какая карта и лист открыты (session.json) */
  startSessionBeat()

  // 1.10 (§4.5): стиль расположения карты — после загрузки данных
  applyLayout(map)

  // После показа: тоже сохраняем сразу (loadFrom переписал активный лист карты)
  saveNow()

  // hidden→visible меняет размер холста — движок про resize не знает (§7.2).
  // Двойной rAF: fit() замеряет rbox() СРАЗУ, поэтому он идёт отдельным кадром
  // уже после видимого окна — иначе в кадре, где editor ещё hidden, размер 0.
  const refit = () => {
    try {
      window.dispatchEvent(new Event('resize'))
    } catch (_) {}
  }
  const fit = () => {
    try {
      if (typeof window.__prism.fit === 'function') window.__prism.fit()
    } catch (_) {}
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    refit()
    requestAnimationFrame(fit)
  }))
  setTimeout(() => { refit(); setTimeout(fit, 30) }, 160)

  document.title = pageTitle(map.title)
}

/* 2.16 (ПЛАН-v2.16 §4.3): «MindSheet — MindSheet» не дублируем. */
function pageTitle(name) {
  const t = String(name || '').trim() || 'Карта'
  return t === 'MindSheet' ? 'MindSheet' : t + ' — MindSheet'
}

function leaveEditor() {
  // §7.2: при выходе сохранить карту, потом показать обзор
  if (state.currentId) saveNow()
  state.currentId = null
  state.dirty = false
  /* 2.24 (B): карта закрыта — session.json гаснет, MCP снова может писать */
  stopSessionBeat()
  aiStore.clearSession().catch(() => {})
}

/* ── маршрутизация ─────────────────────────────────── */

export async function route() {
  const { screen, id } = parseHash()
  try {
    if (screen === 'editor') {
      await openEditor(id)
    } else {
      leaveEditor()
      showBrowserScreen()
    }
  } catch (err) {
    state.errors.push('route: ' + err.message)
    showBrowserScreen()
  }
  state.ready = true
}

/* ── новая карта из обзора ─────────────────────────── */

export function createAndOpen(title, folderId) {
  // 1.10 (§3.3): карта из «✎» в открытой папке получает её folderId
  const map = lib.create(title, { folderId: folderId === undefined ? null : folderId })
  location.hash = '#/map/' + encodeURIComponent(map.id)
  return map
}

/* 1.10 (§4.5): стиль карты > общий стиль > «по уровням».
   Движок меняет раскладку на лету; после — вписываем карту в окно. */
export function layoutFor(map) {
  const def = 'logicalStructure'
  const gen = (ui && ui.settings && ui.settings.format && ui.settings.format.layout) || def
  return (map && map.layout) || gen || def
}

function applyLayout(map, retryCount = 0) {
  if (!map || !ui || !ui.map) return false
  const mm = ui.map
  const want = layoutFor(map)
  try {
    const before = typeof mm.getLayout === 'function' ? mm.getLayout() : null
    if (typeof mm.setLayout === 'function') mm.setLayout(want)
    const got = typeof mm.getLayout === 'function' ? mm.getLayout() : want
    // Первый вызов бывает до готовности полотна (нулевой размер) — повторяем.
    // «Та же раскладка, а данные только что загружены» — повтор тоже нужен.
    const dataJustLoaded = before === want && retryCount === 0
    if ((got !== want || dataJustLoaded) && retryCount < 5) {
      setTimeout(() => applyLayout(map, retryCount + 1), 80)
    }
    setTimeout(() => {
      try { mm.view && mm.view.fit && mm.view.fit() } catch (_) {}
    }, 120)
  } catch (err) {
    state.errors.push('layout: ' + err.message)
  }
  return true
}

/* ── старт приложения ──────────────────────────────── */

export async function start() {
  /* 1.15: в приложении первым делом поднимаем файловое хранилище —
     переносим карты из localStorage в папку приложения (сам localStorage
     не трогаем, это страховка). В браузере шаг ничего не делает. */
  try {
    if (typeof lib.initFileStore === 'function') await lib.initFileStore()
  } catch (err) {
    state.errors.push('initFileStore: ' + err.message)
  }

  // §3.3 миграция + §3.4/§6.3 очистка корзины при старте
  try {
    lib.migrate()
  } catch (err) {
    state.errors.push('migrate: ' + err.message)
  }
  try {
    lib.purgeExpired()
  } catch (err) {
    state.errors.push('purgeExpired: ' + err.message)
  }

  browser.init({
    onCreate: () => createAndOpen(null, browser.currentFolderId()),
    onOpen: id => {
      location.hash = '#/map/' + encodeURIComponent(id)
    },
    onChanged: () => {}
  })

  /* 2.32: окно конфликта синхронизации (если есть — покажется по sync:changed/старту) */
  try {
    initSyncUI({
      toast: msg => {
        try {
          const t = document.getElementById('toast')
          if (t) {
            t.textContent = String(msg || '')
            t.classList.add('is-visible')
            setTimeout(() => t.classList.remove('is-visible'), 2600)
          }
        } catch (_) {}
      }
    })
  } catch (err) {
    console.warn('[MindSheet] окно конфликта не поднялось:', err && err.message)
  }

  /* 2.34: чаты и настройки - снимок localStorage в main и приём серверных */
  try {
    initSyncLocal()
  } catch (err) {
    console.warn('[MindSheet] мост чатов и настроек не поднялся:', err && err.message)
  }

  window.addEventListener('hashchange', () => {
    route()
  })

  // ⌘⇧H / Ctrl+Shift+H — «Все карты» (R5: ⌘[ занят «назад к листу»)
  window.addEventListener('keydown', ev => {
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey) return
    if (ev.code !== 'KeyH' || !ev.shiftKey) return
    ev.preventDefault()
    ev.stopPropagation()
    goHome()
  }, true)

  route()
}

/** Переход в обзор (кнопка «Все карты» и ⌘⇧H). */
export function goHome() {
  if (state.currentId) saveNow()
  if (location.hash && location.hash !== '#/') {
    // Сначала показать обзор, потом записать hash: при уже стоящем '#/'
    // hashchange не придёт, и экран остался бы редактором (замерено: ⌘⇧H).
    showBrowserScreen()
    location.hash = '#/'
  } else {
    leaveEditor()
    showBrowserScreen()
  }
}

export const router = {
  start,
  route,
  goHome,
  snapshot,
  saveNow,
  saveNowAsync,
  markDirty,
  state: () => ({
    currentId: state.currentId,
    ready: state.ready,
    dirty: state.dirty,
    lastSaved: state.lastSaved,
    errors: state.errors.slice()
  })
}

export default router