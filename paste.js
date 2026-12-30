// MindSheet v2.16 — вставка картинок и открытие ссылок (ПЛАН-v2 §3, ПЛАН-v2.8).
//
// ЧТО ИЗМЕНИЛОСЬ В 2.7 (по замерам 2.6):
//   В 2.6 картинка жила ДВУМЯ способами сразу, и пользователь видел на теме
//   ДВЕ картинки:
//     1) `node.data.image` — движковый слот: <image> внутри g.smm-node над
//        текстом. Движок считает его по рамке ТЕКСТА (~itemWidth × 20) и НЕ
//        пересчитывает при росте текста, поэтому текст уезжает вниз — ниже
//        рамки. Хук 2.6 не удалял слот, а ставил `{url:null}` — тот же слот
//        с пустым адресом и той же высоты. Отсюда «вторая картинка» и текст
//        вне рамки.
//     2) `<img src=... style="max-width:280px">` в `data.text` — большая
//        картинка в тексте.
//   Теперь картинка — ТОЛЬКО слот: `node.data.image = «ключ»` +
//   `renderTree.data.imgMap[ключ] = data:URL` (именно так хранит движок,
//   плагин nodeBase64ImageStorage) + `imageSize` по картинке (<= 96 px).
//
//   Замер 2.7: если текст ШИРЕ картинки, движок рисует текст ПОД ней, а не
//   сбоку — маленькая картинка сверху, текст как у обычной темы, рамка по
//   тексту. Именно это и нужно. Слот с `{url:null}` поэтому запрещён:
//   он оставляет полосу над текстом даже без картинки.
//
// Ещё в файле:
//   • ⌘V с картинкой в буфере → картинка сжимается до 800 px (если больше)
//     через canvas, проверяется лимит 1 МБ → слот активной темы.
//   • Миграция один раз при загрузке карты: `<img>` в `data.text` (карты
//     2.5–2.6) → слот, из текста `<img>` убирается.
//   • Ссылка в тексте темы (в <p>) по Ctrl/⌘+клику открывается в системном
//     браузере: в Electron — window.prismShell.openExternal(url).
//
// Хуки rich-text 2.6 (`transformRichTextOnEnterEdit` / `beforeHideRichTextEdit`,
// прятали <img> от Quill) БОЛЬШЕ НЕ НУЖНЫ и удалены: в тексте картинок нет.
// Формулу по-прежнему обрабатывают родные хуки плагина formula — их не трогаем.
//
// Публичный API (для проверки и отладки):
//   window.__paste = initPaste(mm, { toast })
//   .insertImageFromDataUrl(dataUrl) → Promise<boolean>  — тот же путь, что у ⌘V
//   .insertImageFromBlob(blob)       → Promise<boolean>
//   .prepareDataUrl(dataUrl)         → Promise<{ ok, dataUrl?, width?, height?, bytes?, reason? }>
//   .setNodeImage(node, dataUrl)     → Promise<boolean> — картинка в слот темы
//   .migrateNodeImages(node?)        → number  — перенос <img> из текста в слот
//   .onPaste(ev)                     — обработчик paste (можно звать вручную)
//   .openLink(url)                   → boolean               — открыть в браузере
//   packForSave(data) / unpackOnLoad(data) — хранилище картинок (2.8, см. ниже)
//
// ── 2.8: картинка ВНУТРИ карты ────────────────────────────────────────────
// Замеры 2.8 (движок 0.14.0-fix.3):
//   • В живом движке `node.data.image` — КЛЮЧ, сам файл лежит в
//     `renderTree.data.imgMap` (leaf-узел дерева). `getData()` копирует imgMap
//     как «прочее поле» в `data.imgMap` узла — то есть в ДАННЫХ КАРТЫ
//     data:URL ЕСТЬ, но лежит в том месте, откуда движок его НЕ читает:
//     `getImageUrl()` смотрит только `renderTree.data.imgMap` корня.
//   • Отсюда: файл .mindsheet несёт data:image, но после `setFullData` imgMap
//     оказывается на `data` узла → при следующем сохранении движок его
//     ОТБРАСЫВАЕТ (imgMap — в nodeDataNoStylePropList) → картинка пропадает
//     (3 существующие карты: «imgMap» есть, data:image — 0).
//   • Вариант Б (imgMap на корне дерева при загрузке) НЕ работает:
//     richText-плагин прогоняет `data`-поля узла и падает/рисует пустую
//     <image> с href=ключом — виден битый значок.
//   • Вариант А (data:URL прямо в `node.data.image`) РАБОТАЕТ: загрузка
//     принимает его как есть (`getImageUrl` вернёт сам data:URL без imgMap),
//     размер — по `imageSize`. Проверено: после round-trip <image> с
//     data:image, 40×30, картинка нарисована.
//
// Поэтому в 2.8 картинка хранится в карте АДРЕСОМ (вариант А):
//   packForSave(data)  — перед записью: ключ → data:URL в `data.image`,
//                        `imgMap` из данных убирается;
//   unpackOnLoad(data) — после загрузки: обратной операции не нужно
//                        (движок сам заведёт ключ на первом beforeAddHistory,
//                        когда увидит data:URL — плагин nodeBase64ImageStorage).
// Обе функции — чистые копии: исходный объект не меняется.

