// MindSheet v2.24 — хранилище для ИИ-чата: чтение карт, индекс, session.json,
// запись закрытых карт (замок, mtime, снимок, атомарная запись), токены.
//
// Правила:
//   • адресация — только id карты и id листа; никаких путей к файлам;
//   • открытая карта читается живым снимком страницы (router.snapshot()),
//     закрытая — lib.preloadMap → lib.load (файл maps/<id>.mindsheet или .xnote);
//   • открытая карта НЕ пишется файлом: только execCommand на странице
//     (иначе автосохранение затрёт правку, а ⌘Z её не отменит);
//   • ошибки не летят исключением: {ok:false, error:{code, message}}.
//
// Коды ошибок — как в плане 2.24 §1.1: not_found, ambiguous, invalid, refused,
// too_big, need_confirm, conflict, busy, corrupt, timeout, not_supported.

import * as lib from './library.js'
import {
  LIMITS, countNodes, countMapNodes, rootOfSheet, sheetById, sheetsOf, validateMap
} from './map-core.js'

const LIMITS_MAX_BYTES = LIMITS.MAX_MAP_BYTES

/* ── ошибки ─────────────────────────────────────────────────── */

export function fail (code, message) {
  return { ok: false, error: { code: String(code || 'invalid'), message: String(message || 'ошибка') } }
}

export function isFail (value) {
  return !!(value && value.ok === false && value.error)
}

/* ── окружение ──────────────────────────────────────────────── */

function fsApi () {
  return (typeof window !== 'undefined' && window.prismShell && window.prismShell.fs) || null
}

export function hasFs () {
  return !!fsApi()
}

/** Есть ли файловое хранилище (приложение) — иначе браузер и localStorage. */
export function fileMode () {
  return typeof lib.hasFileStore === 'function' && lib.hasFileStore()
}

/* ── индекс библиотеки ──────────────────────────────────────── */

/** Все карты библиотеки (без корзины), свежие сверху. */
export function listMaps () {
  try {
    return lib.listActive()
  } catch (_) {
    return []
  }
}

export function getMap (id) {
  try {
    return lib.get(String(id || '')) || null
  } catch (_) {
    return null
  }
}

export function listFolders () {
  try {
    return lib.listFolders()
  } catch (_) {
    return []
  }
}

export function listTrash () {
  try {
    return lib.listTrash()
  } catch (_) {
    return []
  }
}

/* ── чтение карты ───────────────────────────────────────────── */

/* Кэш счётчиков: id → {updated, sheets, nodes}. Файл читается один раз на
   версию карты — list_maps не должен перечитывать 12 карт на каждый вызов. */
const countCache = new Map()

/**
 * Прочитать карту целиком.
 * @param {string} mapId
 * @param {object} [opts] { liveData } — данные открытой карты (router.snapshot())
 * @returns {Promise<{ok:true, map:object, data:object, file:string|null, source:'open'|'file', trash:boolean}>}
 */
export async function readMapFile (mapId, opts = {}) {
  const id = String(mapId == null ? '' : mapId).trim()
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return fail('invalid', 'неверный id карты')
  const map = getMap(id)
  if (!map) return fail('not_found', 'карта ' + id + ' не найдена')
  const trash = !!map.deleted

  if (!trash && opts.liveData && typeof opts.liveData === 'object') {
    return { ok: true, map, data: opts.liveData, file: null, source: 'open', trash: false }
  }

  let data = null
  try {
    if (fileMode()) {
      await lib.preloadMap(id)
      data = lib.load(id)
    } else {
      data = lib.load(id)
    }
  } catch (err) {
    return fail('corrupt', 'карта не читается: ' + String((err && err.message) || err))
  }
  if (!data) {
    return fail('corrupt', 'файл карты «' + (map.title || id) + '» не найден или пуст')
  }
  return { ok: true, map, data, file: null, source: 'file', trash }
}

/** Сколько листов и тем в карте (по данным). */
export function countsOf (data) {
  return { sheets: sheetsOf(data).length, nodes: countMapNodes(data) }
}

