// MindSheet v2.24 — ядро работы с деревом карты (чтение и запись).
//
// Чистые функции без DOM, без fs и без импортов: один и тот же код годится
// и странице (ESM), и MCP-серверу (через сборку в map-core.cjs, scripts/sync-core.mjs).
//
// Формат карты (см. ФОРМАТ.md):
//   { app:'MindSheet', version:2, activeSheetId:'s_…',
//     sheets:[ { id:'s_…', title:'…', data:{ layout, root:{data:{text,uid,note},children:[]}, theme, view } } ] }
//
// Тема адресуется uid'ом (основной способ) или путём — массивом индексов детей
// от корня: [] — корень, [0,2] — третий ребёнок первой ветви. Путь «плывёт»
// после вставки/удаления соседей, поэтому ответы инструментов всегда отдают uid.

/* ── лимиты (жёсткие, проверяются до записи) ─────────────────── */

export const LIMITS = Object.freeze({
  MAX_MAP_BYTES: 20 * 1024 * 1024, // 20 МБ на файл карты
  MAX_NODES: 5000,                 // тем на карту (все листы)
  MAX_TEXT: 2000,                  // символов в тексте темы
  MAX_NOTE: 20000,                 // символов в заметке
  MAX_SHEETS: 200,                 // листов в карте
  MAX_DEPTH: 32,                   // глубина дерева
  MAX_TITLE: 64,                   // название карты
  MAX_SHEET_TITLE: 48,             // название листа
  MAX_WRITE_OPS: 50,               // apply_plan: операций в пакете
  MAX_TREE_NODES: 500,             // create_map: узлов в переданном дереве
  /* 2.24 §5.4: страница read_map — 150 строк за вызов, дальше truncated.
     Явный maxNodes до 2000 — для точечного чтения большого листа. */
  READ_MAX_NODES: 150,             // read_map: страница по умолчанию
  READ_MAX_NODES_CAP: 2000,        // read_map: максимум
  READ_MAX_DEPTH: 8,               // read_map: глубина по умолчанию
  SEARCH_LIMIT: 50,                // search_topics: по умолчанию
  SEARCH_LIMIT_CAP: 200,           // search_topics: максимум
  TOOL_RESULT_CHARS: 4000          // обрезка результата инструмента в чате
})

/* ── текст ──────────────────────────────────────────────────── */

const ENTITIES = [
  ['&nbsp;', ' '], ['&amp;', '&'], ['&lt;', '<'], ['&gt;', '>'],
  ['&quot;', '"'], ['&#39;', "'"], ['&apos;', "'"]
]

/** HTML темы → плоский текст: снять теги, раскрыть основные сущности. */
export function htmlToText (raw) {
  let s = raw == null ? '' : String(raw)
  if (!s) return ''
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n')
  s = s.replace(/<[^>]*>/g, '')
  for (const [ent, ch] of ENTITIES) s = s.split(ent).join(ch)
  return s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

/** Текст узла дерева (node.data.text) плоским текстом. */
export function textOf (node) {
  if (!node) return ''
  const d = node.data || node
  return htmlToText(d && d.text)
}

/** Текст из data темы (или прямо из строки). */
export function plainText (data) {
  if (data == null) return ''
  if (typeof data === 'string') return htmlToText(data)
  return htmlToText(data.text)
}

/** Экранирование текста для rich-text темы: & < > и переводы строк. */
export function escapeHtml (value) {
  const s = value == null ? '' : String(value)
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>')
}

/** Строка темы для ответа инструмента: ≤ 200 символов, без переносов. */
export function shortText (value, max = 200) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/* ── дерево ─────────────────────────────────────────────────── */

export function childrenOf (node) {
  return node && Array.isArray(node.children) ? node.children : []
}

/** Узел по пути индексов; null — путь не существует. */
export function nodeAt (root, indexPath) {
  let node = root
  for (const raw of indexPath || []) {
    const i = Number(raw)
    if (!Number.isInteger(i) || i < 0) return null
    const kids = childrenOf(node)
    if (!kids[i]) return null
    node = kids[i]
  }
  return node || null
}

/** Путь (массив индексов) до узла с данным uid; null — нет такого. */
export function pathOfUid (root, uid) {
  const want = String(uid == null ? '' : uid)
  if (!want) return null
  const walk = (node, path) => {
    if (!node) return null
    const d = node.data || {}
    if (String(d.uid == null ? '' : d.uid) === want) return path
    const kids = childrenOf(node)
    for (let i = 0; i < kids.length; i++) {
      const found = walk(kids[i], path.concat(i))
      if (found) return found
    }
    return null
  }
  return walk(root, [])
}

/**
 * Найти узел по Target: { uid } или { path } (или сам uid/путь).
 * Возвращает { node, path, uid } | null.
 */
export function findByTarget (root, target) {
  if (!root) return null
  let path = null
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    if (target.uid != null && String(target.uid) !== '') {
      path = pathOfUid(root, target.uid)
    } else if (Array.isArray(target.path)) {
      path = target.path.map(Number)
      if (!nodeAt(root, path)) path = null
    }
  } else if (Array.isArray(target)) {
    path = target.map(Number)
    if (!nodeAt(root, path)) path = null
  } else if (typeof target === 'string') {
    path = pathOfUid(root, target)
  }
  if (!path) return null
  const node = nodeAt(root, path)
  if (!node) return null
  return { node, path, uid: String((node.data && node.data.uid) || '') }
}

