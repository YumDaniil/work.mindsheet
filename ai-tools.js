// MindSheet v2.24 — инструменты ИИ-чата: чтение (заход A) и запись (заход B).
//
// Реестр один на оба режима: tools-режим отдаёт TOOLS модели как
// {type:'function', function:{name, description, parameters}}, JSON-режим
// строит из того же реестра текстовый список. Выполнение — одна точка
// runTool(name, args, ctx) с try/catch: инструмент никогда не бросает,
// а возвращает {ok:false, error:{code, message}}.
//
// ctx = { mm, sheets, router, library, snapshot, toast }.
// Модуль не лезет в DOM панели чата: только карта, листы, библиотека.
//
// 19 инструментов (2.25): 4 чтения + 12 записи/навигации + пакетный apply_plan + open_url + web_search.
// Запись идёт тремя путями (план §2.3–2.4):
//   • открытая карта, активный лист → только mm.execCommand (история движка);
//   • открытая карта, неактивный лист → sheet.data в памяти + saveNowAsync;
//   • закрытая карта → store.writeClosedMap (замок, mtime, снимок, одна запись).
// Удаления — только с одноразовым токеном (need_confirm), см. §5.2.

import * as store from './ai-store.js'
import * as libModule from './library.js'
import * as webClient from './web-client.js'
import { load as loadSettings } from './settings-state.js'
import {
  LIMITS, cloneData, countNodes, countMapNodes, findByTarget, insertChild, insertSibling,
  makeNode, moveAt, nextSheetTitle, nodeAt, newUid, pathIsInside, pathOfUid, plainText,
  removeAt, rootOfSheet, sheetById, shortText, sheetsOf, textOf, textToHtml, treeToNode, walkBreadth
} from './map-core.js'

/* ── описания инструментов ──────────────────────────────────── */

const READ_TOOLS = [
  {
    name: 'get_state',
    description: 'Что открыто у пользователя сейчас: экран (редактор/обзор), карта, лист, ' +
      'выделенные темы, есть ли несохранённые правки. Вызывай первым в диалоге и после навигации.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false
    },
    mutates: false,
    needsConfirm: false
  },
  {
    name: 'list_maps',
    description: 'Все карты библиотеки: id, название, папка, дата обновления, число листов и тем, ' +
      'какая карта открыта. Папки — отдельным списком. Корзина — только по includeTrash.',
    parameters: {
      type: 'object',
      properties: {
        includeTrash: { type: 'boolean', description: 'показать корзину (по умолчанию false)' },
        folderId: { type: 'string', description: 'только карты этой папки' }
      },
      additionalProperties: false
    },
    mutates: false,
    needsConfirm: false
  },
  {
    name: 'read_map',
    description: 'Прочитать карту: все листы (id, название, активный, число тем) и темы листа — ' +
      'uid, путь, глубина, текст. Больше maxNodes тем — truncated и nextOffset для следующей страницы.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string', description: 'id карты из list_maps' },
        sheetId: { type: 'string', description: 'id листа; без него — активный лист карты' },
        sheet: { type: 'string', description: 'название листа (если id неизвестен)' },
        depth: { type: 'integer', description: 'глубина, по умолчанию 8' },
        maxNodes: { type: 'integer', description: 'тем за вызов, по умолчанию 400, максимум 2000' },
        offset: { type: 'integer', description: 'с какой темы продолжить (nextOffset прошлого ответа)' },
        notes: { type: 'boolean', description: 'отдать заметки тем (до 80 символов)' },
        raw: { type: 'boolean', description: 'текст как в файле, с HTML (по умолчанию плоский)' }
      },
      required: ['mapId'],
      additionalProperties: false
    },
    mutates: false,
    needsConfirm: false
  },
  {
    name: 'search_topics',
    description: 'Поиск по тексту тем (и заметкам) во всех картах и листах. Возвращает карту, лист, ' +
      'uid, путь и фрагмент. Для вопроса «где у меня про X» — дешевле, чем читать карты целиком.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'что искать' },
        mapId: { type: 'string', description: 'только в этой карте' },
        sheetId: { type: 'string', description: 'только в этом листе' },
        inNotes: { type: 'boolean', description: 'искать и в заметках (по умолчанию true)' },
        caseSensitive: { type: 'boolean', description: 'учитывать регистр (по умолчанию false)' },
        limit: { type: 'integer', description: 'совпадений, по умолчанию 50, максимум 200' }
      },
      required: ['query'],
      additionalProperties: false
    },
    mutates: false,
    needsConfirm: false
  }
]

/* ── общие помощники ────────────────────────────────────────── */

function editorVisible () {
  try {
    const el = document.getElementById('editor')
    return !!(el && !el.hidden)
  } catch (_) {
    return false
  }
}

function activeUidList (mm) {
  const out = []
  try {
    const list = (mm && mm.renderer && mm.renderer.activeNodeList) || []
    for (const inst of list) {
      let uid = ''
      try {
        if (inst && inst.uid != null) uid = String(inst.uid)
        else if (inst && inst.nodeData && inst.nodeData.data && inst.nodeData.data.uid != null) {
          uid = String(inst.nodeData.data.uid)
        }
      } catch (_) {}
      if (uid) out.push(uid)
    }
  } catch (_) {}
  return out
}

/** Текущее состояние: карта, лист, выделение, «грязно». */
export function currentState (ctx = {}) {
  const router = ctx.router || (typeof window !== 'undefined' ? window.__router : null)
  const sheets = ctx.sheets || (typeof window !== 'undefined' ? window.__sheets : null)
  const mm = ctx.mm || (typeof window !== 'undefined' ? window.__mm : null)
  const lib = ctx.library || libModule || null

  const editor = editorVisible()
  let currentId = null
  try {
    currentId = router && typeof router.state === 'function' ? (router.state().currentId || null) : null
  } catch (_) { currentId = null }
  if (!currentId) {
    try {
      const m = String(location.hash || '').match(/^#\/map\/(.+)$/)
      if (m) currentId = decodeURIComponent(m[1])
    } catch (_) {}
  }
  const map = currentId && lib && typeof lib.get === 'function' ? lib.get(currentId) : null

  let sheet = null
  let sheetIndex = 0
  let sheetCountN = 0
  let root = null
  /* 2.24 (B): в обзоре редактор скрыт — листа и выделения «на экране» нет,
     даже если движок помнит прошлую карту (иконки листов в рейле остаются). */
  const onScreen = !!(editor && currentId)
  try {
    const list = (sheets && sheets.sheets) || []
    sheetCountN = list.length
    const activeId = sheets && sheets.activeId
    const found = onScreen && activeId ? list.find(s => s && s.id === activeId) : null
    if (found) {
      sheet = found
      sheetIndex = list.indexOf(found)
      root = rootOfSheet(found)
    }
  } catch (_) {}

  const uids = onScreen ? activeUidList(mm) : []
  const selection = uids.map(uid => {
    const path = root ? pathOfUid(root, uid) : null
    const found = root && path ? findByTarget(root, path) : null
    return {
      uid,
      text: found ? shortText(textOf(found.node), 120) : '',
      path: path || []
    }
  })

  let dirty = false
  try { dirty = !!(router && typeof router.state === 'function' && router.state().dirty) } catch (_) {}

  return {
    screen: editor && currentId ? 'editor' : 'browser',
    mapId: currentId || null,
    map,
    sheet: sheet ? { id: sheet.id, title: sheet.title || 'Лист', index: sheetIndex, count: sheetCountN } : null,
    selection,
    dirty
  }
}

/** Строка «что видит ИИ» для панели и системного промпта. */
export function contextLine (ctx = {}) {
  const s = currentState(ctx)
  if (s.screen !== 'editor' || !s.mapId) return 'Обзор карт'
  const title = (s.map && s.map.title) || 'Без названия'
  let line = 'Карта «' + title + '» (id ' + s.mapId + ')'
  if (s.sheet) {
    line += ' · лист «' + s.sheet.title + '»' + (s.sheet.count > 1 ? ' (' + (s.sheet.index + 1) + ' из ' + s.sheet.count + ')' : '')
  }
  if (s.selection.length) {
    line += ' · тема «' + (s.selection[0].text || '(без текста)') + '»'
    if (s.selection.length > 1) line += ' и ещё ' + (s.selection.length - 1)
  }
  let total = 0
  try { total = store.listMaps().length } catch (_) {}
  line += '. Всего карт в библиотеке: ' + total + '.'
  return line
}

function intArg (value, def, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, Math.round(n)))
}

function argOf (args, ...names) {
  for (const n of names) {
    if (args && args[n] != null && args[n] !== '') return args[n]
  }
  return undefined
}

/* ── 1. get_state ───────────────────────────────────────────── */

async function toolGetState (args, ctx) {
  const s = currentState(ctx)
  const data = {
    screen: s.screen,
    map: s.mapId ? { id: s.mapId, title: (s.map && s.map.title) || 'Без названия' } : null,
    sheet: s.sheet,
    selection: s.selection,
    dirty: s.dirty
  }
  let summary = 'Обзор карт'
  if (data.map) {
    summary = 'Открыта карта «' + data.map.title + '»'
    if (data.sheet) summary += ', лист «' + data.sheet.title + '»'
    if (data.selection.length) summary += ', выделено тем: ' + data.selection.length
  }
  return { ok: true, data, summary }
}

