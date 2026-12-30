// MindSheet v1.1 — форматы (этап 3).
//
//   .mindsheet  — свой JSON со всеми листами: {app, version, sheets:[{id,title,data}], activeSheetId}
//             (канон — ПЛАН-v1.1.md §3.3/§3.4; тот же ключ лежит в localStorage, см. sheets.js)
//   OPML    — OPML 2.0: ветка верхнего уровня на лист, `text` = имя листа, вложенные outline — узлы
//             (порт OPMLCodec из macOS/v0.10/Sources/MindSheet/Formats.swift:217-368)
//   .xmind  — ZIP (STORE, без сжатия) с content.json + manifest.json + [Content_Types].xml
//             (порт XMindCodec.exportArchive + ZipArchive.make, Formats.swift:397-454, 656-727);
//             читаем через плагин движка: SimpleMindMapBundle.default.xmind.parseXmindFile.
//
// Портёр вендор: здесь только публичные API — MindMap.getData(true)/setFullData и плагин .xmind.
// Проверка из консоли: window.__formats.circle('mindsheet' | 'opml' | 'xmind').

import { makeId } from './sheets.js'
/* 2.8: старые .mindsheet несут картинку ключом в imgMap — разворачиваем в data:URL. */
import { packForSave } from './paste.js'

/* ─────────────────────────────────────────────────────────────
   0. Мелочи: экранирование, имя файла, скачивание, чтение файла
   ───────────────────────────────────────────────────────────── */

/* Экранирование для XML-атрибута — 1:1 с XMLText.escape (Formats.swift:13-34). */
export function xmlEscape(s) {
  let out = ''
  for (const ch of String(s == null ? '' : s)) {
    switch (ch) {
      case '&': out += '&amp;'; break
      case '<': out += '&lt;'; break
      case '>': out += '&gt;'; break
      case '"': out += '&quot;'; break
      case "'": out += '&apos;'; break
      case '\n': out += '&#10;'; break
      case '\r': out += '&#13;'; break
      case '\t': out += '&#9;'; break
      default:
        // управляющие символы в XML 1.0 недопустимы — выбрасываем
        if (ch.codePointAt(0) >= 0x20) out += ch
    }
  }
  return out
}

/* Имя файла без запрещённых символов; кириллица сохраняется (FileNames.safe, Formats.swift:39-47). */
export function safeFileName(raw) {
  const cleaned = String(raw || '')
    .replace(/[^\p{L}\p{N}\- ]+/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return (cleaned || 'mindsheet').slice(0, 80)
}

/* Скачивание через Blob + URL.createObjectURL (задача §3). */
export function download(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // revoke откладываем: Safari успевает начать загрузку только после кадра
  setTimeout(() => URL.revokeObjectURL(url), 4000)
  return url
}

/* 2.17: данные движка (doExport.svg / doExport.md) возвращаются как data:URL
   (FileReader.readAsDataURL внутри движка). Разбираем их сами — надёжнее, чем
   гадать, Blob это или строка. */
export function dataUrlToBytes(dataUrl) {
  const s = String(dataUrl == null ? '' : dataUrl)
  const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(s)
  if (!m) return new TextEncoder().encode(s)
  if (m[2]) {
    const bin = atob(m[3])
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  return new TextEncoder().encode(decodeURIComponent(m[3]))
}

export function dataUrlToText(dataUrl) {
  return new TextDecoder('utf-8').decode(dataUrlToBytes(dataUrl))
}

export function dataUrlToBlob(dataUrl, fallbackType) {
  const s = String(dataUrl == null ? '' : dataUrl)
  const m = /^data:([^;,]*)/.exec(s)
  const type = (m && m[1]) || fallbackType || 'application/octet-stream'
  return new Blob([dataUrlToBytes(s)], { type })
}

/* Чтение выбранного файла как ArrayBuffer (FileReader). */
export function readFileBuffer(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(fr.result)
    fr.onerror = () => reject(fr.error || new Error('FileReader'))
    fr.readAsArrayBuffer(file)
  })
}

/* Текст из буфера: UTF-8, без BOM. */
function bufferToText(buf) {
  let view = new Uint8Array(buf)
  if (view[0] === 0xEF && view[1] === 0xBB && view[2] === 0xBF) view = view.subarray(3)
  return new TextDecoder('utf-8').decode(view)
}

/* ─────────────────────────────────────────────────────────────
   1. Дерево узлов движка
   ───────────────────────────────────────────────────────────── */

/* Текст узла — ПРОСТОЙ, без HTML.
   С плагином RichText движок держит в data.text HTML ('<p>Проекты</p>'); OPML,
   .xmind и имя листа должны получать чистый текст — движок сам делает то же
   (innerHTML → textContent) перед импортом. BUG движка: RichText на импорте
   делает data.text.replace → падает на null, поэтому здесь всегда строка. */
export function nodeText(node) {
  const t = node && node.data ? node.data.text : undefined
  if (typeof t !== 'string') return t == null ? '' : String(t)
  if (t.indexOf('<') === -1) return t
  const holder = document.createElement('div')
  holder.innerHTML = t
  /* 2.19 (3.5): формула KaTeX в rich-text — это <span class="ql-formula"
     data-value="…">; для OPML/xmind/имени листа отдаём её как $latex$,
     а не «кашу» из текста-заглушки. */
  try {
    const formulas = holder.querySelectorAll('.ql-formula')
    if (formulas.length) {
      formulas.forEach(f => {
        const val = f.getAttribute('data-value') || f.textContent || ''
        f.replaceWith('$' + val + '$')
      })
    }
  } catch (_) {}
  return holder.textContent || ''
}

function countNodes(root) {
  let n = 0
  const walk = node => { n++; (node.children || []).forEach(walk) }
  if (root) walk(root)
  return n
}

function depthOf(root) {
  if (!root) return 0
  const kids = root.children || []
  if (!kids.length) return 1
  return 1 + Math.max(...kids.map(depthOf))
}

/* Привести любой корень к безопасному виду: текст строка, children массив, uid есть.
   2.19 (№ 47): keepRichText — НЕ перезаписывать data.text через nodeText():
   nodeText() вырезает HTML, а вместе с ним <span class="ql-formula"> и
   rich-text разметку. Для .mindsheet текст уже готов (строка/HTML) — его
   оставляем как есть; OPML/xmind по-прежнему получают простой текст. */
function normalizeRoot(root, opts = {}) {
  const keepRichText = !!(opts && opts.keepRichText)
  const walk = node => {
    node.data = node.data && typeof node.data === 'object' ? node.data : {}
    if (keepRichText) {
      if (typeof node.data.text !== 'string') node.data.text = nodeText(node)
    } else {
      node.data.text = nodeText(node)
    }
    if (!node.data.uid) node.data.uid = uid()
    node.children = Array.isArray(node.children) ? node.children.filter(Boolean) : []
    node.children.forEach(walk)
  }
  const copy = root && root.data ? root : { data: { text: 'Без названия' }, children: [] }
  walk(copy)
  return copy
}

let uidSeq = 0
export function uid() {
  uidSeq++
  return (
    'x' +
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 8) +
    uidSeq.toString(36)
  )
}

