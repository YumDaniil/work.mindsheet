// MindSheet v2.21 — теги, иконки, ссылки, связи и обобщения темы,
// а с 2.18 ещё задачи-галочки, LaTeX-формулы и вложения-ссылки.
//
// Что делает:
//   • Панель действий активной темы (#prism-node-bar): «Теги», «Иконка»,
//     «Ссылка», «Связь», «Обобщение», «Задача», «Формула», «Вложение», «Заметка».
//     2.20: появляется только при наведении на выделенную тему (или на саму
//     панель/поповер), уходит анимацией; при мультивыборе — только «Обобщение».
//   • Поповер (#prism-extras-pop) с формой для каждого действия.
//   • ВСЕ правки — только через mm.execCommand(...) → история (undo/redo)
//     и событие data_change (автосохранение):
//       SET_NODE_TAG(node, array|undefined)      → data.tag
//       SET_NODE_ICON(node, array|undefined)     → data.icon
//       SET_NODE_HYPERLINK(node, url, title)     → data.hyperlink, data.hyperlinkTitle
//       ADD_GENERALIZATION / REMOVE_GENERALIZATION → data.generalization
//       mm.associativeLine.createLineFromActiveNode() → associativeLineTargets
//       SET_NODE_DATA(node, { prismTask })       → data.prismTask (2.18)
//       INSERT_FORMULA(latex, [node])            → формула KaTeX в тексте (2.18)
//       SET_NODE_ATTACHMENT(node, url, name)     → data.attachmentUrl (2.18)
//       SET_NODE_DATA(node, { prismAudio })      → data.prismAudio (2.22, M1)
//       SET_NODE_ATTACHMENT(node, 'file://…', name) → вложение-файл (2.22, M2)
//   • 2.22 (M1): «Аудиозаметка» — запись с микрофона (MediaRecorder, до 60 с),
//     dataURL кладётся в data.prismAudio; плеер и «Удалить» — в поповере.
//   • 2.22 (M2): «Вложение» → «Выбрать файл…» (prismShell.openFile) кладёт
//     ссылку file:///… — открывается системой (ui.js: openAttachmentFromNode).
//   • Связи: кнопка запускает режим создания линии движка (клик по второй
//     теме завершает; Esc — cancelCreateLine()). Удаление — как у движка:
//     клик по линии → Delete/Backspace.
//   • Обобщение: кнопка добавляет; если у темы обобщение уже есть (или
//     выделено само обобщение) — убирает.
//   • 2.18: кнопка «Формула» только если плагин formula поднялся (mm.formula
//     и RichText); иначе скрыта.
//
// Публичный API (проверка и отладка):
//   window.__extras = initExtras(mm, { toast })
//   .open(mode, uid) / .close() / .sync()
//   .barVisible() / .popoverMode() / .activeUid()
//   .tags(uid) / .icons(uid) / .link(uid)
//   .addTag(uid, text) / .removeTag(uid, text) / .setLink(uid, url, title) / .clearLink(uid)
//   .toggleGen(uid) / .startLine() / .cancelLine() / .isCreatingLine()
//   .iconGroups() — список групп иконок движка (4 базовые + «Эмодзи» = 5)
//   .toggleTask(uid) / .insertFormula(uid, latex) / .setAttachment(uid, url, name) /
//   .clearAttachment(uid) / .attachment(uid) / .hasFormulaPlugin()

const BAR_ID = 'prism-node-bar'
const POP_ID = 'prism-extras-pop'
const TAG_MAX = 24
const ICON_LIMIT = 5
const HOLD_MS = 120
const AUDIO_MAX_MS = 60000   // 2.22 (M1): лимит аудиозаметки — 60 секунд

const GROUP_LABELS = {
  priority: 'Приоритет',
  progress: 'Прогресс',
  expression: 'Эмоции',
  sign: 'Знаки',
  emoji: 'Эмодзи',
  /* 2.23 (S1): шестая группа — плоские SVG-стикеры (sticker-icons.js) */
  sticker: 'Стикеры'
}

let mm = null
let toast = () => {}
let bar = null
let pop = null
let popMode = null
let popUid = null
let holdUntil = 0
let rafId = 0
/* 2.20 (H): панель темы — только при наведении. */
let hoverOverNode = false
let barHover = false
let hideTimer = 0
let hideEndTimer = 0
let pointerX = -1
let pointerY = -1
/* 2.22 (M1): текущая запись звука { uid, recorder, stream, chunks, startedAt, timer, mime } */
let rec = null

/* ───────────────────────── helpers ───────────────────────── */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function editorVisible() {
  if (typeof window.__prismEditorVisible === 'function') {
    try { return !!window.__prismEditorVisible() } catch (_) {}
  }
  const ed = document.getElementById('editor')
  return !!(ed && !ed.hidden)
}

function nodeOfUid(uid) {
  if (!mm || !mm.renderer) return null
  try {
    const n = mm.renderer.findNodeByUid(String(uid))
    if (n) return n
  } catch (_) {}
  return null
}

function dataOf(node) {
  return (node && node.nodeData && node.nodeData.data) || null
}

function activeNodes() {
  return (mm && mm.renderer && mm.renderer.activeNodeList) || []
}

function activeNode() {
  const list = activeNodes()
  return list.length === 1 ? list[0] : null
}

function tagListOf(node) {
  const d = dataOf(node)
  const raw = d && d.tag
  const arr = Array.isArray(raw) ? raw : (raw ? [raw] : [])
  return arr.map(t => (typeof t === 'string' ? t : (t && t.text) || '')).filter(Boolean)
}

function iconListOf(node) {
  const d = dataOf(node)
  const raw = d && d.icon
  return Array.isArray(raw) ? raw.map(String) : []
}

function linkOf(node) {
  const d = dataOf(node) || {}
  return {
    url: typeof d.hyperlink === 'string' ? d.hyperlink : '',
    title: typeof d.hyperlinkTitle === 'string' ? d.hyperlinkTitle : ''
  }
}

function hasGeneralization(node) {
  const d = dataOf(node)
  const g = d && d.generalization
  return Array.isArray(g) ? g.length > 0 : !!g
}

function taskOf(node) {
  const d = dataOf(node)
  const raw = d && d.prismTask
  return raw && typeof raw === 'object' ? { done: !!raw.done } : null
}

function attachmentOf(node) {
  const d = dataOf(node) || {}
  return {
    url: typeof d.attachmentUrl === 'string' ? d.attachmentUrl : '',
    name: typeof d.attachmentName === 'string' ? d.attachmentName : ''
  }
}