/** Сколько тем в поддереве (сам узел считается). */
export function countNodes (node) {
  if (!node) return 0
  const kids = childrenOf(node)
  let n = 1
  for (const k of kids) n += countNodes(k)
  return n
}

/** Глубина поддерева: у листа 1. */
export function depthOf (node) {
  if (!node) return 0
  let max = 0
  for (const k of childrenOf(node)) max = Math.max(max, depthOf(k))
  return max + 1
}

/** Обход в ширину: cb(node, path, depth). Останавливается, если cb вернул false. */
export function walkBreadth (root, cb) {
  if (!root) return
  const queue = [{ node: root, path: [], depth: 0 }]
  while (queue.length) {
    const item = queue.shift()
    if (cb(item.node, item.path, item.depth) === false) return
    childrenOf(item.node).forEach((child, i) => {
      queue.push({ node: child, path: item.path.concat(i), depth: item.depth + 1 })
    })
  }
}

/** Обход в глубину: cb(node, path, depth). */
export function walkDepth (root, cb, path = [], depth = 0) {
  if (!root) return
  if (cb(root, path, depth) === false) return
  childrenOf(root).forEach((child, i) => walkDepth(child, cb, path.concat(i), depth + 1))
}

/* ── листы и карта ──────────────────────────────────────────── */

export function sheetsOf (data) {
  return data && Array.isArray(data.sheets) ? data.sheets : []
}

/** Лист по id (или активный, если id не задан). */
export function sheetById (data, sheetId) {
  const sheets = sheetsOf(data)
  if (!sheets.length) return null
  if (sheetId != null && String(sheetId) !== '') {
    return sheets.find(s => s && String(s.id) === String(sheetId)) || null
  }
  return sheets.find(s => s && s.id === data.activeSheetId) || sheets[0] || null
}

export function rootOfSheet (sheet) {
  return sheet && sheet.data ? sheet.data.root || null : null
}

/** UUID темы. crypto.randomUUID есть и в Electron-странице, и в Node 22. */
export function newUid () {
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch (_) {}
  const hex = n => Math.floor(Math.random() * n).toString(36).padStart(2, '0')
  return 'u' + Date.now().toString(36) + hex(1296) + hex(1296) + hex(1296) + hex(1296)
}

/* ── валидация ──────────────────────────────────────────────── */

/**
 * Проверить и починить карту перед записью.
 * - листы: ≥ 1, id — непустые строки и уникальны, title — строка;
 * - дерево: children — массив, text — строка, uid — непустой и уникальный
 *   (отсутствующие генерируются и остаются в data — иначе темы не адресовать);
 * - лимиты: глубина ≤ MAX_DEPTH, тем ≤ MAX_NODES.
 * @returns {{ok:true, data, addedUids:number, nodes:number}} | {{ok:false, error:{code,message}}}
 */
