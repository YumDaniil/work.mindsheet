// MindSheet v2.16 — библиотека карт (ПЛАН-v2.8 §3).
//
//   localStorage['mindsheet.library'] = {
//     version: 2,
//     folders: [{ id, title, created }],
//     maps: [{ id, title, created, updated, deleted, folderId, data }]
//   }
//
// 1.10 (§3): папки — один уровень вложенности, folderId: null = «без папки».
// Миграция v1 → v2: добавляются folders: [] и folderId: null у каждой карты.
//
// `data` — ровно та структура, что раньше лежала в
// localStorage['mindsheet.sheets'] ({app, version:2, activeSheetId, sheets:[{id,title,data}]}),
// поэтому sheets.js читает и пишет её без переделок: библиотека лишь оборачивает.
//
// Корзина (§6): remove() ставит deleted = Date.now(); purgeExpired() стирает всё,
// что пролежало дольше TRASH_DAYS (ровно 30 суток).

export const LIB_KEY = 'mindsheet.library'

/* ─────────────────────────────────────────────────────────────
   1.15 (§3 этап 2): файловое хранилище.
   В приложении (Electron) карты лежат файлами:
     maps/<id>.mindsheet, trash/<id>.mindsheet, library.json
   Через window.prismShell.fs (preload → main). В обычном браузере
   (проверка страницы без сборки) работает прежний localStorage.
   ───────────────────────────────────────────────────────────── */

/** Есть ли файловое хранилище (приложение), или это браузер. */
export function hasFileStore() {
  return !!(typeof window !== 'undefined' && window.prismShell &&
    window.prismShell.fs && typeof window.prismShell.fs.read === 'function')
}

let fileReady = false
/* Индекс библиотеки в файловом режиме: читается один раз (async), дальше
   loadLib() отдаёт его синхронно — как раньше отдавал localStorage. */
let fileLib = null
/* Готовность индекса. Без объявления здесь 'libReady = true' — в ESM (строгий
   режим) бросило бы ReferenceError и initFileStore() упал бы целиком
   (ПЛАН-v2 §2.2: без хранилища окно захвата и библиотека не работают). */
let libReady = false

/** Однократная подготовка: папки + миграция из localStorage. */
export async function initFileStore() {
  if (!hasFileStore() || fileReady) return fileReady
  const api = window.prismShell.fs
  try {
    await api.ensure('maps')
    await api.ensure('trash')
    const probe = await api.read('library.json')
    if (probe && probe.ok) {
      // индекс уже есть на диске — дальше работаем с ним
      try {
        const parsed = JSON.parse(probe.text)
        if (parsed && Array.isArray(parsed.maps)) {
          fileLib = parsed
          libReady = true
          fileReady = true
          return true
        }
      } catch (_) {}
    }
    if (!probe || !probe.ok) {
      // библиотеки на диске нет — переносим из localStorage (не удаляя его)
      const legacy = localStorage.getItem(LIB_KEY)
      const lib = legacy ? JSON.parse(legacy) : emptyLib()
      for (const m of lib.maps || []) {
        if (m && m.data) {
          const dir = m.deleted ? 'trash' : 'maps'
          await api.write(dir + '/' + m.id + '.mindsheet', JSON.stringify(m.data))
        }
      }
      const index = {
        version: LIB_VERSION,
        folders: lib.folders || [],
        maps: (lib.maps || []).map(m => {
          const { data, ...rest } = m
          return rest
        })
      }
      await api.write('library.json', JSON.stringify(index, null, 2))
      fileLib = index
    }
    libReady = true
    fileReady = true
  } catch (err) {
    console.warn('[MindSheet] файловое хранилище недоступно:', err && err.message)
  }
  return fileReady
}

/** 2.32: перечитать library.json с диска. После синхронизации список карт
    на диске меняется (карты приходят с других устройств), а в памяти
    остаётся прежний. Возвращает true, если индекс действительно изменился. */