/* Ферма-лист для .mindsheet/OPML: data должен быть {layout, root, theme, view}. */
function normalizeSheetData(data, title, opts = {}) {
  if (data && data.root) {
    // 2.8: imgMap → data:URL в узле, imgMap из данных убирается
    const packed = packForSave({ layout: data.layout, root: data.root, theme: data.theme, view: data.view })
    return {
      layout: data.layout || 'logicalStructure',
      root: normalizeRoot(packed.root, opts),
      theme: data.theme || null, // null → движок оставит свою тему оболочки
      view: data.view || null
    }
  }
  // старый плоский вид: сам корень или {data:{root}}
  const root = data && data.data && !data.root ? data : null
  return {
    layout: 'mindMap',
    root: normalizeRoot(root || { data: { text: title || 'Лист' }, children: [] }),
    theme: null,
    view: null
  }
}

/* ─────────────────────────────────────────────────────────────
   2. .mindsheet
   ───────────────────────────────────────────────────────────── */

export const MINDSHEET_VERSION = 1

/* Снимок всех листов → строка .mindsheet. sheets — из SheetManager (уже со снимком активного). */
export function exportMindSheetString(snapshot, mapName) {
  const sheets = (snapshot.sheets || []).map(s => ({
    id: s.id,
    title: s.title,
    data: { layout: s.data.layout || 'mindMap', root: s.data.root, theme: s.data.theme || null, view: s.data.view || null }
  }))
  const doc = {
    app: 'MindSheet',
    version: MINDSHEET_VERSION,
    exportedAt: new Date().toISOString(),
    name: mapName || (sheets[0] && sheets[0].title) || 'MindSheet',
    activeSheetId: snapshot.activeSheetId,
    sheets
  }
  return JSON.stringify(doc, null, 2)
}

/**
 * Разбор .mindsheet. Принимает:
 *   • наш v2/v1:   {sheets:[{id,title,data}], activeSheetId}
 *   • старый веб:  {sheets:[{id,title,root}]}      (v0.1 app.js:1032 — плоско, без data)
 *   • macOS:       {sheet:{title,root}} или {sheet:{name,root}}
 *   • голый лист:  {layout, root, theme, view} (getData(true) или экспорт движка)
 * @returns {{sheets:[{title,data}], activeSheetId?:string, name?:string, accepted:string}}
 */
export function parseMindSheet(text) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch (err) {
    throw new Error('.mindsheet: это не JSON (' + err.message + ')')
  }
  if (!doc || typeof doc !== 'object') throw new Error('.mindsheet: пустой документ')

  /* 2.15: свои файлы пишем как MindSheet, но старые Prism XNote читаем.
     Чужой app не отвергаем — структура важнее имени. */
  const APP_NAMES = ['MindSheet', 'Prism XNote']
  const foreignApp = typeof doc.app === 'string' && doc.app && !APP_NAMES.includes(doc.app)
    ? doc.app
    : null

  let accepted = 'mindsheet-v' + (doc.version || '?') + (foreignApp ? ' · app:' + foreignApp : '')
  let list = null

  if (Array.isArray(doc.sheets) && doc.sheets.length) {
    list = doc.sheets
  } else if (doc.sheet && typeof doc.sheet === 'object') {
    list = [doc.sheet]
    accepted = 'mindsheet-single-sheet'
  } else if (doc.root) {
    list = [{ title: doc.name || nodeText(doc.root), data: doc }]
    accepted = 'mindsheet-bare-root'
  } else if (Array.isArray(doc)) {
    list = doc // массив листов, как content.json xmind
    accepted = 'mindsheet-array'
  }

  if (!list || !list.length) throw new Error('.mindsheet: нет ни одного листа (sheets отсутствует)')

  const sheets = []
  list.forEach((s, i) => {
    if (!s || typeof s !== 'object') return
    const title = String(s.title || s.name || (s.root ? nodeText(s.root) : '') || 'Лист ' + (i + 1))
    let data = s.data
    if (!data && s.root) data = { layout: s.layout, root: s.root, theme: s.theme, view: s.view }
    if (!data && s.sheet) data = { layout: s.layout, root: s.sheet.root, theme: s.theme, view: s.view }
    // 2.19 (№ 47): импорт .mindsheet сохраняет rich-text и формулы KaTeX
    const norm = normalizeSheetData(data, title, { keepRichText: true })
    // пустой лист (нет текста ни в корне, ни в детях) — пропускаем, кроме первого
    if (sheets.length && countNodes(norm.root) === 1 && !nodeText(norm.root)) return
    sheets.push({ title, data: norm })
  })

  if (!sheets.length) throw new Error('.mindsheet: листы есть, но ни у одного нет корня')
  return {
    sheets,
    activeSheetId: doc.activeSheetId,
    name: doc.name || sheets[0].title,
    accepted
  }
}

/* ─────────────────────────────────────────────────────────────
   3. OPML 2.0  (порт OPMLCodec, Formats.swift:217-368)
   ───────────────────────────────────────────────────────────── */

function opmlNode(node, depth) {
  const pad = '  '.repeat(depth)
  const d = node.data || {}
  let attrs = 'text="' + xmlEscape(nodeText(node)) + '"'
  if (typeof d.note === 'string' && d.note) attrs += ' _note="' + xmlEscape(d.note) + '"'
  /* 2.17: теги — массив строк (или строка), ссылка и её подпись */
  const tagStr = Array.isArray(d.tag)
    ? d.tag.map(t => (typeof t === 'string' ? t : (t && t.text) || '')).filter(Boolean).join(', ')
    : (typeof d.tag === 'string' ? d.tag : '')
  if (tagStr) attrs += ' _tag="' + xmlEscape(tagStr) + '"'
  if (typeof d.hyperlink === 'string' && d.hyperlink) attrs += ' _link="' + xmlEscape(d.hyperlink) + '"'
  if (typeof d.hyperlinkTitle === 'string' && d.hyperlinkTitle) attrs += ' _linkTitle="' + xmlEscape(d.hyperlinkTitle) + '"'
  if (typeof d.prismBranch === 'string' && d.prismBranch) attrs += ' _branch="' + xmlEscape(d.prismBranch) + '"'
  const kids = node.children || []
  if (!kids.length) return pad + '<outline ' + attrs + '/>\n'
  let s = pad + '<outline ' + attrs + '>\n'
  for (const c of kids) s += opmlNode(c, depth + 1)
  s += pad + '</outline>\n'
  return s
}

/*
 * Каждый лист — отдельная ветка верхнего уровня с пометкой `_sheet="1"`:
 *   <outline text="Лист: Prism" _sheet="1">
 *     <outline text="Prism"> … корень листа, внутри — узлы … </outline>
 *   </outline>
 * Обёртка нужна, чтобы имя листа и текст корня не слились; пометка _sheet —
 * чтобы наш импорт отличил файл от внешнего OPML (OmniOutliner и др.).
 */
