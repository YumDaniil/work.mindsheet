// MindSheet v2.25 — доступ ИИ в интернет: обёртка страницы над IPC оболочки.
//
// Страница не знает про IP, DNS и диапазоны: она просит main открыть адрес
// (prismShell.webOpen({ id, url }) → 'web:open'), а main отвечает готовым
// текстом. Отмена — по «Стоп» (chat.js: stop()/onPageHide() → abortAll()).
//
// Заход A (2.25): open, abortAll, available, window.__web.
// Заход B (2.25): search (web_search → 'web:search').

let seq = 0
const active = new Map()          // id → 'open_url' | 'web_search'

const shell = () => (typeof window !== 'undefined' ? window.prismShell : null)

export function available () {
  const sh = shell()
  return !!(sh && (typeof sh.webOpen === 'function' || typeof sh.webSearch === 'function'))
}

export async function open ({ url } = {}) {
  return call('open_url', 'webOpen', { url })
}

export async function search ({ query, max } = {}) {
  const body = { query: typeof query === 'string' ? query : '' }
  if (max !== undefined && max !== null) body.max = max
  return call('web_search', 'webSearch', body)
}

function call (tool, method, body) {
  const sh = shell()
  if (!sh || typeof sh[method] !== 'function') {
    return Promise.resolve({ ok: false, code: 'no_shell', message: 'Интернет доступен только в приложении MindSheet' })
  }
  const id = 'w' + (++seq).toString(36) + Math.random().toString(36).slice(2, 6)
  active.set(id, tool)
  return Promise.resolve(sh[method](Object.assign({ id }, body)))
    .catch(err => ({ ok: false, id, code: 'network', message: String((err && err.message) || err) }))
    .finally(() => { active.delete(id) })
}

/** Точечная отмена; основной путь — abortAll() из stop()/onPageHide(). */
export function abort (id) {
  const sh = shell()
  const key = String(id == null ? '' : id)
  if (!sh || typeof sh.webAbort !== 'function') return false
  if (!active.has(key)) return false
  try { sh.webAbort(key) } catch (_) { return false }
  return true
}

export function abortAll () {
  const sh = shell()
  if (!sh || typeof sh.webAbort !== 'function') return 0
  let n = 0
  for (const id of Array.from(active.keys())) {
    try { sh.webAbort(id); n++ } catch (_) {}
  }
  return n
}

export function activeCount () { return active.size }

if (typeof window !== 'undefined') {
  window.__web = { open, search, abort, abortAll, activeCount, available }
}