export async function reloadFileLib () {
  if (!hasFileStore()) return false
  try {
    const r = await window.prismShell.fs.read('library.json')
    if (!r || !r.ok) return false
    const parsed = JSON.parse(r.text)
    if (!parsed || !Array.isArray(parsed.maps)) return false
    const maps = parsed.maps.filter(m => m && m.id && typeof m === 'object')
    const next = migrateShape(parsed, maps)
    if (fileLib && JSON.stringify(next) === JSON.stringify(fileLib)) return false
    fileLib = next
    return true
  } catch (_) { return false }
}

/** Чтение карты с диска (синхронно нельзя — запоминаем в кэш). */
const dataCache = new Map()

/* 2.15: карты, созданные до переименования, лежат с расширением .xnote.
   Новые пишем как .mindsheet, а читаем/переносим оба расширения. */
export const MAP_EXT = ['mindsheet', 'xnote']

async function readMapAny(id, dir) {
  const api = window.prismShell.fs
  for (const ext of MAP_EXT) {
    const r = await api.read(dir + '/' + id + '.' + ext)
    if (r && r.ok) return r
  }
  return null
}

async function moveMapAny(id, from, to) {
  const api = window.prismShell.fs
  for (const ext of MAP_EXT) {
    try {
      const r = await api.move(from + '/' + id + '.' + ext, to + '/' + id + '.' + ext)
      if (r && r.ok) return true
    } catch (_) {}
  }
  return false
}

async function removeMapAny(id, dir) {
  const api = window.prismShell.fs
  for (const ext of MAP_EXT) {
    try { await api.remove(dir + '/' + id + '.' + ext) } catch (_) {}
  }
}

/** Листинг файлов карт в папке: принимает и .mindsheet, и старые .xnote. */
export async function listMapFiles(dir = 'maps') {
  if (!hasFileStore()) return []
  try {
    const r = await window.prismShell.fs.list(dir)
    if (!r || !r.ok) return []
    return (r.files || []).filter(n => MAP_EXT.some(ext => n.endsWith('.' + ext)))
  } catch (_) {
    return []
  }
}

export async function preloadMap(id) {
  if (!hasFileStore()) return
  const dir = (get(id) || {}).deleted ? 'trash' : 'maps'
  const r = await readMapAny(id, dir)
  if (r && r.ok) {
    try { dataCache.set(id, JSON.parse(r.text)) } catch (_) {}
  }
}

async function readFileMap(id) {
  if (dataCache.has(id)) return dataCache.get(id)
  await preloadMap(id)
  return dataCache.get(id) || null
}

async function writeFileMap(id, data) {
  const api = window.prismShell.fs
  const dir = (get(id) || {}).deleted ? 'trash' : 'maps'
  dataCache.set(id, data)
  await api.write(dir + '/' + id + '.mindsheet', JSON.stringify(data))
}

export const LEGACY_KEY = 'mindsheet.sheets'
export const LIB_VERSION = 2
export const TRASH_DAYS = 30
const DAY_MS = 86400 * 1000
const MAX_TITLE = 64

/* ── хранилище целиком ─────────────────────────────── */

function emptyLib() {
  return { version: LIB_VERSION, folders: [], maps: [] }
}

function read() {
  /* 1.15: в приложении индекс живёт в файле library.json; поля карт (data)
     в нём нет — данные каждой карты отдельный файл maps/<id>.mindsheet. */
  if (hasFileStore()) return fileLib ? JSON.parse(JSON.stringify(fileLib)) : emptyLib()
  let raw = null
  try {
    raw = localStorage.getItem(LIB_KEY)
  } catch (_) {
    return emptyLib()
  }
  if (!raw) return null // «библиотеки ещё нет» — повод для миграции
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || !Array.isArray(parsed.maps)) return emptyLib()
    // карта без id/даты — мусор, в список не пускаем
    const maps = parsed.maps.filter(m => m && m.id && typeof m === 'object')
    return migrateShape(parsed, maps)
  } catch (_) {
    return emptyLib()
  }
}

/* 1.10 (§3, R6): библиотека v1 → v2.
   Папки: folders: [], у каждой карты folderId: null. Папка, на которую
   ссылается card.folderId, но которой нет в списке, считается удалённой. */