export const MAX_WIDTH = 800      // сжатие: шире — уменьшаем до 800 px
export const MAX_BYTES = 1024 * 1024  // лимит 1 МБ после сжатия (data URL целиком)

/* 2.7: размер слота. Движок ограничивает картинку imgMaxWidth/imgMaxHeight
   (200 × 100) и ужимает по коэффициенту Hd() под рамку текста, поэтому
   размер задаём явно и по пропорции: не больше 96 × 72. */
const SLOT_MAX_W = 96
const SLOT_MAX_H = 72
const SLOT_MIN = 16

/* ── helpers ──────────────────────────────────────────────────── */

function noop () {}

/** Не открыт ли редактор темы (движок через contenteditable его поднимает). */
function isNodeEditorOpen () {
  const wrap = document.querySelector('.smm-richtext-node-edit-wrap')
  if (!wrap) return false
  if (!wrap.isConnected) return false
  const cs = window.getComputedStyle ? getComputedStyle(wrap) : null
  if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false
  return !!(wrap.offsetWidth || wrap.offsetHeight || wrap.getClientRects().length)
}

/** Длина строки в UTF-8 байтах — так же считает диск и файл карты. */
function utf8Bytes (str) {
  try { return new TextEncoder().encode(str).length } catch (_) { return str.length }
}

/** Размер data URL в байтах: для лимита важна длина строки (она уходит в imgMap). */
function dataUrlBytes (dataUrl) {
  return utf8Bytes(dataUrl)
}

/**
 * `imgMap` (ключ → data:URL) — в ЖИВОМ движке на `renderTree.data` (leaf),
 * а НЕ на корневом tree-узле. Писать сюда можно только пока карта открыта:
 * `getData()` отдаёт его как `data.imgMap`, движок его не читает обратно.
 * Поэтому перед записью карты зовём packForSave() (2.8).
 */
function rootImgMap (mm) {
  const root = dataRoot(mm)
  if (!root) return null
  return root.imgMap || (root.imgMap = {})
}

/** Убрать `imgMap` с темы — он всегда на корне. */
function stripNodeImgMap (data) {
  if (data && data !== undefined && Object.prototype.hasOwnProperty.call(data, 'imgMap')) {
    const map = data.imgMap
    delete data.imgMap
    return map || null
  }
  return null
}

/** Корневой data-узел дерева: `renderTree.data` — сам узел `{data, children}`. */
function dataRoot (mm) {
  const tree = mm && mm.renderer && mm.renderer.renderTree
  if (!tree) return null
  return (tree.data && tree.data.data) ? tree.data.data : (tree.data || null)
}

