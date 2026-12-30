// MindSheet 2.34 - мост localStorage <-> синхронизация (чаты и настройки).
//
// В Electron localStorage живёт только в рендерере: главный процесс его не
// видит. Поэтому рендерер:
//   1) при старте и раз в 5 с (или по изменению) шлёт снимок localStorage
//      в main: prismShell.sync.localPush({ chats, settings });
//      main пишет data/chats.json и data/settings.json (settings.json - БЕЗ
//      ключей ИИ: они вырезаются и здесь, и в main);
//   2) слушает sync:local-applied от main (серверная версия скачана) -
//      пишет её в localStorage: настройки с сохранением СВОЕГО ключа ИИ,
//      чаты целиком, - и рассылает событие 'prism:sync-applied' (на него
//      реагируют settings.js и chat.js).
//
// В браузере (webapp) синхронизацией чатов/настроек занимается sync-web.js
// напрямую (localStorage ему доступен); здесь остаётся только обработка
// события 'prism:sync-applied' для интерфейса.

import { SETTINGS_KEY, load, applyTheme, applyUiFlags } from './settings-state.js'
import { CHATS_KEY } from './chat-store.js'

const PUSH_INTERVAL_MS = 5000

/* Ключи ИИ (settings.ai.key) в облако не попадают никогда. */
export function stripAiKeys (obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj
  const out = JSON.parse(JSON.stringify(obj))
  if (out.ai && typeof out.ai === 'object' && !Array.isArray(out.ai)) {
    delete out.ai.key
    delete out.ai.keys
    delete out.ai.apiKey
    delete out.ai.secret
  }
  delete out.aiKey
  delete out.apiKey
  return out
}

/** JSON настроек без ключей ИИ; null - если это не JSON-объект. */
export function sanitizeSettingsText (text) {
  try {
    const obj = JSON.parse(String(text))
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
    return JSON.stringify(stripAiKeys(obj))
  } catch (_) {
    return null
  }
}

/* Серверные настройки + СВОЙ ключ ИИ из локальных: при приёме ключ
   устройства не затирается. Возвращает JSON-строку или null. */
export function mergeSettingsWithLocalKey (remoteText, localText) {
  const clean = sanitizeSettingsText(remoteText)
  if (clean === null) return null
  let localKey = ''
  try {
    const loc = localText ? JSON.parse(String(localText)) : null
    if (loc && loc.ai && typeof loc.ai.key === 'string') localKey = loc.ai.key
  } catch (_) { localKey = '' }
  const obj = JSON.parse(clean)
  if (localKey) {
    if (!obj.ai || typeof obj.ai !== 'object' || Array.isArray(obj.ai)) obj.ai = {}
    obj.ai.key = localKey
  }
  return JSON.stringify(obj)
}

function readSnapshot (kind) {
  try {
    if (kind === 'chats') {
      const raw = localStorage.getItem(CHATS_KEY)
      if (typeof raw !== 'string' || !raw) return ''
      const o = JSON.parse(raw)
      if (!o || typeof o !== 'object' || !Array.isArray(o.chats)) return ''
      return raw
    }
    if (kind === 'settings') {
      const raw = localStorage.getItem(SETTINGS_KEY)
      if (typeof raw !== 'string' || !raw) return ''
      const clean = sanitizeSettingsText(raw)
      return clean === null ? '' : clean
    }
  } catch (_) {}
  return ''
}

function emitApplied (kind) {
  try {
    window.dispatchEvent(new CustomEvent('prism:sync-applied', { detail: { kind } }))
  } catch (_) {}
}

/* Записать серверный снимок в localStorage. Настройки - с сохранением
   локального ключа ИИ. Возвращает true, если записали. */
export function applyRemoteSnapshot (kind, json) {
  if (!json || typeof json !== 'string') return false
  try {
    if (kind === 'chats') {
      const o = JSON.parse(json)
      if (!o || typeof o !== 'object' || !Array.isArray(o.chats)) return false
      localStorage.setItem(CHATS_KEY, json)
      emitApplied('chats')
      return true
    }
    if (kind === 'settings') {
      let localText = ''
      try { localText = localStorage.getItem(SETTINGS_KEY) || '' } catch (_) {}
      const merged = mergeSettingsWithLocalKey(json, localText)
      if (merged === null) return false
      localStorage.setItem(SETTINGS_KEY, merged)
      emitApplied('settings')
      return true
    }
  } catch (_) {}
  return false
}

/* Реакция интерфейса на пришедшие настройки: тема, флаги, окно настроек
   (если редактор уже поднят, settings.js.reload применит и движок). */
function applySettingsToUI () {
  let s = null
  try { s = load() } catch (_) { s = null }
  if (!s) return
  try { applyTheme(s.theme) } catch (_) {}
  try { applyUiFlags(s) } catch (_) {}
  try {
    if (window.__settings && typeof window.__settings.reload === 'function') window.__settings.reload()
  } catch (_) {}
}

let started = false

export function initSyncLocal () {
  if (started) return
  started = true

  window.addEventListener('prism:sync-applied', ev => {
    const kind = ev && ev.detail && ev.detail.kind
    if (kind === 'settings') applySettingsToUI()
  })

  const shell = (typeof window !== 'undefined' && window.prismShell) || null
  const syncApi = shell && shell.sync
  if (!shell || shell.isElectron !== true || !syncApi || typeof syncApi.localPush !== 'function') return

  let lastSent = ''
  let pushing = false

  function snapshotKey (snap) {
    return (snap.chats || '') + '\n' + (snap.settings || '')
  }

  function pushNow () {
    if (pushing) return
    const snap = { chats: readSnapshot('chats'), settings: readSnapshot('settings') }
    const key = snapshotKey(snap)
    if (key === lastSent) return
    pushing = true
    Promise.resolve()
      .then(() => syncApi.localPush(snap))
      .then(() => { lastSent = key })
      .catch(() => {})
      .finally(() => { pushing = false })
  }

  if (typeof syncApi.onLocalApplied === 'function') {
    try {
      syncApi.onLocalApplied(payload => {
        if (!payload || typeof payload !== 'object') return
        const ok = applyRemoteSnapshot(payload.kind, payload.json)
        if (ok) {
          lastSent = snapshotKey({ chats: readSnapshot('chats'), settings: readSnapshot('settings') })
        }
      })
    } catch (_) {}
  }

  pushNow()
  setInterval(pushNow, PUSH_INTERVAL_MS)
  window.addEventListener('focus', pushNow)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pushNow()
  })
}