function migrateShape(parsed, maps) {
  const folders = Array.isArray(parsed.folders)
    ? parsed.folders.filter(f => f && f.id && typeof f === 'object')
        .map(f => ({ id: f.id, title: String(f.title || 'Папка').slice(0, MAX_TITLE), created: f.created || Date.now() }))
    : []
  const known = new Set(folders.map(f => f.id))
  const out = maps.map(m => ({
    ...m,
    folderId: typeof m.folderId === 'string' && known.has(m.folderId) ? m.folderId : null
  }))
  return { version: LIB_VERSION, folders, maps: out }
}

function write(lib) {
  if (hasFileStore()) {
    const payload = { version: LIB_VERSION, folders: lib.folders || [], maps: lib.maps || [] }
    fileLib = JSON.parse(JSON.stringify(payload))
    try {
      window.prismShell.fs.write('library.json', JSON.stringify(payload, null, 2)).catch(() => {})
      return true
    } catch (err) {
      console.warn('[MindSheet] индекс библиотеки не записан:', err && err.message)
      return false
    }
  }
  try {
    localStorage.setItem(LIB_KEY, JSON.stringify({
      version: LIB_VERSION,
      folders: lib.folders || [],
      maps: lib.maps || []
    }))
    return true
  } catch (err) {
    // R4: переполнение localStorage — не теряем молча
    console.warn('[MindSheet] библиотека не записана:', err && err.message)
    return false
  }
}

function byUpdatedDesc(a, b) {
  return (b.updated || 0) - (a.updated || 0)
}

function find(lib, id) {
  return lib.maps.find(m => m.id === id) || null
}

/* ── id и пустая карта ─────────────────────────────── */

let seq = 0
export function makeMapId() {
  seq = (seq + 1) % 1296
  return (
    'm_' +
    Date.now().toString(36).slice(-6) +
    Math.random().toString(36).slice(2, 5) +
    seq.toString(36).padStart(2, '0')
  )
}

/* Имя листа карты + id листа: формат листов тот же, что читает sheets.js. */
function sheetIdSuffix(i) {
  return 'k' + i.toString(36) + Math.random().toString(36).slice(2, 5)
}

/* Пустая карта (§3.2 create): один лист, корень = название карты. */
export function blankMapData(title, scheme) {
  const text = String(title || 'Без названия')
  const id = 's_' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5) +
    sheetIdSuffix(0)
  return {
    app: 'MindSheet',
    version: 2,
    activeSheetId: id,
    sheets: [
      {
        id,
        title: text,
        data: {
          layout: 'logicalStructure',
          root: { data: { text }, children: [] },
          theme: { template: 'default', config: null },
          view: null,
          // 1.9: схема, в которой карта создана — миниатюре нужны цвета ветвей
          scheme: scheme === 'dark' ? 'dark' : 'light'
        }
      }
    ]
  }
}

/* Уникальное название «Карта», «Карта 2», … по уже занятым. */
function uniqueTitle(lib, base) {
  const taken = new Set(lib.maps.filter(m => !m.deleted).map(m => m.title))
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(base + ' ' + n)) n++
  return base + ' ' + n
}

function cleanTitle(t, fallback) {
  const v = String(t == null ? '' : t).replace(/\s+/g, ' ').trim()
  return (v || fallback).slice(0, MAX_TITLE)
}

/* ── миграция (§3.3) ───────────────────────────────── */

/**
 * Если библиотеки ещё нет, а старый ключ 'mindsheet.sheets' есть —
 * создаём карту «Моя карта» с теми же листами. Старый ключ НЕ удаляем (R3).
 * @returns {{ migrated: boolean, id?: string }}
 */
export function migrate() {
  const existing = read()
  if (existing) return { migrated: false }

  let legacy = null
  try {
    const raw = localStorage.getItem(LEGACY_KEY)
    if (raw) legacy = JSON.parse(raw)
  } catch (_) {
    legacy = null
  }

  const lib = emptyLib()
  if (legacy && Array.isArray(legacy.sheets) && legacy.sheets.length) {
    const now = Date.now()
    const id = makeMapId()
    lib.maps.push({
      id,
      title: 'Моя карта',
      created: now,
      updated: now,
      deleted: null,
      folderId: null,
      data: {
        app: 'MindSheet',
        version: 2,
        activeSheetId: legacy.activeSheetId || (legacy.sheets[0] && legacy.sheets[0].id) || null,
        sheets: legacy.sheets.map(s => ({ id: s.id, title: s.title, data: s.data })),
        // схема для миниатюры — та, что стоит у пользователя сейчас
        scheme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
      }
    })
    write(lib)
    return { migrated: true, id }
  }

  // старого ключа нет — просто пустая библиотека (карт ноль → пустое состояние §4.6)
  write(lib)
  return { migrated: false }
}