/* 2.22 (M1): аудиозаметка темы — { name, mime, durationMs, data:'data:audio/…' } */
function audioOf(node) {
  const d = dataOf(node) || {}
  const a = d.prismAudio
  if (!a || typeof a !== 'object') return null
  if (typeof a.data !== 'string' || !/^data:audio\//i.test(a.data)) return null
  return {
    name: typeof a.name === 'string' ? a.name : 'Аудиозаметка',
    mime: typeof a.mime === 'string' ? a.mime : 'audio/webm',
    durationMs: Number(a.durationMs) || 0,
    data: a.data
  }
}

/* 2.20 (O-2): заметка темы (её же читает notes.js). */
function noteOf(node) {
  const d = dataOf(node)
  return d && typeof d.note === 'string' ? d.note : ''
}

function nodeRect(node) {
  const g = node && node.group && node.group.node
  let r = g ? g.getBoundingClientRect() : null
  if (!r || !(r.width > 0 && r.height > 0)) {
    const m = (mm && mm.draw && typeof mm.draw.transform === 'function')
      ? mm.draw.transform() : { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0 }
    const w = Number(node && node.width) || 0
    const h = Number(node && node.height) || 0
    r = {
      left: (Number(node && node._left) || 0) * m.scaleX + m.translateX,
      top: (Number(node && node._top) || 0) * m.scaleY + m.translateY,
      width: w * m.scaleX,
      height: h * m.scaleY
    }
  }
  return r
}

function iconGroups() {
  /* 2.21 (N3): базовые 4 группы движка + наши (iconList в конструкторе —
     эмодзи). Раньше брали ТОЛЬКО bundle.default.iconList, поэтому
     opt.iconList в пикер не попадал. */
  const bundle = window.SimpleMindMapBundle
  const base = (bundle && bundle.default && bundle.default.iconList) || []
  const extra = (mm && mm.opt && mm.opt.iconList) || []
  return [
    ...(Array.isArray(base) ? base : []),
    ...(Array.isArray(extra) ? extra : [])
  ]
}

function hasLinePlugin() {
  return !!(mm && mm.associativeLine &&
    typeof mm.associativeLine.createLineFromActiveNode === 'function')
}

/* 2.18: формула работает только с RichText-плагином и формульным плагином
   движка (оба в pluginList сборки). Если чего-то нет — кнопку не показываем. */
function hasFormulaPlugin() {
  return !!(mm && mm.formula &&
    typeof mm.formula.insertFormulaToNode === 'function' &&
    mm.richText)
}

/* ───────────────────────── панель действий ───────────────────────── */

function clearHideTimers() {
  clearTimeout(hideTimer); hideTimer = 0
  clearTimeout(hideEndTimer); hideEndTimer = 0
}

function hideBar() {
  clearHideTimers()
  barHover = false
  if (!bar) return
  bar.classList.remove('is-hidden')
  bar.hidden = true
}

/* 2.20 (H): показать панель; повторный вызов не дёргает позицию
   (место считается один раз при показе, не на каждом pointermove). */
function showBarNow() {
  clearHideTimers()
  if (!bar) return
  if (bar.hidden) {
    bar.classList.add('is-hidden')
    bar.hidden = false
    void bar.offsetWidth
  }
  bar.classList.remove('is-hidden')
}

function hideBarAnimated() {
  /* 2.21 (F1/H6): курсор на теме/поповере/панели — гаснуть нельзя.
     Иначе таймер 150 мс от прошлого pointermove вешал .is-hidden уже
     после клика по другой теме, и finish() выходил, не сняв класс. */
  if (hoverOverNode || popMode || barHover) return
  if (!bar || bar.hidden || popMode) return
  if (!bar.classList.contains('is-hidden')) bar.classList.add('is-hidden')
  const finish = () => {
    if (!bar) return
    bar.removeEventListener('transitionend', onEnd)
    clearTimeout(hideEndTimer); hideEndTimer = 0
    if (hoverOverNode || popMode || barHover || !bar.classList.contains('is-hidden')) return
    bar.hidden = true
  }
  const onEnd = ev => {
    if (ev.target !== bar) return
    if (ev.propertyName && ev.propertyName !== 'opacity' && ev.propertyName !== 'transform') return
    finish()
  }
  bar.addEventListener('transitionend', onEnd)
  clearTimeout(hideEndTimer)
  hideEndTimer = setTimeout(finish, 220)
}

function scheduleHide() {
  if (!bar || bar.hidden || popMode) return
  clearTimeout(hideTimer)
  hideTimer = setTimeout(() => { hideTimer = 0; hideBarAnimated() }, 150)
}

function showBarSoon() {
  clearHideTimers()
  if (!bar) return
  if (!bar.hidden) {
    bar.classList.remove('is-hidden')
    return
  }
  syncBar()
}

function barContains(target) {
  return !!(bar && target && target.nodeType === 1 && bar.contains(target))
}

/* Прямоугольник всех выделенных тем (для мультивыбора — объединение). */
function selectedRect() {
  const list = activeNodes()
  if (!list.length) return null
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const n of list) {
    const r = nodeRect(n)
    if (!r || !Number.isFinite(r.left) || !Number.isFinite(r.top)) continue
    left = Math.min(left, r.left)
    top = Math.min(top, r.top)
    right = Math.max(right, r.left + r.width)
    bottom = Math.max(bottom, r.top + r.height)
  }
  if (!Number.isFinite(left)) return null
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

function overActiveRect(x, y) {
  if (!(x >= 0) || !(y >= 0)) return false
  const pad = 4
  for (const n of activeNodes()) {
    const r = nodeRect(n)
    if (!r) continue
    if (x >= r.left - pad && x <= r.left + r.width + pad &&
        y >= r.top - pad && y <= r.top + r.height + pad) return true
  }
  return false
}

function placeBar() {
  if (!bar || bar.hidden) return
  const r = selectedRect()
  if (!r || !Number.isFinite(r.left) || !Number.isFinite(r.top)) return
  const bw = bar.offsetWidth || 190
  const bh = bar.offsetHeight || 32
  const clampL = v => Math.max(8, Math.min(window.innerWidth - bw - 8, v))
  const clampT = v => Math.max(8, Math.min(window.innerHeight - bh - 8, v))
  /* 2.20 (N2): панель не должна накрывать соседние темы — перебираем
     кандидатов над / под / справа / слева и берём первого чистого.
     2.21 (F4/D5): в тот же перебор входят бейджи прогресса, задачи и
     маркеры заметок; кандидатов больше, а если чистого нет — берём с
     наименьшим пересечением (а не первый попавшийся). */
  const selfEls = new Set()
  activeNodes().forEach(n => { if (n.group && n.group.node) selfEls.add(n.group.node) })
  const boxes = []
  document.querySelectorAll('#map .smm-node, .prism-task-mark, .prism-task-progress, .prism-note-marker').forEach(el => {
    if (selfEls.has(el)) return
    const q = el.getBoundingClientRect()
    if (!q.width || !q.height) return
    boxes.push(q)
  })
  const overlapScore = (left, top) => {
    const right = left + bw
    const bottom = top + bh
    let score = 0
    for (let i = 0; i < boxes.length; i++) {
      const q = boxes[i]
      const ix = Math.min(right + 4, q.right + 4) - Math.max(left - 4, q.left - 4)
      const iy = Math.min(bottom + 4, q.bottom + 4) - Math.max(top - 4, q.top - 4)
      if (ix > 0 && iy > 0) score += ix * iy
    }
    return score
  }
  const cx = r.left + r.width / 2
  const cy = r.top + r.height / 2
  const cands = []
  const push = (left, top) => cands.push({ left: clampL(left), top: clampT(top) })
  if (r.top - bh - 8 >= 58) push(cx - bw / 2, r.top - bh - 8)
  push(cx - bw / 2, r.top + r.height + 10)
  push(r.left + r.width + 10, cy - bh / 2)
  push(r.left - bw - 10, cy - bh / 2)
  for (const d of [20, 34, 50]) {
    if (r.top - bh - d >= 58) push(cx - bw / 2, r.top - bh - d)
    push(cx - bw / 2, r.top + r.height + d)
  }
  push(r.left + r.width + 20, cy - bh / 2)
  push(r.left - bw - 20, cy - bh / 2)
  push(r.left, r.top - bh - 10)
  push(r.left + r.width - bw, r.top - bh - 10)
  push(r.left, r.top + r.height + 10)
  push(r.left + r.width - bw, r.top + r.height + 10)
  push(r.left + r.width + 10, r.top - bh - 10)
  push(r.left - bw - 10, r.top - bh - 10)
  push(r.left + r.width + 10, r.top + r.height + 10)
  push(r.left - bw - 10, r.top + r.height + 10)
  let pos = null
  let best = null
  for (const c of cands) {
    const s = overlapScore(c.left, c.top)
    if (s === 0) { pos = c; break }
    if (!best || s < best.s) best = { left: c.left, top: c.top, s }
  }
  if (!pos) pos = best ? { left: best.left, top: best.top } : cands[0]
  bar.style.left = Math.round(pos.left) + 'px'
  bar.style.top = Math.round(pos.top) + 'px'
  if (popMode) placePop()
}

function syncBar() {
  if (!mm || !bar) return
  /* 2.21 (N2): в презентации панель/поповер не показываем. */
  if (mm.demonstrate && mm.demonstrate.isInDemonstrate) {
    hideBar()
    closePop()
    return
  }
  /* 2.21 (N1): открыт вид списком — панель темы под оверлеем не нужна. */
  if (document.documentElement.classList.contains('outline-open')) {
    hideBar()
    closePop()
    return
  }
  if (!editorVisible()) {
    hideBar()
    closePop()
    return
  }
  const list = activeNodes()
  if (!list.length) {
    hideBar()
    closePop()
    return
  }
  if (mm.associativeLine && mm.associativeLine.isCreatingLine) {
    hideBar()
    return
  }
  const multi = list.length > 1
  const uids = list.map(n => String(n.uid))
  if (popMode && uids.indexOf(popUid) === -1) closePop()
  const node = multi ? null : list[0]

  const isGenNode = !!(node && node.isGeneralization)
  const tagBtn = bar.querySelector('[data-act="tag"]')
  const iconBtn = bar.querySelector('[data-act="icon"]')
  const linkBtn = bar.querySelector('[data-act="link"]')
  const lineBtn = bar.querySelector('[data-act="line"]')
  const genBtn = bar.querySelector('[data-act="gen"]')
  const taskBtn = bar.querySelector('[data-act="task"]')
  const formulaBtn = bar.querySelector('[data-act="formula"]')
  const attachBtn = bar.querySelector('[data-act="attachment"]')
  const audioBtn = bar.querySelector('[data-act="audio"]')
  const noteBtn = bar.querySelector('[data-act="note"]')
  ;[tagBtn, iconBtn, linkBtn, lineBtn, taskBtn, formulaBtn, attachBtn, audioBtn, noteBtn]
    .forEach(b => { if (b) b.hidden = isGenNode || multi })
  if (audioBtn) {
    const hasAudio = !multi && !!audioOf(node)
    audioBtn.classList.toggle('is-on', hasAudio)
    audioBtn.title = hasAudio ? 'Аудиозаметка (есть)' : 'Аудиозаметка'
    audioBtn.setAttribute('aria-label', hasAudio ? 'Изменить аудиозаметку' : 'Аудиозаметка')
    audioBtn.setAttribute('aria-pressed', String(hasAudio))
    audioBtn.hidden = isGenNode || multi || !hasRecorderApi()
  }
  if (lineBtn) lineBtn.hidden = isGenNode || multi || !hasLinePlugin()
  if (formulaBtn) formulaBtn.hidden = isGenNode || multi || !hasFormulaPlugin()
  if (taskBtn) {
    const isTask = !!(!multi && taskOf(node))
    taskBtn.classList.toggle('is-on', isTask)
    taskBtn.title = isTask ? 'Убрать задачу' : 'Задача'
    taskBtn.setAttribute('aria-label', isTask ? 'Убрать задачу' : 'Задача')
    taskBtn.setAttribute('aria-pressed', String(isTask))
  }
  if (attachBtn) {
    const att = multi ? { url: '' } : attachmentOf(node)
    const has = !!att.url
    attachBtn.classList.toggle('is-on', has)
    attachBtn.title = has ? 'Вложение: ' + (att.name || att.url) : 'Вложение'
    attachBtn.setAttribute('aria-label', has ? 'Изменить вложение' : 'Вложение')
  }
  if (noteBtn) {
    const has = !multi && !!noteOf(node)
    noteBtn.classList.toggle('is-on', has)
    noteBtn.title = has ? 'Заметка (есть)' : 'Заметка'
    noteBtn.setAttribute('aria-label', has ? 'Изменить заметку' : 'Заметка')
    noteBtn.setAttribute('aria-pressed', String(has))
  }
  if (genBtn) {
    const removable = !multi && (isGenNode || hasGeneralization(node))
    genBtn.hidden = false
    genBtn.classList.toggle('is-remove', removable)
    genBtn.title = removable ? 'Убрать обобщение' : 'Обобщение'
    genBtn.setAttribute('aria-label', removable ? 'Убрать обобщение' : 'Обобщение')
  }
  const canShow = hoverOverNode || !!popMode || barHover || bar.matches(':hover')
  if (!canShow) { hideBar(); return }
  /* 2.21 (F1/H6): показываем — старые таймеры скрытия больше не нужны. */
  clearHideTimers()
  if (bar.hidden) showBarNow()
  else if (bar.classList.contains('is-hidden')) { clearHideTimers(); bar.classList.remove('is-hidden') }
  placeBar()
}

function syncSoon() {
  if (rafId) return
  rafId = (window.requestAnimationFrame || setTimeout)(() => {
    rafId = 0
    syncBar()
  })
}

function syncNow() {
  const now = Date.now()
  if (now < holdUntil) { syncSoon(); return }
  holdUntil = now + HOLD_MS
  syncBar()
}

/* ───────────────────────── поповер ───────────────────────── */

function popNode() {
  return popUid ? nodeOfUid(popUid) : null
}

function placePop() {
  if (!pop || pop.hidden) return
  const bw = bar && !bar.hidden ? bar.getBoundingClientRect() : null
  const node = popNode() || activeNode()
  let anchor = bw
  if (!anchor && node) {
    const r = nodeRect(node)
    if (r) anchor = { left: r.left, top: r.top + r.height + 10, bottom: r.top + r.height + 10 }
  }
  if (!anchor) return
  const pw = pop.offsetWidth || 300
  const ph = pop.offsetHeight || 200
  let left = anchor.left
  let top = anchor.bottom + 8
  if (top + ph > window.innerHeight - 12) top = anchor.top - ph - 8
  left = Math.max(8, Math.min(window.innerWidth - pw - 8, left))
  top = Math.max(8, Math.min(window.innerHeight - ph - 8, top))
  pop.style.left = Math.round(left) + 'px'
  pop.style.top = Math.round(top) + 'px'
}

function closePop() {
  const had = !!popMode
  if (rec) stopAudioRecording()   // 2.22 (M1): закрыли поповер во время записи — запись останавливаем
  popMode = null
  popUid = null
  if (pop) {
    pop.hidden = true
    pop.innerHTML = ''
    pop.classList.remove('is-wide')
    delete pop.dataset.mode
  }
  /* 2.20 (H): поповер закрылся — если курсор не на теме и не на панели,
     панель уходит анимацией. */
  if (had && bar && !bar.hidden && !hoverOverNode && !barHover) scheduleHide()
}

function focusTagInput() {
  if (!pop || pop.hidden) return
  const input = pop.querySelector('#px-tag-input, #px-formula-input, #px-attach-url, #px-link-url')
  if (input) { input.focus(); return }
  const first = pop.querySelector('input, textarea, button')
  if (first) first.focus()
}

function renderPop() {
  if (!pop || !popMode) return
  const node = popNode()
  if (!node) { closePop(); return }
  pop.dataset.mode = popMode
  pop.classList.toggle('is-wide', popMode === 'icon' || popMode === 'formula')
  const TITLES = {
    tag: 'Теги темы',
    icon: 'Иконки темы',
    link: 'Ссылка',
    formula: 'Формула LaTeX',
    attachment: 'Вложение',
    audio: 'Аудиозаметка'
  }
  const head =
    '<div class="px-pop-head">' +
      '<span class="px-pop-title">' + (TITLES[popMode] || 'Свойства темы') + '</span>' +
      '<button type="button" class="px-pop-x" aria-label="Закрыть (Esc)" title="Закрыть (Esc)">✕</button>' +
    '</div>'

  if (popMode === 'tag') {
    const tags = tagListOf(node)
    const chips = tags.length
      ? tags.map(t =>
          '<span class="px-chip">' +
            '<span class="px-chip-t">' + esc(t) + '</span>' +
            '<button type="button" class="px-chip-x" data-tag="' + esc(t) + '" aria-label="Убрать тег ' + esc(t) + '">×</button>' +
          '</span>').join('')
      : '<span class="px-empty">Тегов пока нет</span>'
    pop.innerHTML = head +
      '<div class="px-pop-body">' +
        '<div class="px-chips">' + chips + '</div>' +
        '<form class="px-tag-form">' +
          '<input id="px-tag-input" class="px-input" type="text" maxlength="' + TAG_MAX + '"' +
            ' placeholder="тег, Enter" autocomplete="off" spellcheck="false">' +
          '<button type="submit" class="px-mini-btn" title="Добавить тег" aria-label="Добавить тег">＋</button>' +
        '</form>' +
        '<div class="px-hint">Enter — добавить · до ' + TAG_MAX + ' символов</div>' +
      '</div>'
    return
  }

  if (popMode === 'icon') {
    const cur = iconListOf(node)
    const groups = iconGroups()
    const body = groups.map(g => {
      const type = String(g.type || '')
      const items = Array.isArray(g.list) ? g.list : []
      const label = GROUP_LABELS[type] || g.name || type
      const grid = items.map(it => {
        const key = type + '_' + String(it.name)
        const on = cur.includes(key)
        return '<button type="button" class="px-icon-btn' + (on ? ' is-on' : '') + '" data-icon="' + esc(key) + '"' +
          ' title="' + esc(key) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (it.icon || '') + '</button>'
      }).join('')
      return '<section class="px-icon-group" data-type="' + esc(type) + '">' +
        '<div class="px-group-head">' + esc(label) + '<span>' + items.length + '</span></div>' +
        '<div class="px-icon-grid">' + grid + '</div>' +
      '</section>'
    }).join('')
    pop.innerHTML = head +
      '<div class="px-pop-body">' +
        '<div class="px-icon-groups">' + body + '</div>' +
        '<div class="px-hint">Выбрано <b>' + cur.length + '</b> из ' + ICON_LIMIT + ' · клик — добавить или убрать</div>' +
      '</div>'
    return
  }

  if (popMode === 'formula') {
    pop.innerHTML = head +
      '<div class="px-pop-body">' +
        '<form class="px-formula-form">' +
          '<label class="px-field">' +
            '<span class="px-field-l">LaTeX</span>' +
            '<textarea id="px-formula-input" class="px-input px-textarea" rows="3" ' +
              'placeholder="e^{i\\pi}+1=0" spellcheck="false" autocomplete="off"></textarea>' +
          '</label>' +
          '<div id="px-formula-preview" class="px-formula-preview" aria-live="polite"></div>' +
          '<div class="px-err" role="alert" hidden></div>' +
          '<div class="px-link-actions">' +
            '<button type="submit" class="px-btn px-btn-primary" id="px-formula-ok">Вставить</button>' +
          '</div>' +
          '<div class="px-hint">Пример: <code>e^{i\\pi}+1=0</code> · <code>\\frac{a}{b}</code> · формула добавится в текст темы</div>' +
        '</form>' +
      '</div>'
    return
  }

  if (popMode === 'attachment') {
    const att = attachmentOf(node)
    pop.innerHTML = head +
      '<div class="px-pop-body">' +
        '<form class="px-attach-form">' +
          '<label class="px-field">' +
            '<span class="px-field-l">Ссылка (URL)</span>' +
            '<input id="px-attach-url" class="px-input" type="text" placeholder="https://example.com" autocomplete="off" spellcheck="false" value="' + esc(att.url) + '">' +
          '</label>' +
          '<label class="px-field">' +
            '<span class="px-field-l">Название <i>необязательно</i></span>' +
            '<input id="px-attach-name" class="px-input" type="text" placeholder="по умолчанию — из адреса" autocomplete="off" value="' + esc(att.name) + '">' +
          '</label>' +
          '<div class="px-err" role="alert" hidden></div>' +
          '<button type="button" class="px-btn px-attach-pick" id="px-attach-pick">Выбрать файл…</button>' +
          '<div class="px-link-actions">' +
            '<button type="button" class="px-btn px-btn-quiet" id="px-attach-clear">Очистить</button>' +
            '<button type="submit" class="px-btn px-btn-primary" id="px-attach-ok">Сохранить</button>' +
          '</div>' +
          '<div class="px-hint">Скрепка у темы откроет ссылку в браузере или файл — в программе</div>' +
        '</form>' +
      '</div>'
    return
  }

  if (popMode === 'audio') {
    const a = audioOf(node)
    const recording = !!(rec && rec.uid === String(node.uid) && !rec.stopped)
    const elapsed = recording ? Date.now() - rec.startedAt : 0
    pop.innerHTML = head +
      '<div class="px-pop-body px-audio-pop">' +
        (a
          ? '<audio class="px-audio-player" controls preload="metadata" src="' + esc(a.data) + '"></audio>' +
            '<div class="px-audio-meta">' + esc(a.name) + ' · ' + fmtAudioTime(a.durationMs) + '</div>'
          : '<div class="px-empty px-audio-empty">Записи пока нет — до 60 секунд</div>') +
        '<div class="px-audio-row">' +
          '<button type="button" class="px-btn px-audio-rec' + (recording ? ' is-rec' : ' px-btn-primary') + '" id="px-audio-rec" aria-pressed="' + (recording ? 'true' : 'false') + '">' +
            (recording ? '■ Стоп' : '● Записать') + '</button>' +
          '<span class="px-audio-time">' + fmtAudioTime(elapsed) + ' / ' + fmtAudioTime(AUDIO_MAX_MS) + '</span>' +
        '</div>' +
        (a
          ? '<div class="px-link-actions">' +
              '<button type="button" class="px-btn px-btn-quiet" id="px-audio-del">Удалить</button>' +
            '</div>'
          : '') +
        '<div class="px-hint">Микрофон · лимит 60 с · запись хранится в карте</div>' +
      '</div>'
    return
  }

  // ссылка
  const link = linkOf(node)
  pop.innerHTML = head +
    '<div class="px-pop-body">' +
      '<form class="px-link-form">' +
        '<label class="px-field">' +
          '<span class="px-field-l">Адрес</span>' +
          '<input id="px-link-url" class="px-input" type="text" placeholder="example.com" autocomplete="off" spellcheck="false" value="' + esc(link.url) + '">' +
        '</label>' +
        '<label class="px-field">' +
          '<span class="px-field-l">Подпись <i>необязательно</i></span>' +
          '<input id="px-link-title" class="px-input" type="text" placeholder="например, сайт проекта" autocomplete="off" value="' + esc(link.title) + '">' +
        '</label>' +
        '<div class="px-err" role="alert" hidden></div>' +
        '<div class="px-link-actions">' +
          '<button type="button" class="px-btn px-btn-quiet" id="px-link-clear">Очистить</button>' +
          '<button type="submit" class="px-btn px-btn-primary" id="px-link-ok">Сохранить</button>' +
        '</div>' +
        '<div class="px-hint">Без схемы добавится https://</div>' +
      '</form>' +
    '</div>'
}

function openPop(mode, nodeOrUid) {
  if (!mm) return false
  const node = typeof nodeOrUid === 'object' && nodeOrUid
    ? nodeOrUid
    : (nodeOfUid(nodeOrUid) || activeNode())
  if (!node) { if (toast) toast('Выберите тему'); return false }
  if (node.isGeneralization && mode !== 'gen') return false
  popMode = mode
  popUid = String(node.uid)
  renderPop()
  if (!pop || !popMode) return false
  pop.hidden = false
  placePop()
  // после показа размеры уже известны — ставим ещё раз, чтобы не вылезть за окно
  requestAnimationFrame(() => { placePop(); focusTagInput() })
  return true
}

/* ───────────────────────── команды ───────────────────────── */

function applyTags(node, arr) {
  try {
    mm.execCommand('SET_NODE_TAG', node, arr.length ? arr.slice() : undefined)
    return true
  } catch (err) {
    if (toast) toast('Тег не сохранён: ' + err.message)
    return false
  }
}

function addTag(uid, raw) {
  const node = nodeOfUid(uid)
  if (!node) return false
  const text = String(raw == null ? '' : raw).trim().slice(0, TAG_MAX)
  if (!text) return false
  const cur = tagListOf(node)
  if (cur.includes(text)) {
    if (toast) toast('Такой тег уже есть')
    return false
  }
  const ok = applyTags(node, cur.concat([text]))
  if (ok && popMode === 'tag' && popUid === String(uid)) {
    renderPop(); placePop(); focusTagInput()
  }
  return ok
}

function removeTag(uid, text) {
  const node = nodeOfUid(uid)
  if (!node) return false
  const cur = tagListOf(node)
  const next = cur.filter(t => t !== text)
  const ok = applyTags(node, next)
  if (ok && popMode === 'tag' && popUid === String(uid)) {
    renderPop(); placePop(); focusTagInput()
  }
  return ok
}

function applyIcons(node, arr) {
  try {
    mm.execCommand('SET_NODE_ICON', node, arr.length ? arr.slice() : undefined)
    return true
  } catch (err) {
    if (toast) toast('Иконка не сохранена: ' + err.message)
    return false
  }
}

function toggleIcon(uid, key) {
  const node = nodeOfUid(uid)
  if (!node) return false
  const cur = iconListOf(node)
  let next
  if (cur.includes(key)) next = cur.filter(k => k !== key)
  else {
    if (cur.length >= ICON_LIMIT) {
      if (toast) toast('Не больше ' + ICON_LIMIT + ' иконок у темы')
      return false
    }
    next = cur.concat([key])
  }
  const ok = applyIcons(node, next)
  if (ok && popMode === 'icon' && popUid === String(uid)) {
    renderPop(); placePop()
  }
  return ok
}

function normalizeUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/^(https?:\/\/|file:\/\/|mailto:|tel:|ftp:\/\/)/i.test(s)) return s
  return 'https://' + s
}

