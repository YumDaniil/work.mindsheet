// MindSheet v2.30 — ИИ со своим ключом (A1); с 2.24 — диалог из меню чата.
// С 2.30 sessionId берётся у активного локального чата (window.__aiChat →
// chat-store → legacy chat-session), а не из одного глобального ключа 2.29.
//
// Настройки: вкладка «ИИ» (settings.js) → settings.ai = { url, model, key }.
// IPC оболочки: prismShell.aiComplete({url, model, key, messages}) → {ok, text}
//              prismShell.aiTest({url, key}) → {ok} (GET {url}/models).
// Диалог #ai-dialog (кнопка #btn-ai-dock в доке):
//   1) «Сделать карту» — текст → JSON {"text":"…","children":[…]} → parseAiTree
//      → library.create(title, data) → открыть карту;
//   2) «Суммаризировать ветку» — текст поддерева активной темы → 3–5 пунктов
//      → SET_NODE_DATA { note }.
// Нет ключа → тост «Укажите ключ в Настройки → ИИ».
//
// Публичный API (проверка и отладка):
//   window.__ai = { open, close, toggle, isOpen, makeMap, summarize,
//                   parseAiTree, aiTreeToMapData }
//   export parseAiTree(raw) — для smoke (без сети).

import { load as loadSettings } from './settings-state.js'
import { getChatSessionId } from './chat-session.js'
import * as chatStore from './chat-store.js'
import * as lib from './library.js'

