// MindSheet v2.16 — полоса овалов над доком (ПЛАН-v1.3.2 §3, §4).
//
// Свёрнутое состояние панели листов (panel='strip'): вместо панели — горизонтальная
// полоса отдельных овалов, по одному на лист, над нижним доком:
//   left 16 / right 16 / bottom 76 / height 40, овал height 32 border-radius 16.
//
// Источник данных — sheets.sheets (тот же SheetManager), перерисовка — по хукам
// sheets.onChange (reason 'switch'|'add'|'remove'|'rename'|'load'); #sheets-list
// не читаем (R9). ⌘1…⌘9 обрабатывает sheets.js — здесь только подсветка овала
// и автопрокрутка к нему (§3.4), тоста при смене листа нет.
//
// Вернуть панель: ПКМ (или ⌥-клик на Mac — R4) на любом овале → меню →
// «Переключить список листов в режим „Панели“» — последний пункт, отделён
// разделителем. Нативное меню Electron не используем (§4.4): своё DOM-меню
// одинаково работает в shell и в браузере.
//
// Публично: initSheetStrip({ root, sheets, railState, toast }) → api;
// окно — window.__strip для проверок.

import * as mapTransfer from './map-transfer.js'

const RENAME_MS = 140
const MAX_LABEL = 148

/* ── разметка мелких частей ───────────────────────────── */

const ICONS = {
  rename: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"></path><path d="M13.5 6.5l4 4"></path>',
  duplicate: '<rect x="8" y="8" width="12" height="12" rx="2.5"></rect><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"></path>',
  trash: '<path d="M4.5 6.5h15"></path><path d="M9.5 6.5V4.8A1.3 1.3 0 0 1 10.8 3.5h2.4a1.3 1.3 0 0 1 1.3 1.3v2.8"></path><path d="M6.5 6.5l.8 12a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9l.8-12"></path><path d="M10 10.5v6M14 10.5v6"></path>',
  panel: '<rect x="3" y="4.5" width="18" height="15" rx="3"></rect><path d="M9.5 4.5v15"></path>',
  paste: '<rect x="5" y="4" width="14" height="17" rx="2.5"></rect><path d="M9 4.5h6v3H9z"></path><path d="M9 12h6M9 16h4"></path>',
  tomap: '<rect x="4" y="5" width="10" height="14" rx="2.5"></rect><path d="M14 12h7M18 8.5l3.5 3.5-3.5 3.5"></path>'
}

function icon (name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.7')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = ICONS[name] || ''
  return svg
}

const isReduced = () =>
  !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)

/* 3.1.1: id открытой карты — из адреса редактора (#/map/<id>). */
function currentMapId () {
  const m = /^#\/map\/(.+)$/.exec(location.hash || '')
  if (!m) return null
  try { return decodeURIComponent(m[1]) } catch (_) { return m[1] }
}

/* ── модуль ──────────────────────────────────────────── */

/**
 * @param {object} o
 *   root      → #sheet-strip (внутри .stage, сразу после #rail)
 *   sheets    → SheetManager (sheets.sheets, switchTo, rename, remove, add, duplicate)
 *   railState → api из rail-state.js (panel, expand(), collapse())
 *   toast     → (msg) => void
 */
