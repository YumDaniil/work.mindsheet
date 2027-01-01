// MindSheet v2.16 — экран обзора карт (ПЛАН-v2.8 §4, §6).
//
// Стартовый экран приложения: слева сайдбар (Все карты · Недавние · Корзина),
// справа шапка с кнопками и сетка карточек. Раздел Shared намеренно НЕТ (§8).
//
//   #browser  — этот экран (index.html, наполняется отсюда)
//   #editor   — прежний редактор, изначально hidden; показывает router.js
//
// Данные — только через library.js. Миниатюры — thumbnails.js (без движка).
// Переход в редактор — hash #/map/<id> (router.js слушает hashchange).

import * as lib from './library.js'
import { renderThumb } from './thumbnails.js'
import { TEMPLATES, templateData } from './templates.js'
import { openHistoryDialog } from './history.js'
import * as mapTransfer from './map-transfer.js'

/* 3.1.1: тост обзора — #toast лежит вне #editor (index.html) и виден из обзора */
function toast(msg) {
  const t = document.getElementById('toast')
  if (!t) return
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(t._timer)
  t._timer = setTimeout(() => t.classList.remove('show'), 3200)
}

const VIEW_KEY = 'mindsheet.browserview'
const FILTER_KEY = 'mindsheet.browserfilter'
// 2.10: состояние левой панели обзора ('open' | 'collapsed')
const PANEL_KEY = 'mindsheet.browser.panel'
const EDGE_DELAY = 120   // мс — «навёл на левый край» не срабатывает от случайного движения

/* 2.32: знак MindSheet - как на сайте (site/index.html .brand-mark, site/favicon.svg).
   Цвет - currentColor, поэтому работает в светлой и тёмной теме. */
const BRAND_MARK_SVG = '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
  '<rect x="2.5" y="2.5" width="27" height="27" rx="8.5" stroke="currentColor" stroke-width="2.2"/>' +
  '<path d="M9 16h6.5c3.6 0 3.8-5 8.5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
  '<path d="M9 16c4 0 5 5 10 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
  '<circle cx="9" cy="16" r="2.2" fill="currentColor"/>' +
  '</svg>'

export const SECTIONS = {
  all: { key: 'all', label: 'Все карты', title: 'Все карты' },
  recent: { key: 'recent', label: 'Недавние', title: 'Недавние' },
  trash: { key: 'trash', label: 'Корзина', title: 'Корзина' }
}

/* 2.32: после синхронизации library.json на диске меняется (карты приходят
   с других устройств), а индекс в памяти оставался прежним. Перечитываем
   его и перерисовываем экран - иначе список не обновлялся, а следующее
   сохранение из интерфейса затирало скачанный индекс своей старой копией. */
let syncRefreshHooked = false
function hookSyncRefresh () {
  if (syncRefreshHooked) return
  const s = window.prismShell && window.prismShell.sync
  if (!s || typeof s.onChanged !== 'function') return
  syncRefreshHooked = true
  s.onChanged(st => {
    if (!st || st.state !== 'synced') return
    Promise.resolve(lib.reloadFileLib && lib.reloadFileLib()).then(changed => {
      if (changed && isVisible()) render()
    }).catch(() => {})
  })
}

const state = {
  filter: 'all',
  folderId: null,     // 1.10 (§3): выбранная папка; null + filter 'folder' + without=true — «Без папки»
  view: 'grid',
  query: '',
  errors: [],
  openMenu: null,
  initialized: false,
  renameFolderId: null, // папка, переименовываемая на месте
  panelCollapsed: false, // 2.10: левая панель свёрнута
  edgeTimer: 0,          // 2.10: таймер зоны у левого края
  templatesOpen: false,  // 2.18: меню шаблонов у «✎»
  handlers: {}
}

/* ── помощники дат (§4.3) ──────────────────────────── */

const MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
]

function startOfDay(ms) {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** «сегодня» / «вчера» / «3 дня назад» / «2 декабря 2026» — как в §4.3. */
export function formatDate(ms, now = Date.now()) {
  if (!ms) return ''
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86400000)
  if (days <= 0) return 'сегодня'
  if (days === 1) return 'вчера'
  if (days < 7) return days + ' ' + plural(days, 'день', 'дня', 'дней') + ' назад'
  const d = new Date(ms)
  return d.getDate() + ' ' + MONTHS_GEN[d.getMonth()] + ' ' + d.getFullYear()
}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return many
  if (b === 1) return one
  if (b >= 2 && b <= 4) return few
  return many
}

export function pluralMaps(n) {
  return n + ' ' + plural(n, 'карта', 'карты', 'карт')
}

/** Подпись корзины (§6.4): «удалится через 28 дней» / «сегодня последний день». */
export function trashCaption(map, now = Date.now()) {
  const left = lib.daysLeft(map, now)
  if (left <= 0) return 'сегодня последний день'
  return 'удалится через ' + left + ' ' + plural(left, 'день', 'дня', 'дней')
}

/* ── DOM ───────────────────────────────────────────── */

function el(tag, cls, text) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text != null) n.textContent = text
  return n
}

function svgIcon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const s = document.createElementNS(ns, 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('fill', 'none')
  s.setAttribute('stroke', 'currentColor')
  s.setAttribute('stroke-width', '1.7')
  s.setAttribute('stroke-linecap', 'round')
  s.setAttribute('stroke-linejoin', 'round')
  s.setAttribute('aria-hidden', 'true')
  const paths = {
    all: ['M4 5.5h7v6H4z', 'M13 5.5h7v6h-7z', 'M4 13.5h7v5H4z', 'M13 13.5h7v5h-7z'],
    recent: ['M12 7.5V12l3 2', 'M12 4.5a7.5 7.5 0 1 0 7.5 7.5'],
    trash: ['M5.5 7.5h13', 'M9 7.5V5.6h6v1.9', 'M7.2 7.5l.8 11h8l.8-11', 'M10.5 10.6v5', 'M13.5 10.6v5'],
    folder: ['M3.5 6.5a1 1 0 0 1 1-1h4l1.6 1.8h8.4a1 1 0 0 1 1 1v9.2a1 1 0 0 1-1 1h-14a1 1 0 0 1-1-1z']
  }
  ;(paths[name] || []).forEach(d => {
    const p = document.createElementNS(ns, 'path')
    p.setAttribute('d', d)
    s.appendChild(p)
  })
  return s
}

function root() {
  return document.getElementById('browser')
}

/* ── данные раздела ────────────────────────────────── */