/** Список активных тем как УЗЛЫ движка (Node с nodeData). */
function activeNode (mm) {
  const list = mm && mm.renderer && mm.renderer.activeNodeList
  if (!list || !list.length) return null
  const first = list[0]
  if (!first) return null
  if (first.nodeData) return first                        // Node
  return first._node || (mm.renderer.renderTree && mm.renderer.renderTree._node) || null
}

/** «Что угодно про тему» (Node, data-узел, uid) → Node движка. */
function toNode (mm, target) {
  if (!target) return null
  if (target.nodeData) return target                       // Node
  if (target._node) return target._node                    // data-узел дерева
  const tree = mm && mm.renderer && mm.renderer.renderTree
  if (!tree) return null
  const uid = typeof target === 'string' ? target : target.uid
  if (!uid) return null
  let found = null
  const walk = (dn, node) => {
    if (!dn || found) return
    const d = (dn.data && dn.data.uid !== undefined) ? dn.data : dn
    if (d.uid === uid) { found = node; return }
    if (dn.children && node && node.children) {
      dn.children.forEach((c, i) => walk(c, node.children[i]))
    }
  }
  walk(tree.data, tree._node)
  return found
}

/** data:<type>;base64,<payload> → Blob; иначе null. */
function dataUrlToBlob (dataUrl) {
  try {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl)
    if (!m) return null
    const type = m[1] || 'application/octet-stream'
    let body
    if (m[2]) {
      const bin = atob(m[3])
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      body = bytes
    } else {
      body = new TextEncoder().encode(decodeURIComponent(m[3]))
    }
    return new Blob([body], { type })
  } catch (_) {
    return null
  }
}

/** Картинка из файла/URL → HTMLImageElement (для сжатия и замеров). */
function loadImage (src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image decode failed'))
    img.src = src
  })
}

/** Натуральные размеры картинки по data: URL (null — если не декодировалась). */
function measureImage (dataUrl) {
  return loadImage(dataUrl).then(
    img => ({ width: img.naturalWidth || img.width || 1, height: img.naturalHeight || img.height || 1 }),
    () => null
  )
}

/**
 * Сжать картинку до MAX_WIDTH (если шире) и вернуть data: URL.
 * Тип сохраняем; PNG без потерь — если больше лимита, пробуем JPEG.
 * @returns {Promise<{ dataUrl: string, width: number, height: number }>}
 */