function setLink(uid, rawUrl, title) {
  const node = nodeOfUid(uid)
  if (!node) return false
  const url = normalizeUrl(rawUrl)
  if (!url) return false
  try { new URL(url) } catch (_) { return false }
  try {
    mm.execCommand('SET_NODE_HYPERLINK', node, url, String(title || '').trim())
  } catch (err) {
    if (toast) toast('Ссылка не сохранена: ' + err.message)
    return false
  }
  if (popMode === 'link' && popUid === String(uid)) closePop()
  if (toast) toast('Ссылка добавлена')
  return true
}

function clearLink(uid) {
  const node = nodeOfUid(uid)
  if (!node) return false
  try {
    mm.execCommand('SET_NODE_HYPERLINK', node, '', '')
  } catch (err) {
    if (toast) toast('Не удалось очистить ссылку: ' + err.message)
    return false
  }
  if (popMode === 'link' && popUid === String(uid)) closePop()
  if (toast) toast('Ссылка убрана')
  return true
}

/* ───────────────────────── 2.18: задача, формула, вложение ───────────────────────── */

function toggleTask(uidOrNode) {
  const node = (typeof uidOrNode === 'object' && uidOrNode)
    ? uidOrNode
    : (nodeOfUid(uidOrNode) || activeNode())
  if (!node) { if (toast) toast('Выберите тему'); return false }
  const d = dataOf(node)
  if (!d) return false
  const isTask = !!taskOf(node)
  try {
    if (isTask) {
      mm.execCommand('SET_NODE_DATA', node, { prismTask: undefined })
      delete d.prismTask
      if (toast) toast('Задача убрана')
    } else {
      mm.execCommand('SET_NODE_DATA', node, { prismTask: { done: false } })
      if (toast) toast('Задача добавлена — клик по квадрату отметит')
    }
  } catch (err) {
    if (toast) toast('Задача: ' + err.message)
    return false
  }
  if (window.__tasks && typeof window.__tasks.sync === 'function') window.__tasks.sync()
  syncBar()
  return true
}