/* Корень data корректен для sheets.js/движка? */
function dataOk(data) {
  return !!(
    data &&
    Array.isArray(data.sheets) &&
    data.sheets.length &&
    data.sheets.every(
      s => s && s.id && s.data && s.data.root && s.data.root.data &&
        typeof s.data.root.data.text === 'string'
    )
  )
}

/* ── чтение (публичный API §3.2) ───────────────────── */

export function loadLib() {
  return read() || emptyLib()
}

export function get(id) {
  const lib = loadLib()
  return find(lib, id)
}

export function listActive() {
  return loadLib().maps.filter(m => !m.deleted).sort(byUpdatedDesc)
}

export function listRecent(n = 20) {
  return listActive().slice(0, Math.max(0, n | 0))
}

export function listTrash() {
  return loadLib()
    .maps.filter(m => !!m.deleted)
    .sort((a, b) => (b.deleted || 0) - (a.deleted || 0))
}

export function stats() {
  const lib = loadLib()
  const active = lib.maps.filter(m => !m.deleted).length
  const trash = lib.maps.length - active
  return { active, recent: active, trash, total: lib.maps.length }
}

/* ── запись ────────────────────────────────────────── */

export function create(title, opts = {}) {
  const lib = loadLib()
  const name = uniqueTitle(lib, cleanTitle(title, 'Карта'))
  const now = Date.now()
  const folderId = typeof opts.folderId === 'string' && lib.folders.some(f => f.id === opts.folderId)
    ? opts.folderId
    : null
  const map = {
    id: makeMapId(),
    title: name,
    created: now,
    updated: now,
    deleted: null,
    folderId,
    data: dataOk(opts.data)
      ? opts.data
      : blankMapData(name, opts.scheme || document.documentElement.dataset.theme)
  }
  /* 1.15: в приложении карта сразу становится файлом maps/<id>.mindsheet */
  if (hasFileStore()) {
    const payload = JSON.parse(JSON.stringify(map))
    const { data, ...index } = payload
    writeFileMap(index.id, data).catch(() => {})
    lib.maps.unshift(index)
    write(lib)
    return payload
  }
  lib.maps.unshift(map)
  write(lib)
  return JSON.parse(JSON.stringify(map))
}

/** data карты (или null, если карты нет). Возвращает копию — правки идут через save. */
export function load(id) {
  if (hasFileStore()) {
    const cached = dataCache.get(id)
    return cached ? JSON.parse(JSON.stringify(cached)) : null
  }
  const map = get(id)
  return map && map.data ? JSON.parse(JSON.stringify(map.data)) : null
}

export function save (id, data) {
  if (!dataOk(data)) return false
  const lib = loadLib()
  const map = find(lib, id)
  if (!map) return false
  /* 1.15: в приложении данные карты — отдельный файл, в индексе их нет */
  if (hasFileStore()) {
    writeFileMap(id, data).catch(() => {})
    map.updated = Date.now()
    /* 2.22 (F1): имя карты не переписываем именем активного листа —
       map.title меняется только явным переименованием в обзоре (rename). */
    return write(lib)
  }
  map.data = data
  map.updated = Date.now()
  /* 2.22 (F1): имя карты ≠ имя активного листа. Раньше здесь map.title
     перезаписывался именем активного листа и затирал переименование из обзора. */
  return write(lib)
}

/* ── 2.24 (B): честная запись для ИИ-чата ─────────────────────
   save() намеренно «выстрелил и забыл»: редактор рисует и не ждёт диск. Но
   инструменту ИИ нужно знать, записалось ли на самом деле (иначе «добавил
   тему» врёт). Здесь те же шаги, но с ожиданием и без исключений. */