export function initSheetStrip (o = {}) {
  const root = o.root || document.getElementById('sheet-strip')
  /* Всегда ЖИВОЙ SheetManager: ui.js создаёт полосу ДО sheets.attach(), а
     attach() подменяет массив листов — сохранённая ссылка на старый объект
     давала устаревший список (новые овалы не появлялись). */
  const getSheets = () => {
    if (typeof o.getSheets === 'function') return o.getSheets()
    if (window.__sheets) return window.__sheets
    return o.sheets || null
  }
  const railState = typeof o.getRailState === 'function' ? o.getRailState() : o.railState
  const toast = typeof o.toast === 'function' ? o.toast : () => {}
  if (!root) return null

  /* желоб: разделитель + скроллер (§3.2, §3.3, 1.4.1 §4.1 п.2) */
  root.innerHTML = ''
  root.setAttribute('role', 'tablist')
  root.setAttribute('aria-label', 'Листы — полоса сверху')
  const sep = document.createElement('div')

  sep.className = 'strip-sep'
  sep.setAttribute('aria-hidden', 'true')
  root.appendChild(sep)

  const scroller = document.createElement('div')

  scroller.className = 'sheet-strip-scroller'
  root.appendChild(scroller)

  /* 1.4.1 §4 (вариант А): название карты остаётся в #topbar, полоса встаёт
     справа от него. Мерить надо после раскладки — шрифт и текст названия
     меняются по ходу работы. Один раз на старте + при resize/смене названия
     (см. observeTitle ниже). */
  function syncStripLeft () {
    const title = document.getElementById('map-title')
    const rootEl = document.documentElement
    if (!title) return
    const tr = title.getBoundingClientRect()
    // правый край названия + 12 px зазора (7 до разделителя, 4 после) — но не
    // левее 80 (место «светофоров» на случай, если название скрыто).
    // 2.31: на Windows/Linux «светофоров» нет — достаточно 16 px от края.
    const minLeft = rootEl.dataset.os ? 16 : 80
    const left = Math.max(minLeft, Math.round(tr.right + 12))
    rootEl.style.setProperty('--title-right', left + 'px')
  }

  let glideTimer = 0    // «догоняющая» плавная прокрутка к активному
  let menu = null        // открытое ПКМ-меню
  let menuSheetId = null // лист под курсором в момент ПКМ
  let renamingId = null

  /* ── рисование овалов ───────────────────────────────── */

  function sheetList () {
    const sm = getSheets()
    return sm && Array.isArray(sm.sheets) ? sm.sheets : []
  }

  function activeIdOf () {
    const sm = getSheets()
    return sm ? sm.activeId : null
  }

  function render () {
    const sheets = sheetList()
    const activeId = activeIdOf()
    const prev = {}
    // фокус/каретка в поле переименования — как sheets.js:648-657
    const focused = scroller.querySelector('input.strip-rename')
    if (focused) {
      prev.id = focused.dataset.sheetId
      prev.sel = focused.selectionStart
    }
    scroller.innerHTML = ''
    sheets.forEach((sheet, i) => {
      const oval = document.createElement('button')
      oval.type = 'button'
      oval.className = 'strip-oval' + (sheet.id === activeId ? ' is-active' : '')
      oval.dataset.sheetId = sheet.id
      oval.setAttribute('role', 'tab')
      oval.setAttribute('aria-selected', String(sheet.id === activeId))
      oval.tabIndex = sheet.id === activeId ? 0 : -1
      oval.title = sheet.title + (i < 9 ? ' — ⌘' + (i + 1) : '')
      oval.setAttribute('aria-label', 'Лист «' + sheet.title + '»')
      oval.style.setProperty('--i', String(Math.min(i, 10)))

      const num = document.createElement('span')
      num.className = 'strip-num'
      num.textContent = String(i + 1)
      const label = document.createElement('span')
      label.className = 'strip-label'
      label.textContent = sheet.title
      oval.append(num, label)

      bindOval(oval, sheet)
      scroller.appendChild(oval)
    })

    root.classList.toggle('is-empty', sheets.length === 0)
    updateFades()
    if (prev.id) {
      const oval = scroller.querySelector('[data-sheet-id="' + CSS.escape(prev.id) + '"]')
      if (oval) startRename(prev.id, oval, prev.sel)
    }
  }

  function bindOval (oval, sheet) {
    const sm = getSheets()
    /* Переключение — на click (R5): ПКМ не переключает лист, а click при button 2 не приходит */
    oval.addEventListener('click', ev => {
      if (ev.altKey) { ev.preventDefault(); openMenu(sheet.id, ev.clientX, ev.clientY); return }
      if (renamingId) return
      if (sheet.id !== activeIdOf()) sm.switchTo(sheet.id)
    })
    oval.addEventListener('dblclick', ev => {
      ev.preventDefault()
      ev.stopPropagation()
      startRename(sheet.id, oval)
    })
    oval.addEventListener('contextmenu', ev => {
      ev.preventDefault()
      ev.stopPropagation()
      openMenu(sheet.id, ev.clientX, ev.clientY)
    })
    oval.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault()
        if (sheet.id !== activeIdOf()) sm.switchTo(sheet.id)
      } else if (ev.key === 'F2') {
        ev.preventDefault()
        startRename(sheet.id, oval)
      } else if (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey)) {
        ev.preventDefault()
        const r = oval.getBoundingClientRect()
        openMenu(sheet.id, r.left + 12, r.bottom)
      }
    })
  }

  /* Один овал — подсветка активного без полной перерисовки (§3.4).
     sheets.js при add/remove/load иногда зовёт onChange с reason 'switch'
     (например, add() → switchTo()); такой DOM ещё старый — тогда рисуем
     целиком, иначе новый овал не появился бы никогда (R9). */
  function syncActive () {
    if (!sameAsDom()) {
      render()
      return scroller.querySelector('.strip-oval.is-active')
    }
    const activeId = activeIdOf()
    let active = null
    scroller.querySelectorAll('.strip-oval').forEach(el => {
      const on = el.dataset.sheetId === activeId
      el.classList.toggle('is-active', on)
      el.setAttribute('aria-selected', String(on))
      el.tabIndex = on ? 0 : -1
      if (on) active = el
    })
    scrollToActive()
    return active
  }

  /* Автопрокрутка к активному — центрирование (§3.3).
     На время глайда не трогаем scrollLeft: сброс обрывал бы smooth-прокрутку. */
  let glideUntil = 0
  function scrollToActive () {
    if (Date.now() < glideUntil) return
    const active = scroller.querySelector('.strip-oval.is-active')
    if (!active || !scroller.scrollWidth) return
    const target = Math.max(0, active.offsetLeft - (scroller.clientWidth - active.offsetWidth) / 2)
    const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    const left = Math.min(max, Math.round(target))
    if (isReduced()) scroller.scrollLeft = left
    else {
      scroller.classList.add('is-gliding')
      scroller.scrollTo({ left, behavior: 'smooth' })
      glideUntil = Date.now() + 260
      clearTimeout(glideTimer)
      glideTimer = setTimeout(() => scroller.classList.remove('is-gliding'), 420)
    }
    // headless без анимаций: значение верно сразу
    if (Math.abs(scroller.scrollLeft - left) > 1) scroller.scrollLeft = left
    updateFades()
  }

  /* Края: затухание маской, если есть куда прокручивать (§3.3) */
  function updateFades () {
    const sl = scroller.scrollLeft
    const canRight = scroller.scrollWidth - scroller.clientWidth - sl > 1
    scroller.classList.toggle('is-fad-l', sl > 1)
    scroller.classList.toggle('is-fad-r', canRight)
  }

  /* ── переименование в овале (§3.5) ──────────────────── */

  function startRename (id, oval, sel) {
    const sm = getSheets()
    const sheet = sheetList().find(s => s.id === id)
    const label = oval && oval.querySelector('.strip-label')
    if (!sm || !sheet || !label) return
    renamingId = id
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'strip-rename'
    input.value = sheet.title
    input.maxLength = 48
    input.dataset.sheetId = id
    input.setAttribute('aria-label', 'Название листа')
    label.replaceWith(input)
    let done = false
    const commit = ok => {
      if (done) return
      done = true
      renamingId = null
      if (ok) sm.rename(id, input.value)
      else render()
    }
    input.addEventListener('keydown', ev => {
      ev.stopPropagation() // Enter/Tab/Esc/⌘ не должны уходить в движок
      if (ev.key === 'Enter') { ev.preventDefault(); commit(true) }
      else if (ev.key === 'Escape') { ev.preventDefault(); commit(false) }
    })
    input.addEventListener('blur', () => commit(true))
    input.addEventListener('click', ev => ev.stopPropagation())
    input.addEventListener('dblclick', ev => ev.stopPropagation())
    input.focus()
    if (sel != null) {
      try { input.setSelectionRange(sel, sel) } catch (_) {}
    } else {
      input.select()
    }
  }

  /* ── ПКМ-меню (§4) ──────────────────────────────────── */

  function closeMenu () {
    if (!menu) return
    menu.remove()
    menu = null
    menuSheetId = null
    document.removeEventListener('pointerdown', onDocPointerDown, true)
    document.removeEventListener('keydown', onMenuKey, true)
    window.removeEventListener('blur', closeMenu)
    window.removeEventListener('resize', closeMenu)
  }

  function onDocPointerDown (ev) {
    if (menu && menu.contains(ev.target)) return
    closeMenu()
  }

  function menuItems () {
    if (!menu) return []
    return Array.from(menu.querySelectorAll('.menu-item:not(.is-disabled)'))
  }

  function focusRow (idx) {
    const rows = menuItems()
    if (!rows.length) return
    const next = ((idx % rows.length) + rows.length) % rows.length
    rows[next].focus()
  }

  function onMenuKey (ev) {
    if (!menu) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      closeMenu()
      return
    }
    if (ev.key === 'Tab') { closeMenu(); return }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      ev.stopPropagation()
      const rows = menuItems()
      const cur = rows.indexOf(document.activeElement)
      focusRow(ev.key === 'ArrowDown' ? cur + 1 : cur - 1)
      return
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      const el = document.activeElement
      if (el && menu.contains(el) && el.classList.contains('menu-item')) {
        ev.preventDefault()
        ev.stopPropagation()
        el.click()
      }
    }
  }

  function addRow (list, cfg) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'menu-item strip-menu-item' + (cfg.disabled ? ' is-disabled' : '') + (cfg.danger ? ' is-danger' : '')
    row.setAttribute('role', 'menuitem')
    row.tabIndex = -1
    if (cfg.disabled) {
      row.setAttribute('aria-disabled', 'true')
      row.disabled = true
    }
    if (cfg.data) row.dataset.act = cfg.data
    row.append(icon(cfg.icon))
    const label = document.createElement('span')
    label.className = 'menu-label'
    label.textContent = cfg.label
    row.appendChild(label)
    if (cfg.action && !cfg.disabled) {
      row.addEventListener('click', ev => {
        ev.stopPropagation()
        const id = menuSheetId
        closeMenu()
        cfg.action(id)
      })
    }
    list.appendChild(row)
    return row
  }

  function addSep (list) {
    const sep = document.createElement('div')
    sep.className = 'menu-sep'
    sep.setAttribute('role', 'separator')
    list.appendChild(sep)
  }

  function openMenu (id, x, y) {
    closeMenu()
    menu = document.createElement('div')
    menu.id = 'strip-menu'
    menu.className = 'export-menu strip-menu'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-orientation', 'vertical')
    menuSheetId = id
    const sheet = sheetList().find(s => s.id === id)
    if (sheet) menu.setAttribute('aria-label', 'Лист «' + sheet.title + '»')

    const head = document.createElement('div')
    head.className = 'strip-menu-head'
    head.textContent = sheet ? sheet.title : ''
    menu.appendChild(head)

    const list = document.createElement('div')
    list.className = 'strip-menu-list'
    menu.appendChild(list)

    addRow(list, { icon: 'rename', label: 'Переименовать', data: 'rename', action: doRename })
    addRow(list, { icon: 'duplicate', label: 'Дублировать лист', data: 'duplicate', action: doDuplicate })
    /* 3.1.1: лист → отдельная карта */
    addRow(list, { icon: 'tomap', label: 'Сделать из листа карту', data: 'tomap', action: doToMap })
    /* 3.1.1: вставить копии листов скопированной карты (только в другую карту) */
    const buf = mapTransfer.getTransfer()
    if (buf && String(buf.mapId) !== String(currentMapId())) {
      addRow(list, {
        icon: 'paste',
        label: 'Вставить из карты «' + buf.title + '»' + (buf.count > 1 ? ' (' + buf.count + ')' : ''),
        data: 'paste',
        action: doPaste
      })
    }
    addSep(list)
    addRow(list, {
      icon: 'trash',
      label: 'Удалить лист',
      data: 'remove',
      danger: true,
      disabled: sheetList().length <= 1,
      action: doRemove
    })
    addSep(list)
    addRow(list, {
      icon: 'panel',
      label: 'Переключить список листов в режим „Панели“',
      data: 'panel',
      action: doBackToPanel
    })

    // сначала в DOM (оба размера), потом положение
    menu.style.left = '0px'
    menu.style.top = '0px'
    document.body.appendChild(menu)
    const mw = menu.offsetWidth
    const mh = menu.offsetHeight
    const vw = window.innerWidth
    const vh = window.innerHeight
    let left = x
    let top = y
    if (left + mw > vw - 8) left = vw - mw - 8
    if (left < 8) left = 8
    if (top + mh > vh - 8) top = Math.max(8, y - mh - 4)   // вверх
    if (top < 8) top = y + 4   // 1.4.1: полоса наверху — не влезло вверх, разворачиваем ВНИЗ
    if (top + mh > vh - 8) top = Math.max(8, vh - mh - 8)   // оба не влезают — к нижнему краю
    menu.style.left = Math.round(left) + 'px'
    menu.style.top = Math.round(top) + 'px'
    // Страховка: если CSS всё-таки перебил — inline !important сильнее (§3.3)
    menu.style.setProperty('left', Math.round(left) + 'px', 'important')
    menu.style.setProperty('top', Math.round(top) + 'px', 'important')
    menu.classList.add('is-open')

    document.addEventListener('pointerdown', onDocPointerDown, true)
    document.addEventListener('keydown', onMenuKey, true)
    window.addEventListener('blur', closeMenu)
    window.addEventListener('resize', closeMenu)
    // фокус — первая строка; install/поиск/экспорт закрывают меню
    const first = menuItems()[0]
    if (first) first.focus({ preventScroll: true })
    document.addEventListener('pointerdown', onDocPointerDown, true)
    return menu
  }

  /* Действия меню — только публичные методы SheetManager (R8) */

  function doRename (id) {
    const oval = scroller.querySelector('[data-sheet-id="' + CSS.escape(id) + '"]')
    if (oval) startRename(id, oval)
  }

  function doDuplicate (id) {
    const sm = getSheets()
    if (sm && typeof sm.duplicate === 'function') {
      sm.duplicate(id)
    } else {
      toast('Дублирование недоступно')
    }
  }

  /* 3.1.1: вставить листы из буфера «Скопировать как лист» в открытую карту */
  function doPaste () {
    const res = mapTransfer.pasteTransferInto(getSheets(), currentMapId())
    if (!res.ok) { toast(res.error || 'Не удалось вставить'); return }
    toast('Добавлено: ' + res.added + ' ' + res.word + ' из карты «' + res.source + '»')
  }

  /* 3.1.1: лист → новая карта (копия; лист в этой карте остаётся) */
  function doToMap (id) {
    const sm = getSheets()
    if (!sm || !Array.isArray(sm.sheets)) { toast('Лист не найден'); return }
    try { sm.snapshotActive() } catch (_) {}
    const sheet = sm.sheets.find(s => s.id === id)
    if (!sheet) { toast('Лист не найден'); return }
    const res = mapTransfer.sheetToMap(sheet)
    if (!res) { toast('Не удалось создать карту'); return }
    toast('Создана карта «' + res.title + '»')
    location.hash = '#/map/' + encodeURIComponent(res.id)
  }

  function doRemove (id) {
    const sm = getSheets()
    if (sm) sm.remove(id)
  }

  function doBackToPanel () {
    if (railState && typeof railState.expand === 'function') railState.expand()
  }

  /* ── прокрутка: вертикальное колесо → горизонталь (§3.3, R2) ── */

  scroller.addEventListener('wheel', ev => {
    if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return  // горизонтальный жест — нативный
    if (scroller.scrollWidth <= scroller.clientWidth) return
    ev.preventDefault()
    scroller.scrollLeft += ev.deltaY
  }, { passive: false })

  /* жесты над полосой не доходят до движка (R2) */
  root.addEventListener('pointerdown', ev => ev.stopPropagation())
  root.addEventListener('mousedown', ev => ev.stopPropagation())

  let rafScroll = 0
  scroller.addEventListener('scroll', () => {
    if (menu) closeMenu()   // прокрутка полосы закрывает меню (§4.1)
    if (rafScroll) return
    rafScroll = requestAnimationFrame(() => {
      rafScroll = 0
      updateFades()
    })
  }, { passive: true })

  /* Прокрутка, которая ещё «догоняет» (scroll-behavior smooth), не должна
     перерисовывать DOM: полный render() посреди глайда отбрасывает желоб и
     обрывает прокрутку (видно как «полоса пропала»). Но ждать нельзя дольше
     кадра: иначе новый/удалённый овал не появится вовсе. Поэтому один
     requestAnimationFrame, затем — перерисовка в любом случае. */
  function isGliding () {
    return scroller.classList.contains('is-gliding')
  }
  /* Сравнение «что на экране» с данными: если состав/порядок/названия
     овалов расходятся — перерисовываем сразу (иначе овал не появится, пока
     не придёт следующий событие), совпадает — ничего не трогаем. */
  function sameAsDom () {
    const sheets = sheetList()
    const ovals = scroller.querySelectorAll('.strip-oval')
    if (ovals.length !== sheets.length) return false
    for (let i = 0; i < sheets.length; i++) {
      const o = ovals[i]
      if (o.dataset.sheetId !== sheets[i].id) return false
      const lbl = o.querySelector('.strip-label')
      if (lbl && lbl.textContent !== sheets[i].title) return false
    }
    return true
  }

  let renderQueued = false
  function renderSoon () {
    if (!sameAsDom()) { render(); return }
    // состав тот же (например, смена только подсветки) — рисуем в кадр,
    // чтобы не рвать плавную прокрутку
    if (renderQueued) return
    renderQueued = true
    requestAnimationFrame(() => {
      renderQueued = false
      if (!sameAsDom()) render()
    })
  }

  /* клавиатура по овалам: ←/→ двигают активный лист */
  scroller.addEventListener('keydown', ev => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return
    const sm = getSheets()
    if (!sm || !sm.sheets.length || !sm.active) return
    if (ev.target && ev.target.tagName === 'INPUT') return
    ev.preventDefault()
    const step = ev.key === 'ArrowRight' ? 1 : -1
    const idx = Math.max(0, Math.min(sm.sheets.length - 1, sm.activeIndex + step))
    sm.switchTo(idx)
  })

  /* ── показ/скрытие ──────────────────────────────────── */

  function show () {
    root.hidden = false
    render()
  }

  /* Режим полосы включился/выключился (rail-state.collapse/expand) */
  function onModeChange (panel) {
    if (panel === 'strip') show()
    else hide()
  }

  function hide () {
    closeMenu()
    renamingId = null
    root.hidden = true
  }

  /* ── старт ──────────────────────────────────────────── */

  render()
  const inStrip = !!(railState && railState.panel === 'strip')
  root.hidden = !inStrip
  // «подъём» strip-in — только на первом показе (см. sheet-strip.css)
  document.documentElement.dataset.stripBoot = inStrip ? 'boot' : 'ready'
  if (inStrip) {
    requestAnimationFrame(() => {
      document.documentElement.dataset.stripBoot = 'ready'
    })
  }

  /* 1.4.1: полоса стоит справа от названия карты — пересчитываем отступ на
     старте, при смене размера окна и при переименовании карты. */
  syncStripLeft()
  window.addEventListener('resize', syncStripLeft)
  const mapTitle = document.getElementById('map-title')
  if (mapTitle && typeof MutationObserver === 'function') {
    new MutationObserver(syncStripLeft).observe(mapTitle, {
      childList: true, characterData: true, subtree: true
    })
  }

  const api = {
    render,
    renderDeferred: renderSoon,
    syncActive,
    show,
    hide,
    onModeChange,
    scrollToActive,
    openMenu,
    closeMenu,
    isMenuOpen: () => !!menu,
    get scroller () { return scroller },
    get ovals () { return Array.from(scroller.querySelectorAll('.strip-oval')) }
  }
  window.__strip = api
  return api
}

export default initSheetStrip