function currentList() {
  if (state.filter === 'trash') return lib.listTrash()
  if (state.filter === 'recent') return lib.listRecent(20)
  if (state.filter === 'folder') return lib.listByFolder(state.folderId || null)
  return lib.listActive()
}

function matches(map, q) {
  if (!q) return true
  const needle = q.toLocaleLowerCase('ru')
  if (String(map.title || '').toLocaleLowerCase('ru').includes(needle)) return true
  // §4.5: и по тексту тем внутри — плоский текст всех листов карты
  return lib.mapText(map).toLocaleLowerCase('ru').includes(needle)
}

/* ── отрисовка ─────────────────────────────────────── */

/* ── папки (§3.2–§3.3) ────────────────────────────── */

function folderItem(folder) {
  const b = el('button', 'br-folder-item')
  b.type = 'button'
  b.dataset.folderId = folder.id
  if (state.filter === 'folder' && state.folderId === folder.id) b.classList.add('is-active')
  b.setAttribute('aria-current', b.classList.contains('is-active') ? 'page' : 'false')
  const icon = el('span', 'br-folder-ico')
  icon.appendChild(svgIcon('folder'))
  b.appendChild(icon)
  b.appendChild(el('span', 'br-folder-name', folder.title))
  b.appendChild(el('span', 'br-count', String(lib.folderCount(folder.id))))
  b.title = folder.title
  b.addEventListener('click', () => setFolder(folder.id))
  // §3.3: переименовать — двойной клик по названию
  b.addEventListener('dblclick', ev => {
    ev.preventDefault()
    startFolderRename(b, folder.id)
  })
  // §3.3: удалить — правая кнопка → «Удалить папку»
  b.addEventListener('contextmenu', ev => {
    ev.preventDefault()
    ev.stopPropagation()
    closeMenu()
    openFolderMenu(folder.id, ev.clientX, ev.clientY)
  })
  return b
}

function renderFoldersBeforeTrash(nav) {
  const folders = lib.listFolders()
  const sep = el('div', 'br-nav-sep')
  const head = el('div', 'br-folder-head')
  head.appendChild(el('span', null, 'Папки'))
  const add = el('button', 'br-folder-add', '+')
  add.type = 'button'
  add.title = 'Новая папка'
  add.setAttribute('aria-label', 'Новая папка')
  add.addEventListener('click', ev => {
    ev.stopPropagation()
    addFolder()
  })
  head.appendChild(add)
  nav.appendChild(sep)
  nav.appendChild(head)

  if (!folders.length) {
    const hint = el('div', 'br-folder-empty', 'пока нет папок')
    nav.appendChild(hint)
    return
  }
  const box = el('div', 'br-nav-sub')
  folders.forEach(folder => box.appendChild(folderItem(folder)))
  nav.appendChild(box)
}

function renderSidebar() {
  const nav = document.getElementById('br-nav')
  if (!nav) return
  const st = lib.stats()
  const counts = { all: st.active, recent: st.recent, trash: st.trash }
  nav.innerHTML = ''
  const top = document.createDocumentFragment()
  const isFolderView = state.filter === 'folder'
  ;[SECTIONS.all, SECTIONS.recent].forEach(sec => {
    const b = el('button')
    b.type = 'button'
    b.className = 'br-item' + (state.filter === sec.key ? ' is-active' : '')
    b.dataset.filter = sec.key
    b.setAttribute('aria-current', state.filter === sec.key ? 'page' : 'false')
    const icon = el('span', 'br-item-icon')
    icon.appendChild(svgIcon(sec.key))
    b.appendChild(icon)
    b.appendChild(el('span', 'br-item-label', sec.label))
    b.appendChild(el('span', 'br-count', String(counts[sec.key])))
    b.addEventListener('click', () => setFilter(sec.key))
    top.appendChild(b)
  })
  nav.appendChild(top)
  // 1.10 (§3.2): раздел «Папки» — между «Недавними» и «Корзиной»
  renderFoldersBeforeTrash(nav)
  const sep2 = el('div', 'br-nav-sep')
  nav.appendChild(sep2)
  const sec = SECTIONS.trash
  const b = el('button')
  b.type = 'button'
  b.className = 'br-item' + (state.filter === sec.key ? ' is-active' : '')
  b.dataset.filter = sec.key
  b.setAttribute('aria-current', state.filter === sec.key ? 'page' : 'false')
  const icon = el('span', 'br-item-icon')
  icon.appendChild(svgIcon(sec.key))
  b.appendChild(icon)
  b.appendChild(el('span', 'br-item-label', sec.label))
  b.appendChild(el('span', 'br-count', String(counts[sec.key])))
  b.addEventListener('click', () => setFilter(sec.key))
  nav.appendChild(b)
  if (isFolderView && state.renameFolderId == null) {
    const activeItem = nav.querySelector('.br-folder-item.is-active')
    if (activeItem) activeItem.scrollIntoView({ block: 'nearest' })
  }
  updateNavIndicator()
}

/* 2.32: скользящий янтарный индикатор активного раздела слева.
   Один и тот же узел переносится в конец #br-nav после каждой перерисовки,
   поэтому при смене раздела он плавно едет к новому пункту (transition). */
let navInd = null
function updateNavIndicator() {
  const nav = document.getElementById('br-nav')
  if (!nav) return
  if (!navInd) {
    navInd = el('span', 'br-nav-ind')
    navInd.setAttribute('aria-hidden', 'true')
  }
  if (navInd.parentNode !== nav) nav.appendChild(navInd)
  const active = nav.querySelector('.br-folder-item.is-active') || nav.querySelector('.br-item.is-active')
  if (!active) { navInd.style.opacity = '0'; return }
  const nr = nav.getBoundingClientRect()
  const ar = active.getBoundingClientRect()
  if (!nr.height || !ar.height) { navInd.style.opacity = '0'; return }
  const top = Math.round(ar.top - nr.top + (ar.height - 18) / 2)
  navInd.style.opacity = '1'
  navInd.style.transform = 'translateY(' + top + 'px)'
}