export function exportOPMLString(snapshot, mapName) {
  const name = mapName || (snapshot.sheets[0] && snapshot.sheets[0].title) || 'MindSheet'
  let out = '<?xml version="1.0" encoding="UTF-8"?>\n'
  out += '<opml version="2.0">\n'
  out += '  <head>\n'
  out += '    <title>' + xmlEscape(name) + '</title>\n'
  out += '    <dateCreated>' + new Date().toUTCString() + '</dateCreated>\n'
  out += '  </head>\n'
  out += '  <body>\n'
  for (const sheet of snapshot.sheets || []) {
    out += '    <outline text="' + xmlEscape(sheet.title) + '" _sheet="1">\n'
    out += '      <outline text="' + xmlEscape(sheet.title) + '">\n'
    const kids = (sheet.data && sheet.data.root && sheet.data.root.children) || []
    for (const c of kids) out += opmlNode(c, 4)
    out += '      </outline>\n'
    out += '    </outline>\n'
  }
  out += '  </body>\n</opml>\n'
  return out
}

function opmlParse(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const err = doc.querySelector('parsererror')
  if (err) throw new Error('OPML: не XML (' + (err.textContent || '').trim().split('\n')[0] + ')')
  const rootEl = doc.documentElement
  if (!rootEl || rootEl.nodeName.toLowerCase() !== 'opml') throw new Error('OPML: корневой элемент не <opml>')

  const headTitle = doc.querySelector('head > title')
  const title = (headTitle && headTitle.textContent ? headTitle.textContent : '').trim()
  const body = doc.querySelector('body')
  if (!body) throw new Error('OPML: нет <body>')

  const attr = (el, ...names) => {
    for (const n of names) if (el.hasAttribute(n)) return el.getAttribute(n)
    return ''
  }
  const outlineKids = el =>
    Array.from(el.children).filter(c => c.nodeName.toLowerCase() === 'outline')

  // outline → узел движка ({data:{text,...}, children:[...]})
  const toNode = el => {
    const data = { text: attr(el, 'text', 'title') }
    const note = attr(el, '_note', 'note')
    const tag = attr(el, '_tag', 'tag')
    const branch = attr(el, '_branch')
    const link = attr(el, '_link', 'href')
    const linkTitle = attr(el, '_linkTitle')
    if (note) data.note = note
    if (tag) data.tag = tag.indexOf(', ') !== -1 ? tag.split(', ').filter(Boolean) : tag
    if (link) data.hyperlink = link
    if (linkTitle) data.hyperlinkTitle = linkTitle
    if (branch) data.prismBranch = branch
    return { data, children: outlineKids(el).map(toNode) }
  }
  // корень листа + его дети → data листа
  const sheetFrom = (title, root) => ({ title, data: normalizeSheetData({ root }) })

  const tops = outlineKids(body)
  if (!tops.length) throw new Error('OPML: в <body> нет ни одной outline-ветки')
  const marked = tops.some(el => el.hasAttribute('_sheet'))

  const sheets = []
  if (marked) {
    // наш экспорт: wrapper(_sheet) → настоящий корень
    tops.forEach((el, i) => {
      const kids = outlineKids(el)
      const name = attr(el, 'text') || title || 'Лист ' + (i + 1)
      const real = kids.length ? kids[0] : el
      sheets.push(sheetFrom(name, toNode(real)))
    })
  } else if (tops.length === 1) {
    // внешний OPML с одной темой: вся ветка — карта одного листа
    sheets.push(sheetFrom(title || attr(tops[0], 'text') || 'Импорт OPML', toNode(tops[0])))
  } else {
    // внешний OPML со многими ветками верхнего уровня (редакторы пишут каждую
    // главную тему отдельной веткой): один лист, корень — обёртка «Карта».
    // Раньше каждая ветка стала бы отдельным листом с неверным корнем.
    const wrapper = {
      data: { text: title || 'Импорт OPML' },
      children: tops.map(toNode)
    }
    sheets.push(sheetFrom(title || 'Импорт OPML', wrapper))
  }

  if (!sheets.length) throw new Error('OPML: листов не получилось')
  return { sheets, name: title || sheets[0].title, accepted: marked ? 'our-opml' : 'foreign-opml' }
}

/* ─────────────────────────────────────────────────────────────
   4. ZIP (STORE) — порт ZipArchive.make, Formats.swift:658-727
   ───────────────────────────────────────────────────────────── */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[i] = c >>> 0
  }
  return t
})()

export function crc32(bytes) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function dosStamp(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time: time & 0xffff, date: date & 0xffff }
}

class ByteWriter {
  constructor() { this.chunks = []; this.length = 0 }
  bytes(u8) { this.chunks.push(u8); this.length += u8.length }
  u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v & 0xffff, true); this.bytes(b) }
  u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); this.bytes(b) }
  concat() {
    const out = new Uint8Array(this.length)
    let o = 0
    for (const c of this.chunks) { out.set(c, o); o += c.length }
    return out
  }
}

/**
 * Минимальный ZIP без сжатия (method 0 = STORE). Флаги 0x0800 — имена в UTF-8.
 * .xmind читается движком: формат ZIP не требует deflate.
 * @param {{name:string, data:Uint8Array}[]} files
 */
export function makeZip(files) {
  const out = new ByteWriter()
  const central = new ByteWriter()
  const { time, date } = dosStamp()
  const enc = new TextEncoder()

  for (const f of files) {
    const nameBytes = enc.encode(f.name)
    const payload = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data)
    const crc = crc32(payload)
    const offset = out.length

    // local file header
    out.u32(0x04034b50)
    out.u16(20)            // version needed
    out.u16(0x0800)        // UTF-8
    out.u16(0)             // method: store
    out.u16(time); out.u16(date)
    out.u32(crc)
    out.u32(payload.length) // compressed = stored
    out.u32(payload.length)
    out.u16(nameBytes.length)
    out.u16(0)
    out.bytes(nameBytes)
    out.bytes(payload)

    // central directory entry
    central.u32(0x02014b50)
    central.u16(20)        // made by
    central.u16(20)        // needed
    central.u16(0x0800)
    central.u16(0)
    central.u16(time); central.u16(date)
    central.u32(crc)
    central.u32(payload.length)
    central.u32(payload.length)
    central.u16(nameBytes.length)
    central.u16(0)         // extra
    central.u16(0)         // comment
    central.u16(0)         // disk
    central.u16(0)         // internal attrs
    central.u32(0)         // external attrs
    central.u32(offset)
    central.bytes(nameBytes)
  }

  const cdOffset = out.length
  out.bytes(central.concat())
  out.u32(0x06054b50)
  out.u16(0)
  out.u16(0)
  out.u16(files.length)
  out.u16(files.length)
  out.u32(central.length)
  out.u32(cdOffset)
  out.u16(0)
  return out.concat()
}

/** Разобрать STORE/deflate ZIP (нужен для проверки: content.json внутри .xmind). */
export async function readZip(buffer) {
  const u8 = new Uint8Array(buffer)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  let eocd = -1
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('ZIP: нет EOCD')
  const count = dv.getUint16(eocd + 10, true)
  let cd = dv.getUint32(eocd + 16, true)
  const files = []
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(cd, true) !== 0x02014b50) break
    const method = dv.getUint16(cd + 10, true)
    const compSize = dv.getUint32(cd + 20, true)
    const nameLen = dv.getUint16(cd + 28, true)
    const extraLen = dv.getUint16(cd + 30, true)
    const commentLen = dv.getUint16(cd + 32, true)
    const localOff = dv.getUint32(cd + 42, true)
    const name = new TextDecoder().decode(u8.subarray(cd + 46, cd + 46 + nameLen))
    cd += 46 + nameLen + extraLen + commentLen

    const lNameLen = dv.getUint16(localOff + 26, true)
    const lExtraLen = dv.getUint16(localOff + 28, true)
    const start = localOff + 30 + lNameLen + lExtraLen
    const raw = u8.subarray(start, start + compSize)
    let data = raw
    if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      data = new Uint8Array(await new Response(stream).arrayBuffer())
    } else if (method !== 0) {
      continue
    }
    files.push({ name, data })
  }
  return files
}