function renderFormulaPreview(text) {
  if (!pop) return
  const el = pop.querySelector('#px-formula-preview')
  if (!el) return
  const src = String(text == null ? '' : text).trim()
  if (!src) {
    el.innerHTML = ''
    el.classList.remove('is-empty')
    return
  }
  if (window.katex && typeof window.katex.render === 'function') {
    try {
      window.katex.render(src, el, { throwOnError: false, errorColor: 'currentColor' })
      el.classList.remove('is-empty')
      return
    } catch (_) {}
  }
  el.textContent = src
}

function insertFormula(uid, latexRaw) {
  const node = nodeOfUid(uid)
  if (!node) return false
  if (!hasFormulaPlugin()) { if (toast) toast('Формулы недоступны'); return false }
  const latex = String(latexRaw == null ? '' : latexRaw).trim()
  if (!latex) return false
  try {
    /* 2.19 (3.4): INSERT_FORMULA вставляет embed в конец текста вплотную —
       «Формулаe^{iπ}+1=0». Добавляем пробелы до и после формулы через тот же
       rich-text редактор, которым пользуется плагин (showEditText → quill). */
    const rt = mm.richText
    if (rt && rt.quill && typeof rt.showEditText === 'function' && typeof rt.hideEditText === 'function') {
      rt.showEditText({ node })
      const q = rt.quill
      let end = q.getLength() - 1
      const before = q.getText(0, end)
      if (before && !/\s$/.test(before)) { q.insertText(end, ' '); end++ }
      q.insertEmbed(end, 'formula', latex)
      q.insertText(end + 1, ' ')
      rt.hideEditText([node])
    } else {
      mm.execCommand('INSERT_FORMULA', latex, [node])
    }
  } catch (err) {
    if (toast) toast('Формула не вставлена: ' + err.message)
    return false
  }
  if (popMode === 'formula' && popUid === String(uid)) closePop()
  if (toast) toast('Формула вставлена')
  return true
}