/* ── 2. list_maps ───────────────────────────────────────────── */

async function toolListMaps (args, ctx) {
  const s = currentState(ctx)
  const res = await store.listMapsFull({
    includeTrash: args && args.includeTrash === true,
    folderId: argOf(args, 'folderId'),
    openId: s.mapId,
    liveData: s.mapId && ctx && ctx.snapshot ? ctx.snapshot() : null
  })
  if (!res.ok) return res
  const maps = res.maps
  const themes = maps.reduce((n, m) => n + (m.nodes || 0), 0)
  const summary = maps.length
    ? 'Карт: ' + maps.length + ' · листов ' + maps.reduce((n, m) => n + (m.sheets || 0), 0) +
      ' · тем ' + themes + (res.trash && res.trash.length ? ' · в корзине ' + res.trash.length : '')
    : 'Карт пока нет'
  const data = { maps, folders: res.folders }
  if (res.trash) data.trash = res.trash
  return { ok: true, data, summary }
}

/* ── 3. read_map ────────────────────────────────────────────── */

function resolveSheet (data, args) {
  const id = argOf(args, 'sheetId')
  const name = argOf(args, 'sheet', 'sheetTitle')
  if (id) {
    const sheet = sheetById(data, String(id))
    return sheet ? { sheet } : { error: store.fail('not_found', 'лист ' + id + ' не найден') }
  }
  if (name) {
    const matches = sheetsOf(data).filter(s => s && s.title === String(name))
    if (!matches.length) return { error: store.fail('not_found', 'лист «' + name + '» не найден') }
    if (matches.length > 1) {
      return { error: store.fail('ambiguous', 'лист «' + name + '» встречается ' + matches.length + ' раза — укажите sheetId') }
    }
    return { sheet: matches[0] }
  }
  return { sheet: sheetById(data, null) }
}

async function toolReadMap (args, ctx) {
  const mapId = argOf(args, 'mapId', 'map', 'id')
  if (!mapId) return store.fail('invalid', 'нужен mapId — id карты из list_maps')
  const s = currentState(ctx)
  const live = s.mapId && String(s.mapId) === String(mapId) && ctx && typeof ctx.snapshot === 'function'
    ? ctx.snapshot()
    : null
  const r = await store.readMapFile(String(mapId), { liveData: live })
  if (!r.ok) return r

  const data = r.data
  const picked = resolveSheet(data, args || {})
  if (picked.error) return picked.error
  const sheet = picked.sheet
  if (!sheet) return store.fail('not_found', 'в карте «' + (r.map.title || mapId) + '» нет листов')

  const maxNodes = intArg(argOf(args, 'maxNodes', 'limit'), LIMITS.READ_MAX_NODES, 1, LIMITS.READ_MAX_NODES_CAP)
  const offset = intArg(argOf(args, 'offset'), 0, 0, LIMITS.MAX_NODES)
  const maxDepth = intArg(argOf(args, 'depth'), LIMITS.READ_MAX_DEPTH, 0, LIMITS.MAX_DEPTH)
  const wantNotes = (args && (args.notes === true || args.withNotes === true)) === true
  const raw = !!(args && args.raw === true)
  const root = rootOfSheet(sheet)
  if (!root) return store.fail('corrupt', 'у листа «' + (sheet.title || '') + '» нет дерева')

  const all = []
  walkBreadth(root, (node, path, depth) => {
    if (depth > maxDepth) return false
    all.push({ node, path, depth })
  })
  const slice = all.slice(offset, offset + maxNodes)
  const nodes = slice.map(item => {
    const d = item.node.data || {}
    const out = {
      uid: String(d.uid == null ? '' : d.uid),
      path: item.path,
      depth: item.depth,
      text: raw ? String(d.text == null ? '' : d.text) : plainText(d),
      kids: (item.node.children || []).length
    }
    if (wantNotes && typeof d.note === 'string' && d.note) out.note = shortText(d.note, 80)
    return out
  })
  const remaining = Math.max(0, all.length - (offset + nodes.length))
  const truncated = remaining > 0

  const sheets = sheetsOf(data).map(sh => ({
    id: sh.id,
    title: sh.title || 'Лист',
    active: sh.id === data.activeSheetId,
    nodes: countNodes(rootOfSheet(sh))
  }))
  const total = sheets.reduce((n, sh) => n + sh.nodes, 0)
  const summary = 'Карта «' + (r.map.title || mapId) + '»: ' + sheets.length + ' л., тем ' + total +
    ' · лист «' + (sheet.title || '') + '»: ' + all.length + ' тем' +
    (truncated ? ' (показано ' + nodes.length + ', дальше ' + remaining + ')' : '')

  return {
    ok: true,
    summary,
    data: {
      map: { id: r.map.id, title: r.map.title || '', updated: r.map.updated || 0 },
      sheet: { id: sheet.id, title: sheet.title || 'Лист' },
      sheets,
      nodes,
      total: all.length,
      truncated,
      remaining,
      nextOffset: truncated ? offset + nodes.length : null
    }
  }
}

/* ── 4. search_topics ───────────────────────────────────────── */

async function toolSearchTopics (args, ctx) {
  const query = String(argOf(args, 'query', 'q') || '').trim()
  if (!query) return store.fail('invalid', 'нужен query — что искать')
  const caseSensitive = !!(args && args.caseSensitive === true)
  const inNotes = !(args && args.inNotes === false)
  const limit = intArg(argOf(args, 'limit'), LIMITS.SEARCH_LIMIT, 1, LIMITS.SEARCH_LIMIT_CAP)
  const wantMap = argOf(args, 'mapId', 'map')
  const wantSheet = argOf(args, 'sheetId')
  const needle = caseSensitive ? query : query.toLowerCase()
  const s = currentState(ctx)

  const maps = wantMap ? [store.getMap(String(wantMap))].filter(Boolean) : store.listMaps()
  if (wantMap && !maps.length) return store.fail('not_found', 'карта ' + wantMap + ' не найдена')

  const hits = []
  let total = 0
  for (const map of maps) {
    const live = s.mapId === map.id && ctx && typeof ctx.snapshot === 'function' ? ctx.snapshot() : null
    const r = await store.readMapFile(map.id, { liveData: live })
    if (!r.ok) continue
    for (const sheet of sheetsOf(r.data)) {
      if (wantSheet && String(sheet.id) !== String(wantSheet)) continue
      const root = rootOfSheet(sheet)
      if (!root) continue
      walkBreadth(root, (node, path) => {
        const d = node.data || {}
        const text = plainText(d)
        const note = inNotes && typeof d.note === 'string' ? d.note : ''
        const hayText = caseSensitive ? text : text.toLowerCase()
        const hayNote = caseSensitive ? note : note.toLowerCase()
        const inText = hayText.includes(needle)
        const inNote = note && hayNote.includes(needle)
        if (!inText && !inNote) return
        total++
        if (hits.length >= limit) return
        const at = inText ? hayText.indexOf(needle) : hayNote.indexOf(needle)
        const src = inText ? text : note
        const from = Math.max(0, at - 30)
        hits.push({
          mapId: map.id,
          mapTitle: map.title || '',
          sheetId: sheet.id,
          sheetTitle: sheet.title || 'Лист',
          uid: String(d.uid == null ? '' : d.uid),
          path,
          text: shortText(src, 120),
          match: inText ? 'text' : 'note',
          fragment: shortText(src.slice(from, from + 120), 120)
        })
      })
    }
  }
  const truncated = hits.length >= limit && total > hits.length
  return {
    ok: true,
    summary: total ? 'Найдено ' + total + ' совпадений по «' + query + '»' + (truncated ? ', показано ' + hits.length : '')
      : 'По «' + query + '» ничего не найдено',
    data: { total, truncated, hits }
  }
}

/* ── описания: запись и навигация (заход B, план §1.3) ─────────
   Схемы нарочно короткие: модель должна понимать, что ей можно, а что нет
   (нельзя папки, XMind, оформление, удаление без подтверждения). */

const TARGET_SCHEMA = {
  type: 'object',
  description: 'Адрес темы: {uid:"…"} — предпочтительно, {path:[0,2]} — запасной',
  properties: {
    uid: { type: 'string' },
    path: { type: 'array', items: { type: 'integer' } }
  },
  additionalProperties: false
}