function renderHead(list) {
  const title = document.getElementById('br-title')
  const sub = document.getElementById('br-sub')
  if (state.filter === 'folder') {
    // §3.4: заголовок = название папки, подпись = «N карт»
    const folder = state.folderId ? lib.getFolder(state.folderId) : null
    if (title) title.textContent = folder ? folder.title : 'Без папки'
    if (sub) {
      sub.textContent = state.query && list.length !== currentList().length
        ? 'найдено: ' + pluralMaps(list.length)
        : pluralMaps(list.length)
    }
  } else {
    const sec = SECTIONS[state.filter] || SECTIONS.all
    if (title) title.textContent = sec.title
    if (sub) {
      if (state.filter === 'trash') {
        sub.textContent = list.length
          ? pluralMaps(list.length) + ' · хранятся 30 дней'
          : 'Корзина пуста'
      } else {
        sub.textContent = state.query && list.length !== currentList().length
          ? 'найдено: ' + pluralMaps(list.length)
          : pluralMaps(list.length)
      }
    }
  }
  const viewBtn = document.getElementById('br-view')
  if (viewBtn) {
    viewBtn.dataset.view = state.view
    viewBtn.title = state.view === 'grid' ? 'Показать списком' : 'Показать сеткой'
    viewBtn.setAttribute('aria-label', viewBtn.title)
    viewBtn.classList.toggle('is-list', state.view === 'list')
  }
  const clearBtn = document.getElementById('br-trash-clear')
  if (clearBtn) clearBtn.hidden = !(state.filter === 'trash' && lib.listTrash().length > 0)
}

function cardEl(map) {
  const card = el('div', 'br-card')
  card.dataset.id = map.id
  if (map.folderId) card.dataset.folderId = map.folderId
  card.tabIndex = 0
  card.setAttribute('role', 'button')
  const trash = !!map.deleted
  const name = map.title || 'Без названия'
  card.setAttribute('aria-label', name + ' — ' + (trash ? trashCaption(map) : formatDate(map.updated)))
  card.title = name

  const thumb = el('div', 'br-thumb')
  const canvas = document.createElement('canvas')
  thumb.appendChild(canvas)
  card.appendChild(thumb)

  card.appendChild(el('div', 'br-name', name))
  card.appendChild(el('div', 'br-date', trash ? trashCaption(map) : formatDate(map.updated)))

  if (trash) {
    const acts = el('div', 'br-trash-acts')
    const restore = el('button', 'br-mini', 'Восстановить')
    restore.type = 'button'
    restore.addEventListener('click', ev => {
      ev.stopPropagation()
      act('restore', map.id)
    })
    const purge = el('button', 'br-mini is-danger', 'Удалить навсегда')
    purge.type = 'button'
    purge.addEventListener('click', ev => {
      ev.stopPropagation()
      act('purge', map.id)
    })
    acts.append(restore, purge)
    card.appendChild(acts)
  } else {
    const more = el('button', 'br-more', '…')
    more.type = 'button'
    more.title = 'Ещё'
    more.setAttribute('aria-label', 'Действия с картой «' + name + '»')
    more.addEventListener('click', ev => {
      ev.stopPropagation()
      toggleMenu(map.id, more)
    })
    card.appendChild(more)
  }

  card.addEventListener('click', ev => {
    if (ev.target.closest('button')) return
    if (trash) return // из корзины в редактор не входим — только «Восстановить»
    open(map.id)
  })
  card.addEventListener('dblclick', ev => {
    ev.preventDefault()
    if (!trash) startRename(card, map.id)
  })
  if (!trash) {
    // §3.3: правый клик на карточке → «Переместить в…»
    card.addEventListener('contextmenu', ev => {
      ev.preventDefault()
      ev.stopPropagation()
      closeMenu()
      openCardMenu(map.id, ev.clientX, ev.clientY)
    })
  }
  card.addEventListener('keydown', ev => {
    if (ev.target !== card) return
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      if (!trash) open(map.id)
    } else if (ev.key === 'F2' && !trash) {
      ev.preventDefault()
      startRename(card, map.id)
    }
  })
  return card
}

function rowEl(map) {
  const row = el('div', 'br-row')
  row.dataset.id = map.id
  if (map.folderId) row.dataset.folderId = map.folderId
  row.tabIndex = 0
  row.setAttribute('role', 'button')
  const trash = !!map.deleted
  const name = map.title || 'Без названия'
  row.title = name

  const icon = el('span', 'br-row-icon')
  const cv = document.createElement('canvas')
  // в списке — та же миниатюра, поскольку §5 требует её у карточки карты;
  // маленький canvas 40×24 держит силуэт читаемым
  cv.width = 40
  cv.height = 24
  icon.appendChild(cv)
  row.appendChild(icon)
  row.appendChild(el('span', 'br-row-name', name))
  row.appendChild(el('span', 'br-row-date', trash ? trashCaption(map) : formatDate(map.updated)))

  if (trash) {
    const act1 = el('button', 'br-mini', 'Восстановить')
    act1.type = 'button'
    act1.addEventListener('click', ev => {
      ev.stopPropagation()
      act('restore', map.id)
    })
    const act2 = el('button', 'br-mini is-danger', 'Удалить навсегда')
    act2.type = 'button'
    act2.addEventListener('click', ev => {
      ev.stopPropagation()
      act('purge', map.id)
    })
    row.append(act1, act2)
  } else {
    const more = el('button', 'br-more', '…')
    more.type = 'button'
    more.title = 'Ещё'
    more.addEventListener('click', ev => {
      ev.stopPropagation()
      toggleMenu(map.id, more)
    })
    row.appendChild(more)
  }

  row.addEventListener('click', ev => {
    if (ev.target.closest('button') || ev.target.closest('canvas')) return
    if (!trash) open(map.id)
  })
  row.addEventListener('dblclick', ev => {
    ev.preventDefault()
    if (!trash) startRename(row, map.id)
  })
  if (!trash) {
    row.addEventListener('contextmenu', ev => {
      ev.preventDefault()
      ev.stopPropagation()
      closeMenu()
      openCardMenu(map.id, ev.clientX, ev.clientY)
    })
  }
  row.addEventListener('keydown', ev => {
    if (ev.target !== row) return
    if ((ev.key === 'Enter' || ev.key === ' ') && !trash) {
      ev.preventDefault()
      open(map.id)
    }
  })
  return row
}

function emptyState(title, sub, withButton) {
  const box = el('div', 'br-empty')
  box.appendChild(el('div', 'br-empty-title', title))
  if (sub) box.appendChild(el('div', 'br-empty-sub', sub))
  if (withButton) {
    const b = el('button', 'br-empty-btn', 'Создать карту')
    b.type = 'button'
    b.addEventListener('click', () => act('create'))
    box.appendChild(b)
  }
  return box
}

