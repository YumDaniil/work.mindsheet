// MindSheet v2.30 — ID сессии чата для заголовка x-opencode-session (OpenCode Go).
//
// С 2.30 основной источник ID сессии — объект чата в chat-store.js
// (mindsheet.chats.v1: чат.sessionId). Этот модуль остаётся:
//   • генератором newSessionId() и валидатором validSessionId() для chat-store;
//   • fallback для старого ai:complete, если активного чата ещё нет.
// Ключ mindsheet.aichat.session.v1 из 2.29 читается только при миграции
// (chat-store.migrate) и как legacy-fallback; новый чат его не использует.

export const CHAT_SESSION_KEY = 'mindsheet.aichat.session.v1'

const MIN_LEN = 8
const MAX_LEN = 128

/** Валидный ID: печатная ASCII-строка без пробелов и переводов строк, 8..128 знаков. */
export function validSessionId (value) {
  if (typeof value !== 'string') return ''
  const s = value.trim()
  if (s.length < MIN_LEN || s.length > MAX_LEN) return ''
  if (!/^[\x21-\x7e]+$/.test(s)) return ''
  return s
}

/** Новый ID сессии: crypto.randomUUID() или fallback s-<time>-<random>. */
export function newSessionId () {
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
      const id = String(crypto.randomUUID())
      if (validSessionId(id)) return id
    }
  } catch (_) {}
  const rand = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8)
  return 's-' + Date.now().toString(36) + '-' + rand
}

/** Вернуть стабильный ID диалога; при отсутствии/мусоре — создать и сохранить. */
export function getChatSessionId () {
  let raw = null
  try { raw = localStorage.getItem(CHAT_SESSION_KEY) } catch (_) { raw = null }
  const valid = validSessionId(raw)
  if (valid) return valid
  const id = validSessionId(newSessionId()) || ('s-' + Date.now().toString(36) + '-fallback')
  try { localStorage.setItem(CHAT_SESSION_KEY, id) } catch (_) {}
  return id
}

/** Забыть ID: следующий getChatSessionId() создаст новый (после «Очистить»). */
export function resetChatSessionId () {
  try { localStorage.removeItem(CHAT_SESSION_KEY) } catch (_) {}
}
