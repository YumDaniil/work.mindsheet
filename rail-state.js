// MindSheet v1.3.2 — состояние левой панели листов (ПЛАН-v1.3.2 §3-§5).
//
// Два состояния панели `#rail`, плюс отдельный флаг закрепления:
//
//   panel='open'   обычная панель: уход курсора → через 3000 мс уезжает
//                  влево на 216 px (280 мс); мышь в зоне x 0…12 → выезжает (180 мс);
//   panel='open' + pin  прижатая: не уезжает никогда, 📎 янтарная;
//   panel='strip'  полоса овалов над доком (#sheet-strip, модуль sheet-strip.js):
//                  панель скрыта, каждый лист — овал; вернуть панель — ПКМ на
//                  овале → «Переключить список листов в режим „Панели“».
//
// Хранение — отдельный ключ localStorage['mindsheet.rail'],
// {version:2, panel:'open'|'strip', pinned:boolean}. Ключ v1 ('collapsed')
// читается и переводится в 'strip' — миграция односторонняя.
//
// Публично: initRailState({ railEl, stripEl, pinEl, collapseEl, edgeEl, toast,
// getShowRail, isBlocked }) → api; окно — window.__rail для проверок.
// Движок не трогаем: панель и док — наш DOM.

export const RAIL_KEY = 'mindsheet.rail'
/* 1.4.2: по умолчанию список листов — полоса овалов сверху (panel:'strip').
   Панель (panel:'open') остаётся доступной через ПКМ → «Переключить
   список листов в режим „Панели“». Пользователь выбрал полосу как основное. */
export const RAIL_DEFAULTS = Object.freeze({ version: 2, panel: 'strip', pinned: false })

/* Числа — из плана §3.4/§3.5, подобраны под геометрию: --rail-w 200, --rail-m 12. */
const AUTO_HIDE_MS = 3000        // уход курсора → уезд
const EDGE_W = 12                // полоса наведения на левом краю = --rail-m
const SLIDE_MS = 280             // уезд: 216 px за 280 мс
const RETURN_MS = 180            // выезд быстрее уезда
const COLLAPSE_MS = 260          // панель → полоса (§3.6)
const EXPAND_MS = 320            // полоса → панель (§3.6)
const POLL_MS = 80               // частота проверки мыши в краю

/* ── хранение ────────────────────────────────────────── */

/* v1.3 писала panel:'collapsed' с version:1 — это и есть полоса (§5). */
function normalizePanel (value) {
  if (value === 'strip' || value === 'collapsed') return 'strip'
  return 'open'
}

export function readRail () {
  try {
    const raw = localStorage.getItem(RAIL_KEY)
    if (!raw) return { ...RAIL_DEFAULTS }
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { ...RAIL_DEFAULTS }
    return {
      version: 2,
      panel: normalizePanel(parsed.panel),
      pinned: parsed.pinned === true
    }
  } catch (_) {
    return { ...RAIL_DEFAULTS }
  }
}

let lastSaved = null

/* Пишем version:2 даже если прочитали v1 — миграция на первом действии (R15). */
export function writeRail (state) {
  const next = {
    version: 2,
    panel: state.panel === 'strip' ? 'strip' : 'open',
    pinned: state.pinned === true
  }
  const key = JSON.stringify(next)
  if (key === lastSaved) return next // R15: пишем только при изменении
  lastSaved = key
  try { localStorage.setItem(RAIL_KEY, key) } catch (_) {}
  return next
}

/* До первой отрисовки (index.html) режим полосы ставится на <html>, чтобы
   не мигнуть панелью: html[data-rail="strip"] .rail { display:none } (§3.6). */

/* ── утилиты ─────────────────────────────────────────── */

const isReduced = () =>
  !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)

const num = v => {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : 0
}

/* Панель реально видна: не спрятана настройкой «Рейл листов» (html[data-rail="off"]) */
const railAvailable = () => document.documentElement.dataset.rail !== 'off'