/** Записать library.json и дождаться ответа. `libArg` — уже изменённая копия. */
export async function flushLib (libArg) {
  if (!hasFileStore()) return { ok: true }
  /* 2.24: аргумент обязателен для touch()/saveMap(): без него flushLib
     перечитывал индекс и терял свежий map.updated (миниатюры не обновлялись) */
  const lib = libArg || loadLib()
  const payload = { version: LIB_VERSION, folders: lib.folders || [], maps: lib.maps || [] }
  fileLib = JSON.parse(JSON.stringify(payload))
  try {
    const r = await window.prismShell.fs.write('library.json', JSON.stringify(payload, null, 2))
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'не записан' }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

/**
 * Сохранить данные карты и дождаться записи файла и индекса.
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
export async function saveMap (id, data) {
  if (!dataOk(data)) return { ok: false, error: 'данные карты неполные' }
  const lib = loadLib()
  const map = find(lib, id)
  if (!map) return { ok: false, error: 'карта не найдена' }
  if (!hasFileStore()) {
    map.data = data
    map.updated = Date.now()
    write(lib)
    return { ok: true }
  }
  const dir = map.deleted ? 'trash' : 'maps'
  try {
    const r = await window.prismShell.fs.write(dir + '/' + id + '.mindsheet', JSON.stringify(data))
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'файл не записан' }
    dataCache.set(id, JSON.parse(JSON.stringify(data)))
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
  map.updated = Date.now()
  const w = await flushLib(lib)
  return w.ok ? { ok: true } : { ok: false, error: w.error }
}

/** Отметить карту изменённой (updated) и дождаться индекса — для миниатюр. */
export async function touch (id) {
  const lib = loadLib()
  const map = find(lib, id)
  if (!map) return { ok: false, error: 'карта не найдена' }
  map.updated = Date.now()
  return flushLib(lib)
}

/** Сбросить кэш данных карты: после внешней записи load() обязан читать файл. */
export function invalidate (id) {
  dataCache.delete(String(id))
}

export function rename(id, title) {
  const lib = loadLib()
  const map = find(lib, id)
  if (!map) return false
  map.title = cleanTitle(title, map.title)
  map.updated = Date.now()
  return write(lib)
}

export function remove(id) {
  const lib = loadLib()
  const map = find(lib, id)
  if (!map || map.deleted) return false
  map.deleted = Date.now()
  /* 1.15: файл переезжает в trash/, а не удаляется */
  if (hasFileStore()) {
    moveMapAny(id, 'maps', 'trash').catch(() => {})
  }
  return write(lib)
}

/* ── папки (1.10, §3) — один уровень, папка не вкладывается в папку ── */

let folderSeq = 0
export function makeFolderId() {
  folderSeq = (folderSeq + 1) % 1296
  return 'f_' + Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 5) +
    folderSeq.toString(36).padStart(2, '0')
}

export function listFolders() {
  return loadLib().folders.slice().sort((a, b) => (a.created || 0) - (b.created || 0))
}

export function getFolder(id) {
  return loadLib().folders.find(f => f.id === id) || null
}

/** Новая папка в конце списка. Возвращает копию {id, title, created}. */
export function createFolder(title) {
  const lib = loadLib()
  const taken = new Set(lib.folders.map(f => f.title))
  let name = cleanTitle(title, 'Новая папка')
  if (taken.has(name)) {
    let n = 2
    while (taken.has(name + ' ' + n)) n++
    name = name + ' ' + n
  }
  const folder = { id: makeFolderId(), title: name, created: Date.now() }
  lib.folders.push(folder)
  write(lib)
  return JSON.parse(JSON.stringify(folder))
}

export function renameFolder(id, title) {
  const lib = loadLib()
  const folder = lib.folders.find(f => f.id === id)
  if (!folder) return false
  folder.title = cleanTitle(title, folder.title)
  return write(lib)
}

/** Удалить папку. Карты НЕ удаляются — переезжают в «Без папки» (§3.3). */
export function removeFolder(id) {
  const lib = loadLib()
  const before = lib.folders.length
  lib.folders = lib.folders.filter(f => f.id !== id)
  if (lib.folders.length === before) return false
  lib.maps.forEach(m => {
    if (m.folderId === id) m.folderId = null
  })
  return write(lib)
}