/* ─────────────────────────────────────────────────────────────
   5. .xmind — порт XMindCodec.exportArchive (Formats.swift:397-454)
   ───────────────────────────────────────────────────────────── */

function xmindTopic(node) {
  const d = node.data || {}
  const pairs = {
    id: d.uid || uid(),
    class: 'topic',
    title: nodeText(node)
  }
  if (typeof d.note === 'string' && d.note) pairs.notes = { plain: { content: d.note } }
  if (d.tag != null) {
    const labels = Array.isArray(d.tag) ? d.tag.map(t => String(t)) : [String(d.tag)]
    if (labels.length) pairs.labels = labels
  }
  if (d.prismBranch) pairs.prismColor = d.prismBranch
  if (d.hyperlink) pairs.href = d.hyperlink
  const kids = node.children || []
  if (kids.length) pairs.children = { attached: kids.map(k => xmindTopic(k)) }

  // Направление ветви — своё поле (нестандартное, но внешние редакторы его игнорируют, наши — читают).
  if (d.dir === 'left') pairs.structureClass = 'org.xmind.ui.logic.left'
  return pairs
}

function xmindSheet(sheet) {
  const root = (sheet.data && sheet.data.root) || { data: { text: sheet.title }, children: [] }
  return {
    id: sheet.id || makeId(),
    class: 'sheet',
    title: sheet.title,
    // Совместимо с современным форматом: структура листа ортогональной картой,
    // корень растёт вправо.
    structureClass: 'org.xmind.ui.map.clockwise',
    rootTopic: xmindTopic(root)
  }
}

const CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n' +
  '<Default Extension="json" ContentType="application/json"/>\n' +
  '<Default Extension="xml" ContentType="text/xml"/>\n' +
  '<Default Extension="png" ContentType="image/png"/>\n' +
  '</Types>\n'

/**
 * Собрать .xmind со ВСЕМИ листами (движковый ExportXMind пишет один — план §3.4).
 * @param snapshot {activeSheetId, sheets:[{id,title,data}]}
 * @returns Uint8Array (ZIP, PK\x03\x04)
 */
export function exportXMindBytes(snapshot) {
  const enc = new TextEncoder()
  const activeId = snapshot.activeSheetId || (snapshot.sheets[0] && snapshot.sheets[0].id) || ''
  const content = JSON.stringify(snapshot.sheets.map(xmindSheet))
  const manifest = JSON.stringify(
    { 'file-entries': { 'content.json': {}, 'metadata.json': {} } },
    null,
    2
  )
  const metadata = JSON.stringify({
    modifier: '',
    dataStructureVersion: '2',
    creator: { name: 'MindSheet' },
    layoutEngineVersion: '3',
    activeSheetId: String(activeId)
  })
  return makeZip([
    { name: '[Content_Types].xml', data: enc.encode(CONTENT_TYPES_XML) },
    { name: 'manifest.json', data: enc.encode(manifest) },
    { name: 'metadata.json', data: enc.encode(metadata) },
    { name: 'content.json', data: enc.encode(content) }
  ])
}

/** Импорт .xmind — через плагин ExportXMind движка; берём ПЕРВЫЙ лист. */
export async function parseXMind(buffer, mapName) {
  const MM = window.SimpleMindMapBundle && window.SimpleMindMapBundle.default
  if (!MM || !MM.xmind || typeof MM.xmind.parseXmindFile !== 'function') {
    throw new Error('.xmind: в движке нет плагина ExportXMind')
  }
  const root = await MM.xmind.parseXmindFile(buffer)
  if (!root || !root.data) throw new Error('.xmind: плагин не вернул корень')
  const title = mapName || nodeText(root) || 'Импорт'
  return {
    sheets: [{ title, data: normalizeSheetData({ root }) }],
    name: title,
    // плагин читает content[0] — про остальные листы честно сообщаем наружу
    accepted: 'engine-first-sheet'
  }
}

/* ─────────────────────────────────────────────────────────────
   6. Круг: снимок → строка → разбор → обратно в листы
   ───────────────────────────────────────────────────────────── */

/**
 * Полный круг сохранения БЕЗ записи в localStorage и без замены листов:
 * возвращает разобранный результат для сравнения (используется в проверке).
 */
export function circle(format, snapshot, mapName) {
  const t0 = performance.now()
  let bytes, text, parsed
  if (format === 'mindsheet') {
    text = exportMindSheetString(snapshot, mapName)
    parsed = parseMindSheet(text)
    bytes = new TextEncoder().encode(text)
  } else if (format === 'opml') {
    text = exportOPMLString(snapshot, mapName)
    parsed = opmlParse(text)
    bytes = new TextEncoder().encode(text)
  } else if (format === 'xmind') {
    bytes = exportXMindBytes(snapshot)
    throw new Error('xmind-круг асинхронный — используйте window.__formats.circleXMind()')
  } else {
    throw new Error('неизвестный формат: ' + format)
  }
  const sheetsOut = parsed.sheets.map(s => ({
    title: s.title,
    nodes: countNodes(s.data.root),
    depth: depthOf(s.data.root),
    rootText: nodeText(s.data.root)
  }))
  return {
    format,
    bytes: bytes.length,
    chars: text ? text.length : bytes.length,
    sheets: sheetsOut.length,
    perSheet: sheetsOut,
    nodesIn: snapshot.sheets.reduce((n, s) => n + countNodes(s.data.root), 0),
    nodesOut: sheetsOut.reduce((n, s) => n + s.nodes, 0),
    activeSheetId: parsed.activeSheetId || null,
    head: Array.from(bytes.slice(0, 4)),
    ms: Math.round(performance.now() - t0),
    accepted: parsed.accepted
  }
}

/* Асинхронный круг .xmind: запись своим ZIP-ом → чтение плагином движка (первый лист). */
export async function circleXMind(snapshot, mapName) {
  const t0 = performance.now()
  const bytes = exportXMindBytes(snapshot)
  const files = await readZip(bytes)
  const contentJson = files.find(f => f.name === 'content.json')
  const sheetsInContent = contentJson
    ? JSON.parse(new TextDecoder().decode(contentJson.data)).length
    : 0
  const parsed = await parseXMind(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), mapName)
  const root = parsed.sheets[0].data.root
  return {
    format: 'xmind',
    bytes: bytes.length,
    head: Array.from(bytes.slice(0, 4)),
    zipEntries: files.map(f => f.name),
    sheetsInContent,
    sheetsParsed: parsed.sheets.length,
    rootText: nodeText(root),
    nodesIn: countNodes(snapshot.sheets[0].data.root),
    nodesOut: countNodes(root),
    ms: Math.round(performance.now() - t0),
    accepted: parsed.accepted
  }
}