/* ── модуль ──────────────────────────────────────────── */

/**
 * @param {object} o
 *   railEl      → #rail
 *   stripEl     → #sheet-strip (горизонтальная полоса овалов над доком)
 *   pinEl       → #rail-pin
 *   collapseEl  → #rail-collapse
 *   edgeEl      → #rail-edge (полоса края; есть как страховка, не обязательна)
 *   toast       → (msg) => void
 *   getShowRail → () => boolean (настройка «Показывать рейл листов»)
 *   isBlocked   → () => boolean (открыт поиск / настройки)
 */
export function initRailState (o = {}) {
  const railEl = o.railEl
  const stripEl = o.stripEl || document.getElementById('sheet-strip')
  const pinEl = o.pinEl
  const collapseEl = o.collapseEl
  const toast = typeof o.toast === 'function' ? o.toast : () => {}

  const s = readRail()
  let panel = s.panel
  let pinned = s.pinned
  let hidden = false          // панель уехала (автоскрытие), panel === 'open'
  let collapsing = false      // идёт анимация collapse/expand — таймеры спят
  let animTimer = 0
  let hideTimer = 0
  let pollTimer = 0
  let lastPointer = { x: -1, y: -1 }
  let pointerInside = false   // курсор физически на #rail (pointerenter/leave)
  let shownAt = 0             // когда панель вернулась (для гасения наведённых leave)
  let pendingLeave = false    // уход пришёл во время выезда — перевзвести после
  let lastOverRail = null     // последний замер «курсор над панелью» по координатам

  if (!railEl) return null

  /* ── запись состояния ──────────────────────────────── */

  function persist () {
    writeRail({ panel, pinned })
  }

  function alreadyHidden (rail = railEl) {
    return rail.classList.contains('is-hidden')
  }
  hidden = alreadyHidden()

  function setPinnedUI () {
    if (!pinEl) return
    pinEl.setAttribute('aria-pressed', pinned ? 'true' : 'false')
    pinEl.title = pinned ? 'Открепить панель' : 'Закрепить панель'
    pinEl.setAttribute('aria-label', pinEl.title)
  }

  function showRailSetting () {
    return o.getShowRail ? o.getShowRail() : true
  }

  /* Полоса овалов узнаёт о смене режима сразу: её .hidden снимается/ставится
     синхронно — без ожидания следующего кадра (иначе сцены не видят полосу). */
  function notifyMode () {
    if (typeof o.onModeChange === 'function') {
      try { o.onModeChange(panel) } catch (_) {}
    }
  }

  /* Режим полосы: панели нет (CSS html[data-rail="strip"] .rail{display:none}),
     вместо неё полоса. При выключенной настройке — 'off' важнее (R11). */
  function setStripUI () {
    if (!railAvailable() || showRailSetting() === false) {
      document.documentElement.dataset.rail = 'off'
      return
    }
    document.documentElement.dataset.rail = 'strip'
    railEl.classList.add('is-strip-hidden')
  }

  /* Режим панели: обычная жизнь; «Рейл листов» важнее (off → панели нет совсем) */
  function setOpenUI () {
    document.documentElement.dataset.rail = showRailSetting() === false ? 'off' : 'on'
    railEl.classList.remove('is-strip-hidden')
  }

  /* ── автоскрытие ───────────────────────────────────── */

  function cancelHide () {
    if (hideTimer) pendingLeave = false
    clearTimeout(hideTimer)
    hideTimer = 0
  }

  /* Уехать. Не уезжаем, если закреплено, в полосе, фокус/правка внутри,
     курсор физически на панели или открыт поиск (§3.3 п.3, R1, R16).
     Проверка — в момент срабатывания: уход мыши и pointerleave приходят
     в одном кадре, и порядок здесь не гарантирован. */
  function hide () {
    if (panel !== 'open' || pinned || collapsing) return
    if (railEl.contains(document.activeElement)) return
    if (pointerOverRail()) {
      // курсор всё ещё на панели — уезд отложен до ухода (pointerleave заведёт)
      return
    }
    if (o.isBlocked && o.isBlocked()) return
    if (alreadyHidden()) return
    railEl.style.setProperty('--rail-slide', SLIDE_MS + 'ms')
    railEl.classList.add('is-hidden')
    hidden = true
    startPoll()
  }

  function scheduleHide (delay = AUTO_HIDE_MS) {
    cancelHide()
    if (panel !== 'open' || pinned || collapsing) return
    // hide — отдельной задачей после таймера: в одном тике с таймером движок
    // успевает начать длинную отрисовку карты, и класс уезда ставился на ~0.4 с
    // позже. Отсчёт 3 с не меняется.
    hideTimer = setTimeout(() => {
      hideTimer = 0
      setTimeout(hide, 0)
    }, delay)
  }

  /* Уход по КООРДИНАТАМ: не во время выезда панели (тогда leave приходит от
     догоняющей выезд мыши). Пока считаем — держим pending и перевзводим при
     окончании выезда, иначе настоящий уход, пришедший в это окно, потеряется. */
  function scheduleHideFromMove () {
    if (shownAt && Date.now() - shownAt < RETURN_MS + 30) {
      pendingLeave = true
      return
    }
    scheduleHide()
  }

  function show () {
    if (panel !== 'open' || !hidden) return
    clearTimeout(hideTimer)
    hideTimer = 0
    railEl.style.setProperty('--rail-slide', RETURN_MS + 'ms')
    railEl.classList.remove('is-hidden')
    hidden = false
    shownAt = Date.now()
    // уход, пришедший пока панель выезжала, — теперь настоящий: заводим таймер
    if (pendingLeave) {
      pendingLeave = false
      setTimeout(() => { if (pointerOverRail()) return; scheduleHide() }, RETURN_MS + 50)
    }
    stopPoll()
  }

  /* Левая и верхняя кромки «домашней» панели: числа из токенов (--rail-m 12,
     --rail-top 80) — getComputedStyle не разворачивает var(), поэтому не берём его. */
  function railLeftTop () {
    const cs = getComputedStyle(railEl)
    const t = num(cs.top)
    return { left: num(cs.left) >= 0 ? num(cs.left) : 12, top: t >= 0 ? t : 80 }
  }

  /* Мышь физически над панелью? (для hide(): панель под курсором не уезжает) */
  function pointerOverRail () {
    // pointerInside надёжнее координат: движок гасит часть pointer-событий
    if (pointerInside) return true
    if (lastPointer.x < 0) return false
    const { top } = railLeftTop()
    return inEdgeWide(lastPointer.x, lastPointer.y, top, railEl.offsetHeight)
  }
  function inEdgeWide (x, y, top, h) {
    if (!(h > 0)) return false
    // «домашняя» полоса панели (x 12…212): во время уезда left ещё анимируется,
    // и проверка по animated-значению съедала бы уход мыши (§3.3)
    const w = railEl.offsetWidth || 200
    return x >= 12 && x <= 12 + w && y >= top && y <= top + h
  }

  /* Точка в полосе левого края? (x ≤ EDGE_W и по вертикали панели, y 80…высота панели) */
  function inEdge (x, y) {
    if (panel !== 'open') return false
    if (x < 0 || x > EDGE_W) return false
    const cs = getComputedStyle(railEl)
    // у уехавшей панели rect.left отрицательный — берём «законное» положение панели
    const restTop = num(cs.top) >= 0 ? num(cs.top) : 80
    const restH = railEl.offsetHeight || 0
    if (restH <= 0) return false
    return y >= restTop && y <= restTop + restH
  }

  function startPoll () {
    if (pollTimer || panel !== 'open') return
    pollTimer = setInterval(() => {
      if (panel !== 'open' || !hidden) { stopPoll(); return }
      // пока открыт поиск — панель не выезжает (не накрывает результаты)
      if (document.documentElement.dataset.searchOpen) return
      // в полосе край НЕ раскрывает — здесь panel всегда 'open'
      if (inEdge(lastPointer.x, lastPointer.y)) show()
    }, POLL_MS)
  }

  function stopPoll () {
    clearInterval(pollTimer)
    pollTimer = 0
  }

  /* ── панель ↔ полоса овалов (§3.6) ──────────────────── */

  /* Панель → полоса: 260 мс. Полоса показывает себя из своего модуля
     (класс html[data-rail="strip"] + .rail-ready). */
  function collapse () {
    if (panel === 'strip' || collapsing) return false
    cancelHide()
    stopPoll()
    collapsing = true
    panel = 'strip'
    persist()
    if (pinEl) pinEl.setAttribute('aria-pressed', pinned ? 'true' : 'false')
    hidden = false
    railEl.classList.remove('is-hidden')
    railEl.classList.add('is-leaving')
    setStripUI()
    notifyMode()

    clearTimeout(animTimer)
    animTimer = setTimeout(() => {
      collapsing = false
      railEl.classList.remove('is-leaving')
    }, isReduced() ? 16 : COLLAPSE_MS)
    return true
  }

  /* Полоса → панель: 320 мс. Панель в «домашней» геометрии (CSS-дефолты .rail),
     тост не нужен — действие видно само. Закрепление не меняем (§4.3). */
  function expand () {
    if (panel !== 'strip' || collapsing) return false
    collapsing = true
    panel = 'open'
    railEl.classList.remove('is-hidden')
    setOpenUI()
    persist()
    notifyMode()
    hidden = false
    railEl.classList.add('is-entering')
    void railEl.offsetWidth
    const head = railEl.querySelector('.rail-head')
    try { if (head) head.focus({ preventScroll: true }) } catch (_) {}

    clearTimeout(animTimer)
    animTimer = setTimeout(() => {
      collapsing = false
      railEl.classList.remove('is-entering')
      // После возврата — обычная жизнь: закреплено → не уезжает, иначе 3 с
      scheduleHide()
    }, isReduced() ? 16 : EXPAND_MS)
    return true
  }

  /* ── закрепление ───────────────────────────────────── */

  function setPinned (v, notify) {
    pinned = v === true
    setPinnedUI()
    persist()
    if (pinned) {
      cancelHide()
    } else if (panel === 'open') {
      // снимаем — таймер, только если курсор уже не на панели
      if (!pointerInside) scheduleHide()
    }
    if (notify) toast(pinned ? 'Панель закреплена — не скрывается' : 'Закрепление снято')
  }

  function togglePin () {
    setPinned(!pinned, true)
  }

  /* Публичные входы для поиска: поиск не накрывает результаты */
  function beforeSearch () {
    if (panel !== 'open' || !railAvailable()) return
    cancelHide()
    if (!alreadyHidden()) {
      railEl.style.setProperty('--rail-slide', SLIDE_MS + 'ms')
      railEl.classList.add('is-hidden')
      hidden = true
    }
    // пока открыт поиск — край не подтягивает панель («не накрывать результаты»)
    document.documentElement.dataset.searchOpen = '1'
  }
  function afterSearch () {
    delete document.documentElement.dataset.searchOpen
    if (panel !== 'open' || pinned) return
    scheduleHide()
  }

  /* ── события ───────────────────────────────────────── */

  /* pointerenter/leave держат признак «курсор на панели»: пока он true, hide()
     не срабатывает даже по таймеру (требование: на панели не уезжает). */
  railEl.addEventListener('pointerenter', () => {
    pointerInside = true
    lastOverRail = true
    cancelHide()
    if (hidden) show()
  })
  railEl.addEventListener('pointerleave', () => {
    pointerInside = false
    lastOverRail = false
    scheduleHide()
  })

  /* перетаскивание в списке (R1): mousedown без mouseup не даёт уехать */
  let dragging = false
  railEl.addEventListener('mousedown', () => { dragging = true })
  window.addEventListener('mouseup', () => { dragging = false })

  /* документ: координаты курсора (passive, capture — движок местами гасит всплытие) */
  document.addEventListener('pointermove', ev => {
    lastPointer = { x: ev.clientX, y: ev.clientY }
    // «курсор ушёл с панели» определяем по координатам, а не только по
    // pointerleave: в одном кадре порядок move/leave не гарантирован (§3.3).
    const over = pointerOverRail()
    if (lastOverRail === true && over === false) scheduleHideFromMove()
    lastOverRail = over
    if (hidden && panel === 'open' && !document.documentElement.dataset.searchOpen) {
      if (inEdge(ev.clientX, ev.clientY)) show()
    }
  }, { passive: true, capture: true })
  /* ушёл из окна (вверх/вбок) — координаты из окна больше не значат «на панели» */
  document.addEventListener('pointerout', ev => {
    if (ev.relatedTarget) return
    lastPointer = { x: -1, y: -1 }
  }, { passive: true, capture: true })

  /* край полосы: подстраховка на pointerenter (poll тянет сам) */
  if (o.edgeEl) {
    o.edgeEl.addEventListener('pointerenter', ev => {
      lastPointer = { x: Math.min(ev.clientX, EDGE_W - 1), y: ev.clientY }
    })
  }

  if (pinEl) pinEl.addEventListener('click', ev => { ev.preventDefault(); togglePin() })
  if (collapseEl) collapseEl.addEventListener('click', ev => {
    ev.preventDefault()
    // Настройка выключена — панели нет совсем, полосы тоже (R11)
    if (showRailSetting() === false) { toast('Панель листов выключена в настройках'); return }
    collapse()
  })

  /* Esc на панели снимает закрепление. Не мешаем переименованию листа. */
  railEl.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' || !pinned) return
    if (ev.target && ev.target.classList && ev.target.classList.contains('sheet-rename')) return
    setPinned(false, true)
  })

  /* ⌘1…⌘9 в полосе — без тоста: переключение видно по подсветке овала (§3.4).
     Тост «Лист N · M» из v1.3 убран целиком. */

  /* ── старт ─────────────────────────────────────────── */

  setPinnedUI()
  // ремонт после reload: хранилище решает, что на экране
  const htmlEl = document.documentElement
  if (panel === 'strip') {
    setStripUI()
    // pre-paint ставил data-rail="strip" — до этого класса панель скрыта CSS;
    // снимаем его, чтобы раскладка применялась одной атомарной сменой ниже
    htmlEl.classList.remove('rail-ready')
    if (stripEl) stripEl.hidden = false
    notifyMode()
  } else {
    setOpenUI()
  }
  // Готово к первому кадру после boot: за один кадр и режим, и класс готовности
  htmlEl.classList.add('rail-ready')
  if (panel === 'open') {
    // Панель видна на старте минимум 3 с
    if (!pinned) scheduleHide()
  }

  const api = {
    get state () { return { panel, pinned, hidden: hidden || panel === 'strip' } },
    get pinned () { return pinned },
    get panel () { return panel },
    isPinned: () => pinned,
    isStrip: () => panel === 'strip',
    /* алиас v1.3: window.__rail.isCollapsed() в чужих скриптах не ломаем */
    isCollapsed: () => panel === 'strip',
    isHidden: () => alreadyHidden(),
    togglePin,
    setPinned: v => setPinned(v, false),
    collapse,
    expand,
    beforeSearch,
    afterSearch,
    /* проверки из headless: «увёл мышь» без реального движения курсора */
    _simulateLeave () { pointerInside = false; scheduleHide() },
    _hideNow () { hide() },
    _showNow () { show() }
  }

  // Смена настроек «Рейл листов» на лету
  const obs = new MutationObserver(() => {
    if (!railAvailable()) { cancelHide(); stopPoll() }
  })
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-rail'] })

  window.__rail = api
  return api
}
