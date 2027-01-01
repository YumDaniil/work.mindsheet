// MindSheet 3.1.1 — перенос карт и листов между картами.
//
// 1) «Скопировать как лист» (меню карты в обзоре): карта целиком (все листы)
//    кладётся в буфер — sessionStorage['mindsheet.transfer'].
// 2) «Вставить из карты «X»» (меню листа в другой карте): копии листов встают
//    после активного листа, имя — «<лист> (Из карты «X»)»; занятое имя — « (2)»…
// 3) «Сделать из листа карту» (меню листа): новая карта с копией этого листа,
//    лист в исходной карте остаётся.

import * as lib from './library.js'
import { makeId } from './sheets.js'

export const TRANSFER_KEY = 'mindsheet.transfer'
const MAX_TITLE = 48

let cached // undefined — ещё не читали; null — буфер пуст

function readBuf() {
  if (cached !== undefined) return cached
  let b = null
  try {
    b = JSON.parse(sessionStorage.getItem(TRANSFER_KEY) || 'null')
  } catch (_) {
    b = null
  }
  cached = b && Array.isArray(b.sheets) && b.sheets.length ? b : null
  return cached
}

/* Что в буфере: { mapId, title, count } или null. */
export function getTransfer() {
  const b = readBuf()
  return b ? { mapId: b.mapId, title: b.title, count: b.sheets.length } : null
}

export function clearTransfer() {
  cached = null
  try {
    sessionStorage.removeItem(TRANSFER_KEY)
  } catch (_) {}
}

/* 1 лист · 2 листа · 5 листов */
export function sheetsWord(n) {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return 'лист'
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'листа'
  return 'листов'
}

/* Карта → буфер: все её листы (глубокая копия). null — если карта пуста/не найдена. */
export async function copyMapAsSheets(mapId) {
  const map = lib.get(mapId)
  if (!map || map.deleted) return null
  try {
    await lib.preloadMap(mapId)
  } catch (_) {}
  const data = lib.load(mapId)
  if (!data || !Array.isArray(data.sheets) || !data.sheets.length) return null
  const sheets = []
  data.sheets.forEach(s => {
    if (!s || !s.data || !s.data.root) return
    sheets.push({ title: String(s.title || 'Лист'), data: JSON.parse(JSON.stringify(s.data)) })
  })
  if (!sheets.length) return null
  const buf = { mapId: String(mapId), title: String(map.title || 'Карта'), sheets, at: Date.now() }
  cached = buf
  try {
    sessionStorage.setItem(TRANSFER_KEY, JSON.stringify(buf))
  } catch (_) {}
  return { title: buf.title, count: sheets.length, word: sheetsWord(sheets.length) }
}

/* Буфер → карта (SheetManager sm, карта mapId). В ту же карту нельзя. */
export function pasteTransferInto(sm, mapId) {
  const buf = readBuf()
  if (!sm) return { ok: false, error: 'Редактор не готов' }
  if (!buf) return { ok: false, error: 'Буфер пуст' }
  if (String(buf.mapId) === String(mapId)) return { ok: false, error: 'Это та же карта' }
  if (typeof sm.pasteSheets !== 'function') return { ok: false, error: 'Вставка недоступна' }
  const added = sm.pasteSheets(buf.sheets, buf.title)
  if (!added || !added.length) return { ok: false, error: 'Не удалось вставить' }
  return { ok: true, added: added.length, word: sheetsWord(added.length), source: buf.title }
}

/* Лист → новая карта (копия; исходный лист остаётся на месте).
   Возвращает { id, title } новой карты или null. */
export function sheetToMap(sheet) {
  if (!sheet || !sheet.data || !sheet.data.root) return null
  let name = String(sheet.title || 'Карта').trim()
  name = name.replace(/\s*\(\d+\)\s*$/, '').trim()
  name = name.replace(/\s*\(Из карты «[^»]*»\)\s*$/, '').trim()
  if (!name) name = 'Карта'
  const copy = JSON.parse(JSON.stringify(sheet.data))
  const sid = makeId()
  const data = {
    app: 'MindSheet',
    version: 2,
    activeSheetId: sid,
    sheets: [{ id: sid, title: name.slice(0, MAX_TITLE), data: copy }]
  }
  try {
    const map = lib.create(name.slice(0, 64), { data })
    return { id: map.id, title: map.title || name }
  } catch (_) {
    return null
  }
}
