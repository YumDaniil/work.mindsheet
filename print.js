// MindSheet v2.23 — печать карты (P1).
//
// Печатаем НЕ текущий DOM (там шапка, рейл, док и панели), а отдельный
// печатный слой #print-layer: заголовок + снимок всей карты одной картинкой.
// Снимок берём у движка: doExport.svg(title, false) — data:URL всего полотна
// с фоном (не зависит от камеры, масштаба и размера окна). Если SVG не собрался
// (foreignObject где-то не отрисовался) — запасной путь doExport.png.
//
// print.css прячет на экране #print-layer и под @media print скрывает всё,
// кроме него: body > * { display:none }, body > #print-layer { display:block }.
//
// Публичный API:
//   window.__print = initPrint(mm, { toast })
//   .prepare(title) → { ok, mode:'svg'|'png', width, height, bytes, error }
//   .print(title, { dryRun }) → prepare + window.print() (dryRun — без диалога)
//   window.__prism.io.preparePrint / .print — те же функции (мост меню ⌘P)
//
// ВАЖНО: в smoke и на скрытом стенде вызывать только prepare() — window.print()
// открывает системный диалог и блокирует прогон (ПЛАН-v2.23 §10).

import { dataUrlToBytes } from './formats.js'

const LAYER_ID = 'print-layer'

let mm = null
let toast = () => {}
let layer = null
let imgEl = null
let titleEl = null
let last = null
let afterprintBound = false

function ensureLayer () {
  if (layer && layer.isConnected) return layer
  layer = document.getElementById(LAYER_ID)
  if (!layer) {
    layer = document.createElement('div')
    layer.id = LAYER_ID
    layer.setAttribute('aria-hidden', 'true')
    layer.innerHTML =
      '<div class="print-head">' +
        '<span class="print-title"></span>' +
        '<span class="print-brand">MindSheet</span>' +
      '</div>' +
      '<img alt="Карта">'
    document.body.appendChild(layer)
  }
  imgEl = layer.querySelector('img')
  titleEl = layer.querySelector('.print-title')
  return layer
}

/** Снимок карты одной картинкой: SVG, при ошибке — PNG. */
async function grabImage (title) {
  const name = String(title || 'MindSheet')
  let mode = 'svg'
  let dataUrl = ''
  let error = ''
  try {
    dataUrl = await mm.doExport.svg(name, false)
    if (!dataUrl || !/^data:image\/svg/i.test(String(dataUrl))) {
      throw new Error('SVG-снимок пуст')
    }
  } catch (err) {
    error = String((err && err.message) || err)
    mode = 'png'
    dataUrl = ''
    try {
      dataUrl = await mm.doExport.png(name, false)
      if (!dataUrl || !/^data:image\/png/i.test(String(dataUrl))) throw new Error('PNG-снимок пуст')
    } catch (err2) {
      return { ok: false, mode, dataUrl: '', bytes: 0, error: error + ' · ' + String((err2 && err2.message) || err2) }
    }
  }
  let bytes = 0
  try { bytes = dataUrlToBytes(dataUrl).byteLength } catch (_) {}
  return { ok: true, mode, dataUrl, bytes, error }
}

/** Ждём, пока <img> с data:URL реально станет картинкой (длина/высота). */
function waitImage (img) {
  return new Promise(resolve => {
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      clearTimeout(timer)
      img.onload = null
      img.onerror = null
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), 5000)
    img.onload = () => finish(true)
    img.onerror = () => finish(false)
    try {
      if (typeof img.decode === 'function') {
        img.decode().then(() => finish(true)).catch(() => finish(false))
      }
    } catch (_) {}
    if (img.complete && img.naturalWidth > 0) finish(true)
  })
}

/**
 * Готовит печатный слой (без вызова диалога печати).
 * Возвращает { ok, mode, width, height, bytes, title, error }.
 */
export async function preparePrint (map, title) {
  mm = map || mm
  if (!mm || typeof mm.doExport !== 'object' && typeof mm.doExport !== 'function') {
    return { ok: false, mode: '', width: 0, height: 0, bytes: 0, error: 'движок не готов' }
  }
  try {
    const box = ensureLayer()
    const shot = await grabImage(title)
    if (!shot.ok) {
      last = { ok: false, mode: shot.mode, width: 0, height: 0, bytes: 0, error: shot.error }
      return last
    }
    box.hidden = false
    if (titleEl) titleEl.textContent = String(title || '')
    imgEl.alt = String(title || 'Карта')
    imgEl.src = shot.dataUrl
    const loaded = await waitImage(imgEl)
    const width = imgEl.naturalWidth || 0
    const height = imgEl.naturalHeight || 0
    last = {
      ok: loaded && width > 0,
      mode: shot.mode,
      width,
      height,
      bytes: shot.bytes,
      title: String(title || ''),
      error: loaded ? '' : 'картинка не отрисовалась'
    }
    return last
  } catch (err) {
    last = { ok: false, mode: '', width: 0, height: 0, bytes: 0, error: String((err && err.message) || err) }
    return last
  }
}

function hideLayer () {
  if (layer) layer.hidden = true
}

/** Печать: готовим слой и зовём системный диалог (dryRun — только слой). */
export async function printMap (map, title, opts = {}) {
  const res = await preparePrint(map || mm, title)
  if (!res.ok) {
    toast('Печать не удалась: ' + (res.error || 'нет снимка карты'))
    hideLayer()
    return res
  }
  if (!afterprintBound) {
    afterprintBound = true
    window.addEventListener('afterprint', hideLayer)
  }
  if (opts.dryRun) return res
  setTimeout(() => {
    try { window.print() } catch (err) { toast('Печать не удалась: ' + err.message) }
  }, 50)
  return res
}

export function initPrint (map, opts = {}) {
  mm = map
  toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  last = null
  bindAfterPrint()
  const api = {
    prepare: title => preparePrint(mm, title),
    print: (title, o) => printMap(mm, title, o || {}),
    last: () => last,
    hide: hideLayer,
    layer: () => document.getElementById(LAYER_ID)
  }
  window.__print = api
  return api
}

function bindAfterPrint () {
  if (afterprintBound) return
  afterprintBound = true
  window.addEventListener('afterprint', hideLayer)
}

export default initPrint