const WRITE_TOOLS = [
  {
    name: 'create_map',
    description: 'Создать карту: пустую или сразу с деревом тем (≤ 500). Имя делается уникальным ' +
      '(«Карта», «Карта 2»). Папка — только существующая. Карту делает закрытой: сразу открывать не нужно.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'название карты (1–64)' },
        folderId: { type: 'string', description: 'id папки из list_maps (необязательно)' },
        sheetTitle: { type: 'string', description: 'название первого листа (по умолчанию = title)' },
        tree: {
          type: 'object',
          description: 'дерево: {text, children:[{text, children:[]}…]}',
          properties: {
            text: { type: 'string' },
            children: { type: 'array', items: { type: 'object' } }
          }
        }
      },
      required: ['title'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'rename_map',
    description: 'Переименовать карту (1–64 символа). Дубли названий разрешены — в ответе warning.',
    parameters: {
      type: 'object',
      properties: { mapId: { type: 'string' }, title: { type: 'string' } },
      required: ['mapId', 'title'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'delete_map',
    description: 'Удалить карту: по умолчанию в корзину на 30 дней, purge:true — стереть совсем. ' +
      'Без confirm НИЧЕГО не делает и возвращает need_confirm с токеном: покажи вопрос пользователю.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' },
        purge: { type: 'boolean', description: 'стереть из корзины (второе подтверждение)' },
        confirm: { type: 'string', description: 'токен из ответа need_confirm' }
      },
      required: ['mapId'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: true
  },
  {
    name: 'add_sheet',
    description: 'Добавить лист в карту. По умолчанию «Лист N»; activate:false — пользователь ' +
      'остаётся на своём листе (открытая карта).',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' },
        title: { type: 'string' },
        afterSheetId: { type: 'string' },
        activate: { type: 'boolean' }
      },
      required: ['mapId'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'rename_sheet',
    description: 'Переименовать лист (1–48). Дубли разрешены — в ответе warning.',
    parameters: {
      type: 'object',
      properties: { mapId: { type: 'string' }, sheetId: { type: 'string' }, title: { type: 'string' } },
      required: ['mapId', 'sheetId', 'title'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'delete_sheet',
    description: 'Удалить лист (последний удалить нельзя). Без confirm возвращает need_confirm.',
    parameters: {
      type: 'object',
      properties: { mapId: { type: 'string' }, sheetId: { type: 'string' }, confirm: { type: 'string' } },
      required: ['mapId', 'sheetId'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: true
  },
  {
    name: 'add_topic',
    description: 'Добавить тему: position child (по умолчанию) — последним ребёнком parent, ' +
      'before/after — рядом с темой ref. Текст экранируется, HTML не нужен.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' },
        sheetId: { type: 'string' },
        parent: TARGET_SCHEMA,
        text: { type: 'string' },
        position: { type: 'string', enum: ['child', 'before', 'after'] },
        ref: { type: 'string', description: 'uid темы-соседа для before/after' }
      },
      required: ['mapId', 'text'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'rename_topic',
    description: 'Переименовать тему. Корень переименовывать можно (это название листа в шапке).',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' }, sheetId: { type: 'string' },
        target: TARGET_SCHEMA, text: { type: 'string' }
      },
      required: ['mapId', 'target', 'text'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'delete_topic',
    description: 'Удалить тему со всеми подтемами. Корень удалить нельзя. Без confirm возвращает ' +
      'need_confirm с числом тем под ней.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' }, sheetId: { type: 'string' },
        target: TARGET_SCHEMA, confirm: { type: 'string' }
      },
      required: ['mapId', 'target'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: true
  },
  {
    name: 'move_topic',
    description: 'Переместить тему в другого родителя (newParent); index — позиция среди детей ' +
      '(по умолчанию в конец). В собственную подтему перемещать нельзя.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' }, sheetId: { type: 'string' },
        target: TARGET_SCHEMA, newParent: TARGET_SCHEMA, index: { type: 'integer' }
      },
      required: ['mapId', 'target', 'newParent'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'set_note',
    description: 'Заметка темы (до 20 000 символов). Пустая строка стирает заметку.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' }, sheetId: { type: 'string' },
        target: TARGET_SCHEMA, note: { type: 'string' }
      },
      required: ['mapId', 'target', 'note'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: false
  },
  {
    name: 'open_map',
    description: 'Открыть у пользователя карту и/или лист. Только в приложении: меняет адрес ' +
      '#/map/<id>. Не удаляет и не правит данные.',
    parameters: {
      type: 'object',
      properties: { mapId: { type: 'string' }, sheetId: { type: 'string' } },
      required: ['mapId'],
      additionalProperties: false
    },
    mutates: false,
    needsConfirm: false
  },
  {
    name: 'apply_plan',
    description: 'Пакет операций одной транзакцией: add_topic, rename_topic, move_topic, set_note, ' +
      'add_sheet, rename_sheet, rename_map (1–50). Удаления в пакете не выполняются — только отдельным ' +
      'инструментом с карточкой подтверждения. Для закрытой карты — одно чтение, одна запись, один снимок.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string' },
        ops: {
          type: 'array',
          description: '[{tool:"add_topic", args:{…}}]',
          items: {
            type: 'object',
            properties: { tool: { type: 'string' }, args: { type: 'object' } },
            required: ['tool']
          }
        },
        stopOnError: { type: 'boolean' }
      },
      required: ['ops'],
      additionalProperties: false
    },
    mutates: true,
    needsConfirm: true
  }
]

/* 2.25: доступ в интернет. Заход A — open_url (18-й), заход B — web_search
   (19-й). Оба net:true; фильтр toolList({web:false}) оставляет 17 инструментов. */
const NET_TOOLS = [
  {
    name: 'open_url',
    description: 'Прочитать веб-страницу по адресу http/https: вернуть заголовок и текст страницы ' +
      '(до 15 000 знаков). Используй после web_search или когда пользователь дал ссылку. ' +
      'Только публичные адреса; локальные и внутренние сети закрыты. ' +
      'Не открывай больше 2–3 страниц за один ответ.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'адрес страницы http/https (до 2048 знаков)' }
      },
      required: ['url'],
      additionalProperties: false
    },
    mutates: false,
    needsConfirm: false,
    net: true
  },
  {
    name: 'web_search',
    description: 'Поиск в интернете (DuckDuckGo, при недоступности — Википедия): до 6 результатов ' +
      'с заголовком, адресом и короткой выдержкой. Используй для свежих фактов: цены, даты, события, ' +
      'версии, курсы, новости. За текстом открой 1–2 лучших результата через open_url. ' +
      'Не больше 2 поисков за один ответ.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'поисковый запрос (до 300 знаков)' },
        max: { type: 'integer', description: 'сколько результатов вернуть, 1–8 (по умолчанию 6)' }
      },
      required: ['query'],
      additionalProperties: false
    },
    mutates: false,
    needsConfirm: false,
    net: true
  }
]

const ALL_TOOLS = READ_TOOLS.concat(WRITE_TOOLS, NET_TOOLS)

/** Разрешённые инструменты: web=false убирает всё с net:true (17 из 19). */
function toolList (opts = {}) {
  const web = !(opts && opts.web === false)
  return web ? ALL_TOOLS : ALL_TOOLS.filter(t => !t.net)
}

/** Все определения инструментов (для JSON-режима и отладки). */
export function toolDefs (opts = {}) {
  return toolList(opts).map(t => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    mutates: !!t.mutates,
    needsConfirm: !!t.needsConfirm,
    net: !!t.net
  }))
}

/** Схемы в формате OpenAI tools (то, что уходит в запрос). */
export function toolSchemas (opts = {}) {
  return toolList(opts).map(t => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }))
}

/** Полный список (19 с заходом B) — для проверок и window.__aiTools. */
export const TOOLS = toolSchemas()

const BY_NAME = new Map(ALL_TOOLS.map(t => [t.name, t]))

export function hasTool (name) {
  return BY_NAME.has(String(name || ''))
}

/** 2.25: веб-инструмент (net:true) — его выполнение уходит в main. */
export function isNetTool (name) {
  const t = BY_NAME.get(String(name || ''))
  return !!(t && t.net)
}

export const NET_NAMES = NET_TOOLS.map(t => t.name)

/** Меняет ли инструмент данные (нужен снимок версии и лимит правок). */
export function toolMutates (name) {
  const t = BY_NAME.get(String(name || ''))
  return !!(t && t.mutates)
}

/** Требует ли инструмент подтверждения пользователя. */
export function toolNeedsConfirm (name) {
  const t = BY_NAME.get(String(name || ''))
  return !!(t && t.needsConfirm)
}

/* ── общие помощники записи ─────────────────────────────────── */

function sleep (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function env (ctx) {
  const c = ctx || {}
  return {
    mm: c.mm || (typeof window !== 'undefined' ? window.__mm : null),
    sheets: c.sheets || (typeof window !== 'undefined' ? window.__sheets : null),
    router: c.router || (typeof window !== 'undefined' ? window.__router : null),
    library: c.library || libModule,
    snapshot: typeof c.snapshot === 'function' ? c.snapshot : null
  }
}

/** Данные карты как в файле: открытая — живой снимок страницы, закрытая — с диска. */
async function dataOf (mapId, ctx) {
  const e = env(ctx)
  if (e.snapshot && String(currentState(ctx).mapId || '') === String(mapId)) {
    const live = e.snapshot()
    if (live) return { ok: true, data: live, open: true }
  }
  const r = await store.readMapFile(String(mapId), {})
  if (!r.ok) return r
  return { ok: true, data: r.data, open: false, map: r.map }
}

function mapTitleOf (mapId, e) {
  try {
    const m = e.library.get(String(mapId))
    return (m && m.title) || 'Без названия'
  } catch (_) { return 'Без названия' }
}

function instByUid (mm, uid) {
  try {
    if (mm && mm.renderer && typeof mm.renderer.findNodeByUid === 'function') {
      return mm.renderer.findNodeByUid(String(uid)) || null
    }
  } catch (_) {}
  return null
}

function engineRoot (mm) {
  try { return mm.getData(false) } catch (_) { return null }
}

function nodeTextOf (node) {
  return node && node.data ? plainText(node.data) : ''
}

function makeSheetId () {
  return 's_' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 7)
}

/** Лист карты по args: sheetId, иначе активный. */
function pickSheet (data, args) {
  return resolveSheet(data, args || {})
}