function renderGrid(list) {
  const grid = document.getElementById('br-grid')
  if (!grid) return
  closeMenu()
  grid.innerHTML = ''
  grid.className = 'br-grid' + (state.view === 'list' ? ' is-list' : '')
  grid.dataset.filter = state.filter

  if (state.filter === 'folder') {
    // §3.3–§3.4: папка создана / опустела / ещё нет карт.
    // 2.19 (№ 6): «пусто» рисуем ТОЛЬКО когда карт нет — иначе идём к общей
    // отрисовке карточек ниже (раньше ветка всегда возвращалась и прятала карты).
    const folder = state.folderId ? lib.getFolder(state.folderId) : null
    if (!list.length) {
      if (!state.query) {
        const b = el('button', 'br-empty-btn', 'Создать карту здесь')
        b.type = 'button'
        b.addEventListener('click', () => act('create'))
        const box = el('div', 'br-empty')
        box.appendChild(el('div', 'br-empty-title', 'В папке пока пусто.'))
        box.appendChild(el('div', 'br-empty-sub',
          'Карта появится в папке «' + ((folder && folder.title) || 'Без папки') +
          '». Перенести существующую — правая кнопка на карточке → «Переместить в…».'))
        box.appendChild(b)
        grid.appendChild(box)
      } else {
        grid.appendChild(emptyState('Ничего не найдено.', 'Поиск идёт по названию и по темам внутри.', false))
      }
      return
    }
  }

  if (!list.length) {
    const hasAny = lib.stats().active > 0 || lib.stats().trash > 0
    if (state.query) {
      grid.appendChild(emptyState('Ничего не найдено.', 'Попробуйте другое слово — поиск идёт по названию и по темам внутри.', false))
    } else if (state.filter === 'trash') {
      grid.appendChild(emptyState('Корзина пуста.', 'Удалённые карты лежат здесь 30 дней — их можно вернуть.', false))
    } else if (state.filter === 'recent' || hasAny) {
      grid.appendChild(emptyState('Здесь пока пусто.', 'Карты, открытые за последнее время, появятся в этом разделе.', false))
    } else {
      // §4.6
      grid.appendChild(emptyState('Пока нет карт.', 'Создайте первую карту — она появится здесь.', true))
    }
    return
  }

  const frag = document.createDocumentFragment()
  list.forEach(map => {
    const node = state.view === 'list' ? rowEl(map) : cardEl(map)
    // 1.9: дата создания карты нужна меню (удалённая -1 с назад «сегодня»)
    frag.appendChild(node)
  })
  grid.appendChild(frag)

  // миниатюры — ПОСЛЕ вставки: у canvas уже есть размер (184×92 или 40×24)
  paintThumbs(grid, list)
}

/* 2.16 (ПЛАН-v2.16 §2): в файловом режиме в индексе library.json нет data —
   renderThumb(canvas, map.data) получал undefined и рисовал пустоту
   (замерено: 0 непрозрачных пикселей). Перед рисованием читаем карту с диска
   (library.js кладёт её в dataCache) и рисуем по очереди: 20+ карт не должны
   блокировать обзор одним заходом. Canvas, успевший уйти из DOM после
   перерисовки сетки, пропускаем. */
