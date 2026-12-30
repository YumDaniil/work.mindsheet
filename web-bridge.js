// MindSheet v2.31 — браузерный мост вместо window.prismShell.
//
// В приложении страница получает window.prismShell из Electron preload.js,
// а IPC-обработчики живут в shell/electron/main.js. Здесь тот же публичный
// API и те же формы ответов, но без Electron:
//
//   • fs.* — файловое дерево приложения (maps/<id>.mindsheet, trash/…,
//     library.json, history/<id>/<снимок>.mindsheet, locks/…, session.json)
//     хранится в IndexedDB (база 'mindsheet-web', хранилище 'files') и
//     зеркалируется в память страницы. Если IndexedDB недоступна — запасной
//     путь в localStorage. Дерево путей то же, что в приложении, поэтому
//     library.js / history.js / ai-store.js работают без правок.
//   • saveFile / openFile — через <a download> и <input type="file">.
//   • aiComplete / aiTest / aiModels / aiChat / aiAbort — прямые fetch-запросы
//     по тем же URL, заголовкам и телам, что в main.js.
//   • webSearch / webOpen / webAbort — прямые fetch-запросы; если сайт не
//     отдаёт CORS-заголовки, возвращается понятная русская ошибка.
//   • Недоступное в браузере (MCP-сервер, быстрый захват, удаление фона,
//     показ папки в Finder, открытие file:// путей) честно отвечает ошибкой
//     или не объявляется — интерфейс сам прячет кнопки.
//
// Скрипт классический (не module) и подключается в index.html ДО main.js,
// чтобы window.prismShell существовал к моменту запуска модулей.
// Версия: 2.31.0.