/** Тема по Target: {uid} или {path}. */
function pickTarget (root, target) {
  if (target == null) return null
  return findByTarget(root, target)
}

function badTarget (target) {
  return store.fail('invalid', 'не понял адрес темы: нужен {uid} или {path:[…]} — ' +
    JSON.stringify(target == null ? null : target))
}

/* ── чистые операции над данными (общие для страницы и MCP) ──── */

function opAddTopic (data, args) {
  const picked = pickSheet(data, args)
  if (picked.error) return picked.error
  const sheet = picked.sheet
  const root = rootOfSheet(sheet)
  if (!root) return store.fail('corrupt', 'у листа нет дерева')
  const text = String(args.text == null ? '' : args.text)
  if (!text.trim()) return store.fail('invalid', 'пустой текст темы')
  if (text.length > LIMITS.MAX_TEXT) return store.fail('too_big', 'текст длиннее ' + LIMITS.MAX_TEXT + ' символов')
  const position = args.position === 'before' || args.position === 'after' ? args.position : 'child'
  const node = makeNode(text)
  const uid = node.data.uid
  let ins
  if (position === 'child') {
    const parent = args.parent == null ? { ok: true, path: [] } : (pickTarget(root, args.parent) || null)
    if (!parent) return badTarget(args.parent)
    ins = insertChild(root, parent.path, node)
  } else {
    const refUid = args.ref || (args.refTarget && args.refTarget.uid) ||
      (args.parent && args.parent.uid) || null
    const refPath = refUid ? pathOfUid(root, refUid) : (args.ref && Array.isArray(args.ref) ? args.ref : null)
    if (!refPath) return store.fail('invalid', 'для position ' + position + ' нужен ref — uid темы-соседа')
    ins = insertSibling(root, refPath, node, position)
  }
  if (!ins.ok) return ins
  return {
    ok: true,
    change: { op: 'add_topic', sheetId: sheet.id, uid, path: ins.path, text },
    summary: 'Добавлена тема «' + shortText(text, 60) + '»'
  }
}

function opRenameTopic (data, args) {
  const picked = pickSheet(data, args)
  if (picked.error) return picked.error
  const sheet = picked.sheet
  const root = rootOfSheet(sheet)
  const found = pickTarget(root, args.target)
  if (!found) return badTarget(args.target)
  const text = String(args.text == null ? '' : args.text)
  if (!text.trim()) return store.fail('invalid', 'пустой текст темы')
  if (text.length > LIMITS.MAX_TEXT) return store.fail('too_big', 'текст длиннее ' + LIMITS.MAX_TEXT + ' символов')
  const before = nodeTextOf(found.node)
  found.node.data = found.node.data || {}
  found.node.data.text = textToHtml(text)
  found.node.data.richText = true
  return {
    ok: true,
    change: { op: 'rename_topic', sheetId: sheet.id, uid: found.uid, path: found.path, before, after: text },
    summary: 'Тема «' + shortText(before, 40) + '» → «' + shortText(text, 40) + '»'
  }
}

function opDeleteTopic (data, args) {
  const picked = pickSheet(data, args)
  if (picked.error) return picked.error
  const sheet = picked.sheet
  const root = rootOfSheet(sheet)
  const found = pickTarget(root, args.target)
  if (!found) return badTarget(args.target)
  if (!found.path.length) return store.fail('refused', 'Корень удалить нельзя — удалите карту целиком')
  const text = nodeTextOf(found.node)
  const nodes = countNodes(found.node)
  const cut = removeAt(root, found.path)
  if (!cut.ok) return cut
  return {
    ok: true,
    change: { op: 'delete_topic', sheetId: sheet.id, uid: found.uid, path: found.path, text, nodes },
    summary: 'Удалена тема «' + shortText(text, 40) + '»' + (nodes > 1 ? ' вместе с ' + (nodes - 1) + ' подтемами' : '')
  }
}

function opMoveTopic (data, args) {
  const picked = pickSheet(data, args)
  if (picked.error) return picked.error
  const sheet = picked.sheet
  const root = rootOfSheet(sheet)
  const found = pickTarget(root, args.target)
  if (!found) return badTarget(args.target)
  if (!found.path.length) return store.fail('refused', 'Корень перемещать нельзя')
  const parent = pickTarget(root, args.newParent)
  if (!parent) return badTarget(args.newParent)
  const index = args.index == null ? -1 : Number(args.index)
  const moved = moveAt(root, found.path, parent.path, Number.isFinite(index) ? index : -1)
  if (!moved.ok) return moved
  return {
    ok: true,
    change: { op: 'move_topic', sheetId: sheet.id, uid: found.uid, from: found.path, to: moved.path, index: index },
    summary: 'Тема «' + shortText(nodeTextOf(found.node), 40) + '» перемещена'
  }
}

function opSetNote (data, args) {
  const picked = pickSheet(data, args)
  if (picked.error) return picked.error
  const sheet = picked.sheet
  const root = rootOfSheet(sheet)
  const found = pickTarget(root, args.target)
  if (!found) return badTarget(args.target)
  const note = String(args.note == null ? '' : args.note)
  if (note.length > LIMITS.MAX_NOTE) return store.fail('too_big', 'заметка длиннее ' + LIMITS.MAX_NOTE + ' символов')
  found.node.data = found.node.data || {}
  const before = typeof found.node.data.note === 'string' ? found.node.data.note : ''
  if (note) found.node.data.note = note
  else delete found.node.data.note
  return {
    ok: true,
    change: { op: 'set_note', sheetId: sheet.id, uid: found.uid, path: found.path, before, after: note },
    summary: note ? 'Заметка записана (' + note.length + ' симв.)' : 'Заметка стёрта'
  }
}

function opAddSheet (data, args) {
  const sheets = sheetsOf(data)
  if (sheets.length >= LIMITS.MAX_SHEETS) return store.fail('too_big', 'листов уже ' + LIMITS.MAX_SHEETS)
  const title = String(args.title == null ? '' : args.title).trim().slice(0, LIMITS.MAX_SHEET_TITLE) ||
    nextSheetTitle(sheets)
  const id = makeSheetId()
  const sheet = {
    id,
    title,
    data: {
      layout: 'logicalStructure',
      root: { data: { uid: newUid(), text: textToHtml(title), richText: true, expand: true }, children: [] },
      theme: { template: 'default', config: null },
      view: null
    }
  }
  let at = sheets.length
  if (args.afterSheetId) {
    const i = sheets.findIndex(s => s && String(s.id) === String(args.afterSheetId))
    if (i >= 0) at = i + 1
  }
  sheets.splice(at, 0, sheet)
  if (!data.activeSheetId) data.activeSheetId = id
  return {
    ok: true,
    change: { op: 'add_sheet', sheetId: id, title, index: at },
    summary: 'Добавлен лист «' + title + '»'
  }
}

function opRenameSheet (data, args) {
  const picked = pickSheet(data, { sheetId: args.sheetId })
  if (picked.error) return picked.error
  const title = String(args.title == null ? '' : args.title).trim()
  if (!title) return store.fail('invalid', 'пустое название листа')
  const clean = title.slice(0, LIMITS.MAX_SHEET_TITLE)
  const dup = sheetsOf(data).some(s => s && s !== picked.sheet && s.title === clean)
  const before = picked.sheet.title
  picked.sheet.title = clean
  return {
    ok: true,
    change: { op: 'rename_sheet', sheetId: picked.sheet.id, before, after: clean },
    warning: dup ? 'лист с таким названием уже есть — различайте по sheetId' : null,
    summary: 'Лист «' + shortText(before, 30) + '» → «' + shortText(clean, 30) + '»'
  }
}

function opDeleteSheet (data, args) {
  const sheets = sheetsOf(data)
  if (sheets.length <= 1) return store.fail('refused', 'Нельзя удалить последний лист — удалите карту целиком')
  const idx = sheets.findIndex(s => s && String(s.id) === String(args.sheetId))
  if (idx < 0) return store.fail('not_found', 'лист ' + args.sheetId + ' не найден')
  const gone = sheets[idx]
  sheets.splice(idx, 1)
  if (data.activeSheetId === gone.id) {
    data.activeSheetId = sheets[Math.min(idx, sheets.length - 1)].id
  }
  return {
    ok: true,
    change: { op: 'delete_sheet', sheetId: gone.id, title: gone.title, index: idx },
    summary: 'Удалён лист «' + shortText(gone.title, 30) + '»'
  }
}

/** Операции, которые можно выполнить над data без движка. */
const PURE_OPS = {
  add_topic: opAddTopic,
  rename_topic: opRenameTopic,
  delete_topic: opDeleteTopic,
  move_topic: opMoveTopic,
  set_note: opSetNote,
  add_sheet: opAddSheet,
  rename_sheet: opRenameSheet,
  delete_sheet: opDeleteSheet
}

const PLAN_OPS = Object.keys(PURE_OPS).concat(['rename_map'])

/**
 * Выполнить одну операцию над данными карты (без записи).
 * @returns {{ok:true, change:object, summary:string}|{ok:false, error:object}}
 */
export function applyOp (data, op) {
  const tool = String((op && op.tool) || '')
  const args = (op && op.args) || {}
  const fn = PURE_OPS[tool]
  if (!fn) return store.fail('not_supported', 'в пакете нельзя «' + (tool || '?') + '»')
  return fn(data, args)
}