async function paintThumbs(grid, list) {
  for (const map of list) {
    const node = grid.querySelector('[data-id="' + String(map.id).replace(/["\\]/g, '\\$&') + '"]')
    const canvas = node && node.querySelector('canvas')
    if (!canvas) continue
    let data = map.data
    if (!data) {
      try {
        await lib.preloadMap(map.id)
        data = lib.load(map.id)
      } catch (err) {
        state.errors.push('thumb ' + map.id + ': ' + err.message)
        continue
      }
    }
    if (!data || !canvas.isConnected) continue
    try {
      renderThumb(canvas, data)
    } catch (err) {
      state.errors.push('thumb ' + map.id + ': ' + err.message)
    }
    // отдаём кадр — длинный список рисуется порциями, без белого экрана
    await new Promise(r => setTimeout(r, 0))
  }
}

/** Полная перерисовка экрана обзора. */
export function render() {
  const r = root()
  if (!r) return
  const raw = currentList()
  const list = state.query ? raw.filter(m => matches(m, state.query)) : raw
  renderSidebar()
  renderHead(list)
  renderGrid(list)
}

/* ── действия ──────────────────────────────────────── */

function setFilter(key) {
  if (!SECTIONS[key]) return
  state.filter = key
  state.folderId = null
  state.query = ''
  state.renameFolderId = null
  const input = document.getElementById('br-search')
  if (input) input.value = ''
  try {
    localStorage.setItem(FILTER_KEY, key)
  } catch (_) {}
  render()
}

/* 1.10 (§3.3): открыть папку. null — «Без папки». */
function setFolder(id) {
  state.filter = 'folder'
  state.folderId = id || null
  state.query = ''
  state.renameFolderId = null
  const input = document.getElementById('br-search')
  if (input) input.value = ''
  try {
    localStorage.setItem(FILTER_KEY, id ? 'folder:' + id : 'folder:')
  } catch (_) {}
  render()
}

/* + Новая папка: создаём и сразу в переименование (§3.3). */
function addFolder() {
  try {
    const folder = lib.createFolder('Новая папка')
    state.filter = 'folder'
    state.folderId = folder.id
    state.query = ''
    state.renameFolderId = folder.id
    try {
      localStorage.setItem(FILTER_KEY, 'folder:' + folder.id)
    } catch (_) {}
    render()
    const item = document.querySelector('#br-nav .br-folder-item[data-folder-id="' + folder.id + '"]')
    if (item) startFolderRename(item, folder.id)
  } catch (err) {
    state.errors.push('addFolder: ' + err.message)
  }
}

/* Переименование папки на месте: двойной клик по названию. */
function startFolderRename(item, id) {
  const folder = lib.getFolder(id)
  const nameEl = item && item.querySelector('.br-folder-name')
  if (!folder || !nameEl || item.querySelector('.br-folder-input')) return
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'br-folder-input'
  input.value = folder.title || ''
  input.maxLength = 64
  input.setAttribute('aria-label', 'Название папки')
  nameEl.replaceWith(input)
  input.focus()
  input.select()
  let done = false
  const commit = ok => {
    if (done) return
    done = true
    state.renameFolderId = null
    const v = input.value
    if (ok && v.trim() && v.trim() !== folder.title) {
      lib.renameFolder(id, v)
      if (typeof state.handlers.onChanged === 'function') state.handlers.onChanged('folderRename', id)
      render()
    } else {
      // пустой ввод — и папки, и карты остаются как были
      render()
    }
  }
  input.addEventListener('keydown', ev => {
    ev.stopPropagation()
    if (ev.key === 'Enter') commit(true)
    else if (ev.key === 'Escape') commit(false)
  })
  input.addEventListener('blur', () => commit(true))
  input.addEventListener('click', ev => ev.stopPropagation())
  input.addEventListener('dblclick', ev => ev.stopPropagation())
}

export function setView(v) {
  state.view = v === 'list' ? 'list' : 'grid'
  try {
    localStorage.setItem(VIEW_KEY, state.view)
  } catch (_) {}
  render()
}

function toggleView() {
  setView(state.view === 'grid' ? 'list' : 'grid')
}

function act(kind, id, arg) {
  const h = state.handlers
  try {
    if (kind === 'create') {
      if (typeof h.onCreate === 'function') h.onCreate()
      return
    }
    if (kind === 'open') {
      open(id)
      return
    }
    if (kind === 'restore') {
      lib.restore(id)
      if (typeof h.onChanged === 'function') h.onChanged('restore', id)
      render()
      return
    }
    if (kind === 'purge') {
      const map = lib.get(id)
      const name = map ? map.title : 'карта'
      if (!window.confirm('Удалить «' + name + '» навсегда? Это необратимо.')) return
      lib.purge(id)
      if (typeof h.onChanged === 'function') h.onChanged('purge', id)
      render()
      return
    }
    if (kind === 'purgeAll') {
      if (!window.confirm('Очистить корзину? Все карты в ней удалятся навсегда.')) return
      lib.purgeAll()
      if (typeof h.onChanged === 'function') h.onChanged('purgeAll')
      render()
      return
    }
    if (kind === 'remove') {
      if (!window.confirm('Удалить карту «' + arg + '»? Она отправится в корзину и хранится 30 дней.')) return
      lib.remove(id)
      if (typeof h.onChanged === 'function') h.onChanged('remove', id)
      render()
      return
    }
    if (kind === 'rename') {
      lib.rename(id, arg)
      if (typeof h.onChanged === 'function') h.onChanged('rename', id)
      /* 2.22 (F1): имя карты и имя листа независимы. Переименование карты
         в обзоре больше не трогает заголовок активного листа — library.save()
         не перезаписывает map.title именем листа. */
      render()
      return
    }
  } catch (err) {
    state.errors.push(kind + ': ' + err.message)
  }
}


/* ── 2.18: меню шаблонов у «✎» (ПЛАН-v2.18 §6) ─────── */

function placeTemplates(menu, btn) {
  const r = btn ? btn.getBoundingClientRect() : null
  const vw = window.innerWidth
  menu.style.top = (r ? Math.round(r.bottom + 8) : 64) + 'px'
  const w = menu.offsetWidth || 230
  const left = r ? Math.round(r.right - w) : vw - w - 16
  menu.style.left = Math.max(8, Math.min(vw - w - 8, left)) + 'px'
}

function closeTemplatesMenu() {
  const m = document.getElementById('br-templates')
  if (m) m.remove()
  state.templatesOpen = false
  document.removeEventListener('pointerdown', onTplOutside, true)
  document.removeEventListener('keydown', onTplEsc, true)
}

function onTplOutside(ev) {
  const m = document.getElementById('br-templates')
  if (m && m.contains(ev.target)) return
  const btn = document.getElementById('br-new')
  if (btn && btn.contains(ev.target)) return
  closeTemplatesMenu()
}

function onTplEsc(ev) {
  if (ev.key === 'Escape') {
    ev.stopPropagation()
    closeTemplatesMenu()
  }
}

export function openTemplatesMenu() {
  const existing = document.getElementById('br-templates')
  if (existing) { closeTemplatesMenu(); return null }
  const btn = document.getElementById('br-new')
  const menu = el('div', 'br-menu br-templates')
  menu.id = 'br-templates'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', 'Шаблон карты')
  TEMPLATES.forEach(tpl => {
    const b = el('button', 'br-menu-item br-tpl-item')
    b.type = 'button'
    b.setAttribute('role', 'menuitem')
    b.dataset.template = tpl.id
    b.appendChild(el('span', 'br-tpl-title', tpl.menuTitle || tpl.title))
    if (tpl.hint) b.appendChild(el('span', 'br-tpl-hint', tpl.hint))
    b.addEventListener('click', ev => {
      ev.stopPropagation()
      closeTemplatesMenu()
      createFromTemplate(tpl)
    })
    menu.appendChild(b)
  })
  document.body.appendChild(menu)
  state.templatesOpen = true
  placeTemplates(menu, btn)
  setTimeout(() => {
    if (!state.templatesOpen) return
    document.addEventListener('pointerdown', onTplOutside, true)
    document.addEventListener('keydown', onTplEsc, true)
  }, 0)
  return menu
}

/** Новая карта из шаблона: lib.create(title, { data }) → открыть карту. */
export function createFromTemplate(tpl, title) {
  try {
    const scheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
    const data = templateData(tpl, scheme)
    const map = lib.create(title || tpl.title, { data, folderId: currentFolderId() })
    if (typeof state.handlers.onChanged === 'function') state.handlers.onChanged('create', map.id)
    render()
    open(map.id)
    return map
  } catch (err) {
    state.errors.push('template: ' + err.message)
    return null
  }
}

export function closeTemplates() {
  closeTemplatesMenu()
}

export function templates() {
  return TEMPLATES.map(t => ({ id: t.id, title: t.title, hint: t.hint, nodes: countTemplateNodes(t.tree) }))
}

function countTemplateNodes(tree) {
  let n = 0
  const walk = t => { if (!t) return; n++; (t.children || []).forEach(walk) }
  walk(tree)
  return n
}

export function open(id) {
  if (typeof state.handlers.onOpen === 'function') state.handlers.onOpen(id)
  else location.hash = '#/map/' + encodeURIComponent(id)
}

/* ── меню «…» / правая кнопка ─────────────────────── */

function closeMenu() {
  const m = document.getElementById('br-menu')
  if (m) m.remove()
  document.querySelectorAll('.br-menu.is-sub').forEach(n => n.remove())
  state.openMenu = null
  document.removeEventListener('pointerdown', onOutside, true)
  document.removeEventListener('keydown', onEsc, true)
}

/* Меню у точки (x, y) — для правого клика по карточке. */
function menuAt(x, y) {
  const menu = el('div', 'br-menu br-menu-cursor')
  menu.id = 'br-menu'
  menu.setAttribute('role', 'menu')
  menu.style.visibility = 'hidden'
  document.body.appendChild(menu)
  placeAt(menu, x, y)
  return menu
}

function placeAt(menu, x, y) {
  menu.style.left = '0px'
  menu.style.top = '0px'
  menu.style.visibility = 'visible'
  const mw = menu.offsetWidth || 0
  const mh = menu.offsetHeight || 0
  const vx = window.innerWidth
  const vy = window.innerHeight
  menu.style.left = Math.max(8, Math.min(vx - (mw || 8) - 8, x)) + 'px'
  menu.style.top = Math.max(8, Math.min(vy - mh - 8, y)) + 'px'
}

function menuItem(menu, label, cls, fn, extra) {
  const b = el('button', 'br-menu-item' + (cls ? ' ' + cls : ''), label)
  b.type = 'button'
  b.setAttribute('role', 'menuitem')
  b.addEventListener('click', ev => {
    ev.stopPropagation()
    if (fn) fn()
    else closeMenu()
  })
  if (extra && extra.disabled) b.disabled = true
  menu.appendChild(b)
  return b
}

function armMenuDismiss() {
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true)
    document.addEventListener('keydown', onEsc, true)
  }, 0)
}