async function compressImage (blob, maxWidth = MAX_WIDTH) {
  const url = URL.createObjectURL(blob)
  let img
  try {
    img = await loadImage(url)
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  const natural = img.naturalWidth || img.width
  const naturalH = img.naturalHeight || img.height
  const scale = natural > maxWidth ? maxWidth / natural : 1
  const w = Math.max(1, Math.round(natural * scale))
  const h = Math.max(1, Math.round(naturalH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas недоступен')
  ctx.drawImage(img, 0, 0, w, h)
  const type = blob.type || 'image/png'
  const dataUrl = canvas.toDataURL(type === 'image/jpeg' ? 'image/jpeg' : (type === 'image/webp' ? 'image/webp' : 'image/png'))
  return { dataUrl, width: w, height: h }
}

/**
 * 2.7: размер слота по пропорции картинки — не больше SLOT_MAX_W × SLOT_MAX_H.
 */
export function slotSize (naturalWidth, naturalHeight) {
  const w = Math.max(1, Number(naturalWidth) || SLOT_MIN)
  const h = Math.max(1, Number(naturalHeight) || SLOT_MIN)
  const scale = Math.min(1, SLOT_MAX_W / w, SLOT_MAX_H / h)
  return {
    width: Math.max(SLOT_MIN, Math.round(w * scale)),
    height: Math.max(SLOT_MIN, Math.round(h * scale))
  }
}

/** Ключ картинки — так же, как создаёт движок (плагин nodeBase64ImageStorage). */
function newImageKey () {
  const uid = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2))
  return 'smm_img_key_' + uid
}

/* ── 2.8: хранилище картинок внутри карты ─────────────────────── */

/**
 * Картинки карты в порядке «ключ → data:URL». Берём со всех мест, где их
 * может оставить движок: `root.imgMap` (живой), `root.data.imgMap` (после
 * getData/setFullData) и самих `data.image` = data:URL.
 * @returns {Map<string,string>}
 */
function collectImages (root) {
  const out = new Map()
  if (!root) return out
  const put = map => {
    if (!map || typeof map !== 'object') return
    Object.keys(map).forEach(k => {
      const v = map[k]
      if (typeof v === 'string' && /^data:image\//i.test(v)) out.set(k, v)
    })
  }
  // Корневой tree-узел и его `data` — оба варианта места для imgMap.
  if (root.data && typeof root.data === 'object') put(root.data.imgMap)
  put(root.imgMap)
  // Вложенные узлы тоже могут нести imgMap (карты 2.7, правленые вручную).
  const walk = n => {
    if (!n) return
    const d = (n.data && n.data.uid !== undefined) ? n.data : n
    if (d && d !== root && d !== root.data) put(d.imgMap)
    if (n.children) n.children.forEach(walk)
  }
  walk(root)
  return out
}

/**
 * 2.8 — карта перед записью: картинка едет АДРЕСОМ (вариант А).
 * Ключи из `imgMap` подменяются на сами data:URL в `*.image`, а сам `imgMap`
 * из данных убирается (движок всё равно не прочитает его обратно).
 * Работает копией — исходный объект не меняется.
 *
 * @param {object} data  данные листа `{layout, root, theme, view}` или корень
 * @returns {object} та же форма, но с `image = data:URL`
 */
export function packForSave (data) {
  if (!data || typeof data !== 'object') return data
  let out
  try { out = JSON.parse(JSON.stringify(data)) } catch (_) { return data }
  const root = out.root ? out.root : out
  const images = collectImages(root)
  const resolve = v => {
    if (typeof v !== 'string' || !v) return null
    if (/^data:image\//i.test(v)) return v
    return images.get(v) || null
  }
  const walk = n => {
    if (!n) return
    // imgMap на узле — источник картинок, в данных ему не место
    const d = (n.data && n.data.uid !== undefined) ? n.data : n
    const url = d.image !== undefined && d.image !== null && d.image !== ''
      ? resolve(d.image)
      : null
    if (d.image !== undefined && d.image !== null && d.image !== '') {
      if (url) d.image = url
    }
    if (Object.prototype.hasOwnProperty.call(d, 'imgMap')) delete d.imgMap
    if (Object.prototype.hasOwnProperty.call(n, 'imgMap') && n !== d) delete n.imgMap
    if (n.children) n.children.forEach(walk)
  }
  walk(root)
  return out
}

/**
 * 2.8 — данные листа после чтения файла. Для варианта А ничего не делаем:
 * `image = data:URL` движок читает сам. Оставлено как точка входа (и чтобы
 * старые карты с `data.imgMap` не потеряли картинку — их тоже сжимаем).
 * @returns {object}
 */
export function unpackOnLoad (data) {
  return packForSave(data)
}


/** Снимок дерева (data_change от движка: что изменилось). */
const TREE_EVENTS = [
  'node_tree_render_end',
  'data_change',
  'set_data',
  'view_data_change',
  'draw_click',
  'node_click'
]

/**
 * @param {object} mm  — экземпляр MindMap (ui.js: state.map)
 * @param {object} [opts] — { toast: (msg) => void }
 * @returns объект paste (window.__paste)
 */
export function initPaste (mm, opts = {}) {
  const toast = typeof opts.toast === 'function' ? opts.toast : noop
  let bound = false

  /**
   * Приготовить data: URL для вставки: сжать до 800 px, проверить лимит.
   */
  async function prepareDataUrl (dataUrl) {
    if (typeof dataUrl !== 'string' || !/^data:image\//i.test(dataUrl)) {
      return { ok: false, reason: 'not-image' }
    }
    const blob = dataUrlToBlob(dataUrl)
    if (!blob || blob.size === 0) return { ok: false, reason: 'bad-data-url' }
    let result
    try {
      result = await compressImage(blob, MAX_WIDTH)
    } catch (err) {
      return { ok: false, reason: 'decode-failed: ' + (err && err.message) }
    }
    let { dataUrl: out, width, height } = result
    let bytes = dataUrlBytes(out)
    // PNG не ужался (фото в PNG) — пробуем JPEG
    if (bytes > MAX_BYTES && /^data:image\/png/i.test(out)) {
      try {
        const jpeg = await compressImage(new Blob([blob], { type: 'image/jpeg' }), MAX_WIDTH)
        const jbytes = dataUrlBytes(jpeg.dataUrl)
        if (jbytes < bytes) { out = jpeg.dataUrl; width = jpeg.width; height = jpeg.height; bytes = jbytes }
      } catch (_) {}
    }
    if (bytes > MAX_BYTES) {
      return { ok: false, reason: 'too-big', bytes, width, height, dataUrl: out }
    }
    return { ok: true, dataUrl: out, width, height, bytes }
  }

  /**
   * 2.7 — картинка ТОЛЬКО в слот движка: ключ в `node.data.image`,
   * data:URL в `renderTree.data.imgMap`, размер в `imageSize`.
   * `node.data.text` не трогаем — он остаётся чистым html.
   * @returns {Promise<boolean>}
   */
  async function setNodeImage (target, dataUrl) {
    const node = toNode(mm, target)
    if (!node) return false
    const natural = await measureImage(dataUrl)
    const box = natural ? slotSize(natural.width, natural.height) : { width: SLOT_MAX_W, height: SLOT_MAX_H }
    // Движок хранит картинку ключом: на этапе истории он переносит data:URL в
    // imgMap (плагин nodeBase64ImageStorage), а при рендере ищет URL по ключу.
    // Кладём в imgMap сразу сами — тогда <image> рисуется и без истории.
    // imgMap — ТОЛЬКО на корне: вложенный ломает JSON.stringify(getData()) темы.
    const imgMap = rootImgMap(mm)
    if (!imgMap) return false
    const key = newImageKey()
    imgMap[key] = dataUrl
    mm.execCommand('SET_NODE_IMAGE', node, {
      url: key,
      title: '',
      width: box.width,
      height: box.height
    })
    return true
  }

  /**
   * Вынуть <img> из html темы. Возвращает data:URL картинок и html без них.
   * Пустые абзацы, в которых стояла картинка, тоже убираются.
   */
  function takeTextImages (html) {
    const text = String(html == null ? '' : html)
    if (!/<img\b/i.test(text)) return { srcs: [], html: text }
    const srcs = []
    const box = document.createElement('div')
    box.innerHTML = text
    for (const img of [...box.querySelectorAll('img')]) {
      const src = img.getAttribute('src') || ''
      if (/^data:image\//i.test(src)) srcs.push(src)
      const p = img.parentElement
      img.remove()
      if (p && p.tagName === 'P' && !p.textContent.trim() && !p.querySelector('*')) p.remove()
    }
    const clean = box.innerHTML
    return { srcs, html: clean.trim() ? clean : '' }
  }

  /**
   * 2.7 — миграция карт 2.5–2.6: <img> из `data.text` → слот, текст остаётся
   * чистым. Только когда в тексте ЕСТЬ <img> (R2: карты со слотом не трогаем).
   * @returns {number} сколько картинок перенесено
   */
  function migrateNodeImages (target) {
    const root = dataRoot(mm)
    if (!root) return 0
    const start = (target && target.data) ? target : root
    let moved = 0
    const walk = dn => {
      if (!dn) return
      const d = (dn.data && dn.data.uid !== undefined) ? dn.data : dn
      if (typeof d.text === 'string' && /<img\b/i.test(d.text)) {
        const hasSlot = d.image !== undefined && d.image !== null && d.image !== ''
        const stray = stripNodeImgMap(d)      // imgMap с темы — на корень
        const res = takeTextImages(d.text)
        if (res.srcs.length) {
          if (!hasSlot) {
            const node = dn._node || toNode(mm, d)
            const imgMap = rootImgMap(mm)
            if (node && imgMap) {
              if (stray) Object.keys(stray).forEach(k => { if (!imgMap[k]) imgMap[k] = stray[k] })
              const key = newImageKey()
              imgMap[key] = res.srcs[0]
              mm.execCommand('SET_NODE_IMAGE', node, {
                url: key, title: '', width: SLOT_MAX_W, height: SLOT_MAX_H
              })
              moved++
              // уточняем по пропорции картинки, когда она декодируется
              const theKey = key
              measureImage(res.srcs[0]).then(natural => {
                if (!natural) return
                const s = slotSize(natural.width, natural.height)
                try {
                  mm.execCommand('SET_NODE_IMAGE', node, { url: theKey, title: '', width: s.width, height: s.height })
                } catch (_) {}
              })
            }
          }
          const node2 = dn._node || toNode(mm, d)
          if (node2) mm.execCommand('SET_NODE_TEXT', node2, res.html)
        }
      }
      if (dn.children) dn.children.forEach(walk)
    }
    walk(start)
    return moved
  }

  /**
   * 2.7 — слот без настоящего адреса (остался от 2.6 как `url:null` или
   * ключ без картинки в imgMap) убираем совсем: он оставляет полосу над
   * текстом, хотя картинки нет.
   * @returns {number} сколько тем почищено
   */
  function dropEmptySlots () {
    const root = dataRoot(mm)
    const tree = mm && mm.renderer && mm.renderer.renderTree
    if (!root || !tree) return 0
    const imgMap = root.imgMap || {}
    let fixed = 0
    const walk = dn => {
      if (!dn) return
      const d = (dn.data && dn.data.uid !== undefined) ? dn.data : dn
      stripNodeImgMap(d)
      const img = d.image
      if (img !== undefined && img !== null) {
        const alive = typeof img === 'string' && img !== '' &&
          (!!imgMap[img] || /^(data:|https?:)/i.test(img))
        if (!alive) {
          const node = dn._node || toNode(mm, d)
          if (node) {
            try { mm.execCommand('SET_NODE_IMAGE', node, { url: null }); fixed++ } catch (_) {}
          }
        }
      }
      if (dn.children) dn.children.forEach(walk)
    }
    walk(mm.renderer.renderTree.data)
    return fixed
  }

  /* Миграция — один раз за карту, после того как дерево отрисовано. */
  let migrated = false
  function migrateOnce () {
    if (migrated) return
    migrated = true
    try {
      const n = migrateNodeImages(null)
      const fixed = dropEmptySlots()
      if (n || fixed) console.log('[MindSheet] картинки: перенесено в слот', n, '· пустых слотов убрано', fixed)
    } catch (err) {
      console.warn('[MindSheet] миграция картинок не удалась:', err)
    }
  }

  /**
   * Вставить картинку (Blob) в активную тему. Тот же путь, что у ⌘V.
   * @returns {Promise<boolean>}  true — вставили; false — отказ (тост показан)
   */
  async function insertImageFromBlob (blob) {
    if (!blob || !/^image\//.test(blob.type || '')) {
      return false
    }
    const node = activeNode(mm)
    if (!node) {
      toast('Сначала выберите тему')
      return false
    }
    let prepared
    try {
      const raw = await new Promise((resolve, reject) => {
        const fr = new FileReader()
        fr.onload = () => resolve(String(fr.result || ''))
        fr.onerror = () => reject(fr.error || new Error('read failed'))
        fr.readAsDataURL(blob)
      })
      prepared = await prepareDataUrl(raw)
    } catch (err) {
      toast('Не удалось прочитать картинку')
      return false
    }
    if (!prepared.ok) {
      if (prepared.reason === 'too-big') {
        toast('Картинка больше 1 МБ даже после сжатия')
      } else {
        toast('Картинка не распознана')
      }
      return false
    }
    try {
      const ok = await setNodeImage(node, prepared.dataUrl)
      if (!ok) toast('Не удалось вставить картинку')
      return ok
    } catch (err) {
      toast('Не удалось вставить картинку')
      return false
    }
  }

  /** Вставить картинку из data: URL (программная проверка, синтетика). */
  async function insertImageFromDataUrl (dataUrl) {
    const node = activeNode(mm)
    if (!node) {
      toast('Сначала выберите тему')
      return false
    }
    const prepared = await prepareDataUrl(dataUrl)
    if (!prepared.ok) {
      if (prepared.reason === 'too-big') {
        toast('Картинка больше 1 МБ даже после сжатия')
      } else if (prepared.reason === 'not-image') {
        toast('Это не картинка')
      } else {
        toast('Картинка не распознана')
      }
      return false
    }
    try {
      return await setNodeImage(node, prepared.dataUrl)
    } catch (err) {
      toast('Не удалось вставить картинку')
      return false
    }
  }

  /**
   * Обработчик paste: перехватывает ТОЛЬКО картинки.
   *
   * 2.9: в редакторе темы картинку тоже вставляем сами. Почему нельзя просто
   * убрать ранний return — замер 2.9:
   *   • движок вешает свой СВОЙ capture-слушатель на `.ql-editor`, который на
   *     `clipboardData.files.length` вызывает preventDefault() и выбрасывает
   *     файл (в formats Quill нет `image`);
   *   • если ждать `bubbles:true` от `.ql-editor`, наш document-capture сработает
   *     ПЕРВЫМ, но слушатель движка всё равно получит событие и «погасит» его;
   *   • движок игнорирует синтетические события, а настоящий ⌘V с картинкой
   *     доставляется как paste на `.ql-editor`.
   * Поэтому при открытом редакторе наш слушатель встраивается ВПЕРЁД
   * движкового (bindEditorPaste), а здесь стоит stopImmediatePropagation —
   * без него Quill/движок обработает то же событие и картинка потеряется.
   */
  function onPaste (ev) {
    const cd = ev.clipboardData
    if (!cd) return
    const items = cd.items ? Array.from(cd.items) : []
    const imgItem = items.find(it => it.kind === 'file' && /^image\//.test(it.type || ''))
    if (!imgItem) return            // текст/ссылки — обычный путь (в редакторе — движку)
    ev.preventDefault()
    if (isNodeEditorOpen()) {
      // 2.9: редактор открыт — картинку всё равно вставляем в слот темы.
      ev.stopImmediatePropagation()
    }
    const blob = imgItem.getAsFile ? imgItem.getAsFile() : null
    if (!blob) return
    insertImageFromBlob(blob)
      .then(ok => { if (ok && isNodeEditorOpen()) restoreEditorFocus() })
      .catch(() => { toast('Не удалось вставить картинку') })
  }

  /** Вернуть фокус в редактор темы после вставки (R2 плана 2.9). */
  function restoreEditorFocus () {
    try {
      const quill = mm && mm.renderer && mm.renderer.textEdit && mm.renderer.textEdit.quill
      if (quill && typeof quill.focus === 'function') { quill.focus(); return true }
      const q = document.querySelector('.ql-editor')
      if (q) { q.focus(); return true }
    } catch (_) { /* оставляем как есть */ }
    return false
  }

  /**
   * 2.9: движок вешает свой paste-слушатель на `.ql-editor` в capture-фазе и
   * гасит файловые вставки. Ставим свой ровно на то же место ВПЕРЁД него —
   * так onPaste получает событие первым и может его забрать.
   * Вызывается при открытии редактора (см. observeEditor).
   */
  function bindEditorPaste (qlRoot) {
    if (!qlRoot || qlRoot.__prismPasteBound) return false
    qlRoot.__prismPasteBound = true
    qlRoot.addEventListener('paste', onPaste, true)
    return true
  }

  /** Следим за появлением `.ql-editor` (редактор создаётся движком на лету). */
  let editorObserver = null
  function observeEditor () {
    if (editorObserver || !document.body) return
    const find = () => {
      const q = document.querySelector('.ql-editor')
      if (q) bindEditorPaste(q)
    }
    editorObserver = new MutationObserver(find)
    editorObserver.observe(document.body, { childList: true, subtree: true })
    find()
  }

  /** Открыть ссылку: Electron — системный браузер; браузер — новая вкладка. */
  function openLink (url) {
    if (!url) return false
    const target = String(url)
    if (!/^https?:\/\//i.test(target)) return false
    const ps = window.prismShell
    if (ps && typeof ps.openExternal === 'function') {
      try { ps.openExternal(target); return true } catch (_) { /* падаем в window.open */ }
    }
    try {
      const w = window.open(target, '_blank', 'noopener')
      return !!w
    } catch (_) {
      return false
    }
  }

  /** Ссылка в тексте темы: <a> внутри узла .smm-node. */
  function findLinkAt (e) {
    const t = e.target
    if (!t || !t.closest) return null
    const a = t.closest('#map .smm-node a[href]')
    if (!a) return null
    const href = a.getAttribute('href')
    if (!href || !/^https?:\/\//i.test(href)) return null
    return href
  }

  /** Ctrl/⌘+клик по ссылке в теме → открыть в системном браузере. */
  function onClick (e) {
    // Ctrl на macOS = right-click; ссылки открываем по ⌘ (meta) на mac, ctrl на остальных
    const isMac = /mac/i.test(navigator.platform || navigator.userAgent || '')
    const mod = isMac ? e.metaKey : e.ctrlKey
    if (!mod) return
    const href = findLinkAt(e)
    if (!href) return
    e.preventDefault()
    e.stopPropagation()
    openLink(href)
  }

  function bind () {
    if (bound) return
    bound = true
    document.addEventListener('paste', onPaste, true)
    document.addEventListener('click', onClick, true)
    // 2.9: `.ql-editor` движка появляется на лету — держим на нём свой paste-слушатель.
    observeEditor()
  }

  bind()

  /* 2.7: миграция карт 2.5–2.6. paste.js поднимается ПОЗЖЕ первого рендера
     карты, поэтому ждём не «рендер закончился», а появление дерева с
     картой в тексте: опрос раз в кадр (до ~20 с) + события движка. */
  const migrateIfNeeded = () => {
    if (migrated) return
    const root = dataRoot(mm)
    if (!root) return
    migrateOnce()
  }
  const trySubscribe = () => {
    if (!mm || typeof mm.on !== 'function') return
    TREE_EVENTS.forEach(ev => {
      try { mm.on(ev, migrateIfNeeded) } catch (_) {}
    })
  }
  trySubscribe()
  let tries = 0
  const timer = setInterval(() => {
    tries++
    migrateIfNeeded()
    if (migrated || tries > 120) clearInterval(timer)
  }, 150)
  setTimeout(migrateIfNeeded, 0)

  return {
    onPaste,
    prepareDataUrl,
    insertImageFromBlob,
    insertImageFromDataUrl,
    setNodeImage,
    migrateNodeImages,
    dropEmptySlots,
    takeTextImages,
    openLink,
    isNodeEditorOpen,
    bindEditorPaste,
    observeEditor,
    restoreEditorFocus,
    slotSize,
    MAX_WIDTH,
    MAX_BYTES,
    SLOT_MAX_W,
    SLOT_MAX_H
  }
}

export default initPaste