/* ── запись в открытую карту через движок ───────────────────── */

function needConfirm (kind, mapId, parts, args, impact, question) {
  const t = store.issueToken(kind, mapId, parts, args)
  return {
    ok: false,
    error: { code: 'need_confirm', message: question },
    confirm: { token: t.token, expires: t.expires, kind, impact }
  }
}

function checkConfirm (kind, mapId, parts, args) {
  if (args && args.confirm) return store.consumeToken(args.confirm, kind, mapId, parts, args)
  return store.fail('need_confirm', 'нужен confirm — спросите пользователя')
}

/**
 * Правка открытой карты на активном листе — только execCommand:
 * движок сам пишет историю, перерисовывает и шлёт data_change (автосохранение).
 */
function engineApply (mm, op) {
  const tool = op.tool
  const args = op.args || {}
  const root = engineRoot(mm)
  if (!root) return store.fail('corrupt', 'движок не отдаёт данные карты')
  const picker = () => {
    const found = pickTarget(root, args.target)
    if (!found) return { error: badTarget(args.target) }
    const inst = instByUid(mm, found.uid)
    if (!inst) return { error: store.fail('not_found', 'тема исчезла — перечитайте лист') }
    return { found, inst }
  }

  if (tool === 'add_topic') {
    const text = String(args.text == null ? '' : args.text)
    if (!text.trim()) return store.fail('invalid', 'пустой текст темы')
    if (text.length > LIMITS.MAX_TEXT) return store.fail('too_big', 'текст длиннее ' + LIMITS.MAX_TEXT)
    let parentPath = []
    if (args.parent != null) {
      const p = pickTarget(root, args.parent)
      if (!p) return badTarget(args.parent)
      parentPath = p.path
    }
    if (args.position === 'before' || args.position === 'after') {
      const refUid = args.ref || (args.parent && args.parent.uid)
      const refPath = refUid ? pathOfUid(root, refUid) : null
      if (!refPath) return store.fail('invalid', 'для position нужен ref — uid темы-соседа')
      parentPath = refPath.slice(0, -1)
    }
    const parentNode = nodeAt(root, parentPath)
    if (!parentNode) return store.fail('not_found', 'родитель не найден')
    const parentInst = instByUid(mm, parentNode.data && parentNode.data.uid)
    if (!parentInst) return store.fail('not_found', 'родитель не найден на холсте')
    const uid = newUid()
    mm.execCommand('INSERT_CHILD_NODE', false, [parentInst], { uid, text: textToHtml(text), richText: true })
    if (args.position === 'before' || args.position === 'after') {
      const refUid = args.ref || (args.parent && args.parent.uid)
      const refInst = instByUid(mm, refUid)
      const fresh = instByUid(mm, uid)
      if (refInst && fresh) {
        mm.execCommand(args.position === 'before' ? 'INSERT_BEFORE' : 'INSERT_AFTER', [fresh], refInst)
      }
    }
    const path = pathOfUid(engineRoot(mm), uid) || []
    return { ok: true, change: { op: 'add_topic', uid, path, text }, summary: 'Добавлена тема «' + shortText(text, 60) + '»' }
  }

  if (tool === 'rename_topic') {
    const { found, inst, error } = picker()
    if (error) return error
    const text = String(args.text == null ? '' : args.text)
    if (!text.trim()) return store.fail('invalid', 'пустой текст темы')
    if (text.length > LIMITS.MAX_TEXT) return store.fail('too_big', 'текст длиннее ' + LIMITS.MAX_TEXT)
    const before = nodeTextOf(found.node)
    mm.execCommand('SET_NODE_TEXT', inst, textToHtml(text), true)
    return { ok: true, change: { op: 'rename_topic', uid: found.uid, path: found.path, before, after: text },
      summary: 'Тема переименована в «' + shortText(text, 40) + '»' }
  }

  if (tool === 'delete_topic') {
    const { found, inst, error } = picker()
    if (error) return error
    if (!found.path.length) return store.fail('refused', 'Корень удалить нельзя')
    const text = nodeTextOf(found.node)
    const nodes = countNodes(found.node)
    mm.execCommand('REMOVE_NODE', [inst])
    return { ok: true, change: { op: 'delete_topic', uid: found.uid, path: found.path, text, nodes },
      summary: 'Удалена тема «' + shortText(text, 40) + '»' }
  }

  if (tool === 'move_topic') {
    const { found, inst, error } = picker()
    if (error) return error
    if (!found.path.length) return store.fail('refused', 'Корень перемещать нельзя')
    const parent = pickTarget(root, args.newParent)
    if (!parent) return badTarget(args.newParent)
    if (pathIsInside(found.path, parent.path)) {
      return store.fail('refused', 'нельзя переместить тему внутрь её же подтемы')
    }
    const parentInst = instByUid(mm, parent.uid)
    if (!parentInst) return store.fail('not_found', 'новый родитель не найден на холсте')
    mm.execCommand('MOVE_NODE_TO', [inst], parentInst)
    /* позиция среди детей: ставим перед соседом с нужным индексом */
    const idx = args.index == null ? -1 : Number(args.index)
    if (Number.isFinite(idx) && idx >= 0) {
      const after = engineRoot(mm)
      const parentNow = pickTarget(after, { path: parent.path })
      const kids = (parentNow && parentNow.node && parentNow.node.children) || []
      const movedInst = instByUid(mm, found.uid)
      if (movedInst && kids.length > 1) {
        const list = kids.filter(k => String(k.data && k.data.uid) !== String(found.uid))
        const anchor = list[Math.min(idx, list.length - 1)]
        const anchorInst = anchor ? instByUid(mm, anchor.data.uid) : null
        if (anchorInst) mm.execCommand('INSERT_BEFORE', [movedInst], anchorInst)
      }
    }
    const path = pathOfUid(engineRoot(mm), found.uid) || []
    return { ok: true, change: { op: 'move_topic', uid: found.uid, from: found.path, to: path, index: idx },
      summary: 'Тема «' + shortText(nodeTextOf(found.node), 40) + '» перемещена' }
  }

  if (tool === 'set_note') {
    const { found, inst, error } = picker()
    if (error) return error
    const note = String(args.note == null ? '' : args.note)
    if (note.length > LIMITS.MAX_NOTE) return store.fail('too_big', 'заметка длиннее ' + LIMITS.MAX_NOTE)
    const before = found.node.data && typeof found.node.data.note === 'string' ? found.node.data.note : ''
    mm.execCommand('SET_NODE_NOTE', inst, note)
    return { ok: true, change: { op: 'set_note', uid: found.uid, path: found.path, before, after: note },
      summary: note ? 'Заметка записана' : 'Заметка стёрта' }
  }

  return store.fail('not_supported', 'эта операция в открытой карте делается листом, а не темой')
}