/** Переместить карту в папку (folderId === null — «Без папки»). */
export function moveToFolder(mapId, folderId) {
  const lib = loadLib()
  const map = find(lib, mapId)
  if (!map) return false
  const target = folderId == null ? null
    : (lib.folders.some(f => f.id === folderId) ? folderId : null)
  map.folderId = target
  return write(lib)
}

/** Карты папки (без корзины), свежие сверху. id === null — «Без папки». */
export function listByFolder(id) {
  const want = id == null ? null : id
  return loadLib()
    .maps
    .filter(m => !m.deleted && (m.folderId || null) === want)
    .sort(byUpdatedDesc)
}

/** Сколько активных карт в папке — для счётчика в сайдбаре. */
export function folderCount(id) {
  return listByFolder(id).length
}

export function restore(id) {
  const lib = loadLib()
  const map = find(lib, id)
  if (!map || !map.deleted) return false
  map.deleted = null
  map.updated = Date.now()
  if (hasFileStore()) {
    moveMapAny(id, 'trash', 'maps').catch(() => {})
  }
  return write(lib)
}

export function purge(id) {
  const lib = loadLib()
  const before = lib.maps.length
  lib.maps = lib.maps.filter(m => m.id !== id)
  if (lib.maps.length === before) return false
  if (hasFileStore()) {
    removeMapAny(id, 'trash').catch(() => {})
    removeMapAny(id, 'maps').catch(() => {})
    dataCache.delete(id)
  }
  return write(lib)
}

/** Стереть всю корзину (§6.2 «Очистить корзину»). Возвращает число удалённых. */
export function purgeAll() {
  const lib = loadLib()
  const before = lib.maps.length
  lib.maps = lib.maps.filter(m => !m.deleted)
  const n = before - lib.maps.length
  if (n) write(lib)
  return n
}

/** Сколько дней карте осталось лежать в корзине (0 — сегодня последний день). */
export function daysLeft(map, now = Date.now()) {
  if (!map || !map.deleted) return TRASH_DAYS
  const passed = Math.floor((now - map.deleted) / DAY_MS)
  return Math.max(0, TRASH_DAYS - passed)
}

/** §3.4/§6.3: удалить всё, что лежит в корзине дольше 30 суток. Порог — ровно 30 дней. */
export function purgeExpired(now = Date.now()) {
  const cutoff = now - TRASH_DAYS * DAY_MS
  const lib = loadLib()
  const before = lib.maps.length
  lib.maps = lib.maps.filter(m => !m.deleted || m.deleted > cutoff)
  const n = before - lib.maps.length
  if (n) write(lib)
  return n
}

/* ── поиск (§4.5) ──────────────────────────────────── */
/* Текст всех тем карты — для живого поиска (nodeText в карточках не нужен,
   здесь только плоский текст всех листов). */
export function mapText(map) {
  const data = map && (map.data || dataCache.get(map.id))
  if (!data || !Array.isArray(data.sheets)) return ''
  const out = []
  const walk = node => {
    if (!node) return
    const d = node.data || {}
    const t = typeof d.text === 'string' ? d.text : ''
    if (t) out.push(t.replace(/<[^>]*>/g, ' '))
    ;(node.children || []).forEach(walk)
  }
  data.sheets.forEach(s => walk(s && s.data && s.data.root))
  return out.join(' ')
}

export default {
  hasFileStore,
  initFileStore,
  reloadFileLib,
  preloadMap,
  listMapFiles,
  LIB_KEY,
  LEGACY_KEY,
  TRASH_DAYS,
  makeMapId,
  blankMapData,
  migrate,
  loadLib,
  get,
  listActive,
  listRecent,
  listTrash,
  stats,
  create,
  load,
  save,
  /* 2.24 (B): запись с ожиданием — для инструментов ИИ */
  saveMap,
  flushLib,
  touch,
  invalidate,
  rename,
  remove,
  restore,
  purge,
  purgeAll,
  daysLeft,
  purgeExpired,
  mapText,
  makeFolderId,
  listFolders,
  getFolder,
  createFolder,
  renameFolder,
  removeFolder,
  moveToFolder,
  listByFolder,
  folderCount
}