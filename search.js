// MindSheet v2.16 — поиск по узлам ВСЕХ листов (ПЛАН-v1.3.2 §3.2, §5).
//
// Почему свой матчер, а не mm.search:
//   • плагин движка РЕГИСТРОЗАВИСИМ («Идеи» → 1, «идеи» → 0) — это его баг;
//   • jump() ставит класс `active`, а не `smm-node-highlight` — рамки нет.
// Поэтому: обходим деревья листов сами — активный берём из getData(true) живого
// движка, остальные из SheetManager.sheets[i].data.root (текст — nodeText() из
// formats.js, он снимает HTML RichText-плагина). Переход — GO_TARGET_NODE +
// highlight() (§5.3).
//
// Reuse, не копия: nodeText импортируется из formats.js (§5.1).
//
// Зависимости приходят из ui.js через initSearch({...}) — модуль ничего не знает
// о SheetManager/MindMap напрямую, кроме публичного API.

import { nodeText } from './formats.js'

export const MAX_RESULTS = 50          // больше в панель не рендерим (§ задачи)
const QUERY_MAX = 64
const SESSION_KEY = 'prism.search.q'

/* Нормализация для сравнения: регистр (ru-RU — корректен для Ё/ё), NBSP → пробел. */
const norm = s => String(s == null ? '' : s).toLocaleLowerCase('ru-RU').replace(/\u00A0/g, ' ')

/* ─────────────────────────────────────────────
   Обход одного дерева листа
   ───────────────────────────────────────────── */

/**
 * Собрать совпадения в дереве узла.
 * root — либо снимок getData(true) ({data:{text,uid,…}, children:[…]}), либо
 * renderTree ({nodeData:{data:{…}}, children:[…]}) — обе формы поддержаны.
 * Возвращает [{uid, text, index, len, depth, path, lineColor}].
 */
export function collectFromTree (root, query, out, opts = {}) {
  const q = norm(query).trim().slice(0, QUERY_MAX)
  if (!q || !root) return out || []
  const res = out || []
  const limit = opts.limit || MAX_RESULTS
  const start = toDataNode(root)

  const walk = (node, ancestors, depth = 0) => {
    if (!node) return
    if (res.length >= limit) return
    // Снимок getData(true) — {data:{…}}, инстанс — {nodeData:{data:{…}}}.
    const dd = node.data ? node : (node.nodeData && node.nodeData.data ? node.nodeData.data : null)
    if (!dd) return
    const plain = nodeText(dd)                       // снимает HTML (<p>, <strong>, …)
    const hit = norm(plain).indexOf(q)
    if (hit !== -1 && plain.trim()) {
      res.push({
        uid: (dd.data && dd.data.uid) || null,
        text: plain,
        index: hit,
        len: q.length,
        depth,
        // путь «… › непосредственный предок», без самого узла и без корня-названия
        path: pathFromAncestors(ancestors),
        lineColor: (dd.data && dd.data.lineColor) || null
      })
    }
    // Дети: у СНИМКА getData(true) — dd.children (плоские {data, children}),
    // у ИНСТАНСА renderTree — children обычно ЖИВУТ В node.nodeData.
    const kids = ((dd.children && dd.children.length) ? dd.children
      : (node.nodeData && node.nodeData.children && node.nodeData.children.length) ? node.nodeData.children
        : (node.children || []))
    const nextAnc = ancestors.concat([plain])
    for (const ch of kids) {
      walk(toDataNode(ch), nextAnc, depth + 1)
      if (res.length >= limit) return
    }
  }
  walk(start, [])
  return res
}

/* Инстанс узла → {data, children:[data…]}; плоский снимок возвращаем как есть. */
function toDataNode (n) {
  if (!n) return null
  if (n.data && typeof n.data === 'object') return n
  const dd = n.nodeData && n.nodeData.data ? n.nodeData.data : null
  if (!dd) return n
  const src = (dd.children && dd.children.length ? dd.children
    : (n.nodeData && n.nodeData.children && n.nodeData.children.length) ? n.nodeData.children
      : (n.children || []))
  return { data: dd, children: src.map(toDataNode).filter(Boolean) }
}