/**
 * Все карты библиотеки с числами для list_maps.
 * @param {object} [opts] { includeTrash, folderId, openId, liveData }
 * @returns {Promise<{ok:true, maps:Array, folders:Array, trash?:Array}>}
 */
export async function listMapsFull (opts = {}) {
  const openId = opts.openId == null ? '' : String(opts.openId)
  const folderFilter = opts.folderId == null || opts.folderId === '' ? null : String(opts.folderId)
  const folderById = new Map(listFolders().map(f => [f.id, f]))
  const out = []

  for (const map of listMaps()) {
    if (folderFilter && map.folderId !== folderFilter) continue
    let counts = null
    const cached = countCache.get(map.id)
    if (cached && cached.updated === map.updated) {
      counts = cached
    } else {
      const r = await readMapFile(map.id, { liveData: map.id === openId ? opts.liveData : null })
      if (r.ok) {
        counts = Object.assign(countsOf(r.data), { updated: map.updated })
        /* 0 листов/тем у битого файла — тоже число, не повод падать */
        countCache.set(map.id, counts)
      }
    }
    const folder = map.folderId ? folderById.get(map.folderId) : null
    out.push({
      id: map.id,
      title: map.title || 'Без названия',
      folderId: map.folderId || null,
      folderTitle: folder ? folder.title : null,
      updated: map.updated || map.created || 0,
      sheets: counts ? counts.sheets : 0,
      nodes: counts ? counts.nodes : 0,
      open: !!openId && map.id === openId
    })
  }
  out.sort((a, b) => (b.updated || 0) - (a.updated || 0))

  const folders = listFolders().map(f => ({
    id: f.id,
    title: f.title || 'Папка',
    count: out.filter(m => m.folderId === f.id).length + listMaps().filter(m => m.folderId === f.id && !out.some(x => x.id === m.id)).length
  }))

  const result = { ok: true, maps: out, folders }
  if (opts.includeTrash) {
    result.trash = listTrash().map(m => ({
      id: m.id,
      title: m.title || 'Без названия',
      deleted: m.deleted || 0,
      daysLeft: (() => {
        try { return lib.daysLeft(m) } catch (_) { return 0 }
      })()
    }))
  }
  return result
}

/** Сбросить кэш счётчиков (нужно после правки карты — заход B). */
export function invalidateCounts (mapId) {
  if (mapId == null) countCache.clear()
  else countCache.delete(String(mapId))
}

/* ── session.json: кто и что открыл ─────────────────────────────
   Пишет страница: при входе в карту, смене листа, выходе в обзор и
   heartbeat раз в 5 с. Жив, если моложе 15 с. Нужен MCP, чтобы не писать
   открытую карту, и get_state из MCP. Страница свой файл не читает:
   она знает состояние из router. */

export const SESSION_FILE = 'session.json'
export const SESSION_TTL_MS = 15000
export const SESSION_BEAT_MS = 5000