/* «Переместить в…» → список папок + «Без папки» (§3.3). */
function addMoveSubmenu(menu, map) {
  const groups = menu.querySelectorAll('.br-menu-item')
  const label = el('button', 'br-menu-item', 'Переместить в…')
  label.type = 'button'
  label.setAttribute('role', 'menuitem')
  label.setAttribute('aria-haspopup', 'menu')
  const arrow = el('span', 'br-menu-check', '›')
  label.appendChild(arrow)
  let sub = null
  const openSub = () => {
    if (sub) return
    sub = el('div', 'br-menu br-menu-sub is-sub')
    sub.setAttribute('role', 'menu')
    const row = (title, id, current) => {
      const b = el('button', 'br-menu-item', title)
      b.type = 'button'
      b.dataset.moveTo = id == null ? '' : id
      b.setAttribute('role', 'menuitemradio')
      b.setAttribute('aria-checked', String(!!current))
      b.addEventListener('click', ev => {
        ev.stopPropagation()
        moveMap(map.id, id)
      })
      if (current) b.appendChild(el('span', 'br-menu-check', '✓'))
      sub.appendChild(b)
    }
    row('Без папки', null, !map.folderId)
    const folders = lib.listFolders()
    folders.forEach(f => row(f.title, f.id, map.folderId === f.id))
    if (!folders.length) {
      const hint = el('div', 'br-folder-empty', 'папок ещё нет')
      sub.appendChild(hint)
    }
    const create = el('button', 'br-menu-item', '+ Новая папка…')
    create.type = 'button'
    create.dataset.moveNew = '1'
    create.addEventListener('click', ev => {
      ev.stopPropagation()
      const folder = lib.createFolder('Новая папка')
      lib.moveToFolder(map.id, folder.id)
      closeMenu()
      if (typeof state.handlers.onChanged === 'function') state.handlers.onChanged('move', map.id)
      render()
      const item = document.querySelector('#br-nav .br-folder-item[data-folder-id="' + folder.id + '"]')
      if (item) startFolderRename(item, folder.id)
    })
    sub.appendChild(el('div', 'br-nav-sep'))
    sub.appendChild(create)
    label.after(sub)
    placeAt(menu, parseInt(menu.style.left, 10) || 0, parseInt(menu.style.top, 10) || 0)
  }
  label.addEventListener('mouseenter', openSub)
  label.addEventListener('click', ev => {
    ev.stopPropagation()
    openSub()
  })
  menu.insertBefore(label, groups.length ? groups[groups.length - 1] : null)
}

function moveMap(mapId, folderId) {
  lib.moveToFolder(mapId, folderId)
  if (typeof state.handlers.onChanged === 'function') state.handlers.onChanged('move', mapId)
  closeMenu()
  render()
}

/* Меню карточки: «…» (по кнопке) и правая кнопка (у курсора). */
function openCardMenu(id, x, y) {
  const map = lib.get(id)
  if (!map) return
  const menu = menuAt(x, y)
  menuItem(menu, 'Открыть', '', () => { closeMenu(); open(id) })
  menuItem(menu, 'Переименовать', '', () => {
    closeMenu()
    const node = document.querySelector('#br-grid [data-id="' + id + '"]')
    if (node) startRename(node, id)
  })
  addMoveSubmenu(menu, map)
  /* 2.22 (P2): история версий — локальные снапшоты карты */
  menuItem(menu, 'История версий…', '', () => {
    closeMenu()
    openHistoryDialog(id)
  })
  menuItem(menu, 'Дублировать', '', () => {
    const data = lib.load(id)
    const copy = lib.create((map.title || 'Карта') + ' (копия)', { data, folderId: map.folderId })
    lib.rename(copy.id, (map.title || 'Карта') + ' (копия)')
    closeMenu()
    render()
  })
  /* 3.1.1: карта целиком (все листы) — в буфер «Скопировать как лист».
     Вставить можно в другой карте: меню листа → «Вставить из карты «X»». */
  menuItem(menu, 'Скопировать как лист', '', async () => {
    closeMenu()
    const res = await mapTransfer.copyMapAsSheets(id)
    if (!res) {
      toast('Не удалось скопировать карту')
      return
    }
    toast(
      'Скопировано: «' + res.title + '» — ' + res.count + ' ' + res.word +
      '. В другой карте: меню листа → «Вставить из карты «' + res.title + '»»'
    )
  })
  menuItem(menu, 'Удалить', 'is-danger', () => { closeMenu(); act('remove', id, map.title) })
  placeAt(menu, x, y)
  state.openMenu = id
  armMenuDismiss()
}

/* Меню папки (§3.3): «Переименовать», «Удалить папку». */
function openFolderMenu(id, x, y) {
  const folder = lib.getFolder(id)
  if (!folder) return
  const menu = menuAt(x, y)
  menuItem(menu, 'Открыть', '', () => { closeMenu(); setFolder(id) })
  menuItem(menu, 'Переименовать', '', () => {
    closeMenu()
    const item = document.querySelector('#br-nav .br-folder-item[data-folder-id="' + id + '"]')
    if (item) startFolderRename(item, id)
  })
  menuItem(menu, 'Удалить папку', 'is-danger', () => {
    const n = lib.folderCount(id)
    closeMenu()
    if (!window.confirm('Удалить папку «' + folder.title + '»? ' +
      (n ? 'Карты (' + n + ') останутся — переедут в «Без папки».' : 'Папка пуста.'))) return
    lib.removeFolder(id)
    if (state.filter === 'folder' && state.folderId === id) {
      state.filter = 'all'
      state.folderId = null
    }
    if (typeof state.handlers.onChanged === 'function') state.handlers.onChanged('folderRemove', id)
    render()
  })
  placeAt(menu, x, y)
  state.openMenu = 'folder:' + id
  armMenuDismiss()
}