function setAttachment(uid, rawUrl, rawName) {
  const node = nodeOfUid(uid)
  if (!node) return false
  const url = normalizeUrl(rawUrl)
  if (!url) return false
  let parsed = null
  try { parsed = new URL(url) } catch (_) { return false }
  /* 2.22 (M2): вложение-файл (file:///…) тоже допустимо — открывается системой. */
  if (!/^(https?:|file:)$/.test(parsed.protocol)) return false
  const fallback = /^file:$/.test(parsed.protocol)
    ? decodeURIComponent(parsed.pathname.split('/').pop() || 'Файл')
    : (parsed.hostname + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : ''))
      .replace(/\/+$/, '')
  const name = (String(rawName == null ? '' : rawName).trim() || fallback).slice(0, 80)
  try {
    mm.execCommand('SET_NODE_ATTACHMENT', node, url, name)
  } catch (err) {
    if (toast) toast('Вложение не сохранено: ' + err.message)
    return false
  }
  if (popMode === 'attachment' && popUid === String(uid)) closePop()
  if (toast) toast('Вложение добавлено')
  return true
}

function clearAttachment(uid) {
  const node = nodeOfUid(uid)
  if (!node) return false
  try {
    mm.execCommand('SET_NODE_ATTACHMENT', node, '', '')
  } catch (err) {
    if (toast) toast('Не удалось убрать вложение: ' + err.message)
    return false
  }
  if (popMode === 'attachment' && popUid === String(uid)) closePop()
  if (toast) toast('Вложение убрано')
  return true
}