(function () {
  'use strict'

  if (typeof window === 'undefined') return
  // Настоящий Electron-мост не подменяем.
  if (window.prismShell && window.prismShell.isElectron === true) return

  const VERSION = '2.31.0'
  const ENC = new TextEncoder()
  const hasDom = typeof document !== 'undefined' && document && typeof document.createElement === 'function'

  function byteLen (text) {
    try { return ENC.encode(String(text == null ? '' : text)).length } catch (_) { return String(text == null ? '' : text).length }
  }

  /* ─────────────────────────────────────────────────────────────
     Пути: только относительные внутри хранилища (как safePath в main.js)
     ───────────────────────────────────────────────────────────── */

  function safeRel (rel) {
    let s = String(rel == null ? '' : rel).replace(/\0/g, '').trim()
    if (!s) return ''
    s = s.replace(/\\/g, '/')
    if (s.charAt(0) === '/' || /^[A-Za-z]:/.test(s)) return null
    const parts = []
    for (const part of s.split('/')) {
      if (!part || part === '.') continue
      if (part === '..') return null
      parts.push(part)
    }
    return parts.join('/')
  }

  /* ─────────────────────────────────────────────────────────────
     Хранилище: IndexedDB + зеркало в памяти
     ───────────────────────────────────────────────────────────── */

  const DB_NAME = 'mindsheet-web'
  const DB_VERSION = 1
  const STORE = 'files'
  const LS_FS_KEY = 'mindsheet.webfs.v1'

  const mem = new Map()          // rel → { text, mtimeMs }
  let db = null
  let storageKind = 'indexeddb'
  let storageReady = false
  let initPromise = null
  let writeChain = Promise.resolve()

  function openDb () {
    return new Promise(resolve => {
      if (typeof indexedDB === 'undefined' || !indexedDB) return resolve(null)
      let req = null
      try { req = indexedDB.open(DB_NAME, DB_VERSION) } catch (_) { return resolve(null) }
      req.onupgradeneeded = () => {
        try {
          const d = req.result
          if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'path' })
        } catch (_) {}
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    })
  }

  function loadFromLocalStorage () {
    if (typeof localStorage === 'undefined' || !localStorage) return
    try {
      const raw = localStorage.getItem(LS_FS_KEY)
      if (!raw) return
      const obj = JSON.parse(raw)
      if (!obj || typeof obj !== 'object') return
      for (const key of Object.keys(obj)) {
        const r = obj[key]
        if (r && typeof r.text === 'string') mem.set(key, { text: r.text, mtimeMs: Number(r.mtimeMs) || Date.now() })
      }
    } catch (_) {}
  }

  function initStorage () {
    if (initPromise) return initPromise
    initPromise = (async () => {
      try {
        db = await openDb()
        if (db) {
          await new Promise((resolve, reject) => {
            try {
              const tx = db.transaction(STORE, 'readonly')
              const req = tx.objectStore(STORE).openCursor()
              req.onsuccess = () => {
                const cur = req.result
                if (!cur) return
                const rec = cur.value
                if (rec && typeof rec.path === 'string' && typeof rec.text === 'string') {
                  mem.set(rec.path, { text: rec.text, mtimeMs: Number(rec.mtimeMs) || Date.now() })
                }
                cur.continue()
              }
              tx.oncomplete = () => resolve()
              tx.onerror = () => reject(tx.error || new Error('IndexedDB: чтение не удалось'))
              tx.onabort = () => reject(tx.error || new Error('IndexedDB: чтение прервано'))
            } catch (err) { reject(err) }
          })
          storageKind = 'indexeddb'
          storageReady = true
          return
        }
      } catch (err) {
        db = null
        console.warn('[MindSheet] IndexedDB недоступна, храню в localStorage:', err && err.message)
      }
      storageKind = 'localstorage'
      mem.clear()
      loadFromLocalStorage()
      storageReady = true
    })()
    return initPromise
  }

  function queuePersist (job) {
    const next = writeChain.catch(() => {}).then(job)
    writeChain = next.catch(() => {})
    return next
  }

  function persistPut (rel) {
    const rec = mem.get(rel)
    if (!rec) return persistDelete(rel)
    if (db) {
      return queuePersist(() => new Promise((resolve, reject) => {
        try {
          const tx = db.transaction(STORE, 'readwrite')
          tx.objectStore(STORE).put({ path: rel, text: rec.text, mtimeMs: rec.mtimeMs, size: byteLen(rec.text) })
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error || new Error('IndexedDB: запись не удалась'))
          tx.onabort = () => reject(tx.error || new Error('IndexedDB: запись прервана'))
        } catch (err) { reject(err) }
      }))
    }
    return queuePersist(() => {
      if (typeof localStorage === 'undefined' || !localStorage) throw new Error('нет хранилища')
      const obj = {}
      for (const [k, v] of mem) obj[k] = { text: v.text, mtimeMs: v.mtimeMs }
      localStorage.setItem(LS_FS_KEY, JSON.stringify(obj))
    })
  }

  function persistDelete (rel) {
    if (db) {
      return queuePersist(() => new Promise((resolve, reject) => {
        try {
          const tx = db.transaction(STORE, 'readwrite')
          tx.objectStore(STORE).delete(rel)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error || new Error('IndexedDB: удаление не удалось'))
          tx.onabort = () => reject(tx.error || new Error('IndexedDB: удаление прервано'))
        } catch (err) { reject(err) }
      }))
    }
    return queuePersist(() => {
      if (typeof localStorage === 'undefined' || !localStorage) throw new Error('нет хранилища')
      const obj = {}
      for (const [k, v] of mem) obj[k] = { text: v.text, mtimeMs: v.mtimeMs }
      localStorage.setItem(LS_FS_KEY, JSON.stringify(obj))
    })
  }

  function whenReady (fn) {
    if (storageReady) {
      try { return Promise.resolve(fn()) } catch (err) { return Promise.resolve({ ok: false, error: String((err && err.message) || err) }) }
    }
    return initStorage().then(() => fn())
  }

  const BAD_PATH = 'путь вне хранилища'

  function fsRead (rel) {
    const p = safeRel(rel)
    if (p === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(() => {
      const rec = p ? mem.get(p) : null
      if (!rec) return { ok: false, error: 'ENOENT' }
      return { ok: true, text: rec.text }
    })
  }

  function fsWrite (rel, text) {
    const p = safeRel(rel)
    if (p === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(() => {
      if (!p) return { ok: false, error: 'пустое имя файла' }
      const s = String(text == null ? '' : text)
      const prev = mem.get(p)
      mem.set(p, { text: s, mtimeMs: Date.now() })
      return persistPut(p).then(
        () => ({ ok: true, bytes: byteLen(s) }),
        err => {
          if (prev) mem.set(p, prev)
          else mem.delete(p)
          return { ok: false, error: String((err && err.message) || err) }
        }
      )
    })
  }

  function fsRemove (rel) {
    const p = safeRel(rel)
    if (p === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(() => {
      const had = mem.has(p)
      mem.delete(p)
      if (!had) return { ok: true }
      return persistDelete(p).then(
        () => ({ ok: true }),
        err => ({ ok: false, error: String((err && err.message) || err) })
      )
    })
  }

  function fsMove (from, to) {
    const a = safeRel(from)
    const b = safeRel(to)
    if (a === null || b === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(async () => {
      const rec = mem.get(a)
      if (!rec) return { ok: false, error: 'ENOENT' }
      if (a === b) return { ok: true }
      const prev = mem.get(b)
      mem.delete(a)
      mem.set(b, { text: rec.text, mtimeMs: Date.now() })
      try {
        await persistPut(b)
        try { await persistDelete(a) } catch (_) {}
        return { ok: true }
      } catch (err) {
        mem.delete(b)
        mem.set(a, rec)
        if (prev) mem.set(b, prev)
        return { ok: false, error: String((err && err.message) || err) }
      }
    })
  }

  function fsList (rel) {
    const p = safeRel(rel)
    if (p === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(() => {
      const prefix = p ? p + '/' : ''
      const files = []
      for (const key of mem.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        if (!rest || rest.includes('/')) continue
        files.push(rest)
      }
      files.sort()
      return { ok: true, files }
    })
  }

  function fsEnsure (rel) {
    const p = safeRel(rel)
    if (p === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(() => ({ ok: true }))
  }

  function fsStat (rel) {
    const p = safeRel(rel)
    if (p === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(() => {
      const rec = p ? mem.get(p) : null
      if (!rec) return { ok: false, error: 'ENOENT' }
      return { ok: true, size: byteLen(rec.text), mtimeMs: rec.mtimeMs, isFile: true }
    })
  }

  function fsCreateExclusive (rel, text) {
    const p = safeRel(rel)
    if (p === null) return Promise.resolve({ ok: false, error: BAD_PATH })
    return whenReady(() => {
      if (!p) return { ok: false, error: BAD_PATH }
      if (mem.has(p)) return { ok: false, error: 'EEXIST' }
      const s = String(text == null ? '' : text)
      mem.set(p, { text: s, mtimeMs: Date.now() })
      return persistPut(p).then(
        () => ({ ok: true }),
        err => {
          mem.delete(p)
          return { ok: false, error: String((err && err.message) || err) }
        }
      )
    })
  }

  /* ─────────────────────────────────────────────────────────────
     Файлы: диалоги через <input type=file>, сохранение через <a download>
     ───────────────────────────────────────────────────────────── */

  function toBytes (value) {
    if (value instanceof Uint8Array) return value
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    if (typeof value === 'string') return ENC.encode(value)
    return new Uint8Array(0)
  }

  function cleanFileName (name, fallback) {
    const s = String(name == null ? '' : name).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
    return (s || fallback || 'mindsheet').slice(0, 180)
  }

  function downloadBytes (name, bytes, mime) {
    if (!hasDom) return false
    try {
      const blob = new Blob([bytes], { type: mime || 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = cleanFileName(name)
      a.rel = 'noopener'
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => { try { URL.revokeObjectURL(url) } catch (_) {} }, 4000)
      return true
    } catch (_) {
      return false
    }
  }

  function readFileBytes (file) {
    if (file && typeof file.arrayBuffer === 'function') {
      return file.arrayBuffer().then(buf => new Uint8Array(buf))
    }
    return new Promise((resolve, reject) => {
      try {
        const fr = new FileReader()
        fr.onload = () => resolve(new Uint8Array(fr.result))
        fr.onerror = () => reject(fr.error || new Error('FileReader'))
        fr.readAsArrayBuffer(file)
      } catch (err) { reject(err) }
    })
  }

  function pickFiles (opts) {
    const o = opts || {}
    if (!hasDom) return Promise.resolve([])
    return new Promise(resolve => {
      let input = null
      try {
        input = document.createElement('input')
        input.type = 'file'
        input.multiple = !!o.multiple
        if (o.accept) input.accept = o.accept
        input.style.position = 'fixed'
        input.style.left = '-9999px'
        input.style.top = '0'
        input.setAttribute('aria-hidden', 'true')
        input.tabIndex = -1
        document.body.appendChild(input)
      } catch (_) { return resolve([]) }

      let done = false
      const cleanup = () => {
        try { input.removeEventListener('change', onChange) } catch (_) {}
        try { input.removeEventListener('cancel', onCancel) } catch (_) {}
        try { if (input.parentNode) input.parentNode.removeChild(input) } catch (_) {}
      }
      const finish = files => {
        if (done) return
        done = true
        cleanup()
        resolve(Array.from(files || []))
      }
      const onChange = () => finish(input.files)
      const onCancel = () => finish([])
      input.addEventListener('change', onChange)
      input.addEventListener('cancel', onCancel)
      try {
        window.addEventListener('focus', () => {
          setTimeout(() => {
            if (done) return
            if (input.files && input.files.length) finish(input.files)
          }, 300)
        }, { once: true })
      } catch (_) {}
      try { input.click() } catch (_) { finish([]) }
    })
  }

  function filesForPage (files) {
    return Promise.all((files || []).map(async file => ({
      name: file.name || 'file',
      path: file.name || 'file',
      bytes: await readFileBytes(file)
    })))
  }

  /* ─────────────────────────────────────────────────────────────
     Подписки (как shell:open-files / shell:command / shell:toast)
     ───────────────────────────────────────────────────────────── */

  const subs = {
    openFiles: new Set(),
    command: new Set(),
    toast: new Set()
  }

  function subscribe (set, cb) {
    if (typeof cb !== 'function') return () => {}
    set.add(cb)
    return () => { set.delete(cb) }
  }

  function emit (set, ...args) {
    for (const cb of Array.from(set)) {
      try { cb(...args) } catch (err) { console.warn('[MindSheet] подписчик:', err && err.message) }
    }
  }

  /* ─────────────────────────────────────────────────────────────
     ИИ: те же запросы, что ai:complete / ai:test / ai:models / ai:chat
     ───────────────────────────────────────────────────────────── */

  const AI_CORS_MESSAGE = 'Браузер не смог обратиться к API (CORS или нет сети). ' +
    'Провайдер может запрещать запросы с веб-страниц — тогда ИИ работает только в приложении MindSheet.'
  const OPENCODE_HOST = 'opencode.ai'
  const OPENCODE_USER_AGENT = 'MindSheet/' + VERSION
  const AI_EFFORT_OK = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  const AI_EFFORT_NO = new Map()   // «host|model» → когда отвергли (на сессию)
  const aiChatInflight = new Map()

  function aiBaseUrl (raw) {
    const s = typeof raw === 'string' ? raw.trim() : ''
    if (!s) return ''
    try {
      const u = new URL(s)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
      return s.replace(/\/+$/, '')
    } catch (_) { return '' }
  }

  function isOpenCodeBase (base) {
    try {
      const u = new URL(String(base || ''))
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
      return u.hostname === OPENCODE_HOST
    } catch (_) { return false }
  }

  function aiPostHeaders (base, key, sessionId) {
    const headers = { 'Content-Type': 'application/json' }
    if (key) headers.Authorization = 'Bearer ' + key
    if (isOpenCodeBase(base)) {
      /* Браузер не даёт странице менять User-Agent (заголовок запрещён),
         но оставляем его в объекте — как в main.js. x-opencode-session уходит. */
      headers['User-Agent'] = OPENCODE_USER_AGENT
      const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (sid) headers['x-opencode-session'] = sid
    }
    return headers
  }

  function aiNetError (err, timeoutMessage) {
    if (err && err.name === 'AbortError') return timeoutMessage || 'запрос прерван'
    if (err && (err.name === 'TypeError' || /Failed to fetch|NetworkError|Load failed/i.test(String(err.message || '')))) {
      return AI_CORS_MESSAGE
    }
    return String((err && err.message) || err)
  }

  async function aiFetchTimed (url, opts, ms) {
    const ctl = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { ctl.abort() } catch (_) {} }, ms)
    try {
      const res = await fetch(url, Object.assign({}, opts || {}, { signal: ctl.signal }))
      return { res }
    } catch (err) {
      return { err, timedOut, aborted: !!ctl.signal.aborted }
    } finally {
      clearTimeout(timer)
    }
  }

  async function aiErrorText (res) {
    try {
      const j = await res.json()
      if (j && j.error) {
        return typeof j.error === 'string' ? j.error : String(j.error.message || JSON.stringify(j.error))
      }
    } catch (_) {}
    try { return (await res.text()).slice(0, 300) } catch (_) {}
    return 'ошибка'
  }

  const MODEL_MAX = 200
  const ID_MAX = 120

  function modelIdOf (x) {
    if (typeof x === 'string') return x
    if (!x || typeof x !== 'object') return ''
    const v = x.id != null ? x.id : (x.name != null ? x.name : x.model)
    return v == null ? '' : String(v)
  }

  function modelArrayOf (json) {
    if (Array.isArray(json)) return json
    if (!json || typeof json !== 'object') return []
    for (const k of ['data', 'models', 'result', 'items']) {
      if (Array.isArray(json[k])) return json[k]
    }
    return []
  }

  function parseModels (json, limit) {
    const seen = new Set()
    const list = []
    for (const raw of modelArrayOf(json)) {
      const id = modelIdOf(raw).trim()
      if (!id || id.length > ID_MAX) continue
      const key = id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      list.push(id)
    }
    list.sort((a, b) => a.localeCompare(b, 'en'))
    const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : MODEL_MAX
    return { list: list.slice(0, cap), total: list.length }
  }

  async function aiModelsGet (base, key, ms) {
    const headers = {}
    if (key) headers.Authorization = 'Bearer ' + key
    const got = await aiFetchTimed(base + '/models', { method: 'GET', headers }, ms || 20000)
    if (got.err) {
      return { ok: false, error: got.timedOut ? 'таймаут' : aiNetError(got.err, 'таймаут') }
    }
    const res = got.res
    if (!res.ok) return { ok: false, status: res.status, error: 'HTTP ' + res.status + ': ' + await aiErrorText(res) }
    let json = null
    try { json = await res.json() } catch (_) { return { ok: false, error: 'ответ не JSON' } }
    const parsed = parseModels(json)
    if (!parsed.list.length) return { ok: false, error: 'список моделей пуст' }
    return { ok: true, models: parsed.list, total: parsed.total }
  }

  async function aiComplete (payload) {
    try {
      const p = payload || {}
      const base = aiBaseUrl(p.url)
      if (!base) return { ok: false, error: 'укажите адрес API (http/https)' }
      const model = (typeof p.model === 'string' && p.model.trim()) ? p.model.trim() : 'gpt-4o-mini'
      const messages = (Array.isArray(p.messages) ? p.messages : [])
        .filter(m => m && typeof m.content === 'string' &&
          (m.role === 'system' || m.role === 'user' || m.role === 'assistant'))
        .map(m => ({ role: m.role, content: String(m.content) }))
      if (!messages.length) return { ok: false, error: 'пустой запрос' }
      const key = typeof p.key === 'string' ? p.key.trim() : ''
      const headers = aiPostHeaders(base, key, p.sessionId)
      const got = await aiFetchTimed(base + '/chat/completions', {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages, temperature: 0.3 })
      }, 60000)
      if (got.err) return { ok: false, error: got.timedOut ? 'таймаут 60 с' : aiNetError(got.err, 'таймаут 60 с') }
      const res = got.res
      if (!res.ok) return { ok: false, error: 'HTTP ' + res.status + ': ' + await aiErrorText(res) }
      let json = null
      try { json = await res.json() } catch (_) { return { ok: false, error: 'ответ не JSON' } }
      const choice = json && json.choices && json.choices[0]
      const text = choice && choice.message && typeof choice.message.content === 'string'
        ? choice.message.content : ''
      if (!text) return { ok: false, error: 'пустой ответ модели' }
      return { ok: true, text }
    } catch (err) {
      return { ok: false, error: aiNetError(err) }
    }
  }

  async function aiTest (payload) {
    try {
      const p = payload || {}
      const base = aiBaseUrl(p.url)
      if (!base) return { ok: false, error: 'укажите адрес API (http/https)' }
      const r = await aiModelsGet(base, typeof p.key === 'string' ? p.key.trim() : '', 20000)
      if (!r.ok) return r
      return { ok: true, count: r.total }
    } catch (err) {
      return { ok: false, error: aiNetError(err) }
    }
  }

  async function aiModels (payload) {
    try {
      const p = payload || {}
      const base = aiBaseUrl(p.url)
      if (!base) return { ok: false, error: 'укажите адрес API (http/https)' }
      return await aiModelsGet(base, typeof p.key === 'string' ? p.key.trim() : '', 20000)
    } catch (err) {
      return { ok: false, error: aiNetError(err) }
    }
  }

  const aiRoleOk = r => r === 'system' || r === 'user' || r === 'assistant' || r === 'tool'

  function aiArgsText (v) {
    if (typeof v === 'string') return v
    if (v && typeof v === 'object') {
      try { return JSON.stringify(v) } catch (_) { return '{}' }
    }
    return '{}'
  }

  function aiNormalizeMessages (list) {
    const out = []
    for (const raw of (Array.isArray(list) ? list : []).slice(0, 60)) {
      if (!raw || typeof raw !== 'object' || !aiRoleOk(raw.role)) continue
      const m = { role: raw.role }
      m.content = raw.content == null ? '' : String(raw.content)
      if (raw.role === 'assistant' && Array.isArray(raw.tool_calls) && raw.tool_calls.length) {
        const calls = []
        for (const c of raw.tool_calls) {
          const fn = c && c.function
          if (!fn || !fn.name) continue
          calls.push({
            id: String(c.id || ('call_' + calls.length + 1)),
            type: 'function',
            function: { name: String(fn.name), arguments: aiArgsText(fn.arguments) }
          })
        }
        if (calls.length) m.tool_calls = calls
      }
      if (raw.role === 'tool') {
        if (!raw.tool_call_id) continue
        m.tool_call_id = String(raw.tool_call_id)
      }
      out.push(m)
    }
    return out
  }

  function aiNormalizeCalls (msg) {
    const out = []
    if (msg && Array.isArray(msg.tool_calls)) {
      for (const c of msg.tool_calls) {
        const fn = c && c.function
        if (!fn || !fn.name) continue
        out.push({
          id: String(c.id || ('call_' + (out.length + 1))),
          name: String(fn.name),
          arguments: aiArgsText(fn.arguments)
        })
      }
    }
    if (!out.length && msg && msg.function_call && msg.function_call.name) {
      out.push({
        id: 'legacy_1',
        name: String(msg.function_call.name),
        arguments: aiArgsText(msg.function_call.arguments)
      })
    }
    return out
  }

  function aiHostOf (base) {
    try { return new URL(base).host } catch (_) { return String(base || '') }
  }

  function aiEffortRejected (status, text) {
    if (Number(status) !== 400) return false
    const s = String(text || '')
    return /reasoning[_ .-]?effort/i.test(s) || /\beffort\b/i.test(s)
  }

  async function aiChat (payload) {
    const p = payload || {}
    const id = typeof p.id === 'string' ? p.id : ''
    if (!id) return { ok: false, id: '', error: 'нужен id запроса' }
    if (aiChatInflight.has(id)) return { ok: false, id, error: 'запрос уже идёт' }
    const base = aiBaseUrl(p.url)
    if (!base) return { ok: false, id, error: 'укажите адрес API (http/https)' }
    const model = (typeof p.model === 'string' && p.model.trim()) ? p.model.trim() : 'gpt-4o-mini'
    const messages = aiNormalizeMessages(p.messages)
    if (!messages.length) return { ok: false, id, error: 'пустой запрос' }

    const ctl = new AbortController()
    aiChatInflight.set(id, ctl)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { ctl.abort() } catch (_) {} }, 60000)
    const started = Date.now()
    try {
      const key = typeof p.key === 'string' ? p.key.trim() : ''
      const headers = aiPostHeaders(base, key, p.sessionId)
      const body = {
        model,
        messages,
        temperature: Number.isFinite(Number(p.temperature)) ? Number(p.temperature) : 0.3,
        stream: false
      }
      const tools = Array.isArray(p.tools) ? p.tools.filter(t => t && t.function && t.function.name) : []
      if (tools.length) {
        body.tools = tools
        body.tool_choice = typeof p.toolChoice === 'string' && p.toolChoice ? p.toolChoice : 'auto'
      }
      const wantEffort = typeof p.reasoningEffort === 'string' ? p.reasoningEffort.trim() : ''
      const effortKey = aiHostOf(base) + '|' + model
      let effort = AI_EFFORT_OK.has(wantEffort) && !AI_EFFORT_NO.has(effortKey) ? wantEffort : ''
      const effortSkipped = AI_EFFORT_OK.has(wantEffort) && AI_EFFORT_NO.has(effortKey)
      const makeBody = () => {
        const b = Object.assign({}, body)
        if (effort) b.reasoning_effort = effort
        return b
      }

      let res
      try {
        res = await fetch(base + '/chat/completions', {
          method: 'POST', headers, body: JSON.stringify(makeBody()), signal: ctl.signal
        })
      } catch (err) {
        if (ctl.signal.aborted) {
          return { ok: false, id, error: timedOut ? 'таймаут 60 с' : 'отменено', aborted: !timedOut }
        }
        return { ok: false, id, error: aiNetError(err), aborted: false }
      }
      let effortDropped = false
      if (!res.ok) {
        const text = await aiErrorText(res)
        if (effort && aiEffortRejected(res.status, text)) {
          AI_EFFORT_NO.set(effortKey, Date.now())
          effort = ''
          effortDropped = true
          try {
            res = await fetch(base + '/chat/completions', {
              method: 'POST', headers, body: JSON.stringify(makeBody()), signal: ctl.signal
            })
          } catch (err) {
            if (ctl.signal.aborted) {
              return { ok: false, id, error: timedOut ? 'таймаут 60 с' : 'отменено', aborted: !timedOut }
            }
            return { ok: false, id, error: aiNetError(err), aborted: false }
          }
          if (!res.ok) {
            const t2 = await aiErrorText(res)
            return { ok: false, id, error: 'HTTP ' + res.status + ': ' + t2, status: res.status, aborted: false, effortDropped: true }
          }
        } else {
          return { ok: false, id, error: 'HTTP ' + res.status + ': ' + text, status: res.status, aborted: false }
        }
      }
      let json = null
      try { json = await res.json() } catch (_) { return { ok: false, id, error: 'ответ не JSON' } }
      const choice = json && Array.isArray(json.choices) ? json.choices[0] : null
      const msg = choice && choice.message ? choice.message : null
      const content = msg && typeof msg.content === 'string' ? msg.content : ''
      const toolCalls = aiNormalizeCalls(msg)
      if (!content && !toolCalls.length) {
        return { ok: false, id, error: 'пустой ответ модели', aborted: false }
      }
      return {
        ok: true,
        id,
        content,
        toolCalls,
        finishReason: String((choice && choice.finish_reason) || ''),
        ms: Date.now() - started,
        effortDropped,
        effortSkipped
      }
    } catch (err) {
      if (ctl.signal.aborted) {
        return { ok: false, id, error: timedOut ? 'таймаут 60 с' : 'отменено', aborted: !timedOut }
      }
      return { ok: false, id, error: aiNetError(err), aborted: false }
    } finally {
      clearTimeout(timer)
      aiChatInflight.delete(id)
    }
  }

  async function aiAbort (id) {
    const key = String(id == null ? '' : id)
    const ctl = aiChatInflight.get(key)
    if (!ctl) return { ok: false, error: 'нет такого запроса' }
    try { ctl.abort() } catch (_) {}
    return { ok: true }
  }

  /* ─────────────────────────────────────────────────────────────
     Доступ в интернет: web:open / web:search / web:abort
     Разбор HTML и выдачи — порт shell/electron/web-tools.js.
     ───────────────────────────────────────────────────────────── */

  const WEB = {
    MAX_URL_LEN: 2048,
    MAX_QUERY_LEN: 300,
    MAX_RESULTS: 8,
    DEFAULT_RESULTS: 6,
    MAX_TITLE: 120,
    MAX_SNIPPET: 180,
    MAX_PAGE_CHARS: 15000,
    MAX_WEB_INFLIGHT: 3,
    MAX_ID_LEN: 64,
    openMs: 15000,
    searchMs: 12000,
    ddgHtmlMs: 6000,
    ddgLiteMs: 4000,
    wikiMs: 4000,
    minStepMs: 500,
    ACCEPT_PAGE: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
    ACCEPT_SEARCH: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8'
  }

  const WEB_BLOCKED_MESSAGE = 'Адрес ведёт во внутреннюю сеть или на этот компьютер — открывать его нельзя'
  const WEB_CORS_OPEN = 'Браузер не дал прочитать страницу (CORS): сайт не разрешает запросы с других адресов. ' +
    'Открывать страницы умеет только приложение MindSheet.'
  const WEB_CORS_SEARCH = 'Поиск из браузера недоступен: DuckDuckGo не разрешает запросы с других сайтов (CORS), ' +
    'Википедия не ответила. В приложении MindSheet поиск работает полностью.'

  const NAMED_ENTITIES = {
    nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…',
    quot: '"', apos: "'", lt: '<', gt: '>'
  }

  function fromCodePoint (cp) {
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return ''
    try { return String.fromCodePoint(cp) } catch (_) { return '' }
  }

  function decodeEntities (raw) {
    let s = String(raw == null ? '' : raw)
    s = s.replace(/&#x([0-9a-fA-F]{1,6});/g, (_m, h) => fromCodePoint(parseInt(h, 16)))
    s = s.replace(/&#(\d{1,7});/g, (_m, d) => fromCodePoint(parseInt(d, 10)))
    s = s.replace(/&(nbsp|laquo|raquo|mdash|ndash|hellip|quot|apos|lt|gt);/g, (_m, n) => NAMED_ENTITIES[n])
    s = s.replace(/&amp;/g, '&')
    return s
  }

  function cleanText (raw, maxLen) {
    let s = String(raw == null ? '' : raw)
    s = s.replace(/<[^>]*>/g, ' ')
    s = decodeEntities(s)
    s = s.replace(/\s+/g, ' ').trim()
    if (maxLen && s.length > maxLen) s = s.slice(0, maxLen)
    return s
  }

  function htmlToText (html, url) {
    let s = String(html == null ? '' : html)
    s = s.replace(/<!--[\s\S]*?-->/g, ' ')

    let title = ''
    const tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)
    if (tm) title = cleanText(tm[1], 200)
    if (!title) {
      const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(s)
      if (h1) title = cleanText(h1[1], 200)
    }
    if (!title) {
      try { title = new URL(url).hostname.replace(/^\[|\]$/g, '') } catch (_) { title = '' }
    }
    s = s.replace(/<title[^>]*>[\s\S]*?<\/title>/gi, ' ')

    const blocks = /<(script|style|svg|noscript|iframe|template|nav|footer)\b[\s\S]*?<\/\1\s*>/gi
    s = s.replace(blocks, ' ')
    s = s.replace(blocks, ' ')

    s = s.replace(/<\/p\s*>/gi, '\n')
    s = s.replace(/<\/div\s*>/gi, '\n')
    s = s.replace(/<\/section\s*>/gi, '\n')
    s = s.replace(/<\/article\s*>/gi, '\n')
    s = s.replace(/<\/h[1-6]\s*>/gi, '\n')
    s = s.replace(/<\/blockquote\s*>/gi, '\n')
    s = s.replace(/<\/pre\s*>/gi, '\n')
    s = s.replace(/<\/li\s*>/gi, '\n')
    s = s.replace(/<\/tr\s*>/gi, '\n')
    s = s.replace(/<br\s*\/?>/gi, '\n')
    s = s.replace(/<hr\s*\/?>/gi, '\n')
    s = s.replace(/<li\b[^>]*>/gi, '\n• ')
    s = s.replace(/<(td|th)\b[^>]*>/gi, ' ')
    s = s.replace(/<tr\b[^>]*>/gi, '\n')

    s = s.replace(/<[^>]+>/g, ' ')
    s = decodeEntities(s)
    s = s.replace(/\u00a0/g, ' ')
    s = s.replace(/\u0000/g, '')

    const lines = s.split(/\r?\n/).map(l => l.replace(/[ \t]+/g, ' ').trim())
    const out = []
    for (const l of lines) {
      if (!l) {
        if (out.length && out[out.length - 1] !== '') out.push('')
        continue
      }
      if (/^[|•\s]+$/.test(l)) continue
      out.push(l)
    }
    const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    return { title, text, totalChars: text.length }
  }

  function isTextMime (mime) {
    if (!mime) return false
    if (mime === 'text/html' || mime === 'application/xhtml+xml') return true
    if (mime === 'text/plain' || mime === 'text/markdown') return true
    if (mime === 'application/json' || mime === 'application/ld+json' || /^application\/[\w.+-]+\+json$/.test(mime)) return true
    return /^text\//.test(mime)
  }

  function isHtmlLikeMime (mime) {
    return mime === 'text/html' || mime === 'application/xhtml+xml'
  }

  function fmtNum (n) {
    return String(Math.max(0, Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  }

  function openSummary (title, chars, total, truncated) {
    const head = 'Прочитал «' + String(title || '').slice(0, 120) + '»'
    if (truncated) return head + ' · ' + fmtNum(chars) + ' из ' + fmtNum(total) + ' знаков (обрезано)'
    return head + ' · ' + fmtNum(chars) + ' знаков'
  }

  function ipcFail (id, code, message, extra) {
    return Object.assign({ ok: false, id: String(id || ''), code: String(code || 'network'), message: String(message || 'ошибка') }, extra || {})
  }

  function parseAttrs (raw) {
    const out = {}
    const s = String(raw || '')
    const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
    let m
    while ((m = re.exec(s))) {
      const name = m[1].toLowerCase()
      const val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] || ''))
      if (!(name in out)) out[name] = val
    }
    return out
  }

  function scanAnchors (html) {
    const out = []
    const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
    let m
    while ((m = re.exec(html))) {
      const attrs = parseAttrs(m[1])
      out.push({
        attrs,
        classes: String(attrs.class || '').split(/\s+/).filter(Boolean),
        inner: m[2],
        index: m.index
      })
    }
    return out
  }

  function isDdgHost (host) {
    const h = String(host || '').toLowerCase()
    return h === 'duckduckgo.com' || h.endsWith('.duckduckgo.com')
  }

  function isBingHost (host) {
    const h = String(host || '').toLowerCase()
    return h === 'bing.com' || h.endsWith('.bing.com')
  }

  function extractDdgUrl (hrefRaw, seen) {
    let href = decodeEntities(hrefRaw).trim()
    if (!href) return null
    if (href.startsWith('//')) href = 'https:' + href
    else if (!/^https?:\/\//i.test(href)) return null
    let u
    try { u = new URL(href) } catch (_) { return null }
    if (isDdgHost(u.hostname) && u.pathname === '/y.js') return null
    if (u.searchParams.has('ad_domain')) return null
    if (isBingHost(u.hostname) && u.pathname === '/aclick') return null
    if (isDdgHost(u.hostname) && u.pathname !== '/l/') return null
    let target = href
    if (isDdgHost(u.hostname) && u.pathname === '/l/') {
      target = u.searchParams.get('uddg')
      if (!target) return null
    }
    let t
    try { t = new URL(target) } catch (_) { return null }
    if (t.protocol !== 'http:' && t.protocol !== 'https:') return null
    t.hash = ''
    const url = t.href.slice(0, 500)
    if (seen.has(url)) return null
    seen.add(url)
    return url
  }

  function clampMax (max) {
    const n = Math.floor(Number(max))
    if (!Number.isFinite(n) || n <= 0) return WEB.DEFAULT_RESULTS
    return Math.max(1, Math.min(WEB.MAX_RESULTS, n))
  }

  function buildDdgResults (rows, max) {
    const limit = clampMax(max)
    const out = []
    const seen = new Set()
    for (const row of rows) {
      if (out.length >= limit) break
      const url = extractDdgUrl(row.href, seen)
      if (!url) continue
      const title = cleanText(row.title, WEB.MAX_TITLE)
      const snippet = cleanText(row.snippet, WEB.MAX_SNIPPET)
      if (!title && !snippet) continue
      out.push({ title, url, snippet })
    }
    return out
  }

  function parseDdgHtml (html, max) {
    const src = String(html == null ? '' : html)
    if (!src) return []
    const rows = []
    let cur = null
    for (const a of scanAnchors(src)) {
      if (a.classes.includes('result__a')) {
        if (cur) rows.push(cur)
        cur = { href: a.attrs.href || '', title: a.inner, snippet: '' }
      } else if (a.classes.includes('result__snippet')) {
        if (cur && !cur.snippet) cur.snippet = a.inner
      }
    }
    if (cur) rows.push(cur)
    return buildDdgResults(rows, max)
  }

  function parseDdgLite (html, max) {
    const src = String(html == null ? '' : html)
    if (!src) return []
    const anchors = scanAnchors(src).filter(a => a.classes.includes('result-link'))
    const snippets = []
    const re = /<td[^>]*class\s*=\s*['"][^'"]*result-snippet[^'"]*['"][^>]*>([\s\S]*?)<\/td>/gi
    let m
    while ((m = re.exec(src))) snippets.push(m[1])
    const rows = anchors.map((a, i) => ({
      href: a.attrs.href || '',
      title: a.inner,
      snippet: snippets[i] || ''
    }))
    return buildDdgResults(rows, max)
  }

  function parseWikiJson (jsonText, lang, max) {
    let data = null
    try { data = JSON.parse(String(jsonText == null ? '' : jsonText)) } catch (_) { return { ok: false } }
    if (!data || data.error) return { ok: false }
    const search = data.query && Array.isArray(data.query.search) ? data.query.search : null
    if (!search) return { ok: false }
    const limit = clampMax(max)
    const lg = String(lang || 'ru').toLowerCase() === 'en' ? 'en' : 'ru'
    const out = []
    const seen = new Set()
    for (const item of search) {
      if (out.length >= limit) break
      if (!item || typeof item !== 'object') continue
      const title = cleanText(item.title, WEB.MAX_TITLE)
      if (!title) continue
      const url = 'https://' + lg + '.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_'))
      if (seen.has(url)) continue
      seen.add(url)
      const snippet = cleanText(item.snippet, WEB.MAX_SNIPPET)
      out.push({ title, url, snippet })
    }
    return { ok: true, results: out }
  }

  function ruResultsWord (n) {
    const m10 = n % 10
    const m100 = n % 100
    if (m10 === 1 && m100 !== 11) return 'результат'
    if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return 'результата'
    return 'результатов'
  }

  function searchSummary (count, source) {
    if (!count) return 'Ничего не найдено'
    let s = 'Нашёл ' + count + ' ' + ruResultsWord(count)
    if (source === 'duckduckgo_lite') s += ' (DuckDuckGo Lite)'
    else if (source === 'wikipedia') s += ' (Википедия)'
    return s
  }

  function buildSearchData (query, source, results, extra) {
    const e = extra || {}
    const data = {
      query,
      source,
      count: results.length,
      results: results.map((r, i) => ({ n: i + 1, title: r.title, url: r.url, snippet: r.snippet }))
    }
    if (e.fallback) data.fallback = e.fallback
    if (e.note) data.note = e.note
    if (e.hint) data.hint = e.hint
    while (data.results.length > 1 && JSON.stringify(data).length > 6000) {
      data.results.pop()
      data.count = data.results.length
    }
    return data
  }

  function searchOk (id, query, source, results, extra) {
    const data = buildSearchData(query, source, results, extra)
    return { ok: true, id, data, summary: searchSummary(data.count, data.source) }
  }

  function isPrivateHost (hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
    if (!h) return true
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true
    if (h === '::1' || h === '0.0.0.0') return true
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true
    const m = /^172\.(\d+)\./.exec(h)
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true
    return false
  }

  function checkWebUrl (raw) {
    const s = String(raw || '').trim()
    if (!s) return { ok: false, message: 'Некорректный адрес' }
    if (s.length > WEB.MAX_URL_LEN) return { ok: false, message: 'Некорректный адрес' }
    let u = null
    try { u = new URL(s) } catch (_) { return { ok: false, message: 'Некорректный адрес' } }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, message: 'Некорректный адрес' }
    if (isPrivateHost(u.hostname)) return { ok: false, message: WEB_BLOCKED_MESSAGE }
    return { ok: true, url: s }
  }

  async function webOpenCore (id, rawUrl, signal, startedAt) {
    const check = checkWebUrl(rawUrl)
    if (!check.ok) return ipcFail(id, 'invalid', check.message)
    const got = await fetchTimedWeb(rawUrl, {
      method: 'GET',
      headers: { Accept: WEB.ACCEPT_PAGE }
    }, WEB.openMs, signal)
    if (got.aborted) return ipcFail(id, 'aborted', 'Остановлено', { aborted: true })
    if (got.err) {
      const t = String(got.err.message || got.err)
      if (got.timedOut) return ipcFail(id, 'timeout', 'Страница не ответила за ' + Math.round(WEB.openMs / 1000) + ' с')
      if (got.err.name === 'TypeError' || /Failed to fetch|NetworkError|Load failed/i.test(t)) {
        return ipcFail(id, 'cors', WEB_CORS_OPEN)
      }
      return ipcFail(id, 'network', t)
    }
    const res = got.res
    if (res.status === 202 || res.status === 403 || res.status === 429) {
      return ipcFail(id, 'http', 'HTTP ' + res.status)
    }
    if (!res.ok) return ipcFail(id, 'http', 'HTTP ' + res.status)
    const ct = String(res.headers.get('content-type') || '')
    const mime = ct.split(';')[0].trim().toLowerCase()
    if (!mime) return ipcFail(id, 'unsupported_type', 'сайт не сообщил тип содержимого')
    if (!isTextMime(mime)) {
      if (mime === 'application/pdf') return ipcFail(id, 'unsupported_type', 'Это PDF, а не текстовая страница')
      return ipcFail(id, 'unsupported_type', 'Это не текстовая страница (' + mime + ')')
    }
    let decoded = ''
    try { decoded = await res.text() } catch (err) { return ipcFail(id, 'cors', WEB_CORS_OPEN) }
    let title = ''
    let text = ''
    if (isHtmlLikeMime(mime)) {
      const r = htmlToText(decoded, res.url || rawUrl)
      title = r.title
      text = r.text
    } else {
      text = decoded.trim()
      if (mime === 'application/json' || /\+json$/.test(mime)) {
        try { title = new URL(res.url || rawUrl).hostname } catch (_) { title = '' }
      } else {
        const firstLine = text.split(/\r?\n/).map(l => l.trim()).find(Boolean) || ''
        title = firstLine ? firstLine.slice(0, 200) : ''
        if (!title) {
          try { title = new URL(res.url || rawUrl).hostname.replace(/^\[|\]$/g, '') } catch (_) { title = '' }
        }
      }
    }
    if (!text) return ipcFail(id, 'empty', 'На странице нет текста — возможно, она собирается скриптами')
    const totalChars = text.length
    let truncated = false
    if (text.length > WEB.MAX_PAGE_CHARS) {
      const marker = '\n…[страница обрезана: ' + WEB.MAX_PAGE_CHARS + ' из ' + totalChars + ' знаков]'
      text = text.slice(0, WEB.MAX_PAGE_CHARS - marker.length) + marker
      truncated = true
    }
    const data = {
      url: rawUrl,
      contentType: ct,
      title: String(title || '').slice(0, 200),
      chars: text.length,
      totalChars,
      truncated,
      text
    }
    return {
      ok: true,
      id,
      data,
      summary: openSummary(data.title, data.chars, data.totalChars, data.truncated),
      ms: startedAt ? Date.now() - startedAt : 0
    }
  }

  async function fetchTimedWeb (url, opts, ms, externalSignal) {
    const ctl = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { ctl.abort() } catch (_) {} }, ms)
    let onAbort = null
    if (externalSignal) {
      if (externalSignal.aborted) { clearTimeout(timer); return { err: new Error('aborted'), aborted: true, timedOut: false } }
      onAbort = () => { try { ctl.abort() } catch (_) {} }
      try { externalSignal.addEventListener('abort', onAbort, { once: true }) } catch (_) {}
    }
    try {
      const res = await fetch(url, Object.assign({}, opts || {}, { signal: ctl.signal }))
      return { res }
    } catch (err) {
      return { err, timedOut, aborted: !!(externalSignal && externalSignal.aborted) }
    } finally {
      clearTimeout(timer)
      if (externalSignal && onAbort) { try { externalSignal.removeEventListener('abort', onAbort) } catch (_) {} }
    }
  }

  async function webSearchCore (id, queryRaw, maxRaw, signal, startedAt) {
    const query = typeof queryRaw === 'string' ? queryRaw.trim() : ''
    if (!query) return ipcFail(id, 'invalid', 'Пустой поисковый запрос')
    if (query.length > WEB.MAX_QUERY_LEN) {
      return ipcFail(id, 'invalid', 'Поисковый запрос слишком длинный (до ' + WEB.MAX_QUERY_LEN + ' знаков)')
    }
    const max = clampMax(maxRaw)
    const deadline = Date.now() + WEB.searchMs
    const minStep = WEB.minStepMs
    const enc = encodeURIComponent(query)
    const left = () => deadline - Date.now()
    const isAborted = () => !!(signal && signal.aborted)
    const timeUp = () => left() < minStep
    const abortedFail = () => ipcFail(id, 'aborted', 'Остановлено', { aborted: true })

    let anyAnswered = false
    let sawTimeout = false
    let sawCors = false

    const fetchSource = async (url, wantMs, accept) => {
      const budget = Math.min(Number(wantMs) || 0, left())
      if (budget <= 0) { sawTimeout = true; return { ok: false, code: 'timeout' } }
      const got = await fetchTimedWeb(url, { method: 'GET', headers: { Accept: accept } }, budget, signal)
      if (got.aborted) return { ok: false, code: 'aborted' }
      if (got.err) {
        if (got.timedOut) sawTimeout = true
        else if (got.err.name === 'TypeError' || /Failed to fetch|NetworkError|Load failed/i.test(String(got.err.message || ''))) sawCors = true
        return { ok: false, code: got.timedOut ? 'timeout' : 'network' }
      }
      const res = got.res
      if (!res.ok && res.status !== 202) return { ok: false, code: 'http', status: res.status }
      let text = ''
      try { text = await res.text() } catch (_) { return { ok: false, code: 'network' } }
      return { ok: true, text, status: res.status }
    }

    const tryDdg = async which => {
      if (isAborted()) return { aborted: true }
      if (timeUp()) return { skipped: true }
      const wantMs = which === 'html' ? WEB.ddgHtmlMs : WEB.ddgLiteMs
      const base = which === 'html' ? 'https://html.duckduckgo.com/html/' : 'https://lite.duckduckgo.com/lite/'
      const got = await fetchSource(base + '?q=' + enc + '&kl=ru-ru', wantMs, WEB.ACCEPT_SEARCH)
      if (!got.ok) {
        if (got.code === 'aborted' || isAborted()) return { aborted: true }
        return { failed: true }
      }
      const results = which === 'html' ? parseDdgHtml(got.text, max) : parseDdgLite(got.text, max)
      if (results.length) return { results, source: which === 'html' ? 'duckduckgo_html' : 'duckduckgo_lite' }
      if (got.status === 202 || got.status === 403 || got.status === 429 ||
          /anomaly-modal|anomaly_modal|captcha|unusual traffic|bots use DuckDuckGo/i.test(got.text)) {
        return { empty: true }
      }
      anyAnswered = true
      return { empty: true }
    }

    const tryWiki = async lang => {
      if (isAborted()) return { aborted: true }
      if (timeUp()) return { skipped: true }
      const base = lang === 'ru' ? 'https://ru.wikipedia.org/w/api.php' : 'https://en.wikipedia.org/w/api.php'
      /* origin=* — штатный параметр Wikipedia API, разрешающий CORS-ответ браузеру. */
      const url = base + '?action=query&list=search&srsearch=' + enc +
        '&srlimit=' + Math.min(max, 8) + '&srnamespace=0&format=json&utf8=1&origin=*'
      const got = await fetchSource(url, WEB.wikiMs, WEB.ACCEPT_SEARCH)
      if (!got.ok) return { failed: true }
      const parsed = parseWikiJson(got.text, lang, max)
      if (!parsed || parsed.ok !== true) return { failed: true }
      anyAnswered = true
      return { results: parsed.results || [] }
    }

    let r = await tryDdg('html')
    if (r.aborted) return abortedFail()
    if (r.results && r.results.length) return searchOk(id, query, r.source, r.results, {})

    r = await tryDdg('lite')
    if (r.aborted) return abortedFail()
    if (r.results && r.results.length) return searchOk(id, query, 'duckduckgo_lite', r.results, {})

    let wikiResults = []
    r = await tryWiki('ru')
    if (r.aborted) return abortedFail()
    if (r.results && r.results.length) wikiResults = r.results.slice()
    if (wikiResults.length < max && left() > 1500 && !isAborted()) {
      r = await tryWiki('en')
      if (r.aborted) return abortedFail()
      if (r.results && r.results.length) {
        const seen = new Set(wikiResults.map(x => x.url))
        for (const item of r.results) {
          if (seen.has(item.url)) continue
          seen.add(item.url)
          wikiResults.push(item)
        }
      }
    }
    if (wikiResults.length) {
      return searchOk(id, query, 'wikipedia', wikiResults.slice(0, max),
        { fallback: 'wikipedia', note: 'DuckDuckGo из браузера недоступен (CORS) — ответила Википедия' })
    }
    if (isAborted()) return abortedFail()
    if (anyAnswered) {
      return searchOk(id, query, 'none', [], { hint: 'Попробуйте переформулировать запрос: короче или другими словами' })
    }
    if (sawCors) return ipcFail(id, 'cors', WEB_CORS_SEARCH)
    if (sawTimeout || timeUp() || left() <= 0) {
      return ipcFail(id, 'timeout', 'Поиск не ответил за ' + Math.round(WEB.searchMs / 1000) + ' секунд')
    }
    return ipcFail(id, 'search_failed', 'Поиск не ответил: DuckDuckGo и Википедия недоступны')
  }

  const webInflight = new Map()

  function webOpen (payload) {
    const p = payload || {}
    const id = typeof p.id === 'string' ? p.id.slice(0, WEB.MAX_ID_LEN) : ''
    if (!id) return Promise.resolve({ ok: false, id: '', code: 'invalid', message: 'нужен id запроса' })
    if (webInflight.has(id)) return Promise.resolve({ ok: false, id, code: 'busy', message: 'запрос уже идёт' })
    if (webInflight.size >= WEB.MAX_WEB_INFLIGHT) {
      return Promise.resolve({ ok: false, id, code: 'busy', message: 'Слишком много одновременных запросов в интернет' })
    }
    const ctl = new AbortController()
    const started = Date.now()
    webInflight.set(id, ctl)
    return webOpenCore(id, p.url, ctl.signal, started)
      .catch(err => ({ ok: false, id, code: 'network', message: String((err && err.message) || err) }))
      .finally(() => { webInflight.delete(id) })
  }

  function webSearch (payload) {
    const p = payload || {}
    const id = typeof p.id === 'string' ? p.id.slice(0, WEB.MAX_ID_LEN) : ''
    if (!id) return Promise.resolve({ ok: false, id: '', code: 'invalid', message: 'нужен id запроса' })
    if (webInflight.has(id)) return Promise.resolve({ ok: false, id, code: 'busy', message: 'запрос уже идёт' })
    if (webInflight.size >= WEB.MAX_WEB_INFLIGHT) {
      return Promise.resolve({ ok: false, id, code: 'busy', message: 'Слишком много одновременных запросов в интернет' })
    }
    const ctl = new AbortController()
    const started = Date.now()
    webInflight.set(id, ctl)
    return webSearchCore(id, p.query, p.max, ctl.signal, started)
      .catch(err => ({ ok: false, id, code: 'network', message: String((err && err.message) || err) }))
      .finally(() => { webInflight.delete(id) })
  }

  function webAbort (id) {
    const key = String(id == null ? '' : id)
    const ctl = webInflight.get(key)
    if (!ctl) return Promise.resolve({ ok: true, found: false })
    try { ctl.abort() } catch (_) {}
    return Promise.resolve({ ok: true, found: true })
  }

  /* ─────────────────────────────────────────────────────────────
     Публичный API: тот же объект, что отдаёт preload.js
     ───────────────────────────────────────────────────────────── */

  const api = {
    isElectron: false,
    browserBridge: true,
    platform: 'web',
    versions: { app: VERSION },

    saveFile (name, bytes) {
      const arr = toBytes(bytes)
      const ok = downloadBytes(name || 'mindsheet', arr)
      if (!ok) return Promise.resolve({ ok: false, error: 'не удалось начать скачивание' })
      return Promise.resolve({ ok: true, path: cleanFileName(name || 'mindsheet'), bytes: arr.length })
    },

    openFile () {
      return pickFiles({ multiple: false }).then(filesForPage)
    },

    openFromMenu () {
      return pickFiles({ multiple: true }).then(async files => {
        if (!files.length) return { ok: false, canceled: true }
        emit(subs.openFiles, await filesForPage(files))
        return { ok: true, count: files.length }
      })
    },

    openPaths () {
      return Promise.resolve({ ok: false, error: 'Открытие по путям доступно только в приложении MindSheet' })
    },

    saveCurrent (name, bytes) {
      return api.saveFile(name || 'mindsheet', bytes)
    },

    quit () {
      try { window.close() } catch (_) {}
      return Promise.resolve(true)
    },

    fs: {
      paths () {
        return Promise.resolve({
          root: 'indexeddb://' + DB_NAME,
          maps: 'maps',
          trash: 'trash',
          library: 'library.json',
          browser: true
        })
      },
      read: fsRead,
      write: fsWrite,
      remove: fsRemove,
      move: fsMove,
      list: fsList,
      ensure: fsEnsure,
      reveal () {
        return Promise.resolve({ ok: false, error: 'Показ папки в Finder доступен только в приложении MindSheet' })
      },
      stat: fsStat,
      createExclusive: fsCreateExclusive,
      mcpStart () {
        return Promise.resolve({ ok: false, error: 'MCP-сервер доступен только в приложении MindSheet' })
      },
      mcpStop () {
        return Promise.resolve({ ok: true, running: false })
      },
      mcpStatus () {
        return Promise.resolve({
          running: false,
          pid: null,
          script: '',
          root: 'indexeddb://' + DB_NAME,
          unavailable: 'MCP-сервер доступен только в приложении MindSheet'
        })
      }
    },

    openExternal (url) {
      const target = typeof url === 'string' ? url.trim() : ''
      if (!/^https?:\/\/[^\s]+/i.test(target)) return Promise.resolve({ ok: false, reason: 'bad-url' })
      let opened = null
      try { opened = window.open(target, '_blank', 'noopener,noreferrer') } catch (err) {
        return Promise.resolve({ ok: false, reason: (err && err.message) || 'openExternal failed' })
      }
      try { if (opened && opened.opener) opened.opener = null } catch (_) {}
      return Promise.resolve({ ok: true, url: target })
    },

    setTheme (scheme) {
      const s = scheme === 'dark' ? 'dark' : 'light'
      try { if (document && document.documentElement) document.documentElement.style.colorScheme = s } catch (_) {}
      return Promise.resolve({ ok: true, scheme: s })
    },

    onWindowResize (cb) {
      if (typeof cb !== 'function') return () => {}
      const fn = () => { try { cb() } catch (_) {} }
      if (typeof window.addEventListener === 'function') window.addEventListener('resize', fn)
      return () => { try { window.removeEventListener('resize', fn) } catch (_) {} }
    },

    openPath () {
      return Promise.resolve({ ok: false, error: 'Открытие файлов на диске доступно только в приложении MindSheet' })
    },

    askMic () {
      return Promise.resolve({ ok: true, status: 'granted' })
    },

    aiComplete,
    aiTest,
    aiModels,
    aiChat,
    aiAbort,

    webSearch,
    webOpen,
    webAbort,

    onOpenFiles (cb) { return subscribe(subs.openFiles, cb) },
    onCommand (cb) { return subscribe(subs.command, cb) },
    onToast (cb) { return subscribe(subs.toast, cb) }
  }

  window.prismShell = api
  window.__mindsheetShell = api

  /* ─────────────────────────────────────────────────────────────
     Браузерные добавки интерфейса:
       • «Открыть…» в обзоре — .mindsheet / OPML / .xmind / Markdown / Word
       • перетаскивание файла в обзор
       • ⌘S — сохранить .mindsheet, ⌘O — открыть файл
       • тост
     ───────────────────────────────────────────────────────────── */

  function showToast (msg) {
    const t = hasDom ? document.getElementById('toast') : null
    if (!t) { console.log('[MindSheet] ' + msg); return }
    t.textContent = msg
    t.classList.add('show')
    clearTimeout(t._timer)
    t._timer = setTimeout(() => t.classList.remove('show'), 2200)
  }

  function whenDomReady (fn) {
    if (!hasDom) return
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true })
    else fn()
  }

  async function importFileAsMap (file) {
    if (!file) return { ok: false, error: 'файл не выбран' }
    const formats = await import(new URL('./formats.js', document.baseURI).href)
    const library = await import(new URL('./library.js', document.baseURI).href)
    const MAX_BYTES = 64 * 1024 * 1024
    if (file.size > MAX_BYTES) throw new Error('файл больше 64 МБ — импорт не поддерживается')
    const buf = await formats.readFileBuffer(file)
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength))
    const isZip = head[0] === 0x50 && head[1] === 0x4b
    const name = String(file.name || '').toLowerCase()
    let format = 'unknown'
    if (name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.mdown')) format = 'markdown'
    else if (name.endsWith('.docx')) format = 'docx'
    else if (name.endsWith('.doc')) format = 'doc'
    else if (name.endsWith('.mindsheet') || name.endsWith('.xnote') || name.endsWith('.json')) format = 'mindsheet'
    else if (name.endsWith('.opml')) format = 'opml'
    else if (name.endsWith('.xmind') || name.endsWith('.zip')) format = 'xmind'
    if (format === 'unknown' || (format === 'mindsheet' && isZip)) {
      if (isZip) format = 'xmind'
      else if (head[0] === 0x3c) format = 'opml'
      else format = 'mindsheet'
    }
    let parsed = null
    if (format === 'xmind') parsed = await formats.parseXMind(buf, formats.safeFileName(file.name))
    else if (format === 'opml') parsed = formats.parseOPMLText(formats.bufferToTextSafe(buf))
    else if (format === 'markdown') parsed = formats.parseMarkdownText(formats.bufferToTextSafe(buf), formats.safeFileName(file.name))
    else if (format === 'docx') parsed = await formats.parseDocxBytes(buf, formats.safeFileName(file.name))
    else if (format === 'doc') throw new Error('Старый .doc не поддерживается — сохраните как .docx')
    else parsed = formats.parseMindSheet(formats.bufferToTextSafe(buf))

    if (!parsed || !Array.isArray(parsed.sheets) || !parsed.sheets.length) throw new Error('в файле нет ни одного листа')
    const now = Date.now()
    const sheets = parsed.sheets.map((s, i) => ({
      id: 's_' + now.toString(36).slice(-5) + '_' + i.toString(36) + Math.random().toString(36).slice(2, 6),
      title: String((s && s.title) || ('Лист ' + (i + 1))),
      data: s && s.data
    })).filter(s => s.data && s.data.root && s.data.root.data)
    if (!sheets.length) throw new Error('в файле нет корня карты')
    const base = String(file.name || '').replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim()
    const title = String(parsed.name || sheets[0].title || base || 'Импорт').slice(0, 64)
    const data = {
      app: 'MindSheet',
      version: 2,
      activeSheetId: sheets[0].id,
      sheets,
      scheme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
    }
    const map = library.create(title, { data })
    if (!map || !map.id) throw new Error('не удалось создать карту')
    try { await library.saveMap(map.id, data) } catch (_) {}
    return { ok: true, id: map.id, title: map.title || title, format }
  }

  async function importFilesAsMaps (files) {
    const list = Array.from(files || [])
    if (!list.length) return
    if (list.length === 1) {
      try {
        const res = await importFileAsMap(list[0])
        if (res && res.ok) {
          showToast('Открыто: ' + res.title)
          try { location.hash = '#/map/' + encodeURIComponent(res.id) } catch (_) {}
        }
      } catch (err) {
        showToast('Открытие не удалось: ' + String((err && err.message) || err))
      }
      return
    }
    let last = null
    let failed = 0
    for (const file of list) {
      try {
        const res = await importFileAsMap(file)
        if (res && res.ok) last = res
      } catch (err) {
        failed++
        showToast('Открытие «' + file.name + '»: ' + String((err && err.message) || err))
      }
    }
    if (last) {
      showToast('Открыто файлов: ' + (list.length - failed) + ' · последний: ' + last.title)
      try { location.hash = '#/map/' + encodeURIComponent(last.id) } catch (_) {}
    }
  }

  const OPEN_ACCEPT = '.mindsheet,.xnote,.json,.opml,.xmind,.md,.markdown,.mdown,.docx'

  function openMapFilePicker () {
    const ed = hasDom ? document.getElementById('editor') : null
    if (ed && !ed.hidden) {
      try { if (window.__router && typeof window.__router.saveNow === 'function') window.__router.saveNow() } catch (_) {}
    }
    pickFiles({ multiple: false, accept: OPEN_ACCEPT }).then(files => {
      if (files.length) importFilesAsMaps(files)
    })
  }

  function enhanceUi () {
    if (!hasDom) return
    /* Кнопка «Открыть…» в шапке обзора — если её ещё нет. */
    try {
      const tools = document.querySelector('#browser .br-tools')
      if (tools && !document.getElementById('br-open')) {
        const btn = document.createElement('button')
        btn.id = 'br-open'
        btn.type = 'button'
        btn.className = 'br-text-btn br-open-btn'
        btn.textContent = 'Открыть…'
        btn.title = 'Открыть файл карты (.mindsheet, OPML, .xmind, Markdown, Word)'
        btn.setAttribute('aria-label', btn.title)
        btn.addEventListener('click', ev => {
          ev.preventDefault()
          ev.stopPropagation()
          openMapFilePicker()
        })
        const bNew = tools.querySelector('#br-new')
        if (bNew && bNew.parentNode) bNew.parentNode.insertBefore(btn, bNew)
        else tools.appendChild(btn)
      }
    } catch (err) { console.warn('[MindSheet] кнопка «Открыть…»:', err && err.message) }

    /* Перетаскивание файла в обзор (в редакторе drop принадлежит движку). */
    try {
      const br = document.getElementById('browser')
      if (br && !br.dataset.webDropBound) {
        br.dataset.webDropBound = '1'
        br.addEventListener('dragover', ev => {
          const dt = ev.dataTransfer
          if (dt && dt.types && Array.from(dt.types).includes('Files')) {
            ev.preventDefault()
            dt.dropEffect = 'copy'
          }
        })
        br.addEventListener('drop', ev => {
          const dt = ev.dataTransfer
          const files = dt && dt.files ? Array.from(dt.files) : []
          if (!files.length) return
          ev.preventDefault()
          ev.stopPropagation()
          importFilesAsMaps(files)
        }, true)
      }
    } catch (err) { console.warn('[MindSheet] drag&drop:', err && err.message) }

    /* ⌘S / Ctrl+S — сохранить .mindsheet; ⌘O / Ctrl+O — открыть файл карты. */
    try {
      if (!window.__mindsheetWebKeys) {
        window.__mindsheetWebKeys = true
        window.addEventListener('keydown', ev => {
          if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return
          const key = String(ev.key || '').toLowerCase()
          const code = ev.code || ''
          if (code === 'KeyS' || key === 's') {
            const ed = document.getElementById('editor')
            if (!ed || ed.hidden) return
            const io = window.__prism && window.__prism.io
            if (!io || typeof io.export !== 'function') return
            ev.preventDefault()
            ev.stopPropagation()
            io.export('mindsheet')
          } else if (code === 'KeyO' || key === 'o') {
            ev.preventDefault()
            ev.stopPropagation()
            openMapFilePicker()
          }
        }, true)
      }
    } catch (err) { console.warn('[MindSheet] горячие клавиши:', err && err.message) }

    /* Тост для тестов и отладки из консоли. */
    api.toast = showToast
  }

  whenDomReady(enhanceUi)

  /* Для проверок без браузера (tests/web-bridge.test.mjs): чистые функции. */
  window.__mindsheetWebBridge = {
    version: VERSION,
    api,
    storageKind: () => storageKind,
    storageReady: () => storageReady,
    memSize: () => mem.size,
    test: {
      VERSION,
      safeRel,
      parseModels,
      aiBaseUrl,
      isOpenCodeBase,
      aiPostHeaders,
      aiNormalizeMessages,
      aiNormalizeCalls,
      aiEffortRejected,
      aiArgsText,
      decodeEntities,
      cleanText,
      htmlToText,
      parseDdgHtml,
      parseDdgLite,
      parseWikiJson,
      buildSearchData,
      searchSummary,
      openSummary,
      checkWebUrl,
      byteLen
    }
  }
})()