export function validateMap (data) {
  if (!data || typeof data !== 'object') {
    return { ok: false, error: { code: 'corrupt', message: 'данные карты не объект' } }
  }
  const sheets = sheetsOf(data)
  if (!sheets.length) {
    return { ok: false, error: { code: 'corrupt', message: 'в карте нет ни одного листа' } }
  }
  if (sheets.length > LIMITS.MAX_SHEETS) {
    return { ok: false, error: { code: 'too_big', message: 'листов больше ' + LIMITS.MAX_SHEETS } }
  }
  const sheetIds = new Set()
  const uids = new Set()
  let addedUids = 0
  let total = 0

  for (const sheet of sheets) {
    if (!sheet || typeof sheet !== 'object' || !sheet.id) {
      return { ok: false, error: { code: 'corrupt', message: 'у листа нет id' } }
    }
    if (sheetIds.has(sheet.id)) {
      return { ok: false, error: { code: 'corrupt', message: 'повторяется id листа ' + sheet.id } }
    }
    sheetIds.add(sheet.id)
    if (typeof sheet.title !== 'string' || !sheet.title) sheet.title = 'Лист'
    if (sheet.title.length > LIMITS.MAX_SHEET_TITLE) sheet.title = sheet.title.slice(0, LIMITS.MAX_SHEET_TITLE)
    const root = rootOfSheet(sheet)
    if (!root || typeof root !== 'object') {
      return { ok: false, error: { code: 'corrupt', message: 'у листа «' + sheet.title + '» нет дерева' } }
    }

    let bad = null
    walkDepth(root, (node, path, depth) => {
      if (bad) return false
      if (!node || typeof node !== 'object') { bad = { code: 'corrupt', message: 'узел не объект' }; return false }
      if (!node.data || typeof node.data !== 'object') node.data = {}
      if (typeof node.data.text !== 'string') {
        bad = { code: 'corrupt', message: 'у темы нет текста (' + JSON.stringify(path) + ')' }
        return false
      }
      if (!Array.isArray(node.children)) node.children = []
      if (depth > LIMITS.MAX_DEPTH) {
        bad = { code: 'too_big', message: 'глубина больше ' + LIMITS.MAX_DEPTH }
        return false
      }
      let uid = node.data.uid == null ? '' : String(node.data.uid)
      if (!uid || uids.has(uid)) {
        uid = newUid()
        node.data.uid = uid
        addedUids++
      }
      uids.add(uid)
      total++
      if (total > LIMITS.MAX_NODES) {
        bad = { code: 'too_big', message: 'тем больше ' + LIMITS.MAX_NODES }
        return false
      }
      return true
    })
    if (bad) return { ok: false, error: bad }
  }

  if (data.activeSheetId && !sheetIds.has(data.activeSheetId)) {
    data.activeSheetId = sheets[0].id
  }
  return { ok: true, data, addedUids, nodes: total }
}

/** Число тем во всех листах карты. */
export function countMapNodes (data) {
  let n = 0
  for (const sheet of sheetsOf(data)) n += countNodes(rootOfSheet(sheet))
  return n
}

/* ── запись: тексты, узлы, вставка/удаление/перенос ────────────
   Всё чистое: правит переданный объект данных карты и ничего не пишет.
   Один и тот же код идёт странице и MCP (сборка map-core.cjs), поэтому
   здесь нет ни DOM, ни fs, ни асинхронности. */

/** Текст темы в формате rich-text: <p>…</p>, переносы → <br>, HTML экранирован. */
export function textToHtml (text) {
  return '<p>' + escapeHtml(text) + '</p>'
}

/** Новая тема: uid задаётся заранее — ответ инструмента точный, искать по тексту не надо. */
export function makeNode (text, uid) {
  return { data: { uid: uid || newUid(), text: textToHtml(text), richText: true }, children: [] }
}

/**
 * Дерево из аргумента create_map: [{text, children[]}] → узлы карты.
 * @returns {{ok:true, node, count:number}|{ok:false, error:{code,message}}}
 */
export function treeToNode (tree, budget) {
  const box = budget || { n: 0 }
  if (tree == null) return { ok: true, node: null, count: 0 }
  if (typeof tree !== 'object' || Array.isArray(tree)) {
    return { ok: false, error: { code: 'invalid', message: 'tree — объект {text, children[]}' } }
  }
  const text = typeof tree.text === 'string' ? tree.text : String(tree.text == null ? '' : tree.text)
  if (text.length > LIMITS.MAX_TEXT) {
    return { ok: false, error: { code: 'too_big', message: 'текст темы больше ' + LIMITS.MAX_TEXT } }
  }
  box.n++
  if (box.n > LIMITS.MAX_TREE_NODES) {
    return { ok: false, error: { code: 'too_big', message: 'в дереве больше ' + LIMITS.MAX_TREE_NODES + ' тем' } }
  }
  const node = makeNode(text)
  const kids = Array.isArray(tree.children) ? tree.children : []
  for (const child of kids) {
    const sub = treeToNode(child, box)
    if (!sub.ok) return sub
    if (sub.node) node.children.push(sub.node)
  }
  return { ok: true, node, count: box.n }
}

/** Родитель и индекс узла по пути. null — пути нет. */
export function parentOf (root, indexPath) {
  const path = (indexPath || []).map(Number)
  if (!path.length) return null
  const parent = nodeAt(root, path.slice(0, -1))
  if (!parent) return null
  const index = path[path.length - 1]
  const kids = childrenOf(parent)
  if (!kids[index]) return null
  return { parent, index, kids }
}

/** Путь a — предок пути b (или совпадает)? */
export function pathIsInside (a, b) {
  const one = (a || []).map(Number)
  const two = (b || []).map(Number)
  if (one.length > two.length) return false
  for (let i = 0; i < one.length; i++) if (one[i] !== two[i]) return false
  return true
}

/**
 * Вставить узел ребёнком parentPath. index < 0 — в конец.
 * @returns {{ok:true, path:number[]}|{ok:false, error:{code,message}}}
 */
export function insertChild (root, parentPath, node, index) {
  const parent = nodeAt(root, parentPath || [])
  if (!parent) {
    return { ok: false, error: { code: 'not_found', message: 'родитель не найден по пути ' + JSON.stringify(parentPath || []) } }
  }
  if (!Array.isArray(parent.children)) parent.children = []
  const at = Number.isInteger(index) && index >= 0 ? Math.min(index, parent.children.length) : parent.children.length
  parent.children.splice(at, 0, node)
  return { ok: true, path: (parentPath || []).map(Number).concat(at) }
}

/** Вставить узел рядом с refPath: where = 'before' | 'after' (тот же родитель). */
export function insertSibling (root, refPath, node, where) {
  const found = parentOf(root, refPath)
  if (!found) {
    return { ok: false, error: { code: 'not_found', message: 'тема не найдена по пути ' + JSON.stringify(refPath || []) } }
  }
  const at = where === 'before' ? found.index : found.index + 1
  found.kids.splice(at, 0, node)
  return { ok: true, path: (refPath || []).map(Number).slice(0, -1).concat(at) }
}

/** Вынуть узел по пути. Возвращает сам узел, его родителя и индекс. */
export function removeAt (root, indexPath) {
  const found = parentOf(root, indexPath)
  if (!found) {
    return { ok: false, error: { code: 'not_found', message: 'тема не найдена по пути ' + JSON.stringify(indexPath || []) } }
  }
  const [node] = found.kids.splice(found.index, 1)
  return { ok: true, node, parentPath: (indexPath || []).map(Number).slice(0, -1), index: found.index }
}

/**
 * Перенести узел: fromPath → ребёнком parentPath (index < 0 — в конец).
 * Отказ, если цель внутри самого узла (иначе дерево замкнётся).
 */
export function moveAt (root, fromPath, parentPath, index) {
  const from = (fromPath || []).map(Number)
  const to = (parentPath || []).map(Number)
  if (!from.length) return { ok: false, error: { code: 'refused', message: 'корень перемещать нельзя' } }
  if (pathIsInside(from, to)) {
    return { ok: false, error: { code: 'refused', message: 'нельзя переместить тему внутрь её же подтемы' } }
  }
  if (!nodeAt(root, to)) {
    return { ok: false, error: { code: 'not_found', message: 'новый родитель не найден по пути ' + JSON.stringify(to) } }
  }
  const cut = removeAt(root, from)
  if (!cut.ok) return cut
  /* после вынимания путь цели мог сдвинуться, если цель — сосед справа в том
     же родителе. index считается уже по списку БЕЗ вынутого узла. */
  let target = to
  if (pathIsInside(cut.parentPath, to) && to.length === cut.parentPath.length + 1 &&
      to[to.length - 1] > cut.index) {
    target = to.slice(0, -1).concat(to[to.length - 1] - 1)
  }
  const at = Number.isInteger(index) && index >= 0 ? index : -1
  const ins = insertChild(root, target, cut.node, at)
  if (!ins.ok) return ins
  return { ok: true, path: ins.path, from, to: target }
}

/** «Лист N» — первый свободный номер (как SheetManager._nextSheetNumber). */
export function nextSheetTitle (sheets) {
  const taken = new Set((sheets || []).map(s => (s && s.title) || ''))
  let n = 1
  while (taken.has('Лист ' + n)) n++
  return 'Лист ' + n
}

/** Индекс листа по id (-1 — нет такого). */
export function sheetIndexById (data, sheetId) {
  return sheetsOf(data).findIndex(s => s && String(s.id) === String(sheetId))
}

/** Глубокая копия данных карты (для «сначала проверить на копии»). */
export function cloneData (data) {
  try { return JSON.parse(JSON.stringify(data)) } catch (_) { return null }
}