/* ───────────────────────── 2.22 (M1): аудиозаметка ───────────────────────── */

function hasRecorderApi() {
  return !!(typeof navigator !== 'undefined' && navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function' &&
    typeof window.MediaRecorder === 'function')
}

function fmtAudioTime(ms) {
  const total = Math.max(0, Math.round(Number(ms || 0) / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return m + ':' + (s < 10 ? '0' : '') + s
}

function stopAudioTracks(stream) {
  try {
    (stream.getTracks() || []).forEach(t => { try { t.stop() } catch (_) {} })
  } catch (_) {}
}

function stopAudioRecording() {
  if (!rec) return false
  const r = rec
  r.stopped = true
  try { if (r.timer) clearInterval(r.timer) } catch (_) {}
  try { if (r.recorder && r.recorder.state !== 'inactive') r.recorder.stop() } catch (_) {}
  return true
}

async function startAudioRecording(uid) {
  if (rec) return true
  if (!hasRecorderApi()) {
    if (toast) toast('Микрофон недоступен')
    return false
  }
  /* Electron: спросить доступ у macOS (IPC media:askMic) до getUserMedia. */
  const ps = window.prismShell
  if (ps && typeof ps.askMic === 'function') {
    try {
      const perm = await ps.askMic()
      if (perm && perm.ok === false) {
        if (toast) toast('Нет доступа к микрофону')
        return false
      }
    } catch (_) {}
  }
  let stream = null
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (_) {
    if (toast) toast('Нет доступа к микрофону')
    return false
  }
  let mime = ''
  try {
    if (typeof MediaRecorder.isTypeSupported === 'function') {
      if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) mime = 'audio/webm;codecs=opus'
      else if (MediaRecorder.isTypeSupported('audio/webm')) mime = 'audio/webm'
    }
  } catch (_) {}
  let recorder = null
  try {
    recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
  } catch (_) {
    try { recorder = new MediaRecorder(stream) } catch (_) {
      stopAudioTracks(stream)
      if (toast) toast('Не удалось начать запись')
      return false
    }
  }
  const mine = {
    uid: String(uid), recorder, stream, chunks: [],
    startedAt: Date.now(), timer: 0, mime: mime || 'audio/webm', stopped: false
  }
  rec = mine
  recorder.ondataavailable = ev => {
    if (ev && ev.data && ev.data.size) mine.chunks.push(ev.data)
  }
  recorder.onstop = () => {
    if (mine.timer) clearInterval(mine.timer)
    if (rec === mine) rec = null
    stopAudioTracks(mine.stream)
    const durationMs = Math.min(AUDIO_MAX_MS, Math.max(1, Date.now() - mine.startedAt))
    const blob = new Blob(mine.chunks, { type: recorder.mimeType || mine.mime || 'audio/webm' })
    if (!blob.size) {
      if (toast) toast('Запись пустая')
      if (popMode === 'audio') { renderPop(); placePop() }
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const node = nodeOfUid(mine.uid)
      if (!node) { if (toast) toast('Тема не найдена'); return }
      const audio = {
        name: 'Аудиозаметка ' + fmtAudioTime(durationMs),
        mime: blob.type || 'audio/webm',
        durationMs,
        data: String(reader.result || '')
      }
      try {
        mm.execCommand('SET_NODE_DATA', node, { prismAudio: audio })
        if (toast) toast('Аудиозаметка добавлена')
      } catch (err) {
        if (toast) toast('Аудиозаметка не сохранена: ' + err.message)
      }
      if (popMode === 'audio' && popUid === mine.uid) { renderPop(); placePop() }
      syncBar()
    }
    reader.onerror = () => { if (toast) toast('Не удалось сохранить запись') }
    try { reader.readAsDataURL(blob) } catch (_) {}
  }
  mine.timer = setInterval(() => {
    if (rec !== mine) return
    const ms = Date.now() - mine.startedAt
    const el = pop && pop.querySelector('.px-audio-time')
    if (el) el.textContent = fmtAudioTime(ms) + ' / ' + fmtAudioTime(AUDIO_MAX_MS)
    if (ms >= AUDIO_MAX_MS) {
      stopAudioRecording()
      if (popMode === 'audio') renderPop()
    }
  }, 200)
  try {
    recorder.start()
  } catch (_) {
    if (rec === mine) rec = null
    stopAudioTracks(stream)
    if (toast) toast('Не удалось начать запись')
    return false
  }
  if (popMode === 'audio') { renderPop(); placePop() }
  return true
}

function clearAudio(uid) {
  const node = nodeOfUid(uid)
  if (!node) return false
  try {
    mm.execCommand('SET_NODE_DATA', node, { prismAudio: null })
  } catch (err) {
    if (toast) toast('Не удалось убрать запись: ' + err.message)
    return false
  }
  if (rec && rec.uid === String(uid)) stopAudioRecording()
  if (popMode === 'audio' && popUid === String(uid)) { renderPop(); placePop() }
  syncBar()
  if (toast) toast('Аудиозаметка убрана')
  return true
}

/* ───────────────────────── 2.22 (M2): вложение-файл ───────────────────────── */

function setAttachmentFile(uid, rawPath, rawName) {
  const node = nodeOfUid(uid)
  if (!node) return false
  const p = String(rawPath == null ? '' : rawPath).trim()
  if (!p) return false
  const url = 'file://' + encodeURI(p)
  const base = String(rawName || p.split('/').pop() || 'Файл').trim().slice(0, 80) || 'Файл'
  try {
    mm.execCommand('SET_NODE_ATTACHMENT', node, url, base)
  } catch (err) {
    if (toast) toast('Вложение не сохранено: ' + err.message)
    return false
  }
  if (popMode === 'attachment' && popUid === String(uid)) closePop()
  if (toast) toast('Вложение добавлено')
  return true
}

async function pickAttachmentFile(uid) {
  const ps = window.prismShell
  if (!ps || typeof ps.openFile !== 'function') {
    if (toast) toast('Выбор файла — только в приложении MindSheet')
    return false
  }
  let files = []
  try { files = await ps.openFile() } catch (_) { files = [] }
  if (!Array.isArray(files) || !files.length) return false
  const f = files[0]
  if (!f || !f.path) { if (toast) toast('Файл не выбран'); return false }
  return setAttachmentFile(uid, f.path, f.name)
}

function toggleGen(uidOrNode) {
  /* 2.20 (O-3): при выделении 2+ тем — обобщение движка сразу на весь список. */
  if (uidOrNode == null && activeNodes().length > 1) {
    try {
      /* 2.21 (F2): второй аргумент false — без авто-редактора текста.
         Иначе движок открывает правку нового обобщения (inserting:true),
         keyCommand.save() и ⌘Z перестаёт отменять обобщение. F2 — текст. */
      mm.execCommand('ADD_GENERALIZATION', { text: 'Обобщение' }, false)
      if (toast) toast('Обобщение добавлено · F2 — текст')
      return true
    } catch (err) {
      if (toast) toast('Обобщение: ' + err.message)
      return false
    }
  }
  const node = (typeof uidOrNode === 'object' && uidOrNode)
    ? uidOrNode
    : (nodeOfUid(uidOrNode) || activeNode())
  if (!node) { if (toast) toast('Выберите тему'); return false }
  try {
    if (node.isGeneralization) {
      // Выделено само обобщение — движок удаляет его как узел
      mm.execCommand('REMOVE_NODE')
      if (toast) toast('Обобщение убрано')
      return true
    }
    if (hasGeneralization(node)) {
      const act = activeNodes()
      if (!act.includes(node)) { try { node.active() } catch (_) {} }
      mm.execCommand('REMOVE_GENERALIZATION')
      if (toast) toast('Обобщение убрано')
      return true
    }
    if (node.isRoot) {
      if (toast) toast('У корня обобщение не нужно')
      return false
    }
    // активной должна быть именно эта тема (node.active() кладёт её в
    // renderer.activeNodeList, иначе ADD_GENERALIZATION не увидит цель)
    const act = activeNodes()
    if (!act.includes(node)) {
      try { node.active() } catch (_) {}
    }
    /* 2.21 (F2): без авто-редактора (см. ветку мультивыбора выше). */
    mm.execCommand('ADD_GENERALIZATION', { text: 'Обобщение' }, false)
    if (toast) toast('Обобщение добавлено · F2 — текст')
    return true
  } catch (err) {
    if (toast) toast('Обобщение: ' + err.message)
    return false
  }
}

function startLine() {
  if (!mm) return false
  if (!hasLinePlugin()) { if (toast) toast('Связи недоступны'); return false }
  const node = activeNode()
  if (!node || node.isGeneralization) { if (toast) toast('Выберите тему'); return false }
  closePop()
  try {
    mm.associativeLine.createLineFromActiveNode()
  } catch (err) {
    if (toast) toast('Связь: ' + err.message)
    return false
  }
  hideBar()
  if (toast) toast('Кликните по второй теме · Esc — отмена')
  return true
}

function cancelLine() {
  if (!mm || !hasLinePlugin()) return false
  try {
    if (mm.associativeLine.isCreatingLine) mm.associativeLine.cancelCreateLine()
  } catch (_) {}
  syncSoon()
  return true
}

function isCreatingLine() {
  return !!(mm && mm.associativeLine && mm.associativeLine.isCreatingLine)
}

/* ───────────────────────── события ───────────────────────── */

function openNote(uid) {
  const attempt = () => {
    if (!window.__notes || typeof window.__notes.open !== 'function') return false
    try { return window.__notes.open(String(uid)) } catch (_) { return false }
  }
  if (!attempt()) setTimeout(attempt, 120)
}

function onBarClick(ev) {
  const btn = ev.target.closest ? ev.target.closest('.px-bar-btn') : null
  if (!btn) return
  ev.preventDefault()
  ev.stopPropagation()
  const act = btn.dataset.act
  const list = activeNodes()
  if (!list.length) { if (toast) toast('Выберите тему'); return }
  const node = activeNode()
  if (act === 'gen') { toggleGen(node || undefined); return }
  if (!node) { if (toast) toast('Выберите тему'); return }
  if (act === 'tag') openPop('tag', node)
  else if (act === 'icon') openPop('icon', node)
  else if (act === 'link') openPop('link', node)
  else if (act === 'line') startLine()
  else if (act === 'task') toggleTask(node)
  else if (act === 'formula') openPop('formula', node)
  else if (act === 'attachment') openPop('attachment', node)
  else if (act === 'audio') openPop('audio', node)
  else if (act === 'note') openNote(node.uid)
}

function onPopClick(ev) {
  const x = ev.target.closest ? ev.target.closest('.px-pop-x') : null
  if (x) { ev.preventDefault(); closePop(); return }
  const chipX = ev.target.closest ? ev.target.closest('.px-chip-x') : null
  if (chipX) {
    ev.preventDefault()
    if (popUid) removeTag(popUid, chipX.getAttribute('data-tag'))
    return
  }
  const iconBtn = ev.target.closest ? ev.target.closest('.px-icon-btn') : null
  if (iconBtn) {
    ev.preventDefault()
    if (popUid) toggleIcon(popUid, iconBtn.getAttribute('data-icon'))
    return
  }
  const clear = ev.target.closest ? ev.target.closest('#px-link-clear') : null
  if (clear) {
    ev.preventDefault()
    if (popUid) clearLink(popUid)
    return
  }
  const attachClear = ev.target.closest ? ev.target.closest('#px-attach-clear') : null
  if (attachClear) {
    ev.preventDefault()
    if (popUid) clearAttachment(popUid)
    return
  }
  const attachPick = ev.target.closest ? ev.target.closest('#px-attach-pick') : null
  if (attachPick) {
    ev.preventDefault()
    if (popUid) pickAttachmentFile(popUid)
    return
  }
  /* 2.22 (M1): аудиозаметка — записать / остановить / удалить */
  const audioRec = ev.target.closest ? ev.target.closest('#px-audio-rec') : null
  if (audioRec) {
    ev.preventDefault()
    if (!popUid) return
    if (rec && rec.uid === String(popUid) && !rec.stopped) stopAudioRecording()
    else if (!rec) startAudioRecording(popUid)
    return
  }
  const audioDel = ev.target.closest ? ev.target.closest('#px-audio-del') : null
  if (audioDel) {
    ev.preventDefault()
    if (popUid) clearAudio(popUid)
  }
}

function onPopSubmit(ev) {
  const form = ev.target
  if (!form || !form.classList) return
  if (form.classList.contains('px-tag-form')) {
    ev.preventDefault()
    const input = form.querySelector('#px-tag-input')
    if (!input || !popUid) return
    const ok = addTag(popUid, input.value)
    if (ok) {
      input.value = ''
      const again = pop && pop.querySelector('#px-tag-input')
      if (again) again.focus()
    }
    return
  }
  if (form.classList.contains('px-link-form')) {
    ev.preventDefault()
    if (!popUid) return
    const urlInput = form.querySelector('#px-link-url')
    const titleInput = form.querySelector('#px-link-title')
    const err = form.querySelector('.px-err')
    const raw = urlInput ? urlInput.value.trim() : ''
    if (!raw) {
      if (err) { err.textContent = 'Введите адрес ссылки'; err.hidden = false }
      if (urlInput) urlInput.focus()
      return
    }
    const normalized = normalizeUrl(raw)
    let valid = true
    try { new URL(normalized) } catch (_) { valid = false }
    if (!valid) {
      if (err) { err.textContent = 'Не похоже на адрес — проверьте ссылку'; err.hidden = false }
      if (urlInput) urlInput.focus()
      return
    }
    setLink(popUid, raw, titleInput ? titleInput.value : '')
    return
  }
  if (form.classList.contains('px-formula-form')) {
    ev.preventDefault()
    if (!popUid) return
    const input = form.querySelector('#px-formula-input')
    const err = form.querySelector('.px-err')
    const latex = input ? input.value.trim() : ''
    if (!latex) {
      if (err) { err.textContent = 'Введите формулу, например e^{i\\pi}+1=0'; err.hidden = false }
      if (input) input.focus()
      return
    }
    const ok = insertFormula(popUid, latex)
    if (!ok && err) { err.textContent = 'Не удалось вставить формулу'; err.hidden = false }
    return
  }
  if (form.classList.contains('px-attach-form')) {
    ev.preventDefault()
    if (!popUid) return
    const urlInput = form.querySelector('#px-attach-url')
    const nameInput = form.querySelector('#px-attach-name')
    const err = form.querySelector('.px-err')
    const raw = urlInput ? urlInput.value.trim() : ''
    if (!raw) {
      if (err) { err.textContent = 'Введите адрес ссылки'; err.hidden = false }
      if (urlInput) urlInput.focus()
      return
    }
    const normalized = normalizeUrl(raw)
    let valid = true
    try {
      const u = new URL(normalized)
      /* 2.22 (M2): file:///… (выбранный файл) тоже сохраняется этой формой */
      valid = /^(https?|file):$/.test(u.protocol)
    } catch (_) { valid = false }
    if (!valid) {
      if (err) { err.textContent = 'Нужна http(s)- или file:// ссылка — проверьте адрес'; err.hidden = false }
      if (urlInput) urlInput.focus()
      return
    }
    setAttachment(popUid, raw, nameInput ? nameInput.value : '')
  }
}

function onPopInput(ev) {
  if (!popMode || popMode !== 'formula') return
  const t = ev.target
  if (t && t.id === 'px-formula-input') renderFormulaPreview(t.value)
}

function onKeyDown(ev) {
  if (ev.key !== 'Escape' && ev.keyCode !== 27) return
  if (popMode) {
    ev.preventDefault()
    ev.stopPropagation()
    closePop()
    return
  }
  if (isCreatingLine()) {
    ev.preventDefault()
    ev.stopPropagation()
    try { mm.associativeLine.cancelCreateLine() } catch (_) {}
    if (toast) toast('Связь отменена')
    syncSoon()
  }
}

function onDocPointerDown(ev) {
  /* 2.20 (H): запоминаем точку клика — к моменту node_active координаты уже верные */
  if (typeof ev.clientX === 'number') { pointerX = ev.clientX; pointerY = ev.clientY }
  if (!popMode) return
  const t = ev.target
  if (pop && pop.contains(t)) return
  if (bar && bar.contains(t)) return
  closePop()
}

function onPointerMove(ev) {
  if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return
  pointerX = ev.clientX
  pointerY = ev.clientY
  if (!mm || !bar) return
  const insideBar = barContains(ev.target)
  barHover = insideBar
  hoverOverNode = activeNodes().length > 0 && overActiveRect(pointerX, pointerY)
  if (hoverOverNode) { showBarSoon(); return }
  if (popMode || insideBar) return
  if (!bar.hidden) scheduleHide()
}

function bind() {
  bar = document.getElementById(BAR_ID)
  pop = document.getElementById(POP_ID)
  if (bar) {
    bar.addEventListener('click', onBarClick)
    bar.addEventListener('pointerenter', () => {
      barHover = true
      clearHideTimers()
      bar.classList.remove('is-hidden')
    })
    bar.addEventListener('pointerleave', () => {
      barHover = false
      if (!popMode && !overActiveRect(pointerX, pointerY)) scheduleHide()
    })
  }
  if (pop) {
    pop.addEventListener('click', onPopClick)
    pop.addEventListener('submit', onPopSubmit)
    pop.addEventListener('input', onPopInput)
  }
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointermove', onPointerMove, true)

  mm.on('node_active', () => {
    const list = activeNodes()
    const uids = list.map(n => String(n.uid))
    if (popMode && uids.indexOf(popUid) === -1) closePop()
    /* 2.20 (H): клик по теме — курсор на теме, ждать pointermove не нужно */
    hoverOverNode = list.length > 0 && overActiveRect(pointerX, pointerY)
    /* 2.21 (F1/H6): клик по другой теме — сбросить таймер скрытия от
       прошлого положения курсора и сразу снять .is-hidden, если он успел. */
    if (hoverOverNode) {
      clearHideTimers()
      if (bar && !bar.hidden) bar.classList.remove('is-hidden')
    }
    syncSoon()
  })
  mm.on('node_tree_render_end', () => syncSoon())
  mm.on('data_change', () => {
    syncSoon()
    /* 2.22 (M1): данные изменились (запись, удаление, undo) — поповер аудио
       перерисовываем, чтобы плеер и «Удалить» всегда совпадали с data. */
    if (popMode === 'audio') renderPop()
  })
  mm.on('back_forward', () => syncSoon())
  mm.on('scale', () => syncNow())
  mm.on('view_data_change', () => syncNow())
  mm.on('draw_click', () => syncSoon())

  window.addEventListener('resize', () => { holdUntil = 0; syncBar() })
  window.addEventListener('scroll', () => syncNow(), true)
  window.addEventListener('hashchange', () => syncSoon())

  /* 2.17: ушли в обзор карт (router прячет #editor) — панель и поповер
     должны исчезнуть, даже если активная тема ещё жива в движке. */
  const ed = document.getElementById('editor')
  if (ed && typeof MutationObserver !== 'undefined') {
    try {
      const mo = new MutationObserver(() => {
        if (!editorVisible()) { hideBar(); closePop() }
        else syncSoon()
      })
      mo.observe(ed, { attributes: true, attributeFilter: ['hidden'] })
    } catch (_) {}
  }
}

/* ───────────────────────── init ───────────────────────── */

export function initExtras(map, opts = {}) {
  if (!map) return null
  mm = map
  toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  popMode = null
  popUid = null
  holdUntil = 0
  hoverOverNode = false
  barHover = false
  pointerX = -1
  pointerY = -1
  clearHideTimers()
  bind()

  const api = {
    open: (mode, uid) => openPop(mode, uid),
    close: () => closePop(),
    sync: () => { syncBar(); return true },
    barVisible: () => !!(bar && !bar.hidden),
    /* 2.20 (H): тестовый хук наведения на тему + состояние */
    setHover: v => {
      hoverOverNode = !!v
      if (hoverOverNode) showBarSoon()
      else if (!popMode) scheduleHide()
      return hoverOverNode
    },
    hover: () => hoverOverNode,
    popoverMode: () => popMode,
    popoverUid: () => popUid,
    activeUid: () => { const n = activeNode(); return n ? String(n.uid) : null },
    tags: uid => tagListOf(nodeOfUid(uid)),
    icons: uid => iconListOf(nodeOfUid(uid)),
    link: uid => linkOf(nodeOfUid(uid)),
    addTag,
    removeTag,
    applyTags: (uid, arr) => {
      const node = nodeOfUid(uid)
      return node ? applyTags(node, Array.isArray(arr) ? arr : []) : false
    },
    toggleIcon,
    setLink,
    clearLink,
    toggleGen,
    startLine,
    cancelLine,
    isCreatingLine,
    iconGroups: () => iconGroups().map(g => ({
      type: g.type,
      count: (g.list || []).length
    })),
    hasLinePlugin,
    /* 2.18 */
    toggleTask,
    task: uid => taskOf(nodeOfUid(uid)),
    insertFormula,
    setAttachment,
    clearAttachment,
    attachment: uid => attachmentOf(nodeOfUid(uid)),
    hasFormulaPlugin,
    /* 2.22 */
    audio: uid => audioOf(nodeOfUid(uid)),
    clearAudio,
    startAudioRecording,
    stopAudioRecording,
    isRecording: () => !!(rec && !rec.stopped),
    setAttachmentFile,
    pickAttachmentFile,
    hasRecorderApi
  }
  window.__extras = api
  syncBar()
  syncSoon()
  return api
}

export default initExtras