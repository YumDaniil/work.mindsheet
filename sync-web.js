// MindSheet 2.32 - синхронизация в браузере (webapp-v2.32).
//
// Даёт window.prismShell.sync с тем же API, что у настольной оболочки
// (preload.js): status, register, login, logout, now, conflicts,
// conflictPreview, resolve, onChanged. Поведение и форматы повторяют
// sync.js настольного приложения:
//   • крипто: scrypt (scrypt-js, N=16384, r=8, p=1) -> KEK, AES-256-GCM
//     через WebCrypto для ключа данных (JSON {v:1, iv, tag, ct}) и файлов
//     (контейнер MSE1: 'MSE1' | iv(12) | tag(16) | ct), код восстановления;
//   • состояние в localStorage: mindsheet.sync.v1 и mindsheet.sync.secret.v1;
//   • файлы на устройстве: window.prismShell.fs (IndexedDB из web-bridge.js);
//   • API: https://api.mindsheet.ru (переопределение - mindsheet.sync.base
//     или ?syncBase=http://127.0.0.1:PORT);
//   • цикл: maps/*.mindsheet, trash/*.mindsheet, library.json;
//     конфликты карт, last-write-wins для library.json; 409, удаление,
//     воскрешение, разрешение конфликта (local / remote / both).
//
// Скрипт классический, подключается после web-bridge.js и scrypt-js.

(function () {
  'use strict'

  if (typeof window === 'undefined') return
  const shell = window.prismShell
  if (!shell || shell.isElectron === true) return
  if (shell.sync) return
  if (!shell.fs || typeof shell.fs.read !== 'function') return

  const DEFAULT_BASE_URL = 'https://api.mindsheet.ru'
  const LS_STATE = 'mindsheet.sync.v1'
  const LS_SECRET = 'mindsheet.sync.secret.v1'
  const LS_BASE = 'mindsheet.sync.base'
  /* 2.34: чаты и настройки - те же ключи, что у chat-store.js и settings-state.js */
  const LS_CHATS = 'mindsheet.chats.v1'
  const LS_SETTINGS = 'mindsheet.settings'
  const LS_SNAP_META = 'mindsheet.sync.snapmeta.v1'
  const SNAP_PATHS = ['chats.json', 'settings.json']
  const SCRYPT_N = 16384
  const SCRYPT_R = 8
  const SCRYPT_P = 1
  const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // 32 знака без I, O, 0, 1
  const RECOVERY_LEN = 16
  const MSE1_MAGIC = new Uint8Array([0x4d, 0x53, 0x45, 0x31])
  const MAP_PATH_RE = /^(maps|trash)\/[A-Za-z0-9_-]{1,64}\.mindsheet$/
  const LIB_VERSION = 2
  const SYNC_INTERVAL_MS = 2 * 60 * 1000
  const REQUEST_TIMEOUT_MS = 30000
  const ENC = new TextEncoder()
  const DEC = new TextDecoder()

  /* ─────────────────────────── байты и base64 ─────────────────────────── */

  function toBytes (value) {
    if (value instanceof Uint8Array) return value
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    if (typeof value === 'string') return ENC.encode(value)
    return new Uint8Array(0)
  }

  function concatBytes () {
    let total = 0
    for (let i = 0; i < arguments.length; i++) total += arguments[i].length
    const out = new Uint8Array(total)
    let off = 0
    for (let i = 0; i < arguments.length; i++) {
      const p = arguments[i]
      out.set(p, off)
      off += p.length
    }
    return out
  }

  function hexOf (u8) {
    let out = ''
    for (let i = 0; i < u8.length; i++) out += u8[i].toString(16).padStart(2, '0')
    return out
  }

  function hexToBytes (hex) {
    const s = String(hex == null ? '' : hex).trim()
    if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw new Error('неверная соль шифрования')
    const out = new Uint8Array(s.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
    return out
  }

  function bytesToBase64 (u8) {
    let bin = ''
    for (let i = 0; i < u8.length; i += 0x8000) {
      const chunk = u8.subarray(i, Math.min(i + 0x8000, u8.length))
      bin += String.fromCharCode.apply(null, chunk)
    }
    return btoa(bin)
  }

  function base64ToBytes (str) {
    if (!str) return new Uint8Array(0)
    const bin = atob(String(str))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }

  /* ─────────────────────────── крипто ─────────────────────────── */

  function cryptoObj () {
    const c = typeof crypto !== 'undefined' ? crypto : (typeof window !== 'undefined' ? window.crypto : null)
    if (!c) throw new Error('шифрование недоступно в этом браузере')
    return c
  }

  function subtle () {
    const c = cryptoObj()
    if (!c.subtle) throw new Error('шифрование доступно только на https или localhost')
    return c.subtle
  }

  function randomBytes (n) {
    const u = new Uint8Array(n)
    cryptoObj().getRandomValues(u)
    return u
  }

  async function sha256Hex (data) {
    const buf = typeof data === 'string' ? ENC.encode(data) : toBytes(data)
    const digest = await subtle().digest('SHA-256', buf)
    return hexOf(new Uint8Array(digest))
  }

  /* scrypt (scrypt-js): пароль - UTF-8 строка, соль - байты encSalt. */
  async function scryptKey (secret, saltBytes, len) {
    const lib = window.scrypt
    if (!lib || typeof lib.scrypt !== 'function') throw new Error('scrypt-js не загружен')
    const pass = ENC.encode(String(secret))
    const salt = toBytes(saltBytes)
    const key = await lib.scrypt(pass, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, len || 32)
    return new Uint8Array(key)
  }

  async function aesImportKey (keyBytes) {
    return subtle().importKey('raw', toBytes(keyBytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  }

  /* AES-256-GCM: (ct | tag) как их отдаёт WebCrypto. */
  async function aesEncrypt (keyBytes, iv, plain) {
    const key = await aesImportKey(keyBytes)
    const out = await subtle().encrypt({ name: 'AES-GCM', iv: toBytes(iv), tagLength: 128 }, key, toBytes(plain))
    return new Uint8Array(out)
  }

  async function aesDecrypt (keyBytes, iv, ctAndTag) {
    const key = await aesImportKey(keyBytes)
    const out = await subtle().decrypt({ name: 'AES-GCM', iv: toBytes(iv), tagLength: 128 }, key, toBytes(ctAndTag))
    return new Uint8Array(out)
  }

  /** Обернуть 32-байтный ключ данных ключом KEK -> JSON-строка (как в desktop). */
  async function wrapKey (kek, dataKey) {
    const iv = randomBytes(12)
    const out = await aesEncrypt(kek, iv, dataKey)
    const ct = out.slice(0, out.length - 16)
    const tag = out.slice(out.length - 16)
    return JSON.stringify({
      v: 1,
      iv: bytesToBase64(iv),
      tag: bytesToBase64(tag),
      ct: bytesToBase64(ct)
    })
  }

  /** Развернуть ключ данных. Бросает при неверном ключе или формате. */
  async function unwrapKey (kek, wrapped) {
    let o = wrapped
    if (typeof o === 'string') {
      try { o = JSON.parse(o) } catch (_) { throw new Error('неверный формат ключа') }
    }
    if (!o || typeof o !== 'object' || o.v !== 1) throw new Error('неверный формат ключа')
    let iv, tag, ct
    try {
      iv = base64ToBytes(String(o.iv || ''))
      tag = base64ToBytes(String(o.tag || ''))
      ct = base64ToBytes(String(o.ct || ''))
    } catch (_) {
      throw new Error('неверный формат ключа')
    }
    if (iv.length !== 12 || tag.length !== 16) throw new Error('неверный формат ключа')
    return aesDecrypt(kek, iv, concatBytes(ct, tag))
  }

  async function wrapDataKeyWithPassword (password, encSaltHex, dataKey) {
    const kek = await scryptKey(password, hexToBytes(encSaltHex), 32)
    return wrapKey(kek, dataKey)
  }

  async function unwrapDataKeyWithPassword (password, encSaltHex, wrapped) {
    const kek = await scryptKey(password, hexToBytes(encSaltHex), 32)
    return unwrapKey(kek, wrapped)
  }

  async function wrapDataKeyWithRecovery (code, encSaltHex, dataKey) {
    const norm = normalizeRecoveryCode(code)
    const kek = await scryptKey(norm, hexToBytes(encSaltHex), 32)
    return wrapKey(kek, dataKey)
  }

  async function unwrapDataKeyWithRecovery (code, encSaltHex, wrapped) {
    const norm = normalizeRecoveryCode(code)
    const kek = await scryptKey(norm, hexToBytes(encSaltHex), 32)
    return unwrapKey(kek, wrapped)
  }

  /** Код восстановления: 16 знаков из RECOVERY_ALPHABET. */
  function generateRecoveryCode () {
    const bytes = randomBytes(RECOVERY_LEN)
    let out = ''
    for (let i = 0; i < RECOVERY_LEN; i++) out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length]
    return out
  }

  function normalizeRecoveryCode (code) {
    return String(code == null ? '' : code).replace(/[\s-]+/g, '').toUpperCase()
  }

  /** XXXX-XXXX-XXXX-XXXX для показа пользователю. */
  function formatRecoveryCode (code) {
    const norm = normalizeRecoveryCode(code)
    const parts = []
    for (let i = 0; i < norm.length; i += 4) parts.push(norm.slice(i, i + 4))
    return parts.join('-')
  }

  async function recoveryCodeHash (code) {
    return sha256Hex('mindsheet-recovery:' + normalizeRecoveryCode(code))
  }

  /** Шифртекст файла для сервера: MSE1 | iv(12) | tag(16) | ct. */
  async function encryptBytes (dataKey, plainBuf) {
    const iv = randomBytes(12)
    const out = await aesEncrypt(dataKey, iv, plainBuf)
    const ct = out.slice(0, out.length - 16)
    const tag = out.slice(out.length - 16)
    return concatBytes(MSE1_MAGIC, iv, tag, ct)
  }

  /** Расшифровать контейнер MSE1. Бросает при неверном ключе или порче. */
  async function decryptBytes (dataKey, blob) {
    const buf = toBytes(blob)
    if (buf.length < 32 || buf[0] !== 0x4d || buf[1] !== 0x53 || buf[2] !== 0x45 || buf[3] !== 0x31) {
      throw new Error('файл не в формате MSE1')
    }
    const iv = buf.slice(4, 16)
    const tag = buf.slice(16, 32)
    const ct = buf.slice(32)
    try {
      return await aesDecrypt(dataKey, iv, concatBytes(ct, tag))
    } catch (_) {
      throw new Error('не удалось расшифровать файл')
    }
  }

  /* ─────────────────────────── ник и пароль ─────────────────────────── */

  const NICK_MIN = 3
  const NICK_MAX = 32
  const NICK_CHAR_RE = /^[A-Za-z0-9_.-]+$/
  const RESERVED_NICKS = new Set([
    'admin', 'administrator', 'root', 'system', 'support', 'help', 'info', 'mail',
    'mindsheet', 'api', 'www', 'null', 'undefined', 'moderator', 'owner', 'security',
    'sync', 'account', 'accounts'
  ])

  function normalizeNick (raw) {
    return typeof raw === 'string' ? raw.trim() : ''
  }

  function emailish (raw) {
    let s = String(raw == null ? '' : raw).toLowerCase()
    s = s.replace(/\(at\)|\[at\]|\{at\}/g, '@')
    s = s.replace(/\(dot\)|\[dot\]|\{dot\}/g, '.')
    s = s.replace(/\s+at\s+/g, '@')
    s = s.replace(/\s+dot\s+/g, '.')
    s = s.replace(/\s+/g, '')
    return s
  }

  function looksLikeEmail (raw) {
    const s = emailish(raw)
    if (s.includes('@')) return true
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)
  }

  /** Те же правила, что на сервере (sync-server/app/lib/nick.js). */
  function validateNick (raw) {
    if (typeof raw !== 'string') return { ok: false, error: 'ник: нужна строка' }
    const nick = normalizeNick(raw)
    if (nick.length < NICK_MIN || nick.length > NICK_MAX) {
      return { ok: false, error: 'ник: от ' + NICK_MIN + ' до ' + NICK_MAX + ' символов' }
    }
    if (looksLikeEmail(nick)) return { ok: false, error: 'ник не должен быть похож на почту' }
    if (!NICK_CHAR_RE.test(nick)) {
      return { ok: false, error: 'ник: только латиница, цифры, точка, дефис и подчёркивание' }
    }
    if (nick.startsWith('.') || nick.endsWith('.') || nick.includes('..')) {
      return { ok: false, error: 'ник: точка не может быть в начале, в конце или подряд' }
    }
    const key = nick.toLowerCase()
    if (RESERVED_NICKS.has(key)) return { ok: false, error: 'такой ник нельзя использовать' }
    return { ok: true, nick, key }
  }

  function validatePassword (raw) {
    if (typeof raw !== 'string') return { ok: false, error: 'пароль: нужна строка' }
    if (raw.length < 8) return { ok: false, error: 'пароль: не короче 8 символов' }
    if (raw.length > 200) return { ok: false, error: 'пароль: не длиннее 200 символов' }
    return { ok: true }
  }

  /* ─────────────────────────── пути и утилиты ─────────────────────────── */

  function isValidSyncPath (p) {
    return p === 'library.json' || p === 'chats.json' || p === 'settings.json' || MAP_PATH_RE.test(p)
  }

  /** 2.34: синхронизируются карты, корзина, library.json, chats.json и settings.json. */
  function isStagePath (p) {
    return p === 'library.json' || p === 'chats.json' || p === 'settings.json' || MAP_PATH_RE.test(p)
  }

  function isMapPath (p) {
    return /^maps\//.test(p)
  }

  function mapIdFromPath (p) {
    const m = /^maps\/([A-Za-z0-9_-]{1,64})\.mindsheet$/.exec(String(p || ''))
    return m ? m[1] : null
  }

  /* Первый вход на устройстве: объединить серверную и локальную library.json.
     Возвращает объект (объединённый индекс), 'same-as-server' (менять нечего)
     или null (не разобрали - тогда берём серверную). */
  function mergeLibraryOnFirstSync (serverText, localText) {
    let srv, loc
    try {
      srv = JSON.parse(String(serverText))
      loc = JSON.parse(String(localText))
    } catch (_) { return null }
    if (!srv || !Array.isArray(srv.maps)) return null
    if (!loc || !Array.isArray(loc.maps)) return 'same-as-server'
    const out = JSON.parse(JSON.stringify(srv))
    out.folders = Array.isArray(out.folders) ? out.folders : []
    const mapIds = new Set(out.maps.map(m => m && m.id).filter(Boolean))
    const folderIds = new Set(out.folders.map(f => f && f.id).filter(Boolean))
    let changed = false
    for (const m of loc.maps) {
      if (m && m.id && !mapIds.has(m.id)) { out.maps.push(m); mapIds.add(m.id); changed = true }
    }
    for (const f of (Array.isArray(loc.folders) ? loc.folders : [])) {
      if (f && f.id && !folderIds.has(f.id)) { out.folders.push(f); folderIds.add(f.id); changed = true }
    }
    return changed ? out : 'same-as-server'
  }

  function detectBrowserName () {
    const ua = (typeof navigator !== 'undefined' && navigator && navigator.userAgent) || ''
    if (/Edg\//.test(ua)) return 'Edge'
    if (/OPR\//.test(ua)) return 'Opera'
    if (/YaBrowser\//.test(ua)) return 'Яндекс'
    if (/Chrome\//.test(ua)) return 'Chrome'
    if (/Firefox\//.test(ua)) return 'Firefox'
    if (/Safari\//.test(ua)) return 'Safari'
    return 'браузер'
  }

  function detectDeviceName () {
    return ('Браузер · ' + detectBrowserName()).slice(0, 80)
  }

  function randomChars (len, alphabet) {
    const bytes = randomBytes(len)
    let out = ''
    for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length]
    return out
  }

  function apiError (res, fallback) {
    let msg = fallback || 'ошибка синхронизации'
    if (res && res.json) {
      if (typeof res.json.message === 'string' && res.json.message) msg = res.json.message
      else if (typeof res.json.error === 'string' && res.json.error) msg = res.json.error
    } else if (res && res.status) {
      msg = msg + ' (' + res.status + ')'
    }
    const err = new Error(msg)
    err.httpStatus = res ? res.status : 0
    err.unauthorized = !!(res && res.status === 401)
    return err
  }

  function errCode (res, fallback) {
    return (res && res.json && typeof res.json.error === 'string' && res.json.error) || fallback || 'error'
  }

  function errMessage (res, fallback) {
    if (res && res.json) {
      if (typeof res.json.message === 'string' && res.json.message) return res.json.message
      if (typeof res.json.error === 'string' && res.json.error) return res.json.error
    }
    return fallback || ('ошибка сервера' + (res && res.status ? ' (' + res.status + ')' : ''))
  }

  /* ─────────────────────────── localStorage ─────────────────────────── */

  function lsGet (key) {
    try { return localStorage.getItem(key) } catch (_) { return null }
  }

  function lsSet (key, value) {
    try { localStorage.setItem(key, value); return true } catch (_) { return false }
  }

  function lsDel (key) {
    try { localStorage.removeItem(key) } catch (_) {}
  }

  /* ── 2.34: чаты и настройки (localStorage) как файлы синхронизации ──
     chats.json = снимок mindsheet.chats.v1 целиком.
     settings.json = снимок mindsheet.settings БЕЗ ключей ИИ (ai.key и т.п.).
     Ключи ИИ в облако не уходят никогда; при приёме настроек свой ключ
     устройства сохраняется. */

  function stripAiKeys (obj) {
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

  function sanitizeSettingsText (text) {
    try {
      const obj = JSON.parse(String(text))
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
      return JSON.stringify(stripAiKeys(obj))
    } catch (_) {
      return null
    }
  }

  function mergeSettingsWithLocalKey (remoteText, localText) {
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

  /** Текущий снимок localStorage для пути синхронизации; null - нет/битый. */
  function snapshotTextFor (rel) {
    if (rel === 'chats.json') {
      const raw = lsGet(LS_CHATS)
      if (typeof raw !== 'string' || !raw) return null
      try {
        const o = JSON.parse(raw)
        if (!o || typeof o !== 'object' || !Array.isArray(o.chats)) return null
      } catch (_) { return null }
      return raw
    }
    if (rel === 'settings.json') {
      const raw = lsGet(LS_SETTINGS)
      if (typeof raw !== 'string' || !raw) return null
      return sanitizeSettingsText(raw)
    }
    return null
  }

  function emitSyncApplied (kind) {
    try {
      window.dispatchEvent(new CustomEvent('prism:sync-applied', { detail: { kind } }))
    } catch (_) {}
  }

  /* Мета снимков: время последней правки (at) и sha - по ним «побеждает
     последняя правка», как mtime файлов в настольном приложении. */
  let snapMeta = {}
  let snapMetaReady = null

  function readSnapMeta () {
    try {
      const o = JSON.parse(lsGet(LS_SNAP_META) || 'null')
      return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
    } catch (_) { return {} }
  }

  function writeSnapMeta () {
    try { lsSet(LS_SNAP_META, JSON.stringify(snapMeta)) } catch (_) {}
  }

  function ensureSnapMeta () {
    if (snapMetaReady) return snapMetaReady
    snapMetaReady = (async () => {
      snapMeta = readSnapMeta()
      for (const rel of SNAP_PATHS) {
        const text = snapshotTextFor(rel)
        const sha = text === null ? '' : await sha256Hex(text)
        const m = snapMeta[rel] && typeof snapMeta[rel] === 'object' ? snapMeta[rel] : null
        if (!m) {
          /* первый запуск: снимок «старее сервера» - на первом входе серверная
             версия побеждает, пока пользователь ничего не менял */
          snapMeta[rel] = { at: 1, sha }
        } else if ((m.sha || '') !== sha) {
          m.at = nowFn()
          m.sha = sha
        } else if (!Number.isFinite(m.at)) {
          m.at = 1
        }
      }
      writeSnapMeta()
      for (const rel of SNAP_PATHS) lastSnapText[rel] = snapshotTextFor(rel)
    })()
    return snapMetaReady
  }

  /** Обновить мету после правки в localStorage (из listLocalFiles/watch). */
  async function markLocalChanged (rel, text) {
    const m = snapMeta[rel] && typeof snapMeta[rel] === 'object' ? snapMeta[rel] : (snapMeta[rel] = { at: 1, sha: '' })
    m.at = nowFn()
    m.sha = await sha256Hex(text)
    writeSnapMeta()
    return m
  }

  /** Серверный снимок пришёл: пишем в localStorage, свой ключ ИИ сохраняем. */
  async function applyRemoteSnapshot (rel, text) {
    if (rel === 'chats.json') {
      try {
        const o = JSON.parse(text)
        if (!o || typeof o !== 'object' || !Array.isArray(o.chats)) return
      } catch (_) { return }
      if (!lsSet(LS_CHATS, text)) return
      const m = snapMeta[rel] && typeof snapMeta[rel] === 'object' ? snapMeta[rel] : (snapMeta[rel] = { at: 1, sha: '' })
      m.at = nowFn()
      m.sha = await sha256Hex(text)
      writeSnapMeta()
      lastSnapText[rel] = text
      emitSyncApplied('chats')
      return
    }
    if (rel === 'settings.json') {
      const clean = sanitizeSettingsText(text)
      if (clean === null) return
      const merged = mergeSettingsWithLocalKey(clean, lsGet(LS_SETTINGS) || '')
      if (merged === null) return
      if (!lsSet(LS_SETTINGS, merged)) return
      const m = snapMeta[rel] && typeof snapMeta[rel] === 'object' ? snapMeta[rel] : (snapMeta[rel] = { at: 1, sha: '' })
      m.at = nowFn()
      m.sha = await sha256Hex(clean)
      writeSnapMeta()
      lastSnapText[rel] = clean
      emitSyncApplied('settings')
    }
  }

  /* Слежение за localStorage: изменилось - запоминаем время правки и
     просим цикл синхронизации (через ~2.5 с). */
  const lastSnapText = { 'chats.json': null, 'settings.json': null }
  let snapWatchTimer = null
  let snapWatchDebounce = null

  async function snapWatchTick () {
    if (!started) return
    try { await ensureSnapMeta() } catch (_) {}
    let changed = false
    for (const rel of SNAP_PATHS) {
      const text = snapshotTextFor(rel)
      if (text === null) continue
      if (lastSnapText[rel] === null) { lastSnapText[rel] = text; continue }
      if (text === lastSnapText[rel]) continue
      lastSnapText[rel] = text
      await markLocalChanged(rel, text)
      changed = true
    }
    if (changed && isLoggedIn()) {
      clearTimeout(snapWatchDebounce)
      snapWatchDebounce = setTimeout(() => {
        if (isLoggedIn()) syncNow().catch(() => {})
      }, 2500)
    }
  }

  const queryBase = (function () {
    try {
      const q = new URLSearchParams(window.location.search).get('syncBase')
      if (q && /^https?:\/\//i.test(q.trim())) return q.trim().replace(/\/+$/, '')
    } catch (_) {}
    return ''
  })()

  // Переопределение адреса для тестов: ?syncBase=... запоминаем в localStorage,
  // чтобы оно пережило перезагрузку страницы.
  if (queryBase) lsSet(LS_BASE, queryBase)

  function baseOverride () {
    const b = lsGet(LS_BASE)
    if (typeof b === 'string' && /^https?:\/\//i.test(b.trim())) return b.trim().replace(/\/+$/, '')
    return queryBase || ''
  }

  /* ─────────────────────────── контроллер ─────────────────────────── */

  let state = null
  let secret = null
  let syncState = 'idle' // idle | syncing | synced | offline | error
  let lastSyncAt = null
  let lastError = null
  let cyclePromise = null
  let started = false
  let intervalTimer = null
  const listeners = new Set()
  const nowFn = () => Date.now()

  function fs () {
    return window.prismShell.fs
  }

  /* ── состояние и секреты ── */

  function normalizeState (raw) {
    const s = raw && typeof raw === 'object' ? raw : {}
    const out = {
      v: 1,
      baseUrl: typeof s.baseUrl === 'string' && s.baseUrl ? s.baseUrl : DEFAULT_BASE_URL,
      userId: typeof s.userId === 'string' ? s.userId : null,
      nick: typeof s.nick === 'string' ? s.nick : null,
      encSalt: typeof s.encSalt === 'string' ? s.encSalt : null,
      deviceId: typeof s.deviceId === 'string' && /^d_[0-9a-f]{16}$/.test(s.deviceId) ? s.deviceId : null,
      deviceName: typeof s.deviceName === 'string' && s.deviceName ? s.deviceName : null,
      lastSynced: s.lastSynced && typeof s.lastSynced === 'object' && !Array.isArray(s.lastSynced) ? s.lastSynced : {},
      conflicts: Array.isArray(s.conflicts) ? s.conflicts.filter(c => c && typeof c === 'object' && c.id && c.path) : [],
      lastSyncAt: Number.isFinite(s.lastSyncAt) ? s.lastSyncAt : null
    }
    if (!out.deviceId) out.deviceId = 'd_' + hexOf(randomBytes(8))
    if (!out.deviceName) out.deviceName = detectDeviceName()
    return out
  }

  function loadState () {
    try {
      const raw = lsGet(LS_STATE)
      if (raw) return normalizeState(JSON.parse(raw))
    } catch (_) {}
    return normalizeState({})
  }

  function saveState () {
    if (!state) return
    try { lsSet(LS_STATE, JSON.stringify(state)) } catch (_) {}
  }

  function saveStateQuiet () {
    try { saveState() } catch (_) {}
  }

  function sanitizeSecret (raw) {
    if (!raw || typeof raw !== 'object') return null
    const token = typeof raw.token === 'string' && raw.token ? raw.token : null
    const dk = typeof raw.dataKey === 'string' ? raw.dataKey : null
    if (!token || !dk) return null
    return { v: 1, token, dataKey: dk }
  }

  function readSecret () {
    try {
      const raw = lsGet(LS_SECRET)
      if (raw) return sanitizeSecret(JSON.parse(raw))
    } catch (_) {}
    return null
  }

  function writeSecret (next) {
    secret = sanitizeSecret(next)
    if (!secret) { deleteSecret(); return }
    lsSet(LS_SECRET, JSON.stringify(secret))
  }

  function deleteSecret () {
    secret = null
    lsDel(LS_SECRET)
  }

  function getToken () {
    return secret && secret.token ? secret.token : null
  }

  function getDataKey () {
    if (!secret || !secret.dataKey) throw new Error('нет ключа данных - войдите в аккаунт')
    let key
    try { key = base64ToBytes(secret.dataKey) } catch (_) { throw new Error('ключ данных повреждён') }
    if (key.length !== 32) throw new Error('ключ данных повреждён')
    return key
  }

  function isLoggedIn () {
    return !!(state && state.userId && state.nick && secret && secret.token && secret.dataKey)
  }

  function getBaseUrl () {
    return baseOverride() || (state && state.baseUrl) || DEFAULT_BASE_URL
  }

  /* ── HTTP ── */

  function sessionExpired (res, fallback) {
    deleteSecret()
    if (state) {
      state.nick = null
      state.conflicts = []
    }
    syncState = 'error'
    lastError = errMessage(res, fallback || 'сессия истекла - войдите заново')
    saveStateQuiet()
    emitChange()
  }

  async function request (method, p, ropts) {
    const opts = ropts || {}
    const headers = Object.assign({}, opts.headers || {})
    if (opts.token) headers.Authorization = 'Bearer ' + opts.token
    let payload
    if (opts.raw !== undefined && opts.raw !== null) {
      payload = toBytes(opts.raw)
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/octet-stream'
    } else if (opts.body !== undefined) {
      payload = JSON.stringify(opts.body)
      headers['Content-Type'] = 'application/json'
    }
    const timeoutMs = opts.timeoutMs || REQUEST_TIMEOUT_MS
    let ctrl = null
    let timer = null
    try {
      if (typeof AbortController !== 'undefined') {
        ctrl = new AbortController()
        timer = setTimeout(() => { try { ctrl.abort() } catch (_) {} }, timeoutMs)
      }
    } catch (_) { ctrl = null }
    let res, buf
    try {
      const init = { method, headers }
      if (payload !== undefined) init.body = payload
      if (ctrl) init.signal = ctrl.signal
      res = await fetch(getBaseUrl() + p, init)
      try {
        buf = new Uint8Array(await res.arrayBuffer())
      } catch (err) {
        const e = new Error('Нет связи с сервером синхронизации')
        e.network = true
        e.cause = err
        throw e
      }
    } catch (err) {
      if (err && err.network) throw err
      const e = new Error('Нет связи с сервером синхронизации')
      e.network = true
      e.cause = err
      throw e
    } finally {
      if (timer) clearTimeout(timer)
    }
    let json = null
    const ct = String(res.headers.get('content-type') || '')
    if (buf.length && !/octet-stream/i.test(ct)) {
      try { json = JSON.parse(DEC.decode(buf)) } catch (_) {}
    }
    const out = { status: res.status, ok: res.ok, json, buf, headers: res.headers }
    if (res.status === 401 && opts.token) {
      // Сессия истекла или отозвана: сбрасываем вход, статус станет error.
      sessionExpired(out, 'сессия истекла - войдите заново')
    }
    return out
  }

  /* ── операции с файлами на сервере ── */

  async function fetchRemotePlain (fp, token, fallback) {
    const r = await request('GET', '/api/sync/file?path=' + encodeURIComponent(fp), { token })
    if (r.status !== 200) throw apiError(r, 'не удалось скачать ' + fp)
    const plain = await decryptBytes(getDataKey(), r.buf)
    const hRev = Number(r.headers.get('x-rev'))
    const hUpd = Number(r.headers.get('x-updated-at'))
    return {
      plain,
      rev: Number.isInteger(hRev) && hRev > 0 ? hRev : ((fallback && fallback.rev) || 0),
      updatedAt: Number.isFinite(hUpd) && hUpd > 0 ? hUpd : ((fallback && fallback.updatedAt) || 0),
      sha: await sha256Hex(plain)
    }
  }

  async function putFile (fp, plainBuf, baseRev, token) {
    const ct = await encryptBytes(getDataKey(), plainBuf)
    const r = await request('PUT', '/api/sync/file?path=' + encodeURIComponent(fp), {
      token,
      raw: ct,
      headers: { 'X-Base-Rev': String(baseRev) }
    })
    if (r.status === 200 && r.json && r.json.ok) {
      return {
        ok: true,
        rev: r.json.rev,
        updatedAt: r.json.updatedAt,
        sha256: r.json.sha256
      }
    }
    if (r.status === 409) {
      return { ok: false, conflict: true, server: (r.json && r.json.server) || null }
    }
    return { ok: false, error: errCode(r, 'put_failed'), message: errMessage(r, 'не удалось загрузить ' + fp), status: r.status }
  }

  async function deleteRemote (fp, baseRev, token) {
    const r = await request('POST', '/api/sync/delete', { token, body: { path: fp, baseRev } })
    if (r.status === 200 && r.json && r.json.ok) {
      return { ok: true, rev: r.json.rev, updatedAt: r.json.updatedAt }
    }
    if (r.status === 409) return { ok: false, conflict: true, server: (r.json && r.json.server) || null }
    if (r.status === 404) return { ok: true, missing: true, rev: baseRev + 1 }
    return { ok: false, error: errCode(r, 'delete_failed'), message: errMessage(r, 'не удалось удалить ' + fp), status: r.status }
  }

  /* ── локальные файлы через prismShell.fs (IndexedDB) ── */

  async function readLocalText (rel) {
    try {
      const r = await fs().read(rel)
      if (r && r.ok && typeof r.text === 'string') return r.text
    } catch (_) {}
    return null
  }

  async function statLocal (rel) {
    try {
      const r = await fs().stat(rel)
      if (r && r.ok) return r
    } catch (_) {}
    return null
  }

  async function writeLocalBytes (rel, buf) {
    const text = DEC.decode(toBytes(buf))
    /* 2.34: серверные chats.json/settings.json идут не в файл, а в localStorage */
    if (rel === 'chats.json' || rel === 'settings.json') {
      await applyRemoteSnapshot(rel, text)
      return
    }
    let r
    try { r = await fs().write(rel, text) } catch (err) {
      throw new Error('не удалось записать ' + rel + ': ' + String((err && err.message) || err))
    }
    if (!r || !r.ok) throw new Error('не удалось записать ' + rel + (r && r.error ? ': ' + r.error : ''))
  }

  async function removeLocalFile (rel) {
    /* 2.34: снимки localStorage не удаляем - их источник в браузере */
    if (rel === 'chats.json' || rel === 'settings.json') return
    try { await fs().remove(rel) } catch (_) {}
  }

  async function ensureLocalDirs () {
    try { await fs().ensure('maps') } catch (_) {}
    try { await fs().ensure('trash') } catch (_) {}
  }

  async function listLocalFiles () {
    const out = new Map()
    for (const dir of ['maps', 'trash']) {
      let names = []
      try {
        const r = await fs().list(dir)
        if (r && r.ok && Array.isArray(r.files)) names = r.files
      } catch (_) { names = [] }
      for (const name of names) {
        const rel = dir + '/' + name
        if (!MAP_PATH_RE.test(rel)) continue
        const st = await statLocal(rel)
        if (st && st.isFile === false) continue
        const text = await readLocalText(rel)
        if (text === null) continue
        const buf = ENC.encode(text)
        out.set(rel, {
          sha: await sha256Hex(buf),
          mtimeMs: (st && Number.isFinite(st.mtimeMs)) ? st.mtimeMs : nowFn(),
          buf,
          text
        })
      }
    }
    const libText = await readLocalText('library.json')
    if (libText !== null) {
      const st = await statLocal('library.json')
      const buf = ENC.encode(libText)
      out.set('library.json', {
        sha: await sha256Hex(buf),
        mtimeMs: (st && Number.isFinite(st.mtimeMs)) ? st.mtimeMs : nowFn(),
        buf,
        text: libText
      })
    }
    /* 2.34: чаты и настройки - снимки localStorage (settings.json без ключей ИИ) */
    try { await ensureSnapMeta() } catch (_) {}
    for (const name of SNAP_PATHS) {
      const text = snapshotTextFor(name)
      if (text === null) continue
      const sha = await sha256Hex(text)
      const m = snapMeta[name] && typeof snapMeta[name] === 'object'
        ? snapMeta[name]
        : (snapMeta[name] = { at: 1, sha: '' })
      if (m.sha !== sha) {
        m.at = nowFn()
        m.sha = sha
        writeSnapMeta()
      }
      out.set(name, {
        sha,
        mtimeMs: Number.isFinite(m.at) ? m.at : 1,
        buf: ENC.encode(text),
        text
      })
    }
    return out
  }

  /* ── библиотека ── */

  async function readLibrary () {
    const text = await readLocalText('library.json')
    if (text !== null) {
      try {
        const p = JSON.parse(text)
        if (p && typeof p === 'object' && Array.isArray(p.maps)) {
          return {
            version: p.version || LIB_VERSION,
            folders: Array.isArray(p.folders) ? p.folders : [],
            maps: p.maps.filter(m => m && typeof m === 'object')
          }
        }
      } catch (_) {}
    }
    return { version: LIB_VERSION, folders: [], maps: [] }
  }

  async function writeLibrary (lib) {
    const payload = {
      version: lib.version || LIB_VERSION,
      folders: lib.folders || [],
      maps: lib.maps || []
    }
    await writeLocalBytes('library.json', ENC.encode(JSON.stringify(payload, null, 2)))
  }

  function mapTitleFromLib (lib, mapId) {
    if (!mapId) return null
    const m = (lib.maps || []).find(x => x && x.id === mapId)
    if (m && typeof m.title === 'string' && m.title.trim()) return m.title
    return null
  }

  function pickConflictNames (lib, title) {
    const titles = new Set((lib.maps || []).map(m => String((m && m.title) || '')))
    const base = String(title == null ? '' : title)
    const picked = []
    for (let k = 1; k < 10000 && picked.length < 2; k++) {
      const name = base + ' ' + k
      if (!titles.has(name)) {
        picked.push(name)
        titles.add(name)
      }
    }
    while (picked.length < 2) picked.push(base + ' ' + (picked.length + 1))
    return { local: picked[0], remote: picked[1] }
  }

  async function makeNewMapId (lib) {
    const used = new Set((lib.maps || []).map(m => m && m.id))
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
    for (let i = 0; i < 100; i++) {
      const id = 'm_' + randomChars(10, alphabet)
      if (used.has(id)) continue
      if (await statLocal('maps/' + id + '.mindsheet')) continue
      if (await statLocal('trash/' + id + '.mindsheet')) continue
      return id
    }
    return 'm_' + hexOf(randomBytes(8))
  }

  async function putMapToTrash (lib, title, dataBuf, nowMs) {
    const id = await makeNewMapId(lib)
    await writeLocalBytes('trash/' + id + '.mindsheet', dataBuf)
    lib.maps.push({
      id,
      title: String(title || 'Карта') + ' (конфликт)',
      created: nowMs,
      updated: nowMs,
      deleted: nowMs,
      folderId: null
    })
    return id
  }

  function ensureMapEntry (lib, mapId, title, nowMs) {
    let m = (lib.maps || []).find(x => x && x.id === mapId)
    if (!m) {
      m = { id: mapId, title: title, created: nowMs, updated: nowMs, deleted: null, folderId: null }
      lib.maps.push(m)
    }
    return m
  }

  /* ── конфликты ── */

  function addConflict (fp, local, server) {
    const mapId = mapIdFromPath(fp) || null
    const existing = state.conflicts.find(c => c.path === fp) || null
    const rec = {
      id: existing ? existing.id : 'c_' + hexOf(randomBytes(8)),
      path: fp,
      mapId,
      localSha: local.sha,
      remoteRev: (server && Number.isInteger(server.rev)) ? server.rev : 0,
      remoteSha: (server && server.sha256) || null,
      remoteAt: (server && server.updatedAt) || nowFn(),
      remoteDeviceName: (server && server.deviceName) || null,
      createdAt: existing && existing.createdAt ? existing.createdAt : nowFn(),
      localAt: local.mtimeMs
    }
    if (existing) Object.assign(existing, rec)
    else state.conflicts.push(rec)
    return rec
  }

  function refreshConflict (c, server) {
    if (!c || !server) return
    if (Number.isInteger(server.rev) && server.rev > 0) c.remoteRev = server.rev
    if (server.sha256) c.remoteSha = server.sha256
    if (server.updatedAt) c.remoteAt = server.updatedAt
    if (server.deviceName) c.remoteDeviceName = server.deviceName
  }

  /* ── один путь в цикле синхронизации ── */

  async function onNonMapPutConflict (fp, L, server, LS, token, depth) {
    if (!server) {
      if (depth < 1) {
        const res = await putFile(fp, L.buf, 0, token)
        if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
        if (res.conflict) return onNonMapPutConflict(fp, L, res.server, LS, token, depth + 1)
        throw apiError(res, 'не удалось загрузить ' + fp)
      }
      throw new Error('конфликт без данных сервера: ' + fp)
    }
    if (server.deleted) {
      if (L.mtimeMs > server.updatedAt && depth < 2) {
        const res = await putFile(fp, L.buf, server.rev, token)
        if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
        if (res.conflict) return onNonMapPutConflict(fp, L, res.server, LS, token, depth + 1)
        throw apiError(res, 'не удалось загрузить ' + fp)
      }
      await removeLocalFile(fp)
      LS[fp] = { rev: server.rev, sha: null }
      return
    }
    if (L.mtimeMs > server.updatedAt && depth < 2) {
      const res = await putFile(fp, L.buf, server.rev, token)
      if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
      if (res.conflict) return onNonMapPutConflict(fp, L, res.server, LS, token, depth + 1)
      throw apiError(res, 'не удалось загрузить ' + fp)
    }
    const dl = await fetchRemotePlain(fp, token, server)
    await writeLocalBytes(fp, dl.plain)
    LS[fp] = { rev: dl.rev || server.rev, sha: dl.sha }
  }

  async function onPutConflict (fp, L, server, LS, token, depth) {
    if (!isMapPath(fp)) return onNonMapPutConflict(fp, L, server, LS, token, depth)
    if (!server) {
      if (depth < 1) {
        const res = await putFile(fp, L.buf, 0, token)
        if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
        if (res.conflict && res.server) server = res.server
        else throw apiError(res, 'не удалось загрузить ' + fp)
      }
      if (!server) server = { rev: 0, sha256: null, updatedAt: nowFn(), deviceName: null }
    }
    addConflict(fp, L, server)
  }

  async function onDeleteConflict (fp, S, server, LS, token) {
    if (!server) {
      LS[fp] = { rev: (S && S.rev ? S.rev : 0) + 1, sha: null }
      return
    }
    if (server.deleted) {
      LS[fp] = { rev: server.rev, sha: null }
      return
    }
    // Локальный файл удалён, а на сервере его успели изменить: применяем серверную версию.
    const dl = await fetchRemotePlain(fp, token, server)
    await writeLocalBytes(fp, dl.plain)
    LS[fp] = { rev: dl.rev || server.rev, sha: dl.sha }
  }

  async function syncPath (fp, S, L, LS, token) {
    const ls = LS[fp] || null

    if (S) {
      if (ls && S.rev === ls.rev) {
        // Сервер с прошлой синхронизации не менялся.
        if (S.deleted) {
          if (!L) { LS[fp] = { rev: S.rev, sha: null }; return }
          const res = await putFile(fp, L.buf, S.rev, token)
          if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
          if (res.conflict) return onPutConflict(fp, L, res.server, LS, token, 0)
          throw apiError(res, 'не удалось загрузить ' + fp)
        }
        if (!L) {
          /* 2.34: chats.json/settings.json сервер сам не удаляет - если
             локального снимка нет, забираем серверный (а не шлём delete). */
          if (fp === 'chats.json' || fp === 'settings.json') {
            const dl = await fetchRemotePlain(fp, token, S)
            await writeLocalBytes(fp, dl.plain)
            LS[fp] = { rev: S.rev, sha: dl.sha }
            return
          }
          const res = await deleteRemote(fp, S.rev, token)
          if (res.ok) { LS[fp] = { rev: res.rev, sha: null }; return }
          if (res.conflict) return onDeleteConflict(fp, S, res.server, LS, token)
          throw apiError(res, 'не удалось удалить ' + fp)
        }
        if (L.sha === ls.sha) return
        const res = await putFile(fp, L.buf, S.rev, token)
        if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
        if (res.conflict) return onPutConflict(fp, L, res.server, LS, token, 0)
        throw apiError(res, 'не удалось загрузить ' + fp)
      }

      // Сервер изменился (или записи lastSynced ещё нет).
      if (!L) {
        if (S.deleted) { LS[fp] = { rev: S.rev, sha: null }; return }
        const dl = await fetchRemotePlain(fp, token, S)
        await writeLocalBytes(fp, dl.plain)
        LS[fp] = { rev: S.rev, sha: dl.sha }
        return
      }
      if (ls && L.sha === ls.sha) {
        // Локально не менялось - fast-forward.
        if (S.deleted) {
          await removeLocalFile(fp)
          LS[fp] = { rev: S.rev, sha: null }
          return
        }
        const dl = await fetchRemotePlain(fp, token, S)
        await writeLocalBytes(fp, dl.plain)
        LS[fp] = { rev: S.rev, sha: dl.sha }
        return
      }

      // Первый вход на устройстве, где library.json уже есть (её создаёт
      // initFileStore при запуске): не «побеждает последняя правка»: пустой
      // локальный индекс затирал серверный. Серверный берём за основу,
      // локальные карты и папки, которых в нём нет, добавляем.
      if (!ls && fp === 'library.json') {
        const dl = await fetchRemotePlain(fp, token, S)
        const merged = mergeLibraryOnFirstSync(DEC.decode(dl.plain), L.text)
        if (merged === null || merged === 'same-as-server') {
          await writeLocalBytes(fp, dl.plain)
          LS[fp] = { rev: dl.rev || S.rev, sha: dl.sha }
          return
        }
        const outBuf = ENC.encode(JSON.stringify(merged, null, 2))
        await writeLocalBytes(fp, outBuf)
        const res = await putFile(fp, outBuf, dl.rev || S.rev, token)
        if (res.ok) { LS[fp] = { rev: res.rev, sha: await sha256Hex(outBuf) }; return }
        if (res.conflict) return onNonMapPutConflict(fp, L, res.server, LS, token, 0)
        throw apiError(res, 'не удалось загрузить ' + fp)
      }

      // Локально менялось И на сервере менялось.
      if (!isMapPath(fp)) {
        // library.json / trash: побеждает последняя правка.
        if (S.deleted) {
          const res = await putFile(fp, L.buf, S.rev, token)
          if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
          if (res.conflict) return onNonMapPutConflict(fp, L, res.server, LS, token, 0)
          throw apiError(res, 'не удалось загрузить ' + fp)
        }
        if (L.mtimeMs > S.updatedAt) {
          const res = await putFile(fp, L.buf, S.rev, token)
          if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
          if (res.conflict) return onNonMapPutConflict(fp, L, res.server, LS, token, 0)
          throw apiError(res, 'не удалось загрузить ' + fp)
        }
        const dl = await fetchRemotePlain(fp, token, S)
        await writeLocalBytes(fp, dl.plain)
        LS[fp] = { rev: dl.rev || S.rev, sha: dl.sha }
        return
      }
      if (S.deleted) {
        // Сервер удалил карту, а локально её правили: правка побеждает, карта «воскресает».
        const res = await putFile(fp, L.buf, S.rev, token)
        if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
        if (res.conflict) return onPutConflict(fp, L, res.server, LS, token, 0)
        throw apiError(res, 'не удалось загрузить ' + fp)
      }
      // Конфликт карты: ждём решения пользователя, файл не трогаем.
      addConflict(fp, L, S)
      return
    }

    // На сервере файла нет.
    if (L) {
      const res = await putFile(fp, L.buf, 0, token)
      if (res.ok) { LS[fp] = { rev: res.rev, sha: L.sha }; return }
      if (res.conflict) return onPutConflict(fp, L, res.server, LS, token, 0)
      throw apiError(res, 'не удалось загрузить ' + fp)
    }
    if (ls) delete LS[fp]
  }

  /* ── цикл синхронизации ── */

  async function runCycle () {
    if (!isLoggedIn()) return status()
    syncState = 'syncing'
    lastError = null
    emitChange()
    let hadError = false
    let firstErr = ''
    try {
      const token = getToken()
      const st = await request('GET', '/api/sync/state', { token })
      if (st.status === 401 || st.status === 403) {
        if (isLoggedIn()) sessionExpired(st, 'нужен вход в аккаунт')
        syncState = 'error'
        lastError = errMessage(st, 'нужен вход в аккаунт')
        saveStateQuiet()
        emitChange()
        return status()
      }
      if (st.status !== 200 || !st.json) throw apiError(st, 'не удалось получить состояние синхронизации')
      const S = new Map()
      for (const f of (Array.isArray(st.json.files) ? st.json.files : [])) {
        if (f && typeof f.path === 'string' && isStagePath(f.path)) S.set(f.path, f)
      }
      const L = await listLocalFiles()
      if (!state.lastSynced || typeof state.lastSynced !== 'object') state.lastSynced = {}
      const LS = state.lastSynced
      const activePaths = new Set(state.conflicts.map(c => c.path))
      const paths = new Set([...S.keys(), ...L.keys(), ...Object.keys(LS)])
      for (const fp of [...paths].sort()) {
        if (!isStagePath(fp)) continue
        if (activePaths.has(fp)) continue
        try {
          await syncPath(fp, S.get(fp) || null, L.get(fp) || null, LS, token)
        } catch (err) {
          if (err && (err.network || err.unauthorized)) throw err
          hadError = true
          if (!firstErr) firstErr = String((err && err.message) || err)
        }
      }
      if (hadError) {
        syncState = 'error'
        lastError = firstErr
      } else {
        syncState = 'synced'
        lastError = null
        lastSyncAt = nowFn()
        state.lastSyncAt = lastSyncAt
      }
      saveStateQuiet()
      emitChange()
      return status()
    } catch (err) {
      if (err && err.unauthorized) {
        syncState = 'error'
        lastError = String((err && err.message) || err || 'нужен вход в аккаунт')
      } else if (err && err.network) {
        syncState = 'offline'
        lastError = 'Нет связи с сервером синхронизации'
      } else {
        syncState = 'error'
        lastError = String((err && err.message) || err)
      }
      saveStateQuiet()
      emitChange()
      return status()
    }
  }

  function syncNow () {
    if (!isLoggedIn()) return Promise.resolve(status())
    if (cyclePromise) return cyclePromise
    cyclePromise = runCycle().catch(err => {
      syncState = (err && err.network) ? 'offline' : 'error'
      lastError = String((err && err.message) || err)
      saveStateQuiet()
      emitChange()
      return status()
    }).finally(() => { cyclePromise = null })
    return cyclePromise
  }

  /* ── запуск: интервал, видимость вкладки ── */

  function start () {
    if (started) return
    started = true
    intervalTimer = setInterval(() => {
      if (isLoggedIn()) syncNow().catch(() => {})
    }, SYNC_INTERVAL_MS)
    /* 2.34: слежение за localStorage (чаты/настройки) - раз в 5 с */
    ensureSnapMeta().catch(() => {})
    snapWatchTimer = setInterval(() => { snapWatchTick().catch(() => {}) }, 5000)
    if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && isLoggedIn()) syncNow().catch(() => {})
      })
    }
    if (isLoggedIn()) syncNow().catch(() => {})
  }

  /* ── статус и подписка ── */

  function status () {
    const logged = isLoggedIn()
    return {
      ok: true,
      loggedIn: logged,
      nick: logged ? state.nick : null,
      state: syncState,
      lastSyncAt: lastSyncAt,
      lastError: lastError,
      conflicts: logged ? state.conflicts.length : 0,
      deviceName: state.deviceName || detectDeviceName()
    }
  }

  function onChanged (cb) {
    if (typeof cb !== 'function') return () => {}
    listeners.add(cb)
    return () => { listeners.delete(cb) }
  }

  function emitChange () {
    const st = status()
    for (const cb of [...listeners]) {
      try { cb(st) } catch (_) {}
    }
  }

  /* ── аккаунт ── */

  function accountFailure (err, fallback) {
    if (err && err.network) return { ok: false, error: 'offline', message: 'Нет связи с сервером синхронизации' }
    return { ok: false, error: 'error', message: String((err && err.message) || err || fallback || 'ошибка') }
  }

  async function register (nick, password) {
    try {
      const v = validateNick(nick)
      if (!v.ok) return { ok: false, error: 'bad_nick', message: v.error }
      const pv = validatePassword(password)
      if (!pv.ok) return { ok: false, error: 'bad_password', message: pv.error }
      await ensureLocalDirs()
      const encSalt = hexOf(randomBytes(16))
      const dataKey = randomBytes(32)
      const recoveryCode = generateRecoveryCode()
      const wrappedPw = await wrapDataKeyWithPassword(password, encSalt, dataKey)
      const wrappedRc = await wrapDataKeyWithRecovery(recoveryCode, encSalt, dataKey)
      const rcHash = await recoveryCodeHash(recoveryCode)
      const deviceId = state.deviceId
      const deviceName = state.deviceName
      const r = await request('POST', '/api/auth/register', {
        body: {
          nick: v.nick,
          password,
          deviceId,
          deviceName,
          encSalt,
          wrappedPw,
          wrappedRc,
          rcHash
        }
      })
      if (r.status !== 201 || !r.json || !r.json.token) {
        return { ok: false, error: errCode(r, 'error'), message: errMessage(r, 'не удалось создать аккаунт') }
      }
      state.userId = r.json.userId
      state.nick = r.json.nick || v.nick
      state.encSalt = encSalt
      state.lastSynced = {}
      state.conflicts = []
      state.lastSyncAt = null
      lastSyncAt = null
      lastError = null
      syncState = 'idle'
      writeSecret({ v: 1, token: r.json.token, dataKey: bytesToBase64(dataKey) })
      saveStateQuiet()
      emitChange()
      await syncNow()
      return { ok: true, nick: state.nick, recoveryCode: formatRecoveryCode(recoveryCode) }
    } catch (err) {
      return accountFailure(err, 'не удалось создать аккаунт')
    }
  }

  async function login (nick, password) {
    try {
      const v = validateNick(nick)
      if (!v.ok) return { ok: false, error: 'bad_nick', message: v.error }
      await ensureLocalDirs()
      const deviceId = state.deviceId
      const deviceName = state.deviceName
      const r = await request('POST', '/api/auth/login', {
        body: { nick: v.nick, password, deviceId, deviceName }
      })
      if (r.status !== 200 || !r.json || !r.json.token) {
        return { ok: false, error: errCode(r, 'bad_credentials'), message: errMessage(r, 'неверный ник или пароль') }
      }
      const encSalt = r.json.encSalt
      let dataKey
      try {
        dataKey = await unwrapDataKeyWithPassword(password, encSalt, r.json.wrappedPw)
      } catch (_) {
        return { ok: false, error: 'bad_credentials', message: 'не удалось расшифровать ключ данных - проверьте пароль' }
      }
      if (!dataKey || dataKey.length !== 32) {
        return { ok: false, error: 'bad_credentials', message: 'не удалось расшифровать ключ данных - проверьте пароль' }
      }
      const prevUserId = state.userId
      const sameAccount = !!(prevUserId && prevUserId === r.json.userId)
      state.userId = r.json.userId
      state.nick = r.json.nick || v.nick
      state.encSalt = encSalt
      if (!sameAccount) {
        state.lastSynced = {}
        state.conflicts = []
        state.lastSyncAt = null
        lastSyncAt = null
      }
      lastError = null
      syncState = 'idle'
      writeSecret({ v: 1, token: r.json.token, dataKey: bytesToBase64(dataKey) })
      saveStateQuiet()
      emitChange()
      await syncNow()
      return { ok: true, nick: state.nick }
    } catch (err) {
      return accountFailure(err, 'не удалось войти')
    }
  }

  /* 2.34: вход по коду восстановления (POST /api/auth/recover/prepare, /api/auth/recover).
     recoverPrepare проверяет ник и код и отдаёт encSalt и wrappedRc.
     recover задаёт новый пароль и возвращает { ok, nick }; вход делает login(). */
  async function recoverPrepare (nick, code) {
    try {
      const v = validateNick(nick)
      if (!v.ok) return { ok: false, error: 'bad_nick', message: v.error }
      const norm = normalizeRecoveryCode(code)
      if (norm.length !== RECOVERY_LEN) return { ok: false, error: 'bad_recovery', message: 'код восстановления: 16 знаков' }
      const r = await request('POST', '/api/auth/recover/prepare', {
        body: { nick: v.nick, recoveryCode: norm }
      })
      if (r.status !== 200 || !r.json || !r.json.encSalt || !r.json.wrappedRc) {
        return { ok: false, error: errCode(r, 'bad_recovery'), message: errMessage(r, 'неверный ник или код восстановления') }
      }
      return { ok: true, encSalt: r.json.encSalt, wrappedRc: r.json.wrappedRc }
    } catch (err) {
      return accountFailure(err, 'не удалось проверить код восстановления')
    }
  }

  async function recover (nick, code, newPassword) {
    try {
      const v = validateNick(nick)
      if (!v.ok) return { ok: false, error: 'bad_nick', message: v.error }
      const norm = normalizeRecoveryCode(code)
      if (norm.length !== RECOVERY_LEN) return { ok: false, error: 'bad_recovery', message: 'код восстановления: 16 знаков' }
      const pv = validatePassword(newPassword)
      if (!pv.ok) return { ok: false, error: 'bad_password', message: pv.error }
      const prep = await request('POST', '/api/auth/recover/prepare', {
        body: { nick: v.nick, recoveryCode: norm }
      })
      if (prep.status !== 200 || !prep.json || !prep.json.encSalt || !prep.json.wrappedRc) {
        return { ok: false, error: errCode(prep, 'bad_recovery'), message: errMessage(prep, 'неверный ник или код восстановления') }
      }
      const encSalt = prep.json.encSalt
      let dataKey
      try {
        dataKey = await unwrapDataKeyWithRecovery(norm, encSalt, prep.json.wrappedRc)
      } catch (_) {
        return { ok: false, error: 'bad_recovery', message: 'неверный ник или код восстановления' }
      }
      if (!dataKey || dataKey.length !== 32) {
        return { ok: false, error: 'bad_recovery', message: 'неверный ник или код восстановления' }
      }
      const wrappedPw = await wrapDataKeyWithPassword(newPassword, encSalt, dataKey)
      const r = await request('POST', '/api/auth/recover', {
        body: {
          nick: v.nick,
          recoveryCode: norm,
          newPassword,
          wrappedPw,
          deviceId: state.deviceId,
          deviceName: state.deviceName
        }
      })
      if (r.status !== 200 || !r.json || !r.json.token) {
        return { ok: false, error: errCode(r, 'error'), message: errMessage(r, 'не удалось сменить пароль') }
      }
      return { ok: true, nick: r.json.nick || v.nick }
    } catch (err) {
      return accountFailure(err, 'не удалось войти по коду восстановления')
    }
  }

  async function logout () {
    try {
      const token = getToken()
      if (token) {
        try {
          const r = await request('POST', '/api/auth/logout', { token, timeoutMs: 5000 })
          void r
        } catch (_) {}
      }
      deleteSecret()
      state.conflicts = []
      state.nick = null
      syncState = 'idle'
      lastError = null
      saveStateQuiet()
      emitChange()
      return { ok: true }
    } catch (err) {
      deleteSecret()
      state.conflicts = []
      state.nick = null
      syncState = 'idle'
      saveStateQuiet()
      emitChange()
      return { ok: true }
    }
  }

  /* ── конфликты: список, просмотр, решение ── */

  async function conflicts () {
    if (!isLoggedIn()) return { ok: true, items: [] }
    const lib = await readLibrary()
    const items = []
    for (const c of state.conflicts) {
      const mapId = c.mapId || mapIdFromPath(c.path)
      let localAt = c.localAt || c.createdAt || 0
      const st = await statLocal(c.path)
      if (st && Number.isFinite(st.mtimeMs)) localAt = st.mtimeMs
      items.push({
        id: c.id,
        path: c.path,
        title: mapTitleFromLib(lib, mapId) || mapId || c.path,
        localAt,
        remoteAt: c.remoteAt,
        remoteDeviceName: c.remoteDeviceName
      })
    }
    return { ok: true, items }
  }

  async function conflictPreview (id) {
    try {
      if (!isLoggedIn()) return { ok: false, error: 'not_logged_in', message: 'нужен вход в аккаунт' }
      const c = state.conflicts.find(x => x.id === id)
      if (!c) return { ok: false, error: 'not_found', message: 'конфликт не найден' }
      if (!MAP_PATH_RE.test(c.path)) return { ok: false, error: 'bad_path', message: 'недопустимый путь карты' }
      const localText = await readLocalText(c.path)
      const st = await statLocal(c.path)
      if (localText === null) return { ok: false, error: 'not_found', message: 'локальный файл карты не найден' }
      let localData = null
      try { localData = JSON.parse(localText) } catch (_) { localData = null }
      const dl = await fetchRemotePlain(c.path, getToken(), { rev: c.remoteRev, updatedAt: c.remoteAt })
      let remoteData = null
      try { remoteData = JSON.parse(DEC.decode(dl.plain)) } catch (_) { remoteData = null }
      const lib = await readLibrary()
      const mapId = c.mapId || mapIdFromPath(c.path)
      const title = mapTitleFromLib(lib, mapId) || mapId || c.path
      return {
        ok: true,
        title,
        localData,
        remoteData,
        localAt: (st && Number.isFinite(st.mtimeMs)) ? st.mtimeMs : (c.localAt || c.createdAt || 0),
        remoteAt: c.remoteAt,
        remoteDeviceName: c.remoteDeviceName,
        names: pickConflictNames(lib, title)
      }
    } catch (err) {
      if (err && err.network) return { ok: false, error: 'offline', message: 'Нет связи с сервером синхронизации' }
      if (err && err.unauthorized) return { ok: false, error: 'unauthorized', message: 'нужен вход в аккаунт' }
      return { ok: false, error: 'error', message: String((err && err.message) || err) }
    }
  }

  async function resolve (id, choice) {
    try {
      if (choice !== 'local' && choice !== 'remote' && choice !== 'both') {
        return { ok: false, error: 'bad_choice', message: 'неверный выбор' }
      }
      if (!isLoggedIn()) return { ok: false, error: 'not_logged_in', message: 'нужен вход в аккаунт' }
      const c = state.conflicts.find(x => x.id === id)
      if (!c) return { ok: false, error: 'not_found', message: 'конфликт не найден' }
      const token = getToken()
      if (!MAP_PATH_RE.test(c.path)) return { ok: false, error: 'bad_path', message: 'недопустимый путь карты' }
      const localText = await readLocalText(c.path)
      if (localText === null) return { ok: false, error: 'not_found', message: 'локальный файл карты не найден' }
      const localBuf = ENC.encode(localText)
      const localSha = await sha256Hex(localBuf)
      const lib = await readLibrary()
      const mapId = c.mapId || mapIdFromPath(c.path)
      const title = mapTitleFromLib(lib, mapId) || mapId || c.path
      const names = pickConflictNames(lib, title)
      const nowMs = nowFn()

      // Серверная версия нужна и для корзины, и для «Оставить обе».
      const dl = await fetchRemotePlain(c.path, token, { rev: c.remoteRev, updatedAt: c.remoteAt })
      const remoteBuf = dl.plain
      const remoteSha = await sha256Hex(remoteBuf)
      if (dl.rev && dl.rev !== c.remoteRev) {
        c.remoteRev = dl.rev
        if (dl.updatedAt) c.remoteAt = dl.updatedAt
        saveStateQuiet()
        return { ok: false, error: 'conflict', message: 'карта на сервере успела измениться - попробуйте снова' }
      }

      if (choice === 'remote') {
        // Поверх локального - серверная версия; локальную - в корзину.
        await writeLocalBytes(c.path, remoteBuf)
        await putMapToTrash(lib, title, localBuf, nowMs)
        const entry = ensureMapEntry(lib, mapId, title, nowMs)
        entry.updated = nowMs
        await writeLibrary(lib)
        if (!state.lastSynced || typeof state.lastSynced !== 'object') state.lastSynced = {}
        state.lastSynced[c.path] = { rev: dl.rev || c.remoteRev, sha: remoteSha }
        state.conflicts = state.conflicts.filter(x => x.id !== id)
        saveStateQuiet()
        emitChange()
        await syncNow()
        return { ok: true }
      }

      if (choice === 'local') {
        const put = await putFile(c.path, localBuf, c.remoteRev, token)
        if (put.conflict) {
          refreshConflict(c, put.server)
          saveStateQuiet()
          return { ok: false, error: 'conflict', message: 'карта на сервере успела измениться - попробуйте снова' }
        }
        if (!put.ok) return { ok: false, error: put.error || 'error', message: put.message || 'не удалось загрузить карту' }
        // Проигравшую (серверную) версию - в корзину.
        await putMapToTrash(lib, title, remoteBuf, nowMs)
        await writeLibrary(lib)
        if (!state.lastSynced || typeof state.lastSynced !== 'object') state.lastSynced = {}
        state.lastSynced[c.path] = { rev: put.rev, sha: localSha }
        state.conflicts = state.conflicts.filter(x => x.id !== id)
        saveStateQuiet()
        emitChange()
        await syncNow()
        return { ok: true }
      }

      // choice === 'both': оригинал с локальной версией получает имя «<title> 1»,
      // новая карта с серверной версией - «<title> 2».
      const putOrig = await putFile(c.path, localBuf, c.remoteRev, token)
      if (putOrig.conflict) {
        refreshConflict(c, putOrig.server)
        saveStateQuiet()
        return { ok: false, error: 'conflict', message: 'карта на сервере успела измениться - попробуйте снова' }
      }
      if (!putOrig.ok) return { ok: false, error: putOrig.error || 'error', message: putOrig.message || 'не удалось загрузить карту' }
      const newId = await makeNewMapId(lib)
      const newPath = 'maps/' + newId + '.mindsheet'
      const putNew = await putFile(newPath, remoteBuf, 0, token)
      if (putNew.conflict) {
        c.remoteRev = putOrig.rev
        saveStateQuiet()
        return { ok: false, error: 'conflict', message: 'не удалось создать вторую карту - попробуйте снова' }
      }
      if (!putNew.ok) {
        // Оригинал уже на сервере; вторую карту догрузит следующий цикл.
        lastError = putNew.message || 'вторая карта не загружена'
      }
      await writeLocalBytes(newPath, remoteBuf)
      const orig = ensureMapEntry(lib, mapId, title, nowMs)
      orig.title = names.local
      orig.updated = nowMs
      lib.maps.push({
        id: newId,
        title: names.remote,
        created: nowMs,
        updated: nowMs,
        deleted: null,
        folderId: null
      })
      await writeLibrary(lib)
      if (!state.lastSynced || typeof state.lastSynced !== 'object') state.lastSynced = {}
      state.lastSynced[c.path] = { rev: putOrig.rev, sha: localSha }
      if (putNew.ok) state.lastSynced[newPath] = { rev: putNew.rev, sha: remoteSha }
      state.conflicts = state.conflicts.filter(x => x.id !== id)
      saveStateQuiet()
      emitChange()
      await syncNow()
      return { ok: true }
    } catch (err) {
      if (err && err.network) return { ok: false, error: 'offline', message: 'Нет связи с сервером синхронизации' }
      if (err && err.unauthorized) return { ok: false, error: 'unauthorized', message: 'нужен вход в аккаунт' }
      return { ok: false, error: 'error', message: String((err && err.message) || err) }
    }
  }

  /* ── инициализация ── */

  state = loadState()
  secret = readSecret()
  lastSyncAt = state.lastSyncAt || null
  saveStateQuiet()
  ensureLocalDirs().catch(() => {})

  const api = {
    status,
    register,
    login,
    recoverPrepare,
    recover,
    logout,
    now: syncNow,
    conflicts,
    conflictPreview,
    resolve,
    onChanged
  }

  shell.sync = api
  window.prismShell.sync = api

  start()
})()