const DEFAULTS = { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', key: '' }
const DIALOG_ID = 'ai-dialog'

let mm = null
let toast = () => {}
let btn = null
let dlg = null
let textarea = null
let btnMap = null
let btnSum = null
let statusEl = null
let busy = false

/* ───────────────────────── JSON-дерево ИИ ───────────────────────── */

/** Ответ ИИ → { text, children:[{text,children}] } или null. */
export function parseAiTree (raw) {
  let s = String(raw == null ? '' : raw).trim()
  if (!s) return null
  // срезать ```json … ``` (и любые ``` … ```)
  s = s.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/\s*```\s*$/, '').trim()
  if (s.charAt(0) !== '{' && s.charAt(0) !== '[') {
    const i = s.indexOf('{')
    const j = s.lastIndexOf('}')
    if (i !== -1 && j > i) s = s.slice(i, j + 1)
  }
  let obj = null
  try { obj = JSON.parse(s) } catch (_) { return null }
  if (!obj || typeof obj !== 'object') return null

  const norm = (n, depth) => {
    if (typeof n === 'string') return { text: n.trim() || '…', children: [] }
    if (!n || typeof n !== 'object') return null
    const rawText = typeof n.text === 'string' ? n.text
      : (typeof n.name === 'string' ? n.name
        : (typeof n.title === 'string' ? n.title : ''))
    const text = rawText.trim()
    if (!text && depth > 0) return null
    const out = { text: text || '…', children: [] }
    const kids = Array.isArray(n.children) ? n.children : (Array.isArray(n.items) ? n.items : [])
    kids.forEach(k => {
      const c = norm(k, depth + 1)
      if (c) out.children.push(c)
    })
    return out
  }

  if (Array.isArray(obj)) {
    const kids = obj.map(x => norm(x, 1)).filter(Boolean)
    if (!kids.length) return null
    return { text: 'Карта', children: kids }
  }
  const tree = norm(obj, 0)
  if (!tree || !tree.text || tree.text === '…') return null
  return tree
}

function treeToEngine (t) {
  return {
    data: { text: String(t.text || '') },
    children: (t.children || []).map(treeToEngine)
  }
}

/** Дерево ИИ → data карты (как templateData/blankMapData). */
export function aiTreeToMapData (tree, title, scheme) {
  const t = tree && typeof tree === 'object' ? tree : { text: String(title || 'Карта'), children: [] }
  const name = String(title || t.text || 'Карта').trim().slice(0, 64) || 'Карта'
  const id = 's_' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5) +
    'k0' + Math.random().toString(36).slice(2, 5)
  return {
    app: 'MindSheet',
    version: 2,
    activeSheetId: id,
    sheets: [{
      id,
      title: name,
      data: {
        layout: 'logicalStructure',
        root: treeToEngine(t),
        theme: { template: 'default', config: null },
        view: null,
        scheme: scheme === 'dark' ? 'dark' : 'light'
      }
    }]
  }
}

/* ───────────────────────── настройки / вызов ───────────────────────── */

function aiSettings () {
  let s = null
  try { s = loadSettings() } catch (_) { s = null }
  const ai = (s && s.ai) || {}
  return {
    url: String(ai.url == null ? DEFAULTS.url : ai.url).trim().replace(/\/+$/, ''),
    model: String(ai.model == null ? DEFAULTS.model : ai.model).trim(),
    key: String(ai.key == null ? '' : ai.key).trim()
  }
}

function setStatus (text) {
  if (statusEl) statusEl.textContent = text || ''
}

/**
 * 2.30: sessionId активного чата для legacy ai:complete.
 * 1) window.__aiChat.getSessionId() (чат уже инициализирован);
 * 2) иначе активный чат из chat-store (миграция/чтение mindsheet.chats.v1);
 * 3) иначе старый глобальный ключ chat-session (legacy-fallback).
 */
export function activeChatSessionId () {
  try {
    const api = typeof window !== 'undefined' ? window.__aiChat : null
    if (api && typeof api.getSessionId === 'function') {
      const id = api.getSessionId()
      if (typeof id === 'string' && id.trim()) return id.trim()
    }
  } catch (_) {}
  try {
    const st = chatStore.loadStore()
    const list = st && Array.isArray(st.chats) ? st.chats : []
    const chat = list.find(c => c && c.id === st.activeId) || list[0] || null
    if (chat && typeof chat.sessionId === 'string' && chat.sessionId.trim()) return chat.sessionId.trim()
  } catch (_) {}
  try { return getChatSessionId() } catch (_) { return '' }
}

async function callAi (messages) {
  const ai = aiSettings()
  if (!ai.key) {
    toast('Укажите ключ в Настройки → ИИ')
    return null
  }
  if (!ai.url) {
    toast('Укажите адрес API в Настройки → ИИ')
    return null
  }
  const shell = typeof window !== 'undefined' ? window.prismShell : null
  if (!shell || typeof shell.aiComplete !== 'function') {
    toast('ИИ доступен только в приложении')
    return null
  }
  let res = null
  try {
    res = await shell.aiComplete({
      url: ai.url,
      model: ai.model || DEFAULTS.model,
      key: ai.key,
      messages,
      /* 2.30: OpenCode Go требует стабильный x-opencode-session — ID активного чата */
      sessionId: activeChatSessionId()
    })
  } catch (err) {
    toast('ИИ: ' + String((err && err.message) || err))
    return null
  }
  if (!res || !res.ok) {
    toast('ИИ: ' + String((res && res.error) || 'ошибка запроса'))
    return null
  }
  const text = String(res.text == null ? '' : res.text).trim()
  if (!text) {
    toast('ИИ вернул пустой ответ')
    return null
  }
  return text
}

/* ───────────────────────── данные дерева ───────────────────────── */

function plainText (data) {
  const raw = data && data.text != null ? String(data.text) : ''
  if (!raw) return ''
  if (data && data.richText === false) return raw
  if (raw.indexOf('<') === -1 && raw.indexOf('&') === -1) return raw
  const d = document.createElement('div')
  d.innerHTML = raw
  return (d.textContent || '').replace(/\s+/g, ' ').trim()
}

function findTree (tree, uid) {
  const id = String(uid)
  const find = n => {
    if (!n) return null
    if (n.data && String(n.data.uid) === id) return n
    const kids = n.children || []
    for (let i = 0; i < kids.length; i++) {
      const f = find(kids[i])
      if (f) return f
    }
    return null
  }
  return tree ? find(tree) : null
}

function subtreeText (node) {
  const lines = []
  const walk = (n, depth) => {
    if (!n) return
    const t = plainText(n.data || {}) || 'Без названия'
    lines.push(new Array(depth + 1).join('  ') + t)
    ;(n.children || []).forEach(c => walk(c, depth + 1))
  }
  walk(node, 0)
  return lines.join('\n')
}

/* ───────────────────────── действия ───────────────────────── */

function activeNodeUid () {
  const list = (mm && mm.renderer && mm.renderer.activeNodeList) || []
  const inst = list[0]
  if (!inst) return ''
  try {
    if (inst.uid != null) return String(inst.uid)
    const d = inst.nodeData && inst.nodeData.data
    if (d && d.uid != null) return String(d.uid)
  } catch (_) {}
  return ''
}

export async function makeMapFromText () {
  if (busy) return false
  const text = textarea ? String(textarea.value || '').trim() : ''
  if (!text) {
    toast('Введите текст — ИИ соберёт из него карту')
    return false
  }
  if (!aiSettings().key) {
    toast('Укажите ключ в Настройки → ИИ')
    return false
  }
  busy = true
  if (btnMap) btnMap.disabled = true
  setStatus('ИИ строит карту…')
  try {
    const answer = await callAi([
      {
        role: 'system',
        content: 'Ты строишь карту мыслей. Ответь ТОЛЬКО валидным JSON без пояснений и без Markdown: ' +
          '{"text":"Корень","children":[{"text":"Ветка","children":[]}]}. ' +
          '3–7 ветвей первого уровня, глубина до 3 уровней. Язык — язык пользователя.'
      },
      { role: 'user', content: text }
    ])
    if (!answer) return false
    const tree = parseAiTree(answer)
    if (!tree) {
      toast('Не удалось разобрать ответ ИИ — попробуйте ещё раз')
      return false
    }
    const firstLine = text.split(/\r?\n/)[0].trim()
    const title = (tree.text || firstLine || 'Карта ИИ').slice(0, 48)
    const data = aiTreeToMapData(tree, title, document.documentElement.dataset.theme)
    let map = null
    try { map = lib.create(title, { data }) } catch (err) {
      toast('Не удалось создать карту: ' + String((err && err.message) || err))
      return false
    }
    if (!map || !map.id) {
      toast('Не удалось создать карту')
      return false
    }
    closeDialog()
    toast('Карта создана ИИ')
    try {
      location.hash = '#/map/' + encodeURIComponent(map.id)
    } catch (_) {}
    return true
  } finally {
    busy = false
    if (btnMap) btnMap.disabled = false
    setStatus('')
  }
}

export async function summarizeBranch () {
  if (busy) return false
  if (!mm) return false
  const uid = activeNodeUid()
  if (!uid) {
    toast('Выберите тему на карте — её ветку суммаризируем')
    return false
  }
  if (!aiSettings().key) {
    toast('Укажите ключ в Настройки → ИИ')
    return false
  }
  let tree = null
  try { tree = mm.getData(false) } catch (_) { tree = null }
  const node = findTree(tree, uid)
  if (!node) {
    toast('Тема не найдена')
    return false
  }
  const source = subtreeText(node)
  if (!source.trim()) {
    toast('В ветке нет текста')
    return false
  }
  const inst = (mm.renderer && mm.renderer.findNodeByUid)
    ? mm.renderer.findNodeByUid(uid)
    : ((mm.renderer && mm.renderer.activeNodeList) || [])[0]
  if (!inst) {
    toast('Тема не найдена')
    return false
  }
  busy = true
  if (btnSum) btnSum.disabled = true
  setStatus('ИИ суммаризирует ветку…')
  try {
    const answer = await callAi([
      {
        role: 'system',
        content: 'Суммаризируй ветку карты мыслей. Ответь 3–5 короткими пунктами — каждый с новой строки, ' +
          'без вступления и без заголовка. Язык — язык пользователя.'
      },
      { role: 'user', content: source }
    ])
    if (!answer) return false
    try {
      mm.execCommand('SET_NODE_DATA', inst, { note: answer })
    } catch (err) {
      toast('Не удалось сохранить заметку: ' + String((err && err.message) || err))
      return false
    }
    closeDialog()
    toast('Суммаризация — в заметке темы')
    return true
  } finally {
    busy = false
    if (btnSum) btnSum.disabled = false
    setStatus('')
  }
}

/* ───────────────────────── диалог ───────────────────────── */

function openDialog () {
  if (!dlg) return false
  dlg.hidden = false
  document.documentElement.classList.add('ms-modal-open')
  if (textarea) {
    setTimeout(() => { try { textarea.focus() } catch (_) {} }, 30)
  }
  return true
}

function closeDialog () {
  if (!dlg || dlg.hidden) return false
  dlg.hidden = true
  document.documentElement.classList.remove('ms-modal-open')
  setStatus('')
  return true
}

function toggleDialog () {
  return (dlg && !dlg.hidden) ? closeDialog() : openDialog()
}

function isOpen () {
  return !!(dlg && !dlg.hidden)
}

export function initAi (map, opts = {}) {
  mm = map
  toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  btn = document.getElementById('btn-ai-dock')
  dlg = document.getElementById(DIALOG_ID)
  textarea = dlg ? dlg.querySelector('#ai-text') : null
  btnMap = dlg ? dlg.querySelector('#ai-make-map') : null
  btnSum = dlg ? dlg.querySelector('#ai-summarize') : null
  statusEl = dlg ? dlg.querySelector('#ai-status') : null

  /* 2.24: кнопку #btn-ai-dock теперь обрабатывает chat.js (открывает панель
     чата). Старый диалог доступен из меню панели «⋯» и из пустого чата —
     window.__ai.open() остаётся публичным. */
  if (dlg) {
    const closeBtn = dlg.querySelector('#ai-close')
    if (closeBtn) closeBtn.addEventListener('click', ev => { ev.preventDefault(); closeDialog() })
    const scrim = dlg.querySelector('.ms-modal-scrim')
    if (scrim) scrim.addEventListener('click', ev => { ev.preventDefault(); closeDialog() })
    if (btnMap) btnMap.addEventListener('click', ev => { ev.preventDefault(); makeMapFromText() })
    if (btnSum) btnSum.addEventListener('click', ev => { ev.preventDefault(); summarizeBranch() })
    window.addEventListener('keydown', ev => {
      if (dlg.hidden) return
      if (ev.key !== 'Escape' && ev.keyCode !== 27) return
      ev.preventDefault()
      ev.stopPropagation()
      closeDialog()
    }, true)
  }

  const api = {
    open: openDialog,
    close: closeDialog,
    toggle: toggleDialog,
    isOpen,
    makeMap: makeMapFromText,
    summarize: summarizeBranch,
    parseAiTree,
    aiTreeToMapData
  }
  window.__ai = api
  return api
}

export default initAi