/* ancestors[0] — корень-название карты (в путь не пишем), дальше до предка. */
function pathFromAncestors (ancestors) {
  const chain = ancestors.slice(1).map(a => String(a || '').trim()).filter(Boolean)
  return chain.slice(-3).join(' › ')
}

/**
 * Совпадения по одному «листовому» дереву в формате, который ждёт панель:
 * {sheetIndex, sheetTitle, uid, text, index, len, path, lineColor, node}
 */
export function collectFromSheet (root, query, sheet = {}, limit = MAX_RESULTS) {
  const raw = collectFromTree(root, query, [], { limit })
  return raw.map(m => ({
    sheetIndex: sheet.index,
    sheetTitle: sheet.title || '',
    uid: m.uid,
    text: m.text,
    index: m.index,
    len: m.len,
    depth: m.depth,
    path: m.path,
    lineColor: m.lineColor
  }))
}

/* ─────────────────────────────────────────────
   Панель
   ───────────────────────────────────────────── */

function escapeHtml (s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/* Строка с <mark> вокруг совпадения (index/len — из collect*) */
function markedHtml (m) {
  const t = m.text
  const a = Math.max(0, Math.min(t.length, m.index))
  const b = Math.max(a, Math.min(t.length, a + m.len))
  return escapeHtml(t.slice(0, a)) + '<mark>' + escapeHtml(t.slice(a, b)) + '</mark>' + escapeHtml(t.slice(b))
}

/**
 * initSearch({
 *   getSheets,     // () => SheetManager
 *   getMindMap,    // () => MindMap
 *   getScheme,     // () => 'light'|'dark'  (не обязательно)
 *   toast,         // (msg) => void
 *   isBlocked      // () => true, если открыто окно настроек (⌘K не перехватываем)
 * })
 * → { open, close, toggle, isOpen, refresh, collect, goTo }
 */
export function initSearch (opts = {}) {
  const getSheets = opts.getSheets || (() => null)
  const getMindMap = opts.getMindMap || (() => null)
  const toast = opts.toast || (() => {})
  const isBlocked = opts.isBlocked || (() => false)
  const isEnabled = opts.isEnabled || (() => true)   // 2.19 (№ 69): тумблер поиска
  const onOpen = opts.onOpen || null      // панель листов уезжает при открытии (§4.4)
  const onClose = opts.onClose || null    // при закрытии — снова 3-с таймер (R16)

  const pop = document.getElementById('search-pop')
  const input = document.getElementById('search-input')
  const resultsEl = document.getElementById('search-results')
  const countEl = document.getElementById('search-count')
  const closeBtn = document.getElementById('search-close')

  let matches = []
  let current = -1            // индекс выбранной строки
  let openState = false
  let lastQuery = ''

  /* ── сбор по всем листам ─────────────────── */

  /* Текущее живое дерево активного листа (со всеми правками в памяти). */
  function activeJson () {
    const mm = getMindMap()
    if (!mm || typeof mm.getData !== 'function') return null
    try { return mm.getData(true) } catch (_) { return null }
  }

  function collect (query) {
    const sm = getSheets()
    const out = []
    if (!sm || !Array.isArray(sm.sheets)) return out
    const q = norm(query).trim().slice(0, QUERY_MAX)
    if (!q) return out
    const liveIdx = sm.activeIndex
    const live = activeJson()               // снимок getData(true) живого движка
    // У SheetManager .data — ПОЛНЫЙ документ {layout, root, theme, view};
    // в старых файлах/после некоторых операций встречается и без обёртки.
    const rootOf = d => {
      if (!d) return null
      if (d.root) return d.root
      if (d.nodeData && d.nodeData.data) return toDataNode(d)   // renderTree-инстанс
      if (d.data) return d
      return null
    }
    sm.sheets.forEach((s, i) => {
      if (out.length >= MAX_RESULTS) return
      // Активный лист — из живого движка (в памяти он новее снимка).
      const data = (i === liveIdx && live) ? live : s.data
      const root = rootOf(data)
      if (!root) return
      const got = collectFromSheet(root, q, { index: i, title: s.title }, MAX_RESULTS - out.length)
      for (const m of got) {
        out.push(m)
        if (out.length >= MAX_RESULTS) break
      }
    })
    return out
  }

  /* ── рендер списка ───────────────────────── */

  function render () {
    if (!resultsEl) return
    if (!lastQuery.trim()) {
      resultsEl.innerHTML = ''
      if (countEl) countEl.textContent = ''
      return
    }
    if (!matches.length) {
      resultsEl.innerHTML = '<div class="search-empty">Ничего не найдено</div>'
      if (countEl) countEl.textContent = ''
      return
    }
    const sm = getSheets()
    const liveIdx = sm ? sm.activeIndex : -1
    const html = matches.map((m, i) => {
      const color = m.lineColor || 'var(--ink-2)'
      const same = m.sheetIndex === liveIdx
      const sheetTag = same
        ? '<span class="search-sheet is-active">этот лист</span>'
        : '<span class="search-sheet">' + escapeHtml(m.sheetTitle) + '</span>'
      const pathLine = m.path
        ? '<span class="search-sep">›</span><span class="search-path">' + escapeHtml(m.path) + '</span>'
        : ''
      return '' +
        '<div class="search-row' + (i === current ? ' is-current' : '') + '" role="option"' +
        ' data-i="' + i + '" aria-selected="' + (i === current ? 'true' : 'false') + '">' +
        '<span class="search-dot" style="background:' + escapeHtml(color) + '"></span>' +
        '<span class="search-body">' +
        '<span class="search-text">' + markedHtml(m) + '</span>' +
        '<span class="search-meta">' + sheetTag + pathLine + '</span>' +
        '</span>' +
        '</div>'
    }).join('')
    resultsEl.innerHTML = html
    if (countEl) {
      countEl.textContent = (current >= 0 ? (current + 1) + ' из ' : '') + matches.length +
        (matches.length >= MAX_RESULTS ? '+' : '')
    }
    scrollCurrentIntoView()
  }

  function scrollCurrentIntoView () {
    if (current < 0 || !resultsEl) return
    const row = resultsEl.querySelector('.search-row.is-current')
    if (!row) return
    const top = row.offsetTop
    const bottom = top + row.offsetHeight
    if (top < resultsEl.scrollTop) resultsEl.scrollTop = top - 4
    else if (bottom > resultsEl.scrollTop + resultsEl.clientHeight) {
      resultsEl.scrollTop = bottom - resultsEl.clientHeight + 4
    }
  }

  function refresh () {
    lastQuery = input ? input.value : ''
    matches = collect(lastQuery)
    current = matches.length ? 0 : -1
    render()
    // Не перескакиваем на первый результат: этот лист у него в том числе в
    // «предпросмотре», пользователь может набирать дальше. Переход — Enter/↑↓/клик.
  }

  /* ── переход к узлу: лист → GO_TARGET_NODE → highlight() ───────── */

  /* 2.4: рамка «нашёл» живёт 1.5 с и снимается сама. Движок рисует
     .smm-node-highlight как обычную hover-рамку (stroke-width 2, цвет —
     hoverRectColor из темы), поэтому отдельный CSS не нужен. */
  const HIGHLIGHT_MS = 1500
  let highlightTimer = null

  function clearHighlight () {
    if (highlightTimer) { clearTimeout(highlightTimer); highlightTimer = null }
    const mm = getMindMap()
    // родной closeHighlight() у каждого активного узла — снимает рамку штатно
    try {
      const list = (mm && mm.renderer && mm.renderer.activeNodeList) || []
      list.forEach(inst => {
        if (inst && typeof inst.closeHighlight === 'function') inst.closeHighlight()
      })
    } catch (_) {}
    // DOM-страховка: если класс ставился напрямую (например, плагином)
    document.querySelectorAll('#map .smm-node.smm-node-highlight')
      .forEach(el => el.classList.remove('smm-node-highlight'))
    // 2.19 (№ 40): собственная подсветка поиска — свой атрибут, не зависит от .active
    document.querySelectorAll('#map .smm-node[data-find]')
      .forEach(el => el.removeAttribute('data-find'))
  }

  /* 2.4: держим рамку HIGHLIGHT_MS и снимаем сами (раньше класс висел до Esc/⌘K). */
  function scheduleHighlightOff () {
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      highlightTimer = null
      clearHighlight()
    }, HIGHLIGHT_MS)
  }

  /* Живой узел: сначала по uid (findNodeByUid), иначе — по тексту и глубине. */
  function findInstance (m) {
    const mm = getMindMap()
    if (!mm || !mm.renderer) return null
    if (m.uid && typeof mm.renderer.findNodeByUid === 'function') {
      const inst = mm.renderer.findNodeByUid(m.uid)
      if (inst) return inst
    }
    // Запасной путь (uid у старого листа не совпал): поиск по тексту в
    // renderer.renderTree — узлы инстансов там ДАННЫЕ ({data:{text,uid}}),
    // инстанс берём через findNodeByUid по uid этих данных.
    const targetDepth = m.depth == null ? -1 : m.depth
    let dataUid = null
    let best = -2
    const walk = (node, depth) => {
      if (!node || dataUid) return
      const dd = node.nodeData && node.nodeData.data ? node.nodeData.data : (node.data ? node : null)
      if (!dd) return
      const kids = (dd.children && dd.children.length ? dd.children : (node.children || []))
      if (nodeText(dd) === m.text && (targetDepth === -1 || depth === targetDepth)) {
        if (dd.data && dd.data.uid) dataUid = dd.data.uid
        return
      }
      if (nodeText(dd) === m.text && dd.data && dd.data.uid && targetDepth !== -1) {
        if (Math.abs(depth - targetDepth) < Math.abs(best - targetDepth)) { best = depth; dataUid = dd.data.uid }
      }
      for (const ch of kids) walk(ch, depth + 1)
    }
    try { walk(mm.renderer.renderTree, 0) } catch (_) {}
    if (dataUid && typeof mm.renderer.findNodeByUid === 'function') {
      const inst = mm.renderer.findNodeByUid(dataUid)
      if (inst) return inst
    }
    return null
  }

  /* 2.4: центр на узле. У движка нет публичного view.centerNode — есть
     renderer.moveNodeToCenter(instance), им пользуется сам GO_TARGET_NODE.
     Поэтому после команды ставим узел в центр ещё раз (идемпотентно): если
     лист был только что перерисован и камеру успел сбить fit, узел всё равно
     окажется в центре кадра. */
  function centerOn (mm, inst) {
    if (!mm || !inst) return false
    try {
      const r = mm.renderer
      if (r && typeof r.moveNodeToCenter === 'function') {
        r.moveNodeToCenter(inst)
        return true
      }
      if (mm.view && typeof mm.view.centerNode === 'function') {
        mm.view.centerNode(inst)
        return true
      }
    } catch (_) {}
    return false
  }

  /* 2.4: сделать узел активным штатно (SET_NODE_ACTIVE + activeNodeList),
     чтобы он был выбран, как после клика мышью. */
  function setActive (mm, inst) {
    try {
      const r = mm && mm.renderer
      if (!r || !inst) return false
      if (typeof r.clearActiveNodeList === 'function') r.clearActiveNodeList()
      if (typeof r.addNodeToActiveList === 'function') r.addNodeToActiveList(inst, true)
      return !!(r.activeNodeList && r.activeNodeList.indexOf(inst) !== -1)
    } catch (_) { return false }
  }

  function applyHighlight (m) {
    const mm = getMindMap()
    if (!mm) return false
    const inst = findInstance(m)
    if (!inst) return false
    clearHighlight()
    const group = inst.group
    const el = group && group.node ? group.node : null
    if (!el) return false
    // Движок: `.smm-node-highlight .smm-hover-node { display:block; opacity:1;
    // stroke-width:2 }` — класс нужен на <g class="smm-node">; цвет — hoverRectColor.
    el.classList.add('smm-node-highlight')
    el.setAttribute('data-find', '1')   // 2.19 (№ 40): рамка поиска не гаснет от .active
    // инстансный highlight() (если есть) — идемпотентен, ставит тот же класс.
    if (typeof inst.highlight === 'function') {
      try { inst.highlight() } catch (_) {}
      if (!el.classList.contains('smm-node-highlight')) el.classList.add('smm-node-highlight')
    }
    // 2.4: выделить и центрировать, затем через HIGHLIGHT_MS снять рамку.
    setActive(mm, inst)
    centerOn(mm, inst)
    scheduleHighlightOff()
    return true
  }

  /**
   * 2.4: добиться рамки на только что выбранном узле. После GO_TARGET_NODE
   * движок может ещё раз перерисовать дерево (и стереть класс), поэтому
   * applyHighlight повторяем, пока рамка не встанет (макс. ~0.8 с).
   * Таймер 1.5 с внутри applyHighlight сбрасывается на каждой попытке.
   */
  function highlightWithRetry (m, tries = 10) {
    const attempt = left => {
      if (applyHighlight(m)) return true
      if (left > 0) { setTimeout(() => attempt(left - 1), 80); return false }
      return false
    }
    return attempt(tries)
  }

  /**
   * Перейти к совпадению. Если оно в другом листе — СНАЧАЛА переключить лист,
   * потом подсветить (R10: после setFullData узлы пересоздаются).
   * 2.4: это же — обработчик Enter в результатах (см. ниже): Enter открывает
   * тему, а не только показывает её путь.
   */
  function goTo (m, o = {}) {
    if (!m) return false
    const sm = getSheets()
    const mm = getMindMap()
    if (!sm || !mm) return false

    // 2.4: GO_TARGET_NODE сам делает active() + moveNodeToCenter; args — [uid],
    // callback приходит вторым (у движка сигнатура execCommand(cmd, …args)).
    // applyHighlight затем добивает активность/центр и ставит рамку на 1.5 с.
    const doHighlight = () => {
      const finish = () => {
        // 2.4: рамка + активность + центр; повтор, если дерево ещё дорисовывается
        setTimeout(() => { highlightWithRetry(m) }, 60)
      }
      if (m.uid) {
        try { mm.execCommand('GO_TARGET_NODE', m.uid, finish) } catch (err) { finish() }
      } else {
        // На этом листе у узла нет uid: дерево восстановлено по пути — подобрать
        // инстанс по тексту и нажать на него через ACTIVE_NODE.
        const inst = findInstance(m)
        if (inst && inst.nodeData) {
          try { mm.execCommand('GO_TARGET_NODE', inst.nodeData.data.uid, finish) } catch (_) { finish() }
        } else finish()
      }
    }

    if (m.sheetIndex !== sm.activeIndex) {
      const ok = sm.switchTo(m.sheetIndex, { force: true })
      if (!ok) { toast('Не удалось открыть лист «' + m.sheetTitle + '»'); return false }
      // Перерисовка списка: метка «этот лист» встаёт на новый активный лист
      if (openState) setTimeout(render, 60)
      // 2.4: ждать рендер нового листа — node_tree_render_end, страховка 700 мс
      // (замер: после setFullData полный render большой карты идёт ~0.3–0.6 с).
      let done = false
      const onRendered = () => {
        if (done) return
        done = true
        mm.off && mm.off('node_tree_render_end', onRendered)
        setTimeout(doHighlight, 40)
      }
      if (mm.on) mm.on('node_tree_render_end', onRendered)
      setTimeout(onRendered, 700)
    } else {
      doHighlight()
    }

    // 2.4: Enter/клик закрывают панель — переход «открыл тему», а не «навёл».
    if (!o.keepOpen) close()
    return true
  }

  /**
   * 2.4: «открыть тему из результатов» — единственная точка для Enter и для
   * проверки (window.__search.openCurrent). Возвращает true, если переход начат.
   */
  function openCurrent (m) {
    return goTo(m || (current >= 0 ? matches[current] : null), { keepOpen: false })
  }

  /* ── открыть / закрыть ───────────────────── */

  function open () {
    if (!pop) return
    if (openState) { input && input.focus(); return }
    openState = true
    pop.hidden = false
    if (typeof onOpen === 'function') { try { onOpen() } catch (_) {} }
    // восстановить прошлый запрос в рамках сеанса
    try {
      const prev = sessionStorage.getItem(SESSION_KEY)
      if (input && prev && !input.value) input.value = prev
    } catch (_) {}
    if (input) {
      input.focus()
      input.select()
    }
    if (input && input.value.trim()) refresh()
    else render()
  }

  function close () {
    if (!pop) return
    openState = false
    if (typeof onClose === 'function') { try { onClose() } catch (_) {} }
    if (pop.hidden) { clearHighlight(); return }
    pop.hidden = true
    // 2.4: Esc/⌘K закрывают панель и снимают рамку. Переход из goTo() закрывает
    // панель ДО того, как applyHighlight поставит класс (он идёт с задержкой
    // 60 мс после рендера), поэтому рамку Enter-путь не теряет.
    clearHighlight()
    if (input) {
      try { sessionStorage.setItem(SESSION_KEY, input.value) } catch (_) {}
    }
    // вернуть фокус на полотно, если фокус был в панели
    if (document.activeElement && pop.contains(document.activeElement)) {
      const mm = getMindMap()
      if (mm && mm.el) { try { mm.el.focus() } catch (_) {} }
    }
  }

  function toggle () {
    if (openState) close()
    else open()
  }

  function move (delta) {
    if (!matches.length) return
    current = (current + delta + matches.length) % matches.length
    render()
    // живой просмотр
    goTo(matches[current], { keepOpen: true })
  }

  /* ── события ─────────────────────────────── */

  if (input) {
    input.addEventListener('input', () => {
      try { sessionStorage.setItem(SESSION_KEY, input.value) } catch (_) {}
      refresh()
    })
    input.addEventListener('keydown', ev => {
      // движок слушает клавиши на документе (enableShortcutOnlyWhenMouseInSvg:false)
      // и Tab превратил бы поле поиска в «подтему» — гасим всё до window.
      ev.stopPropagation()
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        close()
        return
      }
      if (ev.key === 'ArrowDown') {
        ev.preventDefault()
        move(1)
        return
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault()
        move(-1)
        return
      }
      if (ev.key === 'Enter') {
        ev.preventDefault()
        ev.stopPropagation()
        // 2.4: Enter ОТКРЫВАЕТ тему — goTo() переключает лист (если нужно),
        // выделяет узел, центрирует карту и закрывает панель. Без результата —
        // ничего: панель остаётся, ошибок нет (§4.3).
        if (current >= 0 && matches[current]) {
          const m = matches[current]
          try { openCurrent(m) } catch (err) { toast('Не удалось перейти к теме') }
        }
        return
      }
    })
  }

  if (resultsEl) {
    // клик — перейти и закрыть
    resultsEl.addEventListener('click', ev => {
      const row = ev.target && ev.target.closest ? ev.target.closest('.search-row') : null
      if (!row) return
      const i = Number(row.dataset.i)
      if (Number.isFinite(i) && matches[i]) {
        current = i
        goTo(matches[i])
      }
    })
    // наведение — просто подсветка строки
    resultsEl.addEventListener('mousemove', ev => {
      const row = ev.target && ev.target.closest ? ev.target.closest('.search-row') : null
      if (!row) return
      const i = Number(row.dataset.i)
      if (Number.isFinite(i) && i !== current) {
        current = i
        render()
      }
    })
  }
  if (closeBtn) closeBtn.addEventListener('click', close)

  /* ⌘K / Ctrl+K — открыть/закрыть; не мешаем при открытых настройках и в полях. */
  window.addEventListener('keydown', ev => {
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return
    if (ev.code !== 'KeyK' && !(ev.key === 'k' || ev.key === 'K')) return
    if (document.documentElement.dataset.settingsOpen) return
    if (!isEnabled()) return
    if (isBlocked()) return
    const t = ev.target
    const tag = t && (t.tagName || '').toLowerCase()
    // внутри самого поля поиска ⌘K просто закрывает (toggle) — это ок
    const inField = t && t !== input && (tag === 'input' || tag === 'textarea' || t.isContentEditable)
    if (inField) return
    ev.preventDefault()
    ev.stopPropagation()
    toggle()
  }, true)

  /* Клик мимо панели и по холсту — не закрываем насильно (пользы нет, вред есть):
     панель закрывается Esc, ⌘K и переходом по результату. */

  const api = {
    open,
    close,
    toggle,
    isOpen: () => openState,
    refresh,
    collect,
    goTo,
    openCurrent,                 // 2.4: то же, что Enter в результатах
    get matches () { return matches.slice() },
    get current () { return current },
    clearHighlight
  }
  window.__search = api
  return api
}