/** Сохранить открытую карту и дождаться записи (иначе ответ врёт). */
async function saveOpen (e) {
  try {
    if (e.router && typeof e.router.saveNowAsync === 'function') return await e.router.saveNowAsync()
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
  return { ok: true }
}

/**
 * Универсальный путь правки: открытая карта — движок (активный лист) или
 * память (неактивный), закрытая — writeClosedMap.
 * @returns {Promise<{ok:true, change, summary}|{ok:false, error}>}
 */
async function runOp (mapId, op, ctx, opts = {}) {
  const e = env(ctx)
  const s = currentState(ctx)
  const open = !!s.mapId && String(s.mapId) === String(mapId)
  const sheetTool = ['add_sheet', 'rename_sheet', 'delete_sheet'].includes(op.tool)

  if (open && !sheetTool && e.sheets && op.tool !== 'open_map') {
    const sheet = op.args && op.args.sheetId
      ? (e.sheets.sheets || []).find(x => x && String(x.id) === String(op.args.sheetId))
      : (e.sheets.sheets || []).find(x => x && x.id === e.sheets.activeId)
    if (sheet && sheet.id === e.sheets.activeId) {
      const activeBefore = e.sheets.activeId
      const res = engineApply(e.mm, op)
      if (!res.ok) return res
      if (String(e.sheets.activeId) !== String(activeBefore)) {
        return store.fail('sheet_changed', 'лист переключился во время правки — перечитайте get_state')
      }
      const saved = await saveOpen(e)
      if (!saved.ok) return store.fail('busy', 'правка сделана, но файл не записался: ' + (saved.error || ''))
      return res
    }
  }

  /* неактивный лист открытой карты: правим память и сохраняемся снимком */
  if (open) {
    try { if (e.sheets && typeof e.sheets.snapshotActive === 'function') e.sheets.snapshotActive() } catch (_) {}
    const data = {
      app: 'MindSheet',
      version: 2,
      activeSheetId: e.sheets ? e.sheets.activeId : null,
      sheets: e.sheets ? e.sheets.sheets : []
    }
    const res = applyOp(data, op)
    if (!res.ok) return res
    /* лист переименован/добавлен/удалён — рейл и шапка должны это показать */
    if (sheetTool && e.sheets && typeof e.sheets._renderBar === 'function') {
      try { e.sheets._renderBar() } catch (_) {}
    }
    const saved = await saveOpen(e)
    if (!saved.ok) return store.fail('busy', 'правка сделана, но файл не записался: ' + (saved.error || ''))
    return res
  }

  /* закрытая карта: одно чтение → правка → снимок → одна запись */
  let change = null
  const w = await store.writeClosedMap(mapId, data => {
    const res = applyOp(data, op)
    if (!res.ok) return res
    change = res.change
    return { ok: true, summary: res.summary, changes: [res.change] }
  }, { snapshotRequired: opts.snapshotRequired === true })
  if (!w.ok) return w
  return { ok: true, change, summary: w.summary, snapshot: w.snapshot, undo: 'history' }
}

/* ── 5. create_map ──────────────────────────────────────────── */

async function toolCreateMap (args, ctx) {
  const e = env(ctx)
  const titleArg = String(args.title == null ? '' : args.title).trim()
  if (!titleArg) return store.fail('invalid', 'нужно название карты')
  let tree = null
  let nodes = 0
  if (args.tree) {
    const built = treeToNode(args.tree)
    if (!built.ok) return built
    tree = built.node
    nodes = built.count
  }
  let folderId = args.folderId ? String(args.folderId) : null
  let warning = null
  if (folderId && !e.library.getFolder(folderId)) {
    folderId = null
    warning = 'папка не найдена — карта создана без папки'
  }
  const scheme = (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') ? 'dark' : 'light'
  const data = e.library.blankMapData(titleArg.slice(0, LIMITS.MAX_TITLE), scheme)
  const sheet = data.sheets[0]
  if (args.sheetTitle) sheet.title = String(args.sheetTitle).slice(0, LIMITS.MAX_SHEET_TITLE)
  if (tree) {
    sheet.data.root = {
      data: { uid: tree.data.uid, text: tree.data.text, richText: true, expand: true },
      children: tree.children
    }
    sheet.data.layout = 'logicalStructure'
  }
  let map = null
  try {
    map = e.library.create(titleArg, { data, folderId })
  } catch (err) {
    return store.fail('invalid', 'карта не создана: ' + String((err && err.message) || err))
  }
  if (!map) return store.fail('invalid', 'карта не создана')
  const saved = await e.library.saveMap(map.id, data)
  if (!saved.ok) return store.fail('busy', 'карта создана, но файл не записан: ' + (saved.error || ''))
  store.invalidateCounts()
  return {
    ok: true,
    data: { mapId: map.id, sheetId: sheet.id, title: map.title, sheets: 1, nodes: countMapNodes(data) },
    changes: [{ op: 'create_map', mapId: map.id, sheetId: sheet.id, title: map.title }],
    warning,
    summary: 'Создана карта «' + map.title + '» (1 лист, ' + countMapNodes(data) + ' тем)'
  }
}

/* ── 6. rename_map ──────────────────────────────────────────── */

async function toolRenameMap (args, ctx) {
  const e = env(ctx)
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const title = String(args.title == null ? '' : args.title).trim()
  if (!title) return store.fail('invalid', 'нужно новое название')
  const map = store.getMap(mapId)
  if (!map) return store.fail('not_found', 'Карта не найдена (id ' + mapId + ')')
  if (map.deleted) return store.fail('not_found', 'Карта «' + (map.title || mapId) + '» в корзине')
  const dup = store.listMaps().some(m => m.id !== mapId && m.title === title.slice(0, LIMITS.MAX_TITLE))
  const ok = e.library.rename(mapId, title)
  if (!ok) return store.fail('busy', 'название не записалось')
  await e.library.flushLib()
  store.invalidateCounts(mapId)
  return {
    ok: true,
    data: { mapId, title: title.slice(0, LIMITS.MAX_TITLE) },
    changes: [{ op: 'rename_map', mapId, before: map.title, after: title.slice(0, LIMITS.MAX_TITLE) }],
    warning: dup ? 'карта с таким названием уже есть' : null,
    summary: 'Карта «' + shortText(map.title || '', 40) + '» → «' + shortText(title, 40) + '»'
  }
}

/* ── 7. delete_map ──────────────────────────────────────────── */

async function toolDeleteMap (args, ctx) {
  const e = env(ctx)
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const map = store.getMap(mapId)
  if (!map) return store.fail('not_found', 'Карта не найдена (id ' + mapId + ')')
  const purge = args.purge === true
  if (purge && !map.deleted) {
    return store.fail('refused', 'Сначала удалите карту в корзину, потом стирайте (purge — второй шаг)')
  }
  if (!map.deleted) {
    const rd = await store.readMapFile(mapId)
    const sheets = rd.ok ? sheetsOf(rd.data).length : 0
    const nodes = rd.ok ? countMapNodes(rd.data) : 0
    const parts = [String(map.updated || 0)]
    if (!args.confirm) {
      return needConfirm('delete_map', mapId, parts, args,
        { mapId, title: map.title || mapId, sheets, nodes },
        'Удалить карту «' + (map.title || mapId) + '»? ' + sheets + ' л. · ' + nodes + ' тем · ' +
        'карта уедет в корзину на 30 дней')
    }
    const chk = checkConfirm('delete_map', mapId, parts, args)
    if (!chk.ok) return chk
    /* снимок ДО удаления: без него отката нет, поэтому отказ при ошибке */
    let snapName = null
    const text = await store.readMapText(mapId)
    if (text.ok) {
      const snap = await store.snapshotBeforeWrite(mapId, text.text, true)
      if (!snap.ok) return store.fail('refused', 'Не удалось сохранить снимок версии — карта не удалена')
      snapName = snap.name || null
    }
    if (String(currentState(ctx).mapId || '') === mapId) {
      try { if (e.router && typeof e.router.goHome === 'function') e.router.goHome() } catch (_) {}
      await sleep(120)
    }
    const ok = e.library.remove(mapId)
    if (!ok) return store.fail('busy', 'карта не удалена — попробуйте ещё раз')
    await e.library.flushLib()
    store.invalidateCounts(mapId)
    return {
      ok: true,
      data: { mapId, title: map.title, trash: true, days: 30 },
      changes: [{ op: 'delete_map', mapId, title: map.title, sheets, nodes, trash: true }],
      snapshot: snapName,
      undo: 'history',
      summary: 'Карта «' + (map.title || mapId) + '» в корзине (30 дней)'
    }
  }

  /* purge — второй шаг, свой токен */
  const parts = ['purge', String(map.deleted || 0)]
  if (!args.confirm) {
    return needConfirm('purge_map', mapId, parts, args,
      { mapId, title: map.title || mapId },
      'Стереть карту «' + (map.title || mapId) + '» из корзины навсегда? Восстановить будет нельзя')
  }
  const chk = checkConfirm('purge_map', mapId, parts, args)
  if (!chk.ok) return chk
  const ok = e.library.purge(mapId)
  if (!ok) return store.fail('busy', 'карта не стёрта')
  await e.library.flushLib()
  store.invalidateCounts(mapId)
  return {
    ok: true,
    data: { mapId, title: map.title, purged: true },
    changes: [{ op: 'delete_map', mapId, title: map.title, purged: true }],
    summary: 'Карта «' + (map.title || mapId) + '» стёрта навсегда'
  }
}

/* ── 8. add_sheet ───────────────────────────────────────────── */

async function toolAddSheet (args, ctx) {
  const e = env(ctx)
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const map = store.getMap(mapId)
  if (!map || map.deleted) return store.fail('not_found', 'Карта не найдена (id ' + mapId + ')')
  const open = String(currentState(ctx).mapId || '') === mapId
  if (open && e.sheets && typeof e.sheets.add === 'function') {
    const prev = e.sheets.activeId
    const sheet = e.sheets.add(args.title ? String(args.title) : '')
    if (!sheet) return store.fail('invalid', 'лист не добавлен')
    if (args.activate !== true && prev && e.sheets.activeId !== prev) {
      try { e.sheets.switchTo(prev) } catch (_) {}
    }
    const saved = await saveOpen(e)
    if (!saved.ok) return store.fail('busy', 'лист создан, но файл не записался: ' + (saved.error || ''))
    const idx = (e.sheets.sheets || []).findIndex(s => s && s.id === sheet.id)
    return {
      ok: true,
      data: { sheetId: sheet.id, title: sheet.title, index: idx, sheets: e.sheets.sheets.length, activeSheetId: e.sheets.activeId },
      changes: [{ op: 'add_sheet', sheetId: sheet.id, title: sheet.title, index: idx }],
      summary: 'Добавлен лист «' + sheet.title + '»'
    }
  }
  const res = await runOp(mapId, { tool: 'add_sheet', args }, ctx)
  if (!res.ok) return res
  const rd = await store.readMapFile(mapId)
  const ch = res.change || {}
  return {
    ok: true,
    data: { sheetId: ch.sheetId, title: ch.title, index: ch.index, sheets: rd.ok ? sheetsOf(rd.data).length : null },
    changes: [ch],
    undo: res.undo,
    snapshot: res.snapshot,
    summary: res.summary
  }
}

/* ── 9. rename_sheet ────────────────────────────────────────── */

async function toolRenameSheet (args, ctx) {
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const sheetId = String(argOf(args, 'sheetId', 'sheet') || '')
  const title = String(args.title == null ? '' : args.title).trim()
  if (!sheetId) return store.fail('invalid', 'нужен sheetId')
  if (!title) return store.fail('invalid', 'нужно новое название листа')
  const res = await runOp(mapId, { tool: 'rename_sheet', args: { sheetId, title } }, ctx)
  if (!res.ok) return res
  const ch = res.change || {}
  return {
    ok: true,
    data: { sheetId, title: ch.after, warning: res.warning || null },
    changes: [ch],
    warning: res.warning || null,
    undo: res.undo,
    summary: res.summary
  }
}

/* ── 10. delete_sheet ───────────────────────────────────────── */

async function toolDeleteSheet (args, ctx) {
  const e = env(ctx)
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const sheetId = String(argOf(args, 'sheetId', 'sheet') || '')
  if (!sheetId) return store.fail('invalid', 'нужен sheetId')
  const rd = await dataOf(mapId, ctx)
  if (!rd.ok) return rd
  const sheets = sheetsOf(rd.data)
  if (sheets.length <= 1) return store.fail('refused', 'Нельзя удалить последний лист — удалите карту целиком')
  const sheet = sheets.find(s => s && String(s.id) === sheetId)
  if (!sheet) return store.fail('not_found', 'лист ' + sheetId + ' не найден в карте')
  const parts = [sheetId, String(countNodes(rootOfSheet(sheet)))]
  if (!args.confirm) {
    return needConfirm('delete_sheet', mapId, parts, args,
      { mapId, sheetId, title: sheet.title, nodes: countNodes(rootOfSheet(sheet)) },
      'Удалить лист «' + (sheet.title || sheetId) + '»? Тем на нём: ' + countNodes(rootOfSheet(sheet)))
  }
  const chk = checkConfirm('delete_sheet', mapId, parts, args)
  if (!chk.ok) return chk
  const open = String(currentState(ctx).mapId || '') === mapId
  if (open && e.sheets && typeof e.sheets.remove === 'function') {
    if (e.sheets.sheets.length <= 1) return store.fail('refused', 'Нельзя удалить последний лист')
    const ok = e.sheets.remove(sheetId)
    if (!ok) return store.fail('busy', 'лист не удалён')
    const saved = await saveOpen(e)
    if (!saved.ok) return store.fail('busy', 'лист удалён, но файл не записался: ' + (saved.error || ''))
    return {
      ok: true,
      data: { sheetId, title: sheet.title, sheets: e.sheets.sheets.length, activeSheetId: e.sheets.activeId },
      changes: [{ op: 'delete_sheet', sheetId, title: sheet.title }],
      summary: 'Удалён лист «' + shortText(sheet.title || '', 30) + '»'
    }
  }
  const res = await runOp(mapId, { tool: 'delete_sheet', args: { sheetId } }, ctx, { snapshotRequired: true })
  if (!res.ok) return res
  const after = await dataOf(mapId, ctx)
  return {
    ok: true,
    data: {
      sheetId, title: sheet.title,
      sheets: after.ok ? sheetsOf(after.data).length : null,
      activeSheetId: after.ok ? after.data.activeSheetId : null
    },
    changes: [res.change],
    undo: 'history',
    snapshot: res.snapshot,
    summary: res.summary
  }
}

/* ── 11. add_topic ──────────────────────────────────────────── */

async function toolAddTopic (args, ctx) {
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const text = String(args.text == null ? '' : args.text)
  if (!text.trim()) return store.fail('invalid', 'нужен текст темы')
  if (args.position && args.position !== 'child' && !args.ref && !(args.parent && args.parent.uid)) {
    return store.fail('invalid', 'для position before/after нужен ref — uid темы-соседа')
  }
  const res = await runOp(mapId, { tool: 'add_topic', args }, ctx)
  if (!res.ok) return res
  const ch = res.change || {}
  const rd = await dataOf(mapId, ctx)
  return {
    ok: true,
    data: {
      mapId, sheetId: ch.sheetId || null, uid: ch.uid, path: ch.path, text,
      sheets: rd.ok ? sheetsOf(rd.data).length : null
    },
    changes: [ch],
    undo: res.undo || 'engine',
    snapshot: res.snapshot,
    summary: res.summary || 'Тема добавлена'
  }
}

/* ── 12. rename_topic ───────────────────────────────────────── */

async function toolRenameTopic (args, ctx) {
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const text = String(args.text == null ? '' : args.text)
  if (!text.trim()) return store.fail('invalid', 'нужен новый текст темы')
  const res = await runOp(mapId, { tool: 'rename_topic', args }, ctx)
  if (!res.ok) return res
  const ch = res.change || {}
  return {
    ok: true,
    data: { mapId, sheetId: ch.sheetId || null, uid: ch.uid, path: ch.path, before: ch.before, after: ch.after },
    changes: [ch],
    undo: res.undo || 'engine',
    summary: res.summary
  }
}

/* ── 13. delete_topic ───────────────────────────────────────── */

async function toolDeleteTopic (args, ctx) {
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const rd = await dataOf(mapId, ctx)
  if (!rd.ok) return rd
  const picked = pickSheet(rd.data, args)
  if (picked.error) return picked.error
  const root = rootOfSheet(picked.sheet)
  const found = pickTarget(root, args.target)
  if (!found) return badTarget(args.target)
  if (!found.path.length) return store.fail('refused', 'Корень удалить нельзя — удалите карту целиком')
  const nodes = countNodes(found.node)
  const parts = [found.uid, String(nodes)]
  if (!args.confirm) {
    return needConfirm('delete_topic', mapId, parts, args,
      { mapId, sheetId: picked.sheet.id, uid: found.uid, text: nodeTextOf(found.node), nodes },
      'Удалить тему «' + shortText(nodeTextOf(found.node), 40) + '»' +
      (nodes > 1 ? ' вместе с ' + (nodes - 1) + ' подтемами' : '') + '?')
  }
  const chk = checkConfirm('delete_topic', mapId, parts, args)
  if (!chk.ok) return chk
  const res = await runOp(mapId, {
    tool: 'delete_topic',
    args: { sheetId: picked.sheet.id, target: { uid: found.uid } }
  }, ctx, { snapshotRequired: true })
  if (!res.ok) return res
  const ch = res.change || {}
  return {
    ok: true,
    data: { mapId, sheetId: picked.sheet.id, uid: found.uid, text: ch.text, nodes: ch.nodes },
    changes: [ch],
    undo: res.undo || 'engine',
    snapshot: res.snapshot,
    summary: res.summary
  }
}

/* ── 14. move_topic ─────────────────────────────────────────── */

async function toolMoveTopic (args, ctx) {
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const res = await runOp(mapId, { tool: 'move_topic', args }, ctx)
  if (!res.ok) return res
  const ch = res.change || {}
  return {
    ok: true,
    data: { mapId, sheetId: ch.sheetId || null, uid: ch.uid, from: ch.from, to: ch.to, index: ch.index },
    changes: [ch],
    undo: res.undo || 'engine',
    summary: res.summary
  }
}

/* ── 15. set_note ───────────────────────────────────────────── */

async function toolSetNote (args, ctx) {
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const res = await runOp(mapId, { tool: 'set_note', args }, ctx)
  if (!res.ok) return res
  const ch = res.change || {}
  return {
    ok: true,
    data: { mapId, sheetId: ch.sheetId || null, uid: ch.uid, path: ch.path, before: ch.before, after: ch.after },
    changes: [ch],
    undo: res.undo || 'engine',
    summary: res.summary
  }
}

/* ── 16. open_map ───────────────────────────────────────────── */

async function toolOpenMap (args, ctx) {
  const e = env(ctx)
  const mapId = String(argOf(args, 'mapId', 'id') || '')
  const map = store.getMap(mapId)
  if (!map || map.deleted) {
    return store.fail('not_found', 'Карта не найдена (id ' + mapId + ')' + (map && map.deleted ? ' — она в корзине' : ''))
  }
  if (typeof location === 'undefined' || !e.router) return store.fail('not_supported', 'навигация доступна только в приложении')
  const hashBefore = String(location.hash || '')
  if (String(currentState(ctx).mapId || '') !== mapId) {
    location.hash = '#/map/' + encodeURIComponent(mapId)
  }
  let opened = false
  for (let i = 0; i < 30; i++) {
    if (String(e.router.state().currentId || '') === mapId) { opened = true; break }
    await sleep(100)
  }
  if (!opened) return store.fail('timeout', 'Карта не открылась за 3 секунды — попробуйте ещё раз')
  if (args.sheetId) {
    const sm = e.sheets
    if (!sm) return store.fail('timeout', 'редактор не поднялся — повторите')
    if (String(sm.activeId) !== String(args.sheetId)) {
      try { sm.switchTo(String(args.sheetId)) } catch (_) {}
      for (let i = 0; i < 30; i++) {
        if (String(sm.activeId) === String(args.sheetId)) break
        await sleep(100)
      }
    }
    if (String(sm.activeId) !== String(args.sheetId)) {
      return store.fail('not_found', 'лист ' + args.sheetId + ' не открылся — проверьте sheetId')
    }
  }
  const s = currentState(ctx)
  const data = {
    screen: s.screen,
    map: s.mapId ? { id: s.mapId, title: (s.map && s.map.title) || map.title } : null,
    sheet: s.sheet,
    selection: s.selection,
    dirty: s.dirty
  }
  return {
    ok: true,
    data,
    changes: [{ op: 'open_map', mapId, sheetId: s.sheet ? s.sheet.id : null, hashBefore }],
    summary: 'Открыта карта «' + (map.title || mapId) + '»' + (s.sheet ? ', лист «' + s.sheet.title + '»' : '')
  }
}

/* ── 17. apply_plan ─────────────────────────────────────────── */

async function toolApplyPlan (args, ctx) {
  const e = env(ctx)
  const ops = Array.isArray(args.ops) ? args.ops : []
  if (!ops.length) return store.fail('invalid', 'нужен ops — список операций')
  if (ops.length > LIMITS.MAX_WRITE_OPS) {
    return store.fail('too_big', 'в пакете больше ' + LIMITS.MAX_WRITE_OPS + ' операций')
  }
  for (const op of ops) {
    const tool = String((op && op.tool) || '')
    if (!PLAN_OPS.includes(tool)) return store.fail('not_supported', 'в пакете нельзя «' + tool + '»')
    /* §5.2: удаление без карточки подтверждения не выполняется — ни в пакете.
       Токен привязан к одному вызову и к его аргументам, поэтому «пакетное»
       удаление молча обошло бы подтверждение. Пусть модель позовёт отдельно. */
    if (tool === 'delete_topic' || tool === 'delete_sheet') {
      return store.fail('need_confirm',
        'Удаление в пакете не выполняется: вызовите ' + tool + ' отдельно — он покажет карточку подтверждения')
    }
  }
  const stopOnError = args.stopOnError !== false
  /* карты в пакете: args.mapId или args.mapId каждой операции */
  const groups = new Map()
  const baseMap = args.mapId ? String(args.mapId) : String(currentState(ctx).mapId || '')
  for (const op of ops) {
    const id = String((op.args && (op.args.mapId || op.args.id)) || baseMap || '')
    if (!id) return store.fail('invalid', 'в ops нет mapId, а карта не открыта')
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(op)
  }

  const changes = []
  let applied = 0
  let failed = 0
  let firstError = null

  for (const [mapId, list] of groups) {
    const open = String(currentState(ctx).mapId || '') === mapId
    if (open) {
      /* открытая карта: последовательные команды; при ошибке — откат BACK × N */
      let done = 0
      for (const op of list) {
        const res = await runOp(mapId, op, ctx)
        if (!res.ok) {
          failed++
          firstError = res.error
          break
        }
        done++
        applied++
        if (res.change) changes.push(res.change)
      }
      if (failed && stopOnError && done > 0) {
        for (let i = 0; i < done; i++) {
          try { if (e.mm) e.mm.execCommand('BACK') } catch (_) {}
        }
        applied -= done
        changes.length = Math.max(0, changes.length - done)
        await saveOpen(e)
      }
      continue
    }

    /* закрытая карта: одна проверка на копии, одно чтение, одна запись, один снимок */
    const probe = await dataOf(mapId, ctx)
    if (!probe.ok) return probe
    const copy = cloneData(probe.data)
    for (const op of list) {
      const res = applyOp(copy, op)
      if (!res.ok) {
        if (stopOnError) return res
        failed++
        firstError = firstError || res.error
        break
      }
    }
    let inner = []
    const w = await store.writeClosedMap(mapId, data => {
      let okCount = 0
      for (const op of list) {
        const res = applyOp(data, op)
        if (!res.ok) {
          if (!okCount) return res
          break
        }
        okCount++
        inner.push(res.change)
      }
      return { ok: true, summary: 'Пакет: ' + okCount + ' операций', changes: inner }
    })
    if (!w.ok) return w
    applied += inner.length
    for (const ch of inner) changes.push(ch)
    if (e.library && typeof e.library.invalidate === 'function') e.library.invalidate(mapId)
  }

  const summary = failed
    ? 'Выполнено ' + applied + ', не удалось ' + failed + (firstError ? ': ' + firstError.message : '')
    : 'Выполнено операций: ' + applied
  return {
    ok: applied > 0 || !failed,
    applied,
    failed,
    changes,
    data: { applied, failed, changes },
    undo: 'history',
    summary,
    error: applied === 0 && failed ? firstError : undefined
  }
}

/* ── 2.25: веб-инструменты ──────────────────────────────────── */

/** Доступ в интернет разрешён? ctx.webEnabled важнее настроек; без него — settings-state. */
function webAllowed (ctx) {
  if (ctx && typeof ctx.webEnabled === 'boolean') return ctx.webEnabled
  try {
    const s = loadSettings()
    return !(s && s.ai && s.ai.web === false)
  } catch (_) {
    return true
  }
}

async function toolWebSearch (args, ctx) {
  if (!webAllowed(ctx)) return store.fail('refused', 'Доступ в интернет выключен в Настройки → ИИ')
  const query = args && typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) return store.fail('invalid', 'Пустой поисковый запрос')
  if (query.length > 300) return store.fail('invalid', 'Поисковый запрос слишком длинный (до 300 знаков)')
  let res = null
  try {
    res = await webClient.search({ query, max: args && args.max })
  } catch (err) {
    return store.fail('network', String((err && err.message) || err))
  }
  if (!res || res.ok !== true) {
    const code = (res && res.code) || 'network'
    const message = (res && res.message) || 'Поиск не ответил'
    return store.fail(code, message)
  }
  const data = (res && res.data) || {}
  const summary = res.summary || (data.count ? 'Нашёл ' + data.count : 'Ничего не найдено')
  return { ok: true, data, summary }
}

async function toolOpenUrl (args, ctx) {
  if (!webAllowed(ctx)) return store.fail('refused', 'Доступ в интернет выключен в Настройки → ИИ')
  const raw = args && typeof args.url === 'string' ? args.url.trim() : ''
  if (!raw) return store.fail('invalid', 'Некорректный адрес')
  if (raw.length > 2048) return store.fail('invalid', 'Некорректный адрес')
  let res = null
  try {
    res = await webClient.open({ url: raw })
  } catch (err) {
    return store.fail('network', String((err && err.message) || err))
  }
  if (!res || res.ok !== true) {
    const code = (res && res.code) || 'network'
    const message = (res && res.message) || 'Не удалось открыть страницу'
    return store.fail(code, message)
  }
  const data = (res && res.data) || {}
  const summary = res.summary ||
    ('Прочитал «' + String(data.title || '').slice(0, 120) + '» · ' + (data.chars || 0) + ' знаков')
  return { ok: true, data, summary }
}

/* ── реестр и выполнение ────────────────────────────────────── */

const RUN = {
  get_state: toolGetState,
  list_maps: toolListMaps,
  read_map: toolReadMap,
  search_topics: toolSearchTopics,
  create_map: toolCreateMap,
  rename_map: toolRenameMap,
  delete_map: toolDeleteMap,
  add_sheet: toolAddSheet,
  rename_sheet: toolRenameSheet,
  delete_sheet: toolDeleteSheet,
  add_topic: toolAddTopic,
  rename_topic: toolRenameTopic,
  delete_topic: toolDeleteTopic,
  move_topic: toolMoveTopic,
  set_note: toolSetNote,
  open_map: toolOpenMap,
  apply_plan: toolApplyPlan,
  web_search: toolWebSearch,
  open_url: toolOpenUrl
}

/**
 * Выполнить инструмент. Никогда не бросает.
 * @param {string} name
 * @param {object} args
 * @param {object} ctx
 * @returns {Promise<{ok:true, data:object, summary:string} | {ok:false, error:{code,message}}>}
 */
export async function runTool (name, args, ctx = {}) {
  const key = String(name || '')
  const fn = RUN[key]
  if (!fn) return store.fail('not_supported', 'нет инструмента ' + key)
  /* 2.25: гейт доступа в интернет — до вызова обработчика. ctx.webEnabled
     передаёт чат; прямой вызов из проверок читает settings-state сам. */
  const def = BY_NAME.get(key)
  if (def && def.net && !webAllowed(ctx)) {
    return store.fail('refused', 'Доступ в интернет выключен в Настройки → ИИ')
  }
  try {
    const out = await fn(args && typeof args === 'object' ? args : {}, ctx || {})
    if (!out || typeof out !== 'object') return store.fail('invalid', 'инструмент вернул пустой результат')
    return out
  } catch (err) {
    return store.fail('invalid', 'инструмент упал: ' + String((err && err.message) || err))
  }
}

/** Синоним для проверок и window.__aiTools. */
export const call = runTool

/** Текстовый список инструментов для JSON-режима (описания — из того же реестра). */
export function toolsPrompt (opts = {}) {
  return toolDefs(opts).map(t => {
    const props = (t.parameters && t.parameters.properties) || {}
    const req = (t.parameters && t.parameters.required) || []
    const shape = Object.keys(props).length
      ? '{' + Object.keys(props).map(k => '"' + k + '"' + (req.includes(k) ? '' : '?')).join(', ') + '}'
      : '{}'
    return '- ' + t.name + ' ' + shape + ' — ' + t.description
  }).join('\n')
}

/* Публичный API для проверок и отладки: window.__aiTools = { call, TOOLS }. */
if (typeof window !== 'undefined') {
  window.__aiTools = {
    call: runTool,
    runTool,
    TOOLS,
    toolDefs,
    toolSchemas,
    isNetTool,
    toolMutates,
    toolNeedsConfirm,
    toolsPrompt,
    contextLine,
    currentState,
    applyOp
  }
}

export default {
  TOOLS, toolDefs, toolSchemas, isNetTool, runTool, call, hasTool,
  toolMutates, toolNeedsConfirm, toolsPrompt, contextLine, currentState, applyOp
}