export async function readSession () {
  const api = fsApi()
  if (!api || typeof api.read !== 'function') return null
  try {
    const r = await api.read(SESSION_FILE)
    if (!r || !r.ok) return null
    const parsed = JSON.parse(r.text)
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch (_) {
    return null
  }
}

/** Живая ли запись сессии (моложе 15 с). */
export function sessionAlive (session, now = Date.now()) {
  if (!session || typeof session !== 'object') return false
  const ts = Number(session.ts) || 0
  return ts > 0 && now - ts < SESSION_TTL_MS
}

/** Записать session.json целиком. */
export async function writeSession (patch) {
  const api = fsApi()
  if (!api || typeof api.write !== 'function') return false
  const runId = (patch && patch.runId) || (writeSession.runId || '')
  const payload = {
    runId,
    screen: (patch && patch.screen) || 'browser',
    mapId: (patch && patch.mapId) || null,
    sheetId: (patch && patch.sheetId) || null,
    ts: Date.now()
  }
  try {
    const r = await api.write(SESSION_FILE, JSON.stringify(payload))
    return !!(r && r.ok)
  } catch (_) {
    return false
  }
}

/** Обзор: карта закрыта. */
export function clearSession () {
  return writeSession({ screen: 'browser', mapId: null, sheetId: null })
}

/** Открыта ли карта по свежему session.json (для проверок busy в заходе B). */
export async function sessionMapId () {
  const s = await readSession()
  if (!sessionAlive(s)) return null
  return s.mapId ? String(s.mapId) : null
}

/* ══════════════════════════════════════════════════════════════
   2.24 (B): запись карты — замок, mtime, снимок, атомарная запись
   ══════════════════════════════════════════════════════════════
   Правило (план §2.3): карту, которая НЕ открыта в редакторе, можно править
   файлом. Открытую — только через страницу (execCommand), иначе автосохранение
   затрёт правку своим snapshot(), ⌘Z её не отменит, а движок перерисует модель.

   Порядок: проверка «не открыта» → замок locks/<id>.lock → stat+read+parse →
   validateMap → mutate в памяти → validateMap → размер → снимок истории ДО
   записи → перепроверка (карта не открылась, mtime не сменился) → атомарная
   запись (main: tmp+rename) → чтение обратно и сверка → индекс/кэш/миниатюры.
   Любая ошибка оставляет файл прежним и возвращает {ok:false, error:{code}}. */

export const LOCK_TTL_MS = 5000
export const LOCK_TRIES = 3
export const LOCK_WAIT_MS = 100
export const TOKEN_TTL_MS = 120000
export const SNAPSHOT_MIN_GAP_MS = 2000

function sleep (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Байты UTF-8 без Buffer (страница). */
export function byteLen (text) {
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(text)).length
  } catch (_) {}
  return unescape(encodeURIComponent(String(text))).length
}