function toggleMenu(id, anchor) {
  if (state.openMenu === id) {
    closeMenu()
    return
  }
  closeMenu()
  const r = anchor.getBoundingClientRect()
  openCardMenu(id, r.right - 8, r.bottom + 6)
}

function onOutside(ev) {
  const m = document.getElementById('br-menu')
  if (m && !m.contains(ev.target)) closeMenu()
}

function onEsc(ev) {
  if (ev.key === 'Escape') closeMenu()
}

/* ── переименование на месте ───────────────────────── */

function startRename(node, id) {
  const map = lib.get(id)
  if (!map) return
  const nameEl = node.querySelector('.br-name, .br-row-name')
  if (!nameEl) return
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'br-rename'
  input.value = map.title || ''
  input.maxLength = 64
  input.setAttribute('aria-label', 'Название карты')
  nameEl.replaceWith(input)
  input.focus()
  input.select()
  let done = false
  const commit = ok => {
    if (done) return
    done = true
    const v = input.value
    if (ok && v.trim() && v.trim() !== map.title) act('rename', id, v)
    else render()
  }
  input.addEventListener('keydown', ev => {
    ev.stopPropagation()
    if (ev.key === 'Enter') commit(true)
    else if (ev.key === 'Escape') commit(false)
  })
  input.addEventListener('blur', () => commit(true))
  input.addEventListener('click', ev => ev.stopPropagation())
}

/* ── вход/выход экрана ─────────────────────────────── */

export function setVisible(on) {
  const r = root()
  const ed = document.getElementById('editor')
  if (r) r.hidden = !on
  // при уходе в редактор сворачиваем открытое меню, чтобы оно не лежало поверх
  if (!on) closeMenu()
  document.documentElement.classList.toggle('browser-mode', !!on)
  if (on) {
    // §3.4: корзина чистится при открытии обзора
    try {
      lib.purgeExpired()
    } catch (err) {
      state.errors.push('purgeExpired: ' + err.message)
    }
    // движок мерил #map, пока тот был hidden — после возврата размеры те же, 0 правок
    render()
  }
  return !!ed
}

export function isVisible() {
  const r = root()
  return !!r && !r.hidden
}

export function currentFilter() {
  return state.filter
}

/**
 * Инициализация: разметку рисуем здесь, обработчики — один раз.
 * handlers: { onCreate(), onOpen(id), onChanged(kind, id) }
 */
export function init(handlers = {}) {
  state.handlers = handlers || {}
  if (state.initialized) return api
  state.initialized = true

  try {
    const v = localStorage.getItem(VIEW_KEY)
    if (v === 'list' || v === 'grid') state.view = v
    const f = localStorage.getItem(FILTER_KEY)
    if (f && SECTIONS[f]) {
      state.filter = f
    } else if (f && f.startsWith('folder:')) {
      // 1.10: папка из прошлого раза — только если она ещё есть
      const id = f.slice(7)
      if (id && lib.getFolder(id)) {
        state.filter = 'folder'
        state.folderId = id
      }
    }
  } catch (_) {}

  build()

  // 2.10: панель из прошлого запуска. Здесь, а не в build(): build()
  // выходит рано, когда каркас уже есть в index.html.
  setPanelCollapsed(loadPanelState(), false)

  // §4.5: живой поиск, без кнопки
  const search = document.getElementById('br-search')
  if (search) {
    search.addEventListener('input', () => {
      state.query = search.value.trim()
      render()
    })
    search.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') {
        search.value = ''
        state.query = ''
        render()
      }
      ev.stopPropagation()
    })
  }
  const bNew = document.getElementById('br-new')
  if (bNew) bNew.addEventListener('click', ev => {
    ev.preventDefault()
    ev.stopPropagation()
    openTemplatesMenu()
  })
  const bView = document.getElementById('br-view')
  if (bView) bView.addEventListener('click', toggleView)
  const bClear = document.getElementById('br-trash-clear')
  if (bClear) bClear.addEventListener('click', () => act('purgeAll'))
  const bFolder = document.getElementById('br-folder')
  if (bFolder) bFolder.addEventListener('click', () => addFolder())

  // Ctrl/⌘+N — новая карта (в обзоре; в редакторе эта клавиша у Electron-меню)
  window.addEventListener('keydown', ev => {
    if (!isVisible()) return
    // 2.10: ⌘\ — свернуть/развернуть левую панель (как в Finder). ev.key === '\\',
    // поэтому сверяем по ev.code ('Backslash'): раскладка не влияет.
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.code === 'Backslash') {
      const t0 = ev.target
      const typing = t0 && (t0.tagName === 'INPUT' || t0.tagName === 'TEXTAREA' || t0.isContentEditable)
      if (!typing) {
        ev.preventDefault()
        togglePanel()
        return
      }
    }
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return
    const t = ev.target
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
    if (ev.code === 'KeyN') {
      ev.preventDefault()
      act('create')
    }
  })

  hookSyncRefresh()

  return api
}

/* ── 2.10: левая панель обзора ─────────────────────── */

/**
 * Поставить состояние панели. save=false — не писать в localStorage
 * (вызов восстановления при старте).
 */
export function setPanelCollapsed(collapsed, save = true) {
  const r = root()
  state.panelCollapsed = !!collapsed
  if (r) r.classList.toggle('is-panel-collapsed', state.panelCollapsed)
  const collapse = document.getElementById('br-panel')
  if (collapse) {
    const title = state.panelCollapsed ? 'Развернуть панель' : 'Свернуть панель'
    collapse.title = title
    collapse.setAttribute('aria-label', title)
  }
  const restore = document.getElementById('br-panel-restore')
  if (restore) {
    const title = state.panelCollapsed ? 'Показать панель (⌘\\)' : 'Показать панель'
    restore.title = title
    restore.setAttribute('aria-label', title)
  }
  if (save) {
    try {
      localStorage.setItem(PANEL_KEY, state.panelCollapsed ? 'collapsed' : 'open')
    } catch (_) {}
  }
  return state.panelCollapsed
}

