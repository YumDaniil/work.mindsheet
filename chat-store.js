// MindSheet v2.30 — локальные чаты: модель данных, лимиты, миграция 2.29.
//
// Без DOM и Electron — только localStorage, поэтому модуль тестируется в Node.
// Один ключ localStorage:
//   mindsheet.chats.v1 = {
//     v: 1,
//     activeId: "c-…",
//     chats: [{
//       id: "c-…", title: "Новый чат", titleManual: false,
//       createdAt, updatedAt, sessionId: "s-…",
//       messages: [ … serializeMessage() из 2.29 … ]
//     }]
//   }
//
// Правила:
//   • не больше MAX_CHATS (50) чатов и MAX_TOTAL_BYTES (3,5 МБ) сериализованных chats;
//     при превышении saveStore() возвращает false — старые чаты не удаляются молча;
//   • сообщения одного чата: MAX_STORED_MESSAGES (200) и MAX_STORED_BYTES (400 КБ) —
//     как в 2.29 (обрезка только целыми ходами);
//   • новый ключ при наличии перекрывает старый; старый ключ не удаляется;
//   • битые/пустые данные → один пустой чат «Новый чат» с новым sessionId.

import { newSessionId, validSessionId } from './chat-session.js'
export { newSessionId }

export const CHATS_KEY = 'mindsheet.chats.v1'
export const LEGACY_CHAT_KEY = 'mindsheet.aichat.v1'
export const LEGACY_SESSION_KEY = 'mindsheet.aichat.session.v1'
export const CHATS_VERSION = 1

export const MAX_CHATS = 50
export const MAX_TOTAL_BYTES = Math.round(3.5 * 1024 * 1024) // 3 670 016 знаков JSON
export const MAX_TITLE = 80
export const AUTO_TITLE_LEN = 40
export const DEFAULT_CHAT_TITLE = 'Новый чат'

export const MAX_STORED_MESSAGES = 200
export const MAX_STORED_BYTES = 400 * 1024
const MAX_STORED_TOOL_CHARS = 1500

/* ── идентификаторы ─────────────────────────────────────────── */

function newChatId () {
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
      const id = 'c-' + String(crypto.randomUUID())
      if (id.length > 2 && id.length <= 80) return id
    }
  } catch (_) {}
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
}

/* ── заголовки ──────────────────────────────────────────────── */

function collapse (value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
}

/** Авто-название: первая строка пользователя, одна строка, ≤ 36–40 знаков. */
export function autoTitle (text, maxLen = AUTO_TITLE_LEN) {
  const limit = Math.max(4, Math.min(MAX_TITLE, Number(maxLen) || AUTO_TITLE_LEN))
  const raw = String(text == null ? '' : text)
  let line = ''
  for (const part of raw.split(/\r?\n/)) {
    const s = part.replace(/\s+/g, ' ').trim()
    if (s) { line = s; break }
  }
  if (!line) return ''
  if (line.length <= limit) return line
  let cut = line.slice(0, limit - 1).replace(/\s+$/, '')
  const sp = cut.lastIndexOf(' ')
  if (sp >= Math.floor(limit * 0.5)) cut = cut.slice(0, sp).replace(/\s+$/, '')
  if (!cut) cut = line.slice(0, limit - 1)
  return cut + '…'
}

/** Ручное имя: одна строка, без крайних пробелов, максимум 80 знаков. */
export function sanitizeTitle (title) {
  const s = collapse(title)
  if (!s) return ''
  return s.slice(0, MAX_TITLE).trim()
}

/* ── сообщения: формат serialize/restore 2.29 ───────────────── */

export function serializeMessage (m) {
  const out = {
    role: m.role,
    content: m.content == null ? '' : String(m.content),
    ts: m.ts || Date.now()
  }
  if (m.role === 'tool') {
    out.tool_call_id = m.tool_call_id || ''
    out.name = m.name || ''
    out.summary = m.summary || ''
    out.fail = !!m.fail
    if (out.content.length > MAX_STORED_TOOL_CHARS) {
      out.content = out.content.slice(0, MAX_STORED_TOOL_CHARS) + '…обрезано'
    }
  }
  if (m.role === 'assistant' && m.say) out.say = String(m.say)
  if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
    out.tool_calls = m.tool_calls.map(c => {
      const fn = (c && c.function) || {}
      const name = fn.name != null ? fn.name : (c && c.name)
      const args = fn.arguments != null ? fn.arguments : (c && c.arguments)
      return {
        id: c && c.id != null ? String(c.id) : '',
        type: 'function',
        function: {
          name: String(name == null ? '' : name),
          arguments: String(args == null ? '{}' : args)
        }
      }
    }).filter(c => c.function.name)
  }
  return out
}

export function restoreMessage (m) {
  if (!m || typeof m !== 'object') return null
  if (!['user', 'assistant', 'tool'].includes(m.role)) return null
  const out = {
    role: m.role,
    content: String(m.content == null ? '' : m.content),
    ts: Number(m.ts) || Date.now()
  }
  if (m.role === 'tool') {
    out.tool_call_id = m.tool_call_id || ''
    out.name = m.name || ''
    out.summary = m.summary || ''
    out.fail = !!m.fail
  }
  if (m.role === 'assistant' && m.say) out.say = String(m.say)
  if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
    out.tool_calls = m.tool_calls.filter(c => c && c.function && c.function.name).map(c => ({
      id: String(c.id || ''),
      type: 'function',
      function: {
        name: String(c.function.name),
        arguments: String(c.function.arguments == null ? '{}' : c.function.arguments)
      }
    }))
  }
  return out
}

export function restoreMessages (list) {
  return (Array.isArray(list) ? list : []).map(restoreMessage).filter(Boolean)
}

/** Обрезка только целыми ходами: ход начинается с user. Последний не режется. */
export function trimTurns (list, maxCount = MAX_STORED_MESSAGES, maxBytes = MAX_STORED_BYTES) {
  let out = (Array.isArray(list) ? list : []).slice()
  const turnStarts = () => {
    const idx = []
    out.forEach((m, i) => { if (m.role === 'user') idx.push(i) })
    return idx
  }
  const tooBig = () => out.length > maxCount || JSON.stringify(out).length > maxBytes
  let guard = 0
  while (tooBig() && guard++ < 500) {
    const starts = turnStarts()
    if (starts.length <= 1) break
    out = out.slice(starts[1])
  }
  return out
}

/** Сообщения чата → сохранённый вид 2.29 (без error, с обрезкой на чат). */
export function serializeMessages (messages) {
  const list = (Array.isArray(messages) ? messages : [])
    .filter(m => m && typeof m === 'object' && m.role !== 'error')
    .map(serializeMessage)
  return trimTurns(list, MAX_STORED_MESSAGES, MAX_STORED_BYTES)
}

/* ── чат ────────────────────────────────────────────────────── */

export function createChat (overrides = {}) {
  const now = Date.now()
  const chat = {
    id: newChatId(),
    title: DEFAULT_CHAT_TITLE,
    titleManual: false,
    createdAt: now,
    updatedAt: now,
    sessionId: newSessionId(),
    messages: []
  }
  const o = overrides && typeof overrides === 'object' ? overrides : {}
  if (typeof o.title === 'string') {
    const t = sanitizeTitle(o.title)
    if (t) chat.title = t
  }
  if (o.titleManual === true) chat.titleManual = true
  if (Number.isFinite(Number(o.createdAt)) && Number(o.createdAt) > 0) chat.createdAt = Number(o.createdAt)
  if (Number.isFinite(Number(o.updatedAt)) && Number(o.updatedAt) > 0) chat.updatedAt = Number(o.updatedAt)
  if (typeof o.sessionId === 'string') {
    const sid = validSessionId(o.sessionId)
    if (sid) chat.sessionId = sid
  }
  if (Array.isArray(o.messages)) chat.messages = restoreMessages(o.messages)
  return chat
}