/** id карты, открытой в этом окне (в обзоре — null). */
export function openMapId () {
  try {
    const r = window.__router
    if (r && typeof r.state === 'function') return r.state().currentId || null
  } catch (_) {}
  try {
    const m = String(location.hash || '').match(/^#\/map\/(.+)$/)
    return m ? decodeURIComponent(m[1]) : null
  } catch (_) {}
  return null
}

function lockPath (mapId) {
  return 'locks/' + String(mapId) + '.lock'
}

/**
 * Взять замок карты. Занят и моложе 5 с → 3 попытки по 100 мс, затем busy.
 * Старше 5 с — замок протух (упавший писатель), снимаем и берём заново.
 */
export async function takeLock (mapId, owner = 'page') {
  const api = fsApi()
  if (!api || typeof api.createExclusive !== 'function') return { ok: true, noLock: true }
  await api.ensure('locks')
  for (let i = 0; i < LOCK_TRIES; i++) {
    const r = await api.createExclusive(lockPath(mapId), JSON.stringify({ owner, ts: Date.now() }))
    if (r && r.ok) return { ok: true }
    let ts = 0
    try {
      const cur = await api.read(lockPath(mapId))
      if (cur && cur.ok) ts = Number(JSON.parse(cur.text).ts) || 0
    } catch (_) {}
    if (!ts || Date.now() - ts > LOCK_TTL_MS) {
      try { await api.remove(lockPath(mapId)) } catch (_) {}
      continue
    }
    await sleep(LOCK_WAIT_MS)
  }
  return fail('busy', 'Карта занята другой записью — попробуйте ещё раз через секунду')
}

export async function dropLock (mapId) {
  const api = fsApi()
  if (!api || typeof api.remove !== 'function') return
  try { await api.remove(lockPath(mapId)) } catch (_) {}
}

/**
 * Файл карты на диске: сначала maps/<id>.mindsheet, потом старый .xnote.
 * @returns {Promise<{rel:string, size:number, mtimeMs:number}|null>}
 */
export async function mapFilePath (mapId, dir = 'maps') {
  const api = fsApi()
  if (!api || typeof api.stat !== 'function') return null
  for (const ext of ['mindsheet', 'xnote']) {
    const rel = dir + '/' + mapId + '.' + ext
    const st = await api.stat(rel)
    if (st && st.ok && st.isFile !== false) return { rel, size: Number(st.size) || 0, mtimeMs: Number(st.mtimeMs) || 0 }
  }
  return null
}

/** Сырой текст файла карты (для снимка перед удалением и для чтения). */
export async function readMapText (mapId, dir = 'maps') {
  const api = fsApi()
  if (!api) return fail('not_supported', 'нужно приложение — в браузере карты в файлах не лежат')
  const info = await mapFilePath(mapId, dir)
  if (!info) return fail('corrupt', 'файл карты ' + mapId + ' не найден')
  const r = await api.read(info.rel)
  if (!r || !r.ok) return fail('corrupt', 'файл карты не читается: ' + ((r && r.error) || ''))
  return { ok: true, file: info.rel, text: String(r.text || ''), info }
}

/* ── снимок истории ─────────────────────────────────────────── */

const lastSnapshotAt = new Map()

/**
 * Снимок версии ДО правки (это и есть «⌘Z» для закрытой карты).
 * Не чаще одного в 2 с на карту: массовая правка и пакет не должны забить
 * историю (план §7 R7), а по одному снимку на ход достаточно.
 */
export async function snapshotBeforeWrite (mapId, text, force = false) {
  const api = fsApi()
  if (!api) return { ok: false, error: 'нет файлового хранилища' }
  const last = lastSnapshotAt.get(String(mapId)) || 0
  if (!force && Date.now() - last < SNAPSHOT_MIN_GAP_MS) return { ok: true, skipped: true }
  try {
    const history = await import('./history.js')
    const res = await history.saveSnapshot(mapId, text)
    if (res && res.ok) {
      lastSnapshotAt.set(String(mapId), Date.now())
      return { ok: true, name: res.name }
    }
    return { ok: false, error: (res && res.error) || 'снимок не записан' }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

/** Сбросить кэши после записи: миниатюра и обзор. */
async function afterWrite (mapId) {
  try {
    const thumbnails = await import('./thumbnails.js')
    thumbnails.dropCache(String(mapId))
  } catch (_) {}
  try {
    const browser = await import('./browser.js')
    if (browser && typeof browser.render === 'function') browser.render()
  } catch (_) {}
}

/**
 * Записать закрытую карту: mutate(data) правит объект в памяти.
 * @param {string} mapId
 * @param {(data:object, ctx:{map:object,text:string}) => any} mutate
 * @param {{snapshot?:boolean, snapshotRequired?:boolean, force?:boolean}} [opts]
 * @returns {Promise<{ok:true, data, snapshot, bytes} | {ok:false, error:{code,message}}>}
 */
export async function writeClosedMap (mapId, mutate, opts = {}) {
  const id = String(mapId == null ? '' : mapId)
  if (!id) return fail('invalid', 'нужен mapId')
  const map = getMap(id)
  if (!map) return fail('not_found', 'Карта не найдена (id ' + id + ')')
  if (map.deleted) return fail('not_found', 'Карта «' + (map.title || id) + '» в корзине — восстановите её в обзоре')
  if (!fileMode()) return fail('not_supported', 'В браузере карты не пишутся — откройте приложение MindSheet')

  /* 1. карта открыта в этом окне — файл не трогаем */
  if (String(openMapId() || '') === id) {
    return fail('busy', 'Карта «' + (map.title || id) + '» открыта в приложении — правьте её из чата')
  }
  /* карта открыта в другом окне/процессе: session.json свежий */
  const live = await sessionMapId()
  if (live && String(live) === id) {
    return fail('busy', 'Карта «' + (map.title || id) + '» открыта в приложении — закройте её или правьте из чата')
  }

  const lock = await takeLock(id)
  if (!lock.ok) return lock

  try {
    const info = await mapFilePath(id, 'maps')
    if (!info) return fail('corrupt', 'файл карты «' + (map.title || id) + '» не найден')
    const api = fsApi()
    const read = await api.read(info.rel)
    if (!read || !read.ok) return fail('corrupt', 'файл карты не читается: ' + ((read && read.error) || ''))
    const text = String(read.text || '')
    let data = null
    try { data = JSON.parse(text) } catch (_) {
      return fail('corrupt', 'файл карты «' + (map.title || id) + '» повреждён (не JSON) — не трогаю')
    }
    const before = validateMap(data)
    if (!before.ok) return before

    let mutated = null
    try {
      mutated = await mutate(data, { map, text })
    } catch (err) {
      return fail('invalid', 'правка не удалась: ' + String((err && err.message) || err))
    }
    if (isFail(mutated)) return mutated

    const after = validateMap(data)
    if (!after.ok) return after
    const outText = JSON.stringify(data)
    const bytes = byteLen(outText)
    if (bytes > LIMITS_MAX_BYTES) {
      return fail('too_big', 'карта станет больше 20 МБ — правка не выполнена')
    }

    /* 6. снимок ДО записи */
    let snap = { ok: true, skipped: true }
    if (opts.snapshot !== false) {
      snap = await snapshotBeforeWrite(id, text, opts.force === true)
      if (!snap.ok) {
        if (opts.snapshotRequired) {
          return fail('refused', 'Не удалось сохранить снимок версии — правка отменена, файл не тронут')
        }
      }
    }

    /* 7. карта могла открыться, файл — измениться, пока мы читали */
    if (String(openMapId() || '') === id) {
      return fail('busy', 'Карта открылась во время правки — попробуйте из чата на странице')
    }
    const liveNow = await sessionMapId()
    if (liveNow && String(liveNow) === id) {
      return fail('busy', 'Карта открылась во время правки — закройте её и повторите')
    }
    const st2 = await api.stat(info.rel)
    if (!st2 || !st2.ok) return fail('conflict', 'Файл карты пропал во время правки — перечитайте и повторите')
    if (Math.abs((Number(st2.mtimeMs) || 0) - info.mtimeMs) > 1 || (Number(st2.size) || 0) !== info.size) {
      return fail('conflict', 'Файл карты изменился с момента чтения — перечитайте и повторите')
    }

    const w = await api.write(info.rel, outText)
    if (!w || !w.ok) return fail('busy', 'Файл не записан: ' + ((w && w.error) || 'неизвестная ошибка'))

    /* 8. читаем обратно: обрезанная/битая запись не должна остаться незамеченной */
    const back = await api.read(info.rel)
    let same = false
    if (back && back.ok) {
      try { same = JSON.stringify(JSON.parse(back.text)) === outText } catch (_) { same = false }
    }
    if (!same) {
      try { await api.write(info.rel, text) } catch (_) {}
      return fail('conflict', 'Запись не совпала после чтения — вернул прежнюю версию файла')
    }

    /* 9. индекс, кэш данных, миниатюра, обзор */
    await lib.touch(id)
    lib.invalidate(id)
    invalidateCounts(id)
    await afterWrite(id)

    return {
      ok: true,
      data,
      summary: (mutated && mutated.summary) || '',
      changes: (mutated && mutated.changes) || null,
      snapshot: snap && snap.name ? snap.name : null,
      snapshotSkipped: !!(snap && snap.skipped),
      bytes,
      addedUids: after.addedUids || 0
    }
  } finally {
    await dropLock(id)
  }
}

/* ── одноразовые токены подтверждения ───────────────────────────
   Токен живёт в памяти страницы, привязан к (вид операции, карта, updated,
   хэш аргументов), умирает через 120 с и одноразовый. Модель не может
   «подтвердить сама»: без токена удаление возвращает need_confirm. */

const tokens = new Map()

/** Устойчивый хэш аргументов (без самого confirm). */
export function argsHash (args) {
  let src = ''
  try {
    const copy = Object.assign({}, args || {})
    delete copy.confirm
    src = JSON.stringify(copy, Object.keys(copy).sort())
  } catch (_) { src = String(args) }
  let h = 5381
  for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/**
 * Выдать токен подтверждения.
 * @param {string} kind delete_map|delete_sheet|delete_topic|purge_map
 * @param {string} mapId
 * @param {string[]} parts — что ещё входит в привязку (sheetId/uid/updated)
 * @param {object} args — аргументы вызова (хэшируются без confirm)
 */
export function issueToken (kind, mapId, parts, args) {
  const now = Date.now()
  for (const [key, val] of tokens) if (val.exp <= now) tokens.delete(key)
  const token = 'c_' + Math.random().toString(36).slice(2, 8)
  const key = [kind, mapId, (parts || []).join('/'), argsHash(args)].join('|')
  tokens.set(token, { key, exp: now + TOKEN_TTL_MS, used: false })
  return { token, expires: Math.round(TOKEN_TTL_MS / 1000) }
}

/**
 * Проверить и погасить токен.
 * @returns {{ok:true}|{ok:false, error:{code,message}}}
 */
export function consumeToken (token, kind, mapId, parts, args) {
  const key = [kind, mapId, (parts || []).join('/'), argsHash(args)].join('|')
  const t = String(token || '')
  const found = tokens.get(t)
  if (!found) return fail('need_confirm', 'Подтверждение не найдено или уже использовано — спросите пользователя заново')
  if (found.used) {
    tokens.delete(t)
    return fail('need_confirm', 'Подтверждение уже использовано — спросите пользователя заново')
  }
  if (found.exp <= Date.now()) {
    tokens.delete(t)
    return fail('need_confirm', 'Подтверждение истекло (120 с) — спросите пользователя заново')
  }
  if (found.key !== key) {
    return fail('need_confirm', 'Подтверждение относится к другим аргументам — спросите пользователя заново')
  }
  found.used = true
  tokens.delete(t)
  return { ok: true }
}

/** Сколько живых токенов (для проверок). */
export function tokenCount () {
  let n = 0
  const now = Date.now()
  for (const [, v] of tokens) if (!v.used && v.exp > now) n++
  return n
}

/* ── удобные обёртки чтения ─────────────────────────────────── */

/**
 * Дерево листа карты по id (или активного листа).
 * @returns {Promise<{ok:true, map, sheet, root, path}>} | ошибка
 */
export async function readSheet (mapId, sheetId, opts = {}) {
  const r = await readMapFile(mapId, opts)
  if (!r.ok) return r
  const sheet = sheetById(r.data, sheetId)
  if (!sheet) {
    return fail('not_found', sheetId
      ? 'лист ' + sheetId + ' не найден в карте «' + (r.map.title || mapId) + '»'
      : 'в карте «' + (r.map.title || mapId) + '» нет листов')
  }
  const root = rootOfSheet(sheet)
  if (!root) return fail('corrupt', 'у листа «' + (sheet.title || sheetId) + '» нет дерева')
  return { ok: true, map: r.map, data: r.data, sheet, root, source: r.source }
}

/** Число тем в листе. */
export function sheetCount (sheet) {
  return countNodes(rootOfSheet(sheet))
}

export default {
  fail,
  isFail,
  hasFs,
  fileMode,
  listMaps,
  getMap,
  listFolders,
  listTrash,
  readMapFile,
  countsOf,
  listMapsFull,
  invalidateCounts,
  readSession,
  sessionAlive,
  writeSession,
  clearSession,
  sessionMapId,
  readSheet,
  sheetCount,
  /* 2.24 (B): запись закрытой карты, замки, снимок, токены */
  takeLock,
  dropLock,
  mapFilePath,
  readMapText,
  snapshotBeforeWrite,
  writeClosedMap,
  openMapId,
  byteLen,
  argsHash,
  issueToken,
  consumeToken,
  tokenCount,
  SESSION_FILE,
  SESSION_TTL_MS,
  SESSION_BEAT_MS,
  LOCK_TTL_MS,
  TOKEN_TTL_MS
}