export function togglePanel() {
  return setPanelCollapsed(!state.panelCollapsed)
}

/** Состояние из прошлого запуска; по умолчанию — развёрнута. */
function loadPanelState() {
  try {
    return localStorage.getItem(PANEL_KEY) === 'collapsed'
  } catch (_) {
    return false
  }
}

/* ── разметка (§4.1) ───────────────────────────────── */

function build() {
  const r = root()
  if (!r) return
  // Разметка каркаса — в index.html (§4.1). Собираем сами только если её нет.
  if (!r.querySelector('.br-sidebar') || !r.querySelector('.br-main')) {
    r.innerHTML = ''
    r.appendChild(el('aside', 'br-sidebar'))
    r.appendChild(el('main', 'br-main'))
  }
  const side = r.querySelector('.br-sidebar')
  const main = r.querySelector('.br-main')

  if (!side.querySelector('.br-brand')) {
    const logo = el('div', 'br-brand')
    const mark = el('span', 'br-brand-mark', '')
    mark.innerHTML = BRAND_MARK_SVG
    logo.appendChild(mark)
    logo.appendChild(el('span', 'br-brand-name', 'MindSheet'))
    const nav = side.querySelector('.br-nav')
    if (nav) side.insertBefore(logo, nav)
    else side.appendChild(logo)
  }
  // кнопка «свернуть панель» — в br-top (добавляется один раз)
  const top = side.querySelector('.br-top')
  if (top && !top.querySelector('#br-panel')) {
    const collapse = el('button', 'br-panel-btn', '◧')
    collapse.type = 'button'
    collapse.id = 'br-panel'
    collapse.title = 'Свернуть панель'
    collapse.setAttribute('aria-label', 'Свернуть панель')
    collapse.addEventListener('click', () => {
      setPanelCollapsed(!state.panelCollapsed)
    })
    top.appendChild(collapse)
  }

  // Каркас есть, но без навигации (блок выше собрал пустые aside/main) — дорисовать
  const nav = side.querySelector('.br-nav')
  if (nav) return buildShell(r, side)
  const n = el('nav', 'br-nav')
  n.id = 'br-nav'
  n.setAttribute('aria-label', 'Разделы карт')
  side.appendChild(n)

  const foot = el('div', 'br-side-foot')
  const folder = el('button', 'br-folder', 'Новая папка')
  folder.type = 'button'
  folder.id = 'br-folder'
  foot.appendChild(folder)
  side.appendChild(foot)

  const head = el('header', 'br-head')
  const titles = el('div', 'br-head-titles')
  const h1 = el('h1', null, 'Все карты')
  h1.id = 'br-title'
  const sub = el('p', null, '')
  sub.id = 'br-sub'
  titles.append(h1, sub)
  head.appendChild(titles)

  const tools = el('div', 'br-tools')
  const clear = el('button', 'br-text-btn', 'Очистить корзину')
  clear.type = 'button'
  clear.id = 'br-trash-clear'
  clear.hidden = true
  const bNew = el('button', 'br-tool-btn', '✎')
  bNew.type = 'button'
  bNew.id = 'br-new'
  bNew.title = 'Новая карта'
  bNew.setAttribute('aria-label', 'Новая карта')
  const bView = el('button', 'br-tool-btn', '▦')
  bView.type = 'button'
  bView.id = 'br-view'
  bView.title = 'Показать списком'
  bView.setAttribute('aria-label', 'Показать списком')
  const search = document.createElement('input')
  search.type = 'search'
  search.id = 'br-search'
  search.className = 'br-search'
  search.placeholder = 'Поиск'
  search.autocomplete = 'off'
  search.spellcheck = false
  search.setAttribute('aria-label', 'Поиск по картам')
  tools.append(clear, bNew, bView, search)
  head.appendChild(tools)
  main.appendChild(head)

  const grid = el('div', 'br-grid')
  grid.id = 'br-grid'
  main.appendChild(grid)
  buildShell(r, side)
}

/**
 * 2.10: возврат панели и зона у края. Отдельно от build(): build() выходит
 * рано, когда каркас уже есть в index.html (так всегда в приложении).
 */
function buildShell(r, side) {
  // возврат панели — ПРЯМО В #browser, вне .br-sidebar:
  // раньше кнопка жила в .br-top внутри панели и уезжала вместе с ней
  if (!r.querySelector('#br-panel-restore')) {
    const restore = el('button', 'br-restore-btn', '◧')
    restore.type = 'button'
    restore.id = 'br-panel-restore'
    restore.title = 'Показать панель (⌘\\)'
    restore.setAttribute('aria-label', 'Показать панель')
    restore.addEventListener('click', () => setPanelCollapsed(false))
    r.appendChild(restore)
  }

  // зона 8 px у левого края — «покажи панель» без поиска кнопки
  if (!r.querySelector('.br-edge-zone')) {
    const edge = el('div', 'br-edge-zone')
    edge.setAttribute('aria-hidden', 'true')
    const arm = () => {
      if (!state.panelCollapsed) return
      clearTimeout(state.edgeTimer)
      state.edgeTimer = setTimeout(() => {
        if (state.panelCollapsed) setPanelCollapsed(false)
      }, EDGE_DELAY)
    }
    const disarm = () => clearTimeout(state.edgeTimer)
    // pointerenter/mouseenter дублируем: Chromium выводит pointer-событие из
    // mouse-события и наоборот, второй вызов просто перезапускает тот же таймер.
    edge.addEventListener('pointerenter', arm)
    edge.addEventListener('mouseenter', arm)
    edge.addEventListener('pointerleave', disarm)
    edge.addEventListener('mouseleave', disarm)
    r.appendChild(edge)
  }
}

/** Карта из «✎» создаётся в открытой папке (1.10 §3.3). */
export function currentFolderId() {
  return state.filter === 'folder' ? (state.folderId || null) : null
}

const api = {
  SECTIONS,
  render,
  init,
  open,
  setVisible,
  isVisible,
  setFilter,
  setFolder,
  setView,
  currentFilter,
  currentFolderId,
  addFolder,
  formatDate,
  trashCaption,
  setPanelCollapsed,
  togglePanel,
  isPanelCollapsed: () => state.panelCollapsed,
  errors: () => state.errors.slice(),
  state: () => ({ filter: state.filter, folderId: state.folderId, view: state.view, query: state.query }),
  openTemplatesMenu,
  createFromTemplate,
  closeTemplates,
  templates
}

export default api