/* ─────────────────────────────────────────────────────────────
   6b. FreeMind (.mm) — активный лист (ПЛАН-v2.18 §7)
   ─────────────────────────────────────────────────────────────
   <map version="1.0.1">
     <node TEXT="Корень">
       <node TEXT="Ветка"/>
     </node>
   </map>
   Текст — через xmlEscape; LINK — если у темы есть hyperlink. Без стилей. */

function freemindNode(node, depth) {
  if (!node) return ''
  const pad = '  '.repeat(depth)
  const d = node.data || {}
  let attrs = ' TEXT="' + xmlEscape(nodeText(node)) + '"'
  if (typeof d.hyperlink === 'string' && d.hyperlink) attrs += ' LINK="' + xmlEscape(d.hyperlink) + '"'
  const kids = (node.children || []).filter(Boolean)
  if (!kids.length) return pad + '<node' + attrs + '/>\n'
  let out = pad + '<node' + attrs + '>\n'
  for (const c of kids) out += freemindNode(c, depth + 1)
  out += pad + '</node>\n'
  return out
}

/** Снимок (список листов) → строка FreeMind .mm по АКТИВНОМУ листу. */
export function exportFreeMindString(snapshot) {
  const list = (snapshot && snapshot.sheets) || []
  const sheet = list.find(s => s.id === snapshot.activeSheetId) || list[0]
  const root = sheet && sheet.data && sheet.data.root
  let out = '<?xml version="1.0" encoding="UTF-8"?>\n'
  out += '<map version="1.0.1">\n'
  out += freemindNode(root || { data: { text: '' }, children: [] }, 1)
  out += '</map>\n'
  return out
}

/* ─────────────────────────────────────────────────────────────
   6c. DOCX / XLSX / TextBundle (2.22, E1/E2)
   ─────────────────────────────────────────────────────────────
   Минимальные OOXML-пакеты в ZIP STORE (makeZip выше) + .textpack.
   В DOCX/XLSX попадает АКТИВНЫЙ лист — как в Markdown/PNG/PDF. */

export function activeSheetOf(snapshot) {
  const list = (snapshot && snapshot.sheets) || []
  return list.find(s => s.id === snapshot.activeSheetId) || list[0] || null
}

/* Обход узлов в порядке документа: fn(node, depth, index). */
function outlineWalk(root, fn) {
  let i = 0
  const walk = (node, depth) => {
    if (!node) return
    fn(node, depth, i++)
    const kids = node.children || []
    for (const c of kids) walk(c, depth + 1)
  }
  walk(root, 0)
}

/* 2.22 (F3): движок пишет обобщение в строку заголовка: `# Тест [Итог]`.
   Выносим хвостовые `[…]` в цитату отдельной строкой: `# Тест`, затем `> Итог`. */
export function markdownSummariesToLines(md) {
  const src = String(md == null ? '' : md)
  const out = []
  for (const line of src.split('\n')) {
    const m = /^(\s*(?:#{1,6}|\*))\s+(.*?)\s+((?:\[[^\]]*\]\s*)+)$/.exec(line)
    if (!m) { out.push(line); continue }
    const head = m[2].trim()
    const parts = []
    const re = /\[([^\]]*)\]/g
    let g
    while ((g = re.exec(m[3]))) {
      const v = g[1].replace(/\s+/g, ' ').trim()
      if (v) parts.push(v)
    }
    if (!head || !parts.length) { out.push(line); continue }
    out.push(m[1] + ' ' + head)
    for (const p of parts) out.push('> ' + p)
  }
  return out.join('\n')
}

/* ── DOCX ── */

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

const DOCX_CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '</Types>'

const DOCX_ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>'

const DOCX_DOC_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '</Relationships>'

const DOCX_HEADING_SIZES = [36, 32, 28, 26, 24, 22]

function docxRunText(text) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
  return lines.map((line, i) =>
    (i ? '<w:r><w:br/></w:r>' : '') +
    '<w:r><w:t xml:space="preserve">' + xmlEscape(line) + '</w:t></w:r>'
  ).join('')
}

function docxParagraph(text, style, indentTwips) {
  const pPr = []
  if (style) pPr.push('<w:pStyle w:val="' + style + '"/>')
  if (indentTwips) pPr.push('<w:ind w:left="' + indentTwips + '"/>')
  return '<w:p>' + (pPr.length ? '<w:pPr>' + pPr.join('') + '</w:pPr>' : '') +
    docxRunText(text) + '</w:p>'
}

function docxStylesXml() {
  const heads = DOCX_HEADING_SIZES.map((sz, i) => {
    const n = i + 1
    return '<w:style w:type="paragraph" w:styleId="Heading' + n + '">' +
      '<w:name w:val="heading ' + n + '"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="' + (n === 1 ? 0 : 240) + '" w:after="100"/>' +
      '<w:outlineLvl w:val="' + (n - 1) + '"/></w:pPr>' +
      '<w:rPr><w:b/><w:sz w:val="' + sz + '"/></w:rPr></w:style>'
  }).join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:styles xmlns:w="' + W_NS + '">' +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>' +
    '<w:sz w:val="22"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    heads +
    '</w:styles>'
}

/** word/document.xml активного листа: заголовки Heading1..6 по уровню, глубже — абзац с отступом. */
export function exportDocxString(snapshot) {
  const sheet = activeSheetOf(snapshot)
  const root = sheet && sheet.data && sheet.data.root
  const body = []
  outlineWalk(root, (node, depth) => {
    const level = depth + 1
    if (level <= 6) body.push(docxParagraph(nodeText(node), 'Heading' + level, 0))
    else body.push(docxParagraph(nodeText(node), null, (level - 6) * 360))
  })
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:document xmlns:w="' + W_NS + '"><w:body>' + body.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/>' +
    '</w:sectPr></w:body></w:document>'
}

/** Готовый .docx (ZIP STORE): [Content_Types].xml, _rels/.rels, word/document.xml, styles.xml, rels. */
export function exportDocxBytes(snapshot) {
  const enc = new TextEncoder()
  return makeZip([
    { name: '[Content_Types].xml', data: enc.encode(DOCX_CONTENT_TYPES) },
    { name: '_rels/.rels', data: enc.encode(DOCX_ROOT_RELS) },
    { name: 'word/document.xml', data: enc.encode(exportDocxString(snapshot)) },
    { name: 'word/styles.xml', data: enc.encode(docxStylesXml()) },
    { name: 'word/_rels/document.xml.rels', data: enc.encode(DOCX_DOC_RELS) }
  ])
}

/* ── XLSX ── */

const S_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

const XLSX_CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  '</Types>'

const XLSX_ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>'

const XLSX_WORKBOOK_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '</Relationships>'

const XLSX_STYLES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<styleSheet xmlns="' + S_NS + '">' +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>'

function xlsxSheetName(title) {
  const n = String(title == null ? '' : title)
    .replace(/[\[\]\*\?\/\\:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
    .slice(0, 31) || 'MindSheet'
  return xmlEscape(n)
}

/** xl/worksheets/sheet1.xml активного листа: A = уровень (1…), B = текст темы (inlineStr). */
export function exportXlsxString(snapshot) {
  const sheet = activeSheetOf(snapshot)
  const root = sheet && sheet.data && sheet.data.root
  const rows = []
  let r = 0
  outlineWalk(root, (node, depth) => {
    r++
    rows.push('<row r="' + r + '">' +
      '<c r="A' + r + '" t="inlineStr"><is><t>' + (depth + 1) + '</t></is></c>' +
      '<c r="B' + r + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEscape(nodeText(node)) + '</t></is></c>' +
      '</row>')
  })
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<worksheet xmlns="' + S_NS + '">' +
    '<cols><col min="1" max="1" width="8" customWidth="1"/><col min="2" max="2" width="90" customWidth="1"/></cols>' +
    '<sheetData>' + rows.join('') + '</sheetData></worksheet>'
}

export function exportXlsxBytes(snapshot) {
  const enc = new TextEncoder()
  const sheet = activeSheetOf(snapshot)
  const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<workbook xmlns="' + S_NS + '" xmlns:r="' + R_NS + '">' +
    '<sheets><sheet name="' + xlsxSheetName(sheet ? sheet.title : '') + '" sheetId="1" r:id="rId1"/></sheets>' +
    '</workbook>'
  return makeZip([
    { name: '[Content_Types].xml', data: enc.encode(XLSX_CONTENT_TYPES) },
    { name: '_rels/.rels', data: enc.encode(XLSX_ROOT_RELS) },
    { name: 'xl/workbook.xml', data: enc.encode(workbook) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(XLSX_WORKBOOK_RELS) },
    { name: 'xl/styles.xml', data: enc.encode(XLSX_STYLES) },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(exportXlsxString(snapshot)) }
  ])
}

/* ── TextBundle (.textpack) ── */

function fallbackMarkdown(data) {
  let out = ''
  outlineWalk(data && data.root, (node, depth) => {
    const level = depth + 1
    const prefix = level <= 6
      ? new Array(level).fill('#').join('')
      : new Array(level - 6).fill('   ').join('') + '*'
    out += prefix + ' ' + nodeText(node) + '\n\n'
  })
  return out
}

/** Markdown активного листа — как mm.doExport.md() (движок) + пост-обработка обобщений F3. */
export function activeSheetMarkdown(snapshot) {
  const sheet = activeSheetOf(snapshot)
  const data = sheet && sheet.data
  if (!data) return ''
  let md = ''
  try {
    const MM = typeof window !== 'undefined' && window.SimpleMindMapBundle && window.SimpleMindMapBundle.default
    if (MM && MM.markdown && typeof MM.markdown.transformToMarkdown === 'function') {
      md = MM.markdown.transformToMarkdown({
        layout: data.layout || 'mindMap',
        root: data.root,
        theme: data.theme || null,
        view: data.view || null
      })
    }
  } catch (_) {}
  if (!md) md = fallbackMarkdown(data)
  return markdownSummariesToLines(md)
}

export const TEXTBUNDLE_INFO = { version: 1, transient: false, creatorIdentifier: 'app.mindsheet' }

/** .textpack (ZIP STORE): text.md + info.json. markdownText — готовый Markdown (иначе соберём). */
export function exportTextpackBytes(snapshot, markdownText) {
  const enc = new TextEncoder()
  const md = typeof markdownText === 'string' ? markdownText : activeSheetMarkdown(snapshot)
  const info = JSON.stringify(TEXTBUNDLE_INFO, null, 2) + '\n'
  return makeZip([
    { name: 'text.md', data: enc.encode(md) },
    { name: 'info.json', data: enc.encode(info) }
  ])
}

/* ─────────────────────────────────────────────────────────────
   7. Скачивание / импорт по кнопкам (UI)
   ───────────────────────────────────────────────────────────── */

export const FORMAT_LABELS = {
  mindsheet: '.mindsheet — MindSheet (все листы)',
  opml: 'OPML — OmniOutliner и др.',
  xmind: '.xmind (все листы)',
  png: 'PNG — картинка активного листа',
  pdf: 'PDF — активного листа',
  svg: 'SVG — вектор активного листа',
  md: 'Markdown — текст активного листа',
  docx: 'Word (.docx) — активный лист',
  xlsx: 'Excel (.xlsx) — активный лист, таблица',
  textpack: 'TextBundle (.textpack) — Markdown + info.json',
  freemind: 'FreeMind (.mm) — активный лист'
}

export function downloadBlobFor(format, snapshot, mapName) {
  const base = safeFileName(mapName || (snapshot.sheets[0] && snapshot.sheets[0].title) || 'mindsheet')
  if (format === 'mindsheet') {
    const text = exportMindSheetString(snapshot, mapName)
    download(new Blob([text], { type: 'application/json;charset=utf-8' }), base + '.mindsheet')
    return base + '.mindsheet'
  }
  if (format === 'opml') {
    const text = exportOPMLString(snapshot, mapName)
    download(new Blob([text], { type: 'text/x-opml;charset=utf-8' }), base + '.opml')
    return base + '.opml'
  }
  if (format === 'xmind') {
    const bytes = exportXMindBytes(snapshot)
    download(new Blob([bytes], { type: 'application/vnd.xmind.workbook' }), base + '.xmind')
    return base + '.xmind'
  }
  if (format === 'freemind') {
    const text = exportFreeMindString(snapshot)
    download(new Blob([text], { type: 'application/x-freemind;charset=utf-8' }), base + '.mm')
    return base + '.mm'
  }
  if (format === 'docx') {
    const bytes = exportDocxBytes(snapshot)
    download(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), base + '.docx')
    return base + '.docx'
  }
  if (format === 'xlsx') {
    const bytes = exportXlsxBytes(snapshot)
    download(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), base + '.xlsx')
    return base + '.xlsx'
  }
  if (format === 'textpack') {
    const bytes = exportTextpackBytes(snapshot)
    download(new Blob([bytes], { type: 'application/zip' }), base + '.textpack')
    return base + '.textpack'
  }
  throw new Error('downloadBlobFor: неизвестный формат ' + format)
}

/* ─────────────────────────────────────────────────────────────
   8. Алиасы для format-ui.js (единый фасад)
   ───────────────────────────────────────────────────────────── */

/* Текст файла по расширению: .opml → OPML, иначе .mindsheet (JSON). */
export function bufferToTextSafe(buf) {
  return bufferToText(buf)
}

export function parseOPMLText(text) {
  return opmlParse(text)
}

/* ─────────────────────────────────────────────────────────────
   8b. 2.23 (П2): импорт Markdown и Word
   ─────────────────────────────────────────────────────────────
   Оба парсера отдают один и тот же вид, что parseOPMLText/parseXMind:
     { sheets: [{ title, data }], name, accepted }
   data — после normalizeSheetData: layout 'logicalStructure', view null
   (карта откроется вписанной), uid у каждого узла.

   Данные узлов — только уже известные движку поля:
     data.text        plain text (RichText-плагин сам отрисует)
     data.note        цитаты и код
     data.hyperlink   ссылка
     data.prismTask   { done } — чекбокс списка
*/

/* Снять инлайн-разметку: **x**, *x*, ~~x~~, `x`, [текст](url) → текст.
   Возвращает { text, link } — link заполняется, если строка целиком ссылка. */
function mdInline(raw) {
  let t = String(raw == null ? '' : raw)
  const whole = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(t.trim())
  if (whole) return { text: whole[1].trim(), link: whole[2] }
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')                    // картинка → alt
  t = t.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, '$1')  // ссылка → текст
  t = t.replace(/`([^`]*)`/g, '$1')
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1')
  t = t.replace(/__([^_]+)__/g, '$1')
  t = t.replace(/~~([^~]+)~~/g, '$1')
  t = t.replace(/(^|[\s(«"])\*([^*\n]+)\*(?=$|[\s).,!?:;»"])/g, '$1$2')
  t = t.replace(/(^|[\s(«"])_([^_\n]+)_(?=$|[\s).,!?:;»"])/g, '$1$2')
  t = t.replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
  return { text: t.trim(), link: '' }
}

/* Общий построитель дерева: уровни как у заголовков (1–6) и пунктов списка.
   Корень живёт на уровне 0, поэтому H1 без явного корня становится его ребёнком. */
function outlineBuilder(title) {
  const root = { data: { text: title }, children: [] }
  const stack = [{ level: 0, node: root }]
  let last = root
  return {
    root,
    last: () => last,
    setRootText(text) {
      root.data.text = text
      stack.length = 0
      stack.push({ level: 1, node: root })   // явный H1: второй H1 станет ребёнком
      last = root
      return root
    },
    add(level, text, extra) {
      const lv = Math.max(1, Math.min(12, Math.round(level) || 1))
      while (stack.length > 1 && stack[stack.length - 1].level >= lv) stack.pop()
      const parent = stack[stack.length - 1].node
      const node = { data: Object.assign({ text }, extra || {}), children: [] }
      parent.children.push(node)
      stack.push({ level: lv, node })
      last = node
      return node
    },
    note(text) {
      const n = last || root
      n.data.note = n.data.note ? n.data.note + '\n' + text : text
    }
  }
}

/**
 * Markdown → карта (§2.2 плана). Без библиотек.
 * @param {string} text
 * @param {string} name — имя файла (корень, если H1 нет)
 * @returns {{sheets:Array, name:string, accepted:string}}
 */
export function parseMarkdownText(text, name) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
  const fileTitle = String(name || '')
    .replace(/\.(md|markdown|mdown|txt)$/i, '')
    .trim() || 'Импорт Markdown'
  const b = outlineBuilder(fileTitle)
  const lines = src.split('\n')

  let headingLevel = 0        // уровень последнего заголовка (0 — заголовков ещё не было)
  let rootTaken = false       // первый H1 уже стал корнем
  let fence = false
  let code = []

  const flushCode = () => {
    const body = code.join('\n').replace(/^\n+|\n+$/g, '')
    code = []
    if (body) b.add(headingLevel + 1, 'Код', { note: body.slice(0, 4000) })
  }

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '')

    // Код-фенс: маркеры тем не создают, содержимое уходит в note одного узла
    if (/^\s*```/.test(line)) {
      if (fence) { fence = false; flushCode() } else { fence = true; code = [] }
      continue
    }
    if (fence) { code.push(rawLine); continue }

    if (!line.trim()) continue
    // Горизонтальная линия — не тема
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) continue

    // Цитата — дописывается в note последнего узла, темы не создаёт
    const quote = /^\s{0,3}>\s?(.*)$/.exec(line)
    if (quote) {
      const q = mdInline(quote[1]).text
      if (q) b.note(q)
      continue
    }

    // Заголовок
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line.trim())
    if (h) {
      const level = h[1].length
      const info = mdInline(h[2])
      headingLevel = level
      if (level === 1 && !rootTaken) {
        b.setRootText(info.text || fileTitle)
        rootTaken = true
        continue
      }
      const node = b.add(level, info.text || 'Без названия')
      if (info.link) node.data.hyperlink = info.link
      continue
    }

    // Пункт списка
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (li) {
      const indent = Math.floor(li[1].length / 2)
      let body = li[3]
      const extra = {}
      const task = /^\[([ xX])\]\s+(.*)$/.exec(body)
      if (task) {
        extra.prismTask = { done: task[1].toLowerCase() === 'x' }
        body = task[2]
      }
      const info = mdInline(body)
      const node = b.add(headingLevel + 1 + indent, info.text || 'Без названия', extra)
      if (info.link) node.data.hyperlink = info.link
      continue
    }

    // Обычный абзац — самый младший уровень, текст не теряем
    const info = mdInline(line)
    if (!info.text) continue
    const node = b.add(headingLevel + 1, info.text)
    if (info.link) node.data.hyperlink = info.link
  }
  if (fence) { fence = false; flushCode() }

  const root = b.root
  const title = (root.data.text || fileTitle).trim() || fileTitle
  return {
    sheets: [{ title, data: normalizeSheetData({ root }, title) }],
    name: title,
    accepted: 'markdown'
  }
}

/* ── Word .docx: ZIP → word/document.xml → заголовки/списки/таблицы ── */

const W_NS_DOC = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const DOCX_XML_LIMIT = 20 * 1024 * 1024

function wChild(el, localName) {
  if (!el) return null
  for (const c of el.childNodes) {
    if (c.nodeType === 1 && c.localName === localName && c.namespaceURI === W_NS_DOC) return c
  }
  return null
}

function wVal(el) {
  if (!el) return ''
  return el.getAttributeNS(W_NS_DOC, 'val') || el.getAttribute('w:val') || ''
}

/* Текст абзаца: w:t, w:tab, w:br; удалённый текст и поля пропускаем. */
function docxParaText(p) {
  let out = ''
  const walk = el => {
    for (const ch of el.childNodes) {
      if (ch.nodeType !== 1) continue
      if (ch.namespaceURI !== W_NS_DOC) continue
      const ln = ch.localName
      if (ln === 't') out += ch.textContent
      else if (ln === 'tab') out += '\t'
      else if (ln === 'br' || ln === 'cr') out += '\n'
      else if (ln === 'del' || ln === 'delText' || ln === 'instrText') continue
      else if (ln === 'pPr' || ln === 'rPr' || ln === 'sectPr') continue
      else walk(ch)
    }
  }
  walk(p)
  return out.replace(/\u00a0/g, ' ').trim()
}

/* Уровень заголовка: pStyle Heading1..6 → outlineLvl+1 → 0 (не заголовок). */
function docxHeadingLevel(p) {
  const pPr = wChild(p, 'pPr')
  if (!pPr) return 0
  const style = wVal(wChild(pPr, 'pStyle')).trim()
  if (style) {
    let m = /^Heading\s*([1-6])$/i.exec(style)
    if (!m) m = /^heading([1-6])$/i.exec(style)
    if (!m) m = /^h([1-6])$/i.exec(style)
    if (m) return Number(m[1])
  }
  const lvl = wChild(pPr, 'outlineLvl')
  if (lvl) {
    const v = parseInt(wVal(lvl), 10)
    if (Number.isFinite(v) && v >= 0 && v <= 5) return v + 1
  }
  return 0
}

/* Уровень списка (w:numPr/w:ilvl) или null, если это не пункт списка. */
function docxListLevel(p) {
  const pPr = wChild(p, 'pPr')
  const numPr = wChild(pPr, 'numPr')
  if (!numPr) return null
  const ilvl = parseInt(wVal(wChild(numPr, 'ilvl')), 10)
  return Number.isFinite(ilvl) && ilvl >= 0 ? ilvl : 0
}

/* Текст ячейки: абзацы через пробел; вложенные таблицы не разворачиваем. */
function docxCellText(tc) {
  const parts = []
  for (const c of tc.childNodes) {
    if (c.nodeType !== 1 || c.namespaceURI !== W_NS_DOC) continue
    if (c.localName === 'p') {
      const t = docxParaText(c)
      if (t) parts.push(t)
    }
  }
  return parts.join(' ').trim()
}

/**
 * Word .docx → карта (§2.3 плана). Картинки, колонтитулы и сноски не читаются.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {string} name — имя файла (корень, если первого Heading1 нет)
 */
export async function parseDocxBytes(buffer, name) {
  const fileTitle = String(name || '').replace(/\.docx$/i, '').trim() || 'Импорт Word'
  const files = await readZip(buffer)
  const entry = files.find(f => f.name === 'word/document.xml')
  if (!entry) throw new Error('Word: внутри нет word/document.xml (это не .docx?)')
  if (entry.data.byteLength > DOCX_XML_LIMIT) throw new Error('Word: word/document.xml больше 20 МБ')

  const xml = new TextDecoder('utf-8').decode(entry.data)
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const perr = doc.querySelector('parsererror')
  if (perr) throw new Error('Word: word/document.xml — не XML')

  const body = doc.getElementsByTagNameNS(W_NS_DOC, 'body')[0]
  if (!body) throw new Error('Word: в document.xml нет w:body')

  /* Сначала собираем абзацы в порядке документа: нужно знать, первый ли это
     Heading1 (тогда он корень), и уровень последнего заголовка для списков. */
  const items = []
  for (const el of body.childNodes) {
    if (el.nodeType !== 1 || el.namespaceURI !== W_NS_DOC) continue
    if (el.localName === 'p') {
      const text = docxParaText(el)
      if (!text) continue
      const level = docxHeadingLevel(el)
      const ilvl = level ? null : docxListLevel(el)
      items.push({ kind: level ? 'heading' : (ilvl === null ? 'para' : 'list'), level, ilvl: ilvl || 0, text })
    } else if (el.localName === 'tbl') {
      for (const tr of el.childNodes) {
        if (tr.nodeType !== 1 || tr.localName !== 'tr' || tr.namespaceURI !== W_NS_DOC) continue
        const cells = []
        for (const tc of tr.childNodes) {
          if (tc.nodeType !== 1 || tc.localName !== 'tc' || tc.namespaceURI !== W_NS_DOC) continue
          const t = docxCellText(tc)
          if (t) cells.push(t)
        }
        const row = cells.join(' · ').trim()
        if (row) items.push({ kind: 'row', level: 0, ilvl: 0, text: row })
      }
    }
  }
  if (!items.length) throw new Error('Word: в документе нет текста')

  const b = outlineBuilder(fileTitle)
  const first = items[0]
  let start = 0
  if (first.kind === 'heading' && first.level === 1) {
    b.setRootText(mdInline(first.text).text || fileTitle)
    start = 1
  }

  let headingLevel = start ? 1 : 0
  for (let i = start; i < items.length; i++) {
    const it = items[i]
    if (it.kind === 'heading') {
      headingLevel = it.level
      b.add(it.level, mdInline(it.text).text || 'Без названия')
    } else if (it.kind === 'list') {
      b.add(headingLevel + 1 + it.ilvl, mdInline(it.text).text || 'Без названия')
    } else if (it.kind === 'row') {
      b.add(headingLevel + 1, mdInline(it.text).text || 'Без названия')
    } else {
      b.add(headingLevel + 1, mdInline(it.text).text || 'Без названия')
    }
  }

  const root = b.root
  const title = (root.data.text || fileTitle).trim() || fileTitle
  return {
    sheets: [{ title, data: normalizeSheetData({ root }, title) }],
    name: title,
    accepted: 'docx'
  }
}

/* ─────────────────────────────────────────────────────────────
   9. Фасад для проверки из консоли браузера
   ─────────────────────────────────────────────────────────────
   window.__formats.mindsheet()  — строка .mindsheet текущей карты
   window.__formats.opml()   — строка OPML
   window.__formats.xmind()  — байты .xmind (Uint8Array)
   window.__formats.circle('mindsheet' | 'opml')  — круг (синхронно)
   await window.__formats.circleXMind()       — круг .xmind (плагин движка)
   Снимок берётся из window.__sheets (живой SheetManager оболочки).
*/
if (typeof window !== 'undefined') {
  const snap = name => {
    const sm = window.__sheets
    if (!sm) throw new Error('нет window.__sheets (оболочка не загрузилась)')
    sm.snapshotActive()
    return {
      activeSheetId: sm.activeId,
      sheets: sm.sheets.map(s => ({ id: s.id, title: s.title, data: s.data })),
      name
    }
  }
  const title = () => (window.__prism && window.__prism.state && window.__prism.state.title) || 'MindSheet'
  window.__formats = {
    mindsheet: () => exportMindSheetString(snap(), title()),
    opml: () => exportOPMLString(snap(), title()),
    xmind: () => exportXMindBytes(snap()),
    freemind: () => exportFreeMindString(snap()),
    /* 2.22: DOCX / XLSX / TextBundle + исправленный Markdown (F3). */
    docx: () => exportDocxBytes(snap()),
    docxString: () => exportDocxString(snap()),
    xlsx: () => exportXlsxBytes(snap()),
    xlsxString: () => exportXlsxString(snap()),
    textpack: () => exportTextpackBytes(snap()),
    textpackBytes: mdText => exportTextpackBytes(snap(), mdText),
    markdownSummariesToLines,
    md: async () => markdownSummariesToLines(dataUrlToText(await window.__mm.doExport.md())),
    parseMindSheet,
    parseOPMLText,
    parseXMind,
    /* 2.23 (П2): импорт Markdown и Word — можно проверить без файла. */
    parseMarkdownText,
    parseDocxBytes,
    circle: format => circle(format, snap(), title()),
    circleXMind: () => circleXMind(snap(), title()),
    readZip,
    // круг по-настоящему: экспорт → разбор → замена листов в движке → снова экспорт
    async roundTripInApp(format) {
      const sm = window.__sheets
      const before = sm.sheets.map(s => ({ title: s.title, nodes: countNodes(s.data.root) }))
      sm.snapshotActive()
      const snapshot = { activeSheetId: sm.activeId, sheets: sm.sheets.map(s => ({ id: s.id, title: s.title, data: s.data })) }
      let parsed
      if (format === 'mindsheet') parsed = parseMindSheet(exportMindSheetString(snapshot, title()))
      else if (format === 'opml') parsed = opmlParse(exportOPMLString(snapshot, title()))
      else parsed = await parseXMind(exportXMindBytes(snapshot).buffer, title())
      const ok = sm.loadFrom(parsed.sheets, parsed.activeSheetId)
      await new Promise(r => setTimeout(r, 350))
      const after = sm.sheets.map(s => ({ title: s.title, nodes: countNodes(s.data.root) }))
      return {
        format,
        loaded: ok,
        before,
        after,
        sameTitles: before.length === after.length && before.every((b, i) => b.title === after[i].title),
        sameNodes: before.length === after.length && before.every((b, i) => b.nodes === after[i].nodes),
        liveNodes: window.__prism ? window.__prism.countNodes() : null
      }
    }
  }
}