export function normalizeChat (raw) {
  const now = Date.now()
  const src = raw && typeof raw === 'object' ? raw : {}
  const id = (typeof src.id === 'string' && src.id.trim()) ? src.id.trim() : newChatId()
  const created = Number(src.createdAt)
  const updated = Number(src.updatedAt)
  const createdAt = Number.isFinite(created) && created > 0 ? created : now
  const updatedAt = Number.isFinite(updated) && updated > 0 ? updated : createdAt
  const messages = restoreMessages(src.messages)
  const titleManual = src.titleManual === true
  let title = sanitizeTitle(src.title)
  if (!title) {
    const first = messages.find(m => m.role === 'user')
    title = autoTitle(first ? first.content : '') || DEFAULT_CHAT_TITLE
  } else if (!titleManual && title === DEFAULT_CHAT_TITLE) {
    const first = messages.find(m => m.role === 'user')
    if (first) title = autoTitle(first.content) || DEFAULT_CHAT_TITLE
  }
  let sessionId = validSessionId(src.sessionId)
  if (!sessionId || sessionId === id) sessionId = newSessionId()
  return { id, title, titleManual, createdAt, updatedAt, sessionId, messages }
}

export function sortChats (list) {
  return (Array.isArray(list) ? list : []).slice().sort((a, b) => {
    const du = (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
    if (du) return du
    return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
  })
}

/* ── операции со store (чистые, мутируют переданный объект) ─── */

export function findChat (store, id) {
  if (!store || !Array.isArray(store.chats)) return null
  return store.chats.find(c => c.id === id) || null
}

export function activeChat (store) {
  return findChat(store, store && store.activeId)
}

export function addChat (store, chat) {
  if (!store || !Array.isArray(store.chats)) return null
  store.chats.push(chat)
  if (!store.activeId) store.activeId = chat.id
  return chat
}

export function setActiveChat (store, id) {
  if (!findChat(store, id)) return false
  store.activeId = id
  return true
}

export function renameChatInStore (store, id, title) {
  const chat = findChat(store, id)
  if (!chat) return false
  const t = sanitizeTitle(title)
  if (!t) return false
  chat.title = t
  chat.titleManual = true
  chat.updatedAt = Date.now()
  return true
}

/** Удалить чат; если удалён активный — выбрать самый свежий или создать новый. */
export function deleteChatFromStore (store, id) {
  if (!store || !Array.isArray(store.chats)) return false
  const at = store.chats.findIndex(c => c.id === id)
  if (at < 0) return false
  const wasActive = store.activeId === id
  store.chats.splice(at, 1)
  if (wasActive) {
    if (store.chats.length) {
      store.activeId = sortChats(store.chats)[0].id
    } else {
      const fresh = createChat()
      store.chats.push(fresh)
      store.activeId = fresh.id
    }
  }
  return true
}

/* ── сериализация и лимиты ──────────────────────────────────── */

function chatForStore (chat) {
  return {
    id: chat.id,
    title: chat.title,
    titleManual: !!chat.titleManual,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    sessionId: chat.sessionId,
    messages: serializeMessages(chat.messages)
  }
}

function buildPayload (store) {
  const chats = sortChats(store && store.chats).map(chatForStore)
  const payload = {
    v: CHATS_VERSION,
    activeId: store && typeof store.activeId === 'string' ? store.activeId : '',
    chats
  }
  const chatsJson = JSON.stringify(chats)
  return { payload, json: JSON.stringify(payload), bytes: chatsJson.length }
}

/** Причина отказа сохранения: '' | 'chats' | 'bytes'. */
export function limitError (store) {
  if (!store || !Array.isArray(store.chats)) return 'chats'
  if (store.chats.length > MAX_CHATS) return 'chats'
  try {
    if (buildPayload(store).bytes > MAX_TOTAL_BYTES) return 'bytes'
  } catch (_) { return 'bytes' }
  return ''
}

/** Записать store. false — лимит/квота; данные в памяти не меняются. */
export function saveStore (store) {
  try {
    if (!store || typeof store !== 'object' || !Array.isArray(store.chats)) return false
    if (store.chats.length > MAX_CHATS) return false
    const built = buildPayload(store)
    if (built.bytes > MAX_TOTAL_BYTES) return false
    localStorage.setItem(CHATS_KEY, built.json)
    return true
  } catch (_) {
    return false
  }
}

/* ── миграция 2.29 и загрузка ───────────────────────────────── */

/**
 * Старый единственный чат (mindsheet.aichat.v1) + sessionId из 2.29 → один чат.
 * Старый ключ не удаляется (резерв/откат). Вызывается, только если нового ключа нет.
 */
export function migrate () {
  const now = Date.now()
  let legacy = null
  try {
    const raw = localStorage.getItem(LEGACY_CHAT_KEY)
    if (raw) legacy = JSON.parse(raw)
  } catch (_) { legacy = null }

  let legacySession = ''
  try { legacySession = validSessionId(localStorage.getItem(LEGACY_SESSION_KEY)) } catch (_) { legacySession = '' }

  const messages = legacy && typeof legacy === 'object' && Array.isArray(legacy.messages)
    ? restoreMessages(legacy.messages)
    : []
  const rawUpdated = legacy && typeof legacy === 'object' ? Number(legacy.updated) : NaN
  const updatedAt = Number.isFinite(rawUpdated) && rawUpdated > 0 ? rawUpdated : now
  const firstUser = messages.find(m => m.role === 'user')
  const title = autoTitle(firstUser ? firstUser.content : '') || DEFAULT_CHAT_TITLE
  const chat = {
    id: newChatId(),
    title,
    titleManual: false,
    createdAt: updatedAt,
    updatedAt,
    sessionId: legacySession || newSessionId(),
    messages
  }
  const store = { v: CHATS_VERSION, activeId: chat.id, chats: [chat] }
  try { localStorage.setItem(CHATS_KEY, buildPayload(store).json) } catch (_) {}
  return store
}

function normalizeStore (raw) {
  const list = Array.isArray(raw && raw.chats) ? raw.chats : []
  const seen = new Set()
  const chats = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const chat = normalizeChat(item)
    if (seen.has(chat.id)) chat.id = newChatId()
    seen.add(chat.id)
    chats.push(chat)
  }
  if (!chats.length) chats.push(createChat())
  const sorted = sortChats(chats)
  let activeId = raw && typeof raw.activeId === 'string' ? raw.activeId : ''
  if (!sorted.some(c => c.id === activeId)) activeId = sorted[0].id
  return { v: CHATS_VERSION, activeId, chats: sorted }
}

/** Прочитать/провалидировать/мигрировать. Возвращает {v, activeId, chats}. */
export function loadStore () {
  let raw = null
  try { raw = localStorage.getItem(CHATS_KEY) } catch (_) { raw = null }
  if (raw == null || raw === '') return migrate()

  let parsed = null
  try { parsed = JSON.parse(raw) } catch (_) { parsed = null }
  if (!parsed || typeof parsed !== 'object' || parsed.v !== CHATS_VERSION || !Array.isArray(parsed.chats)) {
    /* новый ключ есть, но битый: старый не читаем — пустой «Новый чат» */
    const empty = normalizeStore({ v: CHATS_VERSION, activeId: '', chats: [] })
    try { localStorage.setItem(CHATS_KEY, buildPayload(empty).json) } catch (_) {}
    return empty
  }
  const store = normalizeStore(parsed)
  if (!parsed.chats.length) {
    try { localStorage.setItem(CHATS_KEY, buildPayload(store).json) } catch (_) {}
  }
  return store
}
