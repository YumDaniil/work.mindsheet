// MindSheet v1.3.2 — окно настроек на ⌘, (ПЛАН-v1.3.2 §5).
//
// Это модальный слой ВНУТРИ окна страницы (~/.settings), не новое окно Electron:
//   #settings (position:fixed, inset:0, z-index:100)
//   ├ .settings-scrim          — клик закрывает
//   └ .settings-card           — w720, вкладки слева, панель справа
//        ├ .settings-head     — «Настройки» + ✕
//        ├ .settings-body     — nav.settings-tabs | div.settings-pane
//        └ .settings-foot     — «Сбросить…» | «Готово»
//
// Вкладки (§5.2): Тема · Раскладка/Вид · Плагины · Файлы · О программе.
//   Тема        — светлая/тёмная/системная (сегмент с ☀/🌙/🖥, SVG-иконки)
//   Раскладка   — размер шрифта, толщина линий, направление веток, отступ
//   Плагины     — выключатели (скрывают UI, инстанс не уничтожается, R7)
//   Файлы       — ИМПОРТ и ЭКСПОРТ (перенесены из шапки/меню)
//   О программе — версия, горячие клавиши
//
// Всё применяется сразу и пишется в localStorage['mindsheet.settings']
// через settings-state.js. Открытие: ⌘, (ui.js → toggleSettings),
// кнопка ⚙ в доке, пункт меню Electron (page-bridge → window.__settings.open()).

import {
  DEFAULTS, FONT_SCALES, LINE_SCALES,
  load, save, applyTheme, applyUiFlags
} from './settings-state.js'
import { renderFormatPane, bindFormatPane, syncFormatPane } from './format-settings.js'


/* 1.13 (§4.2): разделы — иконки без подписей. Текст остаётся в title/aria-label.
   Штрих 1.7, цвет — currentColor, чтобы работали обе темы. */
const ICON = (paths) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>'

/* 2.32: знак MindSheet - как на сайте (site/index.html .brand-mark, site/favicon.svg).
   Цвет - currentColor, поэтому работает в светлой и тёмной теме. */
const BRAND_MARK_SVG = '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
  '<rect x="2.5" y="2.5" width="27" height="27" rx="8.5" stroke="currentColor" stroke-width="2.2"/>' +
  '<path d="M9 16h6.5c3.6 0 3.8-5 8.5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
  '<path d="M9 16c4 0 5 5 10 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
  '<circle cx="9" cy="16" r="2.2" fill="currentColor"/>' +
  '</svg>'

const iconTheme = ICON('<circle cx="12" cy="12" r="8.2"/><path d="M12 3.8v16.4"/><path d="M12 3.8a8.2 8.2 0 0 1 0 16.4z" fill="currentColor" stroke="none"/>')
const iconFormat = ICON('<path d="M4 7h5"/><path d="M13 7h7"/><circle cx="11" cy="7" r="1.8"/><path d="M4 12h9"/><path d="M17 12h3"/><circle cx="15" cy="12" r="1.8"/><path d="M4 17h3"/><path d="M11 17h9"/><circle cx="9" cy="17" r="1.8"/>')
const iconLayout = ICON('<rect x="3.5" y="4.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="4.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="6" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="6" rx="1.6"/>')
const iconPlugins = ICON('<path d="M9 4.5v3"/><path d="M15 4.5v3"/><path d="M6.5 7.5h11a1 1 0 0 1 1 1v4a4.5 4.5 0 0 1-4.5 4.5h-4a4.5 4.5 0 0 1-4.5-4.5v-4a1 1 0 0 1 1-1z"/><path d="M12 17v3"/>')
const iconFiles = ICON('<path d="M3.8 7.5a1.6 1.6 0 0 1 1.6-1.6h3.3l1.7 2h7.9a1.6 1.6 0 0 1 1.6 1.6v8a1.6 1.6 0 0 1-1.6 1.6H5.4a1.6 1.6 0 0 1-1.6-1.6z"/>')
const iconMcp = ICON('<rect x="3.5" y="4.5" width="17" height="6" rx="2"/><rect x="3.5" y="13.5" width="17" height="6" rx="2"/><circle cx="7.2" cy="7.5" r="1.05" fill="currentColor" stroke="none"/><circle cx="7.2" cy="16.5" r="1.05" fill="currentColor" stroke="none"/>')
const iconAi = ICON('<path d="M12 3.5l1.8 4.4 4.4 1.8-4.4 1.8L12 15.9l-1.8-4.4-4.4-1.8 4.4-1.8z"/><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/><path d="M5.5 16.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/>')
/* 2.32: облачко с замком — аккаунт и синхронизация */
const iconAccount = ICON('<path d="M7.2 18.5h9.6a3.7 3.7 0 0 0 .5-7.36A5.4 5.4 0 0 0 6.9 9.3a3.6 3.6 0 0 0 .3 9.2z"/><rect x="9.2" y="12.6" width="5.6" height="4.4" rx="1"/><path d="M10.4 12.6v-1.3a1.6 1.6 0 0 1 3.2 0v1.3"/>')
const iconAbout = ICON('<circle cx="12" cy="12" r="8.2"/><path d="M12 11v5.4"/><circle cx="12" cy="8.1" r="0.9" fill="currentColor" stroke="none"/>')

const TABS = [
  { id: 'theme', label: 'Тема', icon: iconTheme },
  // 1.6 §3.1: «Формат» — сразу после «Темы», вид карты (темы · линии · текст · пресеты)
  { id: 'format', label: 'Формат', icon: iconFormat },
  { id: 'layout', label: 'Раскладка и вид', icon: iconLayout },
  { id: 'plugins', label: 'Плагины', icon: iconPlugins },
  { id: 'files', label: 'Файлы', icon: iconFiles },
  { id: 'mcp', label: 'MCP-сервер', icon: iconMcp },
  // 2.22 (A1): восьмая вкладка — ИИ со своим ключом
  { id: 'ai', label: 'ИИ', icon: iconAi },
  // 2.32: аккаунт и синхронизация — перед «О программе»
  { id: 'account', label: 'Аккаунт', icon: iconAccount },
  { id: 'about', label: 'О программе', icon: iconAbout }
]

const APP_VERSION = '3.1.2'
const ENGINE_VERSION = '0.14.0-fix.3'

const KEYS_TABLE = [
  ['Tab', 'Подтема'],
  ['Enter', 'Тема'],
  ['F2 / двойной клик', 'Текст узла'],
  ['⌫', 'Удалить узел'],
  ['⌘1 … ⌘8', 'Лист 1–8'],
  ['⌘9', 'Девятый лист или последний (10+)'],
  ['⌘[', 'Назад к листу'],
  ['⌘Z / ⇧⌘Z', 'Отменить / повторить'],
  ['⌘K', 'Поиск'],
  ['⌘,', 'Настройки'],
  ['⌘S', 'Сохранить .mindsheet'],
  ['⇧⌘E', 'Экспорт'],
  /* 2.24: чат с ИИ */
  ['⌘J', 'Чат с ИИ']
]

/* SVG-иконки (24×24, stroke currentColor) — вместо эмодзи, цвет из токенов. */
const ICONS = {
  sun:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="4"></circle>' +
    '<path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.1 5.1l1.4 1.4M17.5 17.5l1.4 1.4' +
    'M18.9 5.1l-1.4 1.4M6.5 17.5l-1.4 1.4"></path></svg>',
  moon:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"></path></svg>',
  screen:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="2.5" y="4" width="19" height="13" rx="2"></rect>' +
    '<path d="M8 21h8M12 17v4"></path></svg>',
  close:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" aria-hidden="true">' +
    '<path d="M6 6l12 12M18 6L6 18"></path></svg>'
}

function esc(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/* 2.27: адрес API в том же виде, что в aiSettings() чата: без хвостовых «/».
   В этом виде он лежит в settings.ai.modelsHost — чтобы кэш не показывался
   для другого адреса. */
function normBase(url) {
  return String(url == null ? '' : url).trim().replace(/\/+$/, '')
}

function redMq() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch (_) { return false }
}

/**
 * @param {object} opts
 *   getSheets()        → SheetManager
 *   getMindMap()       → живой MindMap
 *   getIo()            → api из format-ui.js (export / importFile / snapshot)
 *   getTitle()         → название активного листа
 *   applySettings(s)   → применить всё, что не CSS (тема→движок, шрифт, линии, направление)
 *   toast(msg)         → тост оболочки
 *   onReset()          → после «Сбросить…» (перерисовать оболочку)
 *   getRail()          → window.__rail (panel 'open'|'strip', collapse(), expand())
 */
export function initSettings(opts) {
  const root = document.getElementById('settings')
  if (!root) return { open() {}, close() {}, toggle() {}, isOpen: () => false }

  let settings = load()
  let activeTab = 'theme'
  try {
    const t = sessionStorage.getItem('prism.settings.tab')
    if (t && TABS.some(x => x.id === t)) activeTab = t
  } catch (_) {}
  let lastFocus = null
  let dirtyFileLabel = ''
  const errors = []
  /* 2.27: закрыть список моделей из общего Esc-обработчика. По умолчанию — нечего
     закрывать; bindAiPane переопределяет, пока вкладка «ИИ» отрисована. */
  let closeModelsPop = () => false

  /* 2.32: вкладка «Аккаунт» — статус, код восстановления, подписка на sync:changed */
  let accountStatus = null
  let accountPendingRc = ''
  let accountMsg = ''
  let accountRecoverOpen = false
  let accountUnsub = null
  let accountPoll = null

  const body = root.querySelector('.settings-body')
  const tabsEl = root.querySelector('.settings-tabs')
  const paneEl = root.querySelector('.settings-pane')
  const footEl = root.querySelector('.settings-foot')

  /* 2.17 (бэклог 2.16): индикатор прокрутки. Панель длиннее окна 620×420 —
     внизу появляется растворяющийся край с «⌄», у низа исчезает. */
  function updateScrollHint() {
    if (!paneEl) return
    const more = paneEl.scrollHeight - paneEl.clientHeight - paneEl.scrollTop > 4
    paneEl.classList.toggle('can-scroll-down', more)
    if (body) body.classList.toggle('can-scroll-down', more)
  }
  if (paneEl) paneEl.addEventListener('scroll', updateScrollHint, { passive: true })
  window.addEventListener('resize', updateScrollHint)

  const sm = () => (typeof opts.getSheets === 'function' ? opts.getSheets() : null)
  const io = () => (typeof opts.getIo === 'function' ? opts.getIo() : null)
  const mm = () => (typeof opts.getMindMap === 'function' ? opts.getMindMap() : null)
  const rail = () => (typeof opts.getRail === 'function' ? opts.getRail() : null)

  /* «Панель листов» — не поле настроек: это текущий режим панели (ПЛАН-v1.3.2 §5).
     Автоскрытие/всегда видна — panel 'open' (+закрепление), полоса — 'strip'. */
  function currentRailMode() {
    const r = rail()
    if (r && r.panel === 'strip') return 'strip'
    if (r && r.isPinned && r.isPinned()) return 'always'
    return 'auto'
  }

  function applyRailMode (mode) {
    const r = rail()
    if (!r) return
    if (mode === 'strip') {
      if (r.panel !== 'strip') r.collapse()
      return
    }
    if (r.panel === 'strip') r.expand()
    r.setPinned(mode === 'always')
  }

  /* ── применение и сохранение ─────────────────────────────── */
  function applyPatch(patch, opts2 = {}) {
    settings = save(patch).settings
    if (patch.theme) {
      applyTheme(settings.theme)
    }
    applyUiFlags(settings)
    try {
      if (typeof opts.applySettings === 'function') opts.applySettings(settings, patch)
    } catch (err) {
      errors.push('applySettings: ' + err.message)
    }
    if (opts2.rerender !== false) renderPane()
    syncControls()
  }

  function reset() {
    if (!window.confirm('Сбросить все настройки к значениям по умолчанию?')) return false
    const fresh = JSON.parse(JSON.stringify(DEFAULTS))
    settings = save(fresh).settings
    applyTheme(settings.theme)
    applyUiFlags(settings)
    try {
      if (typeof opts.applySettings === 'function') opts.applySettings(settings, { reset: true })
    } catch (err) {
      errors.push('reset: ' + err.message)
    }
    renderPane()
    syncControls()
    if (typeof opts.toast === 'function') opts.toast('Настройки сброшены')
    if (typeof opts.onReset === 'function') opts.onReset()
    return true
  }

  /* ── вкладка: тема ───────────────────────────────────────── */
  function paneTheme() {
    const mode = settings.theme
    const segBtn = (value, icon, label, hint) => {
      const on = mode === value
      return '<button type="button" class="settings-seg no-svg-icon' + (on ? ' is-active' : '') +
        '" role="radio" aria-checked="' + on + '" data-setting="theme"' +
        ' data-value="' + value + '" title="' + esc(hint) + '">' +
        icon + '<span>' + esc(label) + '</span></button>'
    }
    return [
      '<h2 class="settings-h">Тема</h2>',
      '<div class="settings-seg-row" role="radiogroup" aria-label="Тема">',
      segBtn('light', ICONS.sun, 'Светлая', 'Светлая тема'),
      segBtn('dark', ICONS.moon, 'Тёмная', 'Тёмная тема'),
      segBtn('system', ICONS.screen, 'Системная', 'Как в macOS'),
      '</div>',
      '<p class="settings-note">Перекрашивает оболочку и карту: фон полотна, узлы, линии ветвей и хром. ' +
      '«Системная» следует за macOS без перезагрузки.</p>',
      '<div class="settings-preview" aria-hidden="true">',
      '  <span class="settings-preview-swatch" data-preview="bg0" title="Полотно"></span>',
      '  <span class="settings-preview-swatch" data-preview="panel" title="Карточка"></span>',
      '  <span class="settings-preview-swatch" data-preview="amber" title="Янтарь"></span>',
      '  <span class="settings-preview-swatch" data-preview="teal" title="Тил"></span>',
      '  <span class="settings-preview-swatch" data-preview="ink" title="Чернила"></span>',
      '</div>',
      '<p class="settings-caption">Палитра: полотно · карточка · янтарь · тил · чернила</p>'
    ].join('')
  }

  /* ── вкладка: формат (1.6 §3–§5) — поля в format-settings.js ── */
  function paneFormat() {
    return renderFormatPane(settings)
  }

  /* ── вкладка: раскладка и вид ────────────────────────────── */
  function seg3(name, values, labels, current) {
    return '<div class="settings-seg-row" role="radiogroup">' +
      values.map((v, i) => {
        const on = Math.abs(Number(current) - Number(v)) < 1e-6
        return '<button type="button" class="settings-seg' + (on ? ' is-active' : '') + '"' +
          ' role="radio" aria-checked="' + on + '" data-setting="' + name + '"' +
          ' data-value="' + v + '">' + esc(labels[i]) + '</button>'
      }).join('') + '</div>'
  }

  function paneLayout() {
    const dir = settings.branchDirection
    const railMode = currentRailMode()
    /* 2.31: подпись быстрого захвата — по платформе оболочки (на Windows/Linux Ctrl+Alt+N). */
    const shellPlatform = (typeof window !== 'undefined' && window.prismShell && window.prismShell.platform) || 'darwin'
    const captureKbd = shellPlatform === 'darwin' ? '⌥⌘N' : 'Ctrl+Alt+N'
    return [
      '<h2 class="settings-h">Раскладка и вид</h2>',
      '<div class="settings-field">',
      '  <div class="settings-label">Размер шрифта узлов</div>',
      seg3('fontScale', FONT_SCALES, ['90 %', '100 %', '110 %'], settings.fontScale),
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Толщина линий</div>',
      seg3('lineWidthScale', LINE_SCALES, ['Тонкие', 'Обычные', 'Жирные'], settings.lineWidthScale),
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Направление веток</div>',
      '<div class="settings-seg-row" role="radiogroup">',
      '  <button type="button" class="settings-seg' + (dir === 'right' ? ' is-active' : '') + '"' +
      ' role="radio" aria-checked="' + (dir === 'right') + '" data-setting="branchDirection" data-value="right">Вправо</button>',
      '  <button type="button" class="settings-seg' + (dir === 'both' ? ' is-active' : '') + '"' +
      ' role="radio" aria-checked="' + (dir === 'both') + '" data-setting="branchDirection" data-value="both">В обе стороны</button>',
      '</div>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Отступ при вписывании</div>',
      '<div class="settings-range-row">',
      '  <input id="set-fit-padding" class="settings-range" type="range" min="20" max="160" step="10"' +
      ' value="' + settings.fitPadding + '" data-setting="fitPadding" aria-label="Отступ при вписывании">',
      '  <output id="set-fit-padding-out" class="settings-range-out">' + settings.fitPadding + ' px</output>',
      '</div>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Панель листов</div>',
      '<div class="settings-seg-row" role="radiogroup" aria-label="Панель листов">',
      '  <button type="button" class="settings-seg' + (railMode === 'auto' ? ' is-active' : '') + '"' +
      ' role="radio" aria-checked="' + (railMode === 'auto') + '" data-setting="railMode" data-value="auto">Автоскрытие</button>',
      '  <button type="button" class="settings-seg' + (railMode === 'always' ? ' is-active' : '') + '"' +
      ' role="radio" aria-checked="' + (railMode === 'always') + '" data-setting="railMode" data-value="always">Всегда видна</button>',
      '  <button type="button" class="settings-seg' + (railMode === 'strip' ? ' is-active' : '') + '"' +
      ' role="radio" aria-checked="' + (railMode === 'strip') + '" data-setting="railMode" data-value="strip">Полоса над доком</button>',
      '</div>',
      '<p class="settings-caption">«Полоса над доком» — ряд овалов по числу листов; вернуть панель — ПКМ на овале.</p>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Интерфейс</div>',
      toggleRow('ui.showRail', 'Показывать рейл листов', settings.ui.showRail),
      toggleRow('ui.showStats', 'Показывать статистику', settings.ui.showStats),
      toggleRow('ui.animations', 'Анимации', settings.ui.animations,
        'плавное появление и удаление тем, рост ветвей'),
      '</div>',

      /* ── 2.2: быстрый захват мысли (ПЛАН-v2 §2.3) ─────────────────
         Глобальная клавиша открывает окно поверх всех приложений; Enter —
         сохранить тему в «Входящие». Состояние — из главного процесса
         (globalShortcut.isRegistered после register()) — R1.
         Разметка рендерится всегда, чтобы в браузере её тоже было видно;
         в Electron состояние дополняет refreshCaptureState(). */
      '<h2 class="settings-h settings-h-sep">Быстрый захват</h2>',
      '<div class="settings-field">',
      '  <div class="settings-label">Горячая клавиша</div>',
      '  <div class="settings-value"><kbd class="settings-kbd">' + captureKbd + '</kbd> — открыть окно мысли из любого приложения</div>',
      '  <p class="settings-caption">Окно поверх всех; Enter — сохранить в карту «Входящие», Esc — закрыть. ' +
      'Карта «Входящие» создаётся автоматически при первой записи. Выбор другой карты — в выпадающем списке окна.</p>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Состояние</div>',
      '  <div class="mcp-state" id="capture-state">',
      '    <span class="mcp-dot" aria-hidden="true"></span>',
      '    <span id="capture-state-text">проверяется…</span>',
      '  </div>',
      '  <button type="button" class="btn" id="capture-open" hidden>Открыть окно захвата</button>',
      '</div>'
    ].join('')
  }

  /* ── вкладка: плагины ────────────────────────────────────── */
  function toggleRow(key, label, on, hint) {
    return '<label class="settings-toggle-row">' +
      '<span class="settings-toggle-text">' + esc(label) +
      (hint ? '<span class="settings-toggle-hint">' + esc(hint) + '</span>' : '') + '</span>' +
      '<input type="checkbox" class="settings-toggle" role="switch" data-setting="' + key + '"' +
      (on ? ' checked' : '') + ' aria-label="' + esc(label) + '">' +
      '<span class="settings-switch" aria-hidden="true"></span>' +
      '</label>'
  }

  function panePlugins() {
    const p = settings.plugins
    return [
      '<h2 class="settings-h">Плагины</h2>',
      '<p class="settings-note">Выключатели скрывают панели и кнопки плагина; сам движок ' +
      'не пересобирается — карта остаётся целой.</p>',
      '<div class="settings-toggles">',
      toggleRow('plugins.search', 'Поиск ⌘K', p.search, 'панель поиска по узлам'),
      toggleRow('plugins.miniMap', 'Мини-карта', p.miniMap, 'обзор всей карты в углу'),
      toggleRow('plugins.drag', 'Перетаскивание', p.drag, 'drag&drop узлов и ветвей'),
      toggleRow('plugins.keyboardNavigation', 'Клавиши навигации', p.keyboardNavigation, 'стрелки, Tab, Enter'),
      '</div>',
      '<div class="settings-toggles settings-toggles-sep">',
      toggleRow('ui.showRail', 'Рейл листов', settings.ui.showRail, 'левая панель со списком листов'),
      toggleRow('ui.showStats', 'Статистика в доке', settings.ui.showStats, 'узлы · линии · лист N/M'),
      '</div>'
    ].join('')
  }

  /* ── вкладка: файлы (импорт/экспорт — сюда из шапки, §4.1 п.3) ── */
  function paneFiles() {
    const s = sm()
    const n = s ? s.count : 0
    const active = s && s.active ? s.active.title : '—'
    return [
      '<h2 class="settings-h">Файлы</h2>',
      '<div class="settings-field">',
      '  <div class="settings-label">Текущая карта</div>',
      '<div class="settings-value">Листов: <b>' + n + '</b> · открыт: <b>' + esc(active) + '</b>' +
      (dirtyFileLabel ? ' <span class="settings-caption-inline">(' + esc(dirtyFileLabel) + ')</span>' : '') + '</div>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Импорт</div>',
      '<div class="settings-row">',
      '  <button type="button" class="btn" id="set-import">Выбрать файл…</button>',
      '  <span class="settings-caption-inline">.mindsheet · OPML · .xmind · Markdown · Word</span>',
      '</div>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Экспорт</div>',
      '<div class="settings-export-grid">',
      '  <button type="button" class="btn" data-export="mindsheet">.mindsheet<span>все листы</span></button>',
      '  <button type="button" class="btn" data-export="opml">OPML<span>структура</span></button>',
      '  <button type="button" class="btn" data-export="xmind">.xmind<span>все листы</span></button>',
      '  <button type="button" class="btn" data-export="png">PNG<span>лист, картинка</span></button>',
      '  <button type="button" class="btn" data-export="pdf">PDF<span>лист, документ</span></button>',
      '  <button type="button" class="btn" data-export="docx">Word<span>.docx</span></button>',
      '  <button type="button" class="btn" data-export="xlsx">Excel<span>.xlsx</span></button>',
      '  <button type="button" class="btn" data-export="textpack">TextBundle<span>.textpack</span></button>',
      '</div>',
      '</div>',
      '<p class="settings-note">В доке осталась кнопка ↥ — то же меню форматов. ' +
      'В Electron ⌘S сохраняет .mindsheet через «Сохранить как…».</p>'
    ].join('')
  }

  /* ── вкладка: о программе ────────────────────────────────── */

  /* ─────────────────────────────────────────────────────────────
     1.15: вкладка «MCP-сервер» (ПЛАН-v1.15 §3 этап 4).
     Показывает, где лежат карты, даёт команду подключения и JSON
     для клиента; включает/выключает встроенный сервер.
     ───────────────────────────────────────────────────────────── */
  function paneMcp() {
    const shell = typeof window !== 'undefined' ? window.prismShell : null
    const hasFs = !!(shell && shell.fs)
    const rootGuess = '~/Library/Application Support/mindsheet'
    const scriptGuess = '/Applications/MindSheet.app/Contents/Resources/mcp-server.js'
    const conf =
      '{\n' +
      '  "mcpServers": {\n' +
      '    "mindsheet": {\n' +
      '      "command": "node",\n' +
      '      "args": ["' + scriptGuess + '"]\n' +
      '    }\n' +
      '  }\n' +
      '}'
    return [
      '<h2 class="settings-h">MCP-сервер</h2>',
      '<p class="settings-note">Внешние ИИ-клиенты могут читать и править ваши карты. ' +
      'Сервер запускается вместе с приложением (работает по умолчанию) и живёт, пока оно открыто.</p>',

      '<div class="settings-field">',
      '  <div class="settings-label">Состояние</div>',
      '  <div class="mcp-state" id="mcp-state">',
      '    <span class="mcp-dot" aria-hidden="true"></span>',
      '    <span id="mcp-state-text">' + (hasFs ? 'проверяется…' : 'недоступно в браузере') + '</span>',
      '  </div>',
      hasFs ? '  <button type="button" class="btn" id="mcp-toggle">Включить сервер</button>' : '',
      '</div>',

      '<div class="settings-field">',
      '  <div class="settings-label">Папка карт</div>',
      '  <div class="mcp-path"><code id="mcp-root">' + esc(rootGuess) + '</code></div>',
      hasFs ? '  <button type="button" class="btn" id="mcp-reveal">Показать в Finder</button>' : '',
      '</div>',

      '<div class="settings-field">',
      '  <div class="settings-label">Команда для клиента</div>',
      '  <div class="mcp-path"><code id="mcp-cmd">node ' + esc(scriptGuess) + '</code></div>',
      '</div>',

      '<div class="settings-field">',
      '  <div class="settings-label">Настройка клиента</div>',
      '  <pre class="mcp-json" id="mcp-json">' + esc(conf) + '</pre>',
      '  <button type="button" class="btn" id="mcp-copy">Копировать</button>',
      '</div>',

      '<div class="settings-field">',
      '  <div class="settings-label">Инструменты</div>',
      '  <p class="settings-caption">список карт · прочитать карту · создать карту · добавить тему · ' +
      'переименовать · удалить тему · поиск по темам · список папок</p>',
      '</div>'
    ].join('')
  }

  /* ── 2.22 (A1): вкладка «ИИ» — свой ключ (OpenAI-совместимый API) ── */
  function paneAi() {
    const ai = settings.ai || {}
    const url = ai.url == null ? 'https://api.openai.com/v1' : ai.url
    const model = ai.model == null ? 'gpt-4o-mini' : ai.model
    const key = ai.key == null ? '' : ai.key
    const toolMode = ['auto', 'on', 'off'].includes(ai.toolMode) ? ai.toolMode : 'auto'
    const modeBtn = (value, label, hint) =>
      '  <button type="button" class="settings-seg' + (toolMode === value ? ' is-active' : '') + '"' +
      ' role="radio" aria-checked="' + (toolMode === value) + '" data-ai-mode="' + value + '"' +
      ' title="' + esc(hint) + '">' + esc(label) + '</button>'
    return [
      '<h2 class="settings-h">ИИ</h2>',
      '<p class="settings-note">Карта из текста, суммаризация ветки — через ваш ключ ' +
      'OpenAI-совместимого API. Без ключа всё остальное работает как раньше.</p>',
      '<div class="settings-field">',
      '  <div class="settings-label">Адрес API</div>',
      '  <input class="settings-input" id="ai-url" type="text" data-ai="url" value="' + esc(url) + '"' +
      ' placeholder="https://api.openai.com/v1" spellcheck="false" autocomplete="off" aria-label="Адрес API">',
      '</div>',
      /* 2.27: модель + «Список моделей». Список — в потоке панели (не абсолютом):
         карточка 620×420 и так скроллится, а абсолютный список клипался бы её краем. */
      '<div class="settings-field settings-model-field">',
      '  <div class="settings-label">Модель</div>',
      '  <input class="settings-input" id="ai-model" type="text" data-ai="model" value="' + esc(model) + '"' +
      ' placeholder="gpt-4o-mini" spellcheck="false" autocomplete="off" aria-label="Модель"' +
      ' aria-controls="ai-models-list" aria-expanded="false">',
      '  <div class="settings-row">',
      '    <button type="button" class="btn" id="ai-models-btn" aria-haspopup="listbox"' +
      ' aria-expanded="false" aria-controls="ai-models-pop">Список моделей</button>',
      '    <span id="ai-models-status" class="settings-caption-inline"></span>',
      '  </div>',
      '  <div class="settings-models-pop" id="ai-models-pop" hidden>',
      '    <input id="ai-models-filter" class="settings-input settings-models-filter" type="search"' +
      ' placeholder="Поиск модели…" aria-label="Поиск модели" autocomplete="off" spellcheck="false">',
      '    <div id="ai-models-list" class="settings-models-list" role="listbox" aria-label="Доступные модели"></div>',
      '    <div id="ai-models-foot" class="settings-caption"></div>',
      '  </div>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Ключ API</div>',
      '  <input class="settings-input" id="ai-key" type="password" data-ai="key" value="' + esc(key) + '"' +
      ' placeholder="sk-…" spellcheck="false" autocomplete="off" aria-label="Ключ API">',
      '  <p class="settings-caption">Ключ хранится только на этом Mac — в настройках приложения, ' +
      'и никуда не отправляется, кроме вашего адреса API.</p>',
      '</div>',
      '<div class="settings-row">',
      '  <button type="button" class="btn" id="ai-test">Проверить</button>',
      '  <span id="ai-test-status" class="settings-caption-inline"></span>',
      '</div>',
      '<p class="settings-caption">«Проверить» — только связь и число моделей. «Список моделей» — ' +
      'получить список и выбрать; вписать вручную тоже можно.</p>',
      '<div class="settings-field">',
      '  <div class="settings-label">Инструменты в чате</div>',
      '  <div class="settings-seg-row" role="radiogroup" aria-label="Режим инструментов">',
      modeBtn('auto', 'Авто', 'Пробовать инструменты; если провайдер их не умеет — JSON-режим'),
      modeBtn('on', 'Только инструменты', 'Не откатываться на JSON-режим'),
      modeBtn('off', 'Без инструментов', 'Всегда JSON-режим'),
      '  </div>',
      '  <p class="settings-caption">«Авто» пробует инструменты и при ответе 400/422 про tools один раз ' +
      'переключается на JSON-режим, запомнив провайдера (до 20). Список сбрасывается здесь же.</p>',
      '  <div class="settings-row">',
      '    <button type="button" class="btn" id="ai-forget-tools">Забыть отказы инструментов</button>',
      '    <span id="ai-forget-status" class="settings-caption-inline"></span>',
      '  </div>',
      '</div>',
      /* 2.25: доступ ИИ в интернет — тумблер и пояснение (по умолчанию включён) */
      '<div class="settings-field">',
      '  <div class="settings-label">Доступ в интернет</div>',
      '  <label class="settings-toggle-row">',
      '    <span class="settings-toggle-text">Искать и читать страницы',
      '      <span class="settings-toggle-hint">DuckDuckGo, Википедия; только публичные http/https</span>',
      '    </span>',
      '    <input type="checkbox" class="settings-toggle" id="ai-web" role="switch"' +
        (ai.web !== false ? ' checked' : '') + ' aria-label="Доступ в интернет">',
      '    <span class="settings-switch" aria-hidden="true"></span>',
      '  </label>',
      '  <p class="settings-caption">Когда включено, ИИ может искать в DuckDuckGo и читать публичные ' +
      'страницы по http/https. Запросы поиска уходят в DuckDuckGo; в Википедию — только если ' +
      'DuckDuckGo не ответил. Локальные адреса и внутренние сети закрыты всегда. Выключите, ' +
      'чтобы ИИ работал только с картами.</p>',
      '</div>'
    ].join('')
  }

  /* ── 2.32: вкладка «Аккаунт» — вход, статус, синхронизация ── */

  function syncApi () {
    return (typeof window !== 'undefined' && window.prismShell && window.prismShell.sync) || null
  }

  const NICK_RESERVED = new Set([
    'admin', 'administrator', 'root', 'system', 'support', 'help', 'info', 'mail',
    'mindsheet', 'api', 'www', 'null', 'undefined', 'moderator', 'owner', 'security',
    'sync', 'account', 'accounts'
  ])

  /* Те же правила, что на сервере (sync-server/app/lib/nick.js) — для подсказки в поле. */
  function validateNickClient (raw) {
    if (typeof raw !== 'string') return { ok: false, error: 'ник: нужна строка' }
    const nick = raw.trim()
    if (nick.length < 3 || nick.length > 32) return { ok: false, error: 'ник: от 3 до 32 символов' }
    let e = nick.toLowerCase()
    e = e.replace(/\(at\)|\[at\]|\{at\}/g, '@').replace(/\(dot\)|\[dot\]|\{dot\}/g, '.')
    e = e.replace(/\s+at\s+/g, '@').replace(/\s+dot\s+/g, '.').replace(/\s+/g, '')
    if (e.includes('@')) return { ok: false, error: 'ник не должен быть похож на почту' }
    if (!/^[A-Za-z0-9_.-]+$/.test(nick)) {
      return { ok: false, error: 'ник: только латиница, цифры, точка, дефис и подчёркивание' }
    }
    if (nick.startsWith('.') || nick.endsWith('.') || nick.includes('..')) {
      return { ok: false, error: 'ник: точка не может быть в начале, в конце или подряд' }
    }
    if (NICK_RESERVED.has(nick.toLowerCase())) return { ok: false, error: 'такой ник нельзя использовать' }
    return { ok: true, nick }
  }

  function accountTime (ms) {
    if (!ms) return ''
    try {
      return new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    } catch (_) { return '' }
  }

  function accountStateText (st) {
    if (!st) return ''
    if (st.state === 'syncing') return 'Синхронизация…'
    if (st.state === 'offline') return 'Нет связи'
    if (st.state === 'error') return 'Ошибка: ' + (st.lastError || 'не удалось синхронизировать')
    if (st.lastSyncAt) return 'Сохранено · ' + accountTime(st.lastSyncAt)
    return 'Ещё не синхронизировано'
  }

  function accountBodyHtml () {
    const api = syncApi()
    if (!api) {
      return [
        '<h2 class="settings-h">Аккаунт и синхронизация</h2>',
        '<p class="settings-note">Синхронизация доступна только в приложении MindSheet.</p>'
      ].join('')
    }
    const st = accountStatus
    if (!st) {
      return [
        '<h2 class="settings-h">Аккаунт и синхронизация</h2>',
        '<p class="settings-note">Ник и пароль, без почты. Без входа всё остаётся локально.</p>',
        '<p class="settings-caption">Загрузка…</p>'
      ].join('')
    }
    if (!st.loggedIn) {
      return [
        '<h2 class="settings-h">Аккаунт и синхронизация</h2>',
        '<p class="settings-note">Ник и пароль, без почты. Без входа всё остаётся локально.</p>',
        '<div class="settings-field">',
        '  <div class="settings-label">Ник</div>',
        '  <input class="settings-input" id="sync-nick" type="text" placeholder="придумайте ник" spellcheck="false" autocomplete="username" aria-label="Ник">',
        '</div>',
        '<div class="settings-field">',
        '  <div class="settings-label">Пароль</div>',
        '  <input class="settings-input" id="sync-pass" type="password" placeholder="не короче 8 символов" autocomplete="current-password" aria-label="Пароль">',
        '  <p class="settings-caption">Пароль шифрует облачную копию на этом устройстве. Сервер его не видит.</p>',
        '</div>',
        '<div class="settings-row">',
        '  <button type="button" class="btn btn-primary" id="sync-login">Войти</button>',
        '  <button type="button" class="btn" id="sync-register">Создать аккаунт</button>',
        '</div>',
        '<p class="settings-caption-inline" id="sync-msg" role="status" aria-live="polite"></p>',
        '<div class="sync-recover-toggle-row">',
        '  <button type="button" class="sync-recover-toggle" id="sync-recover-toggle" aria-expanded="' + (accountRecoverOpen ? 'true' : 'false') + '" aria-controls="sync-recover-form">Войти по коду восстановления</button>',
        '</div>',
        /* 2.34: вход по коду восстановления из планов 2.32 (было отложено) */
        '<div class="sync-recover-form" id="sync-recover-form"' + (accountRecoverOpen ? '' : ' hidden') + '>',
        '  <p class="settings-caption">Код восстановления выдали при создании аккаунта: 16 знаков. Введите его и новый пароль, вход выполнится сразу.</p>',
        '  <div class="settings-field">',
        '    <div class="settings-label">Ник</div>',
        '    <input class="settings-input" id="sync-recover-nick" type="text" placeholder="ваш ник" spellcheck="false" autocomplete="username" aria-label="Ник">',
        '  </div>',
        '  <div class="settings-field">',
        '    <div class="settings-label">Код восстановления</div>',
        '    <input class="settings-input sync-recover-code" id="sync-recover-code" type="text" placeholder="XXXX-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off" maxlength="19" aria-label="Код восстановления">',
        '  </div>',
        '  <div class="settings-field">',
        '    <div class="settings-label">Новый пароль</div>',
        '    <input class="settings-input" id="sync-recover-pass" type="password" placeholder="не короче 8 символов" autocomplete="new-password" aria-label="Новый пароль">',
        '  </div>',
        '  <div class="settings-row">',
        '    <button type="button" class="btn btn-primary" id="sync-recover-submit">Сменить пароль и войти</button>',
        '    <button type="button" class="btn" id="sync-recover-cancel">Отмена</button>',
        '  </div>',
        '</div>'
      ].join('')
    }
    const rc = accountPendingRc ? [
      '<div class="settings-field sync-rc-block" id="sync-rc">',
      '  <div class="settings-label">Код восстановления</div>',
      '  <div class="sync-rc-code">' + esc(accountPendingRc) + '</div>',
      '  <p class="settings-caption">Сохраните код: без него и пароля доступ к облачной копии не восстановить.</p>',
      '  <button type="button" class="btn" id="sync-rc-done">Я сохранил</button>',
      '</div>'
    ].join('') : ''
    const conflictsBlock = st.conflicts > 0 ? [
      '<div class="settings-field" id="sync-conflicts-field">',
      '  <div class="settings-label">Конфликты: ' + Number(st.conflicts) + '</div>',
      '  <button type="button" class="btn" id="sync-conflicts-open">Разобрать</button>',
      '</div>'
    ].join('') : ''
    return [
      '<h2 class="settings-h">Аккаунт и синхронизация</h2>',
      rc,
      '<div class="settings-field">',
      '  <div class="settings-value">Вы вошли как <b>' + esc(st.nick || '') + '</b></div>',
      '  <p class="settings-caption-inline" id="sync-state">' + esc(accountStateText(st)) + '</p>',
      '  <p class="settings-caption">Устройство: ' + esc(st.deviceName || '') + '</p>',
      '</div>',
      conflictsBlock,
      '<div class="settings-row">',
      '  <button type="button" class="btn" id="sync-now">Синхронизировать сейчас</button>',
      '  <button type="button" class="btn" id="sync-logout">Выйти из аккаунта</button>',
      '</div>',
      '<p class="settings-caption-inline" id="sync-msg" role="status" aria-live="polite"></p>'
    ].join('')
  }

  function setAccountMsg (text) {
    accountMsg = text || ''
    const el = paneEl.querySelector('#sync-msg')
    if (el) el.textContent = accountMsg
  }

  function stopAccountPoll () {
    if (accountPoll) { clearInterval(accountPoll); accountPoll = null }
  }

  function startAccountPoll () {
    const api = syncApi()
    if (!api || accountPoll) return
    accountPoll = setInterval(async () => {
      if (activeTab !== 'account' || !isOpen()) { stopAccountPoll(); return }
      try {
        const st = await api.status()
        if (!st || st.ok === false) return
        applyAccountStatus(st)
        if (st.state !== 'syncing') stopAccountPoll()
      } catch (_) {}
    }, 2000)
  }

  function applyAccountStatus (st) {
    if (!st || typeof st !== 'object') return
    accountStatus = st
    if (activeTab !== 'account' || !isOpen()) return
    const bodyEl = paneEl.querySelector('#account-body')
    if (!bodyEl) return
    const nickEl = paneEl.querySelector('#sync-nick')
    const passEl = paneEl.querySelector('#sync-pass')
    const keepNick = nickEl ? nickEl.value : ''
    const keepPass = passEl ? passEl.value : ''
    const recNickEl = paneEl.querySelector('#sync-recover-nick')
    const recCodeEl = paneEl.querySelector('#sync-recover-code')
    const recPassEl = paneEl.querySelector('#sync-recover-pass')
    const keepRecNick = recNickEl ? recNickEl.value : ''
    const keepRecCode = recCodeEl ? recCodeEl.value : ''
    const keepRecPass = recPassEl ? recPassEl.value : ''
    bodyEl.innerHTML = accountBodyHtml()
    if (!st.loggedIn) {
      const n = paneEl.querySelector('#sync-nick')
      if (n && keepNick) n.value = keepNick
      const p = paneEl.querySelector('#sync-pass')
      if (p && keepPass) p.value = keepPass
      const rn = paneEl.querySelector('#sync-recover-nick')
      if (rn && keepRecNick) rn.value = keepRecNick
      const rc = paneEl.querySelector('#sync-recover-code')
      if (rc && keepRecCode) rc.value = keepRecCode
      const rp = paneEl.querySelector('#sync-recover-pass')
      if (rp && keepRecPass) rp.value = keepRecPass
    }
    bindAccountBody()
    if (st.state === 'syncing') startAccountPoll()
    else stopAccountPoll()
    requestAnimationFrame(updateScrollHint)
  }

  function ensureAccountWatch () {
    const api = syncApi()
    if (!api || accountUnsub) return
    try {
      accountUnsub = api.onChanged(st => {
        if (!st || typeof st !== 'object') return
        accountStatus = st
        if (activeTab === 'account' && isOpen()) applyAccountStatus(st)
      })
    } catch (_) {}
  }

  function bindAccountBody () {
    const api = syncApi()
    if (!api) return
    const msgEl = paneEl.querySelector('#sync-msg')
    if (msgEl) msgEl.textContent = accountMsg || ''
    const nickEl = paneEl.querySelector('#sync-nick')
    const passEl = paneEl.querySelector('#sync-pass')
    const loginBtn = paneEl.querySelector('#sync-login')
    const registerBtn = paneEl.querySelector('#sync-register')
    const nowBtn = paneEl.querySelector('#sync-now')
    const logoutBtn = paneEl.querySelector('#sync-logout')
    const conflictsBtn = paneEl.querySelector('#sync-conflicts-open')
    const rcDone = paneEl.querySelector('#sync-rc-done')
    const recoverToggle = paneEl.querySelector('#sync-recover-toggle')
    const recoverForm = paneEl.querySelector('#sync-recover-form')
    const recoverNick = paneEl.querySelector('#sync-recover-nick')
    const recoverCode = paneEl.querySelector('#sync-recover-code')
    const recoverPass = paneEl.querySelector('#sync-recover-pass')
    const recoverSubmit = paneEl.querySelector('#sync-recover-submit')
    const recoverCancel = paneEl.querySelector('#sync-recover-cancel')
    if (nickEl) {
      nickEl.addEventListener('input', () => {
        const raw = nickEl.value
        if (!raw.trim()) { if (/^ник/.test(accountMsg)) setAccountMsg(''); return }
        const v = validateNickClient(raw)
        if (!v.ok) setAccountMsg(v.error)
        else if (/^ник/.test(accountMsg)) setAccountMsg('')
      })
    }
    const submit = kind => { doAccountAction(kind) }
    if (loginBtn) loginBtn.addEventListener('click', () => submit('login'))
    if (registerBtn) registerBtn.addEventListener('click', () => submit('register'))
    if (passEl) passEl.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); submit('login') } })
    if (nickEl) nickEl.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); if (passEl) passEl.focus() } })
    if (nowBtn) nowBtn.addEventListener('click', () => { doAccountNow() })
    if (logoutBtn) logoutBtn.addEventListener('click', () => { doAccountLogout() })
    if (conflictsBtn) conflictsBtn.addEventListener('click', () => {
      if (window.__syncUI && typeof window.__syncUI.open === 'function') window.__syncUI.open()
    })
    if (rcDone) rcDone.addEventListener('click', () => {
      accountPendingRc = ''
      if (accountStatus) applyAccountStatus(accountStatus)
    })
    /* 2.34: вход по коду восстановления — раскрыть/скрыть форму, формат кода, отправка */
    const setRecoverOpen = open => {
      accountRecoverOpen = !!open
      if (recoverForm) recoverForm.hidden = !accountRecoverOpen
      if (recoverToggle) recoverToggle.setAttribute('aria-expanded', accountRecoverOpen ? 'true' : 'false')
    }
    if (recoverToggle) recoverToggle.addEventListener('click', () => {
      setRecoverOpen(!accountRecoverOpen)
      if (accountRecoverOpen) {
        const first = (recoverNick && !recoverNick.value) ? recoverNick : (recoverCode || recoverNick)
        if (first) first.focus()
      }
    })
    if (recoverCode) recoverCode.addEventListener('input', () => {
      const raw = recoverCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
      recoverCode.value = (raw.match(/.{1,4}/g) || []).join('-')
      if (/^код восстановления/.test(accountMsg)) setAccountMsg('')
    })
    if (recoverCancel) recoverCancel.addEventListener('click', () => {
      setRecoverOpen(false)
      setAccountMsg('')
      if (recoverToggle) recoverToggle.focus()
    })
    const submitRecover = () => { doAccountRecover() }
    if (recoverSubmit) recoverSubmit.addEventListener('click', submitRecover)
    if (recoverPass) recoverPass.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); submitRecover() } })
    if (recoverCode) recoverCode.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); if (recoverPass) recoverPass.focus() } })
    if (recoverNick) recoverNick.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); if (recoverCode) recoverCode.focus() } })
  }

  async function doAccountAction (kind) {
    const api = syncApi()
    if (!api) return
    const nickEl = paneEl.querySelector('#sync-nick')
    const passEl = paneEl.querySelector('#sync-pass')
    const nick = nickEl ? nickEl.value.trim() : ''
    const pass = passEl ? passEl.value : ''
    const v = validateNickClient(nick)
    if (!v.ok) { setAccountMsg(v.error); if (nickEl) nickEl.focus(); return }
    if (!pass) { setAccountMsg('пароль: введите пароль'); if (passEl) passEl.focus(); return }
    if (kind === 'register' && pass.length < 8) {
      setAccountMsg('пароль: не короче 8 символов')
      if (passEl) passEl.focus()
      return
    }
    const loginBtn = paneEl.querySelector('#sync-login')
    const registerBtn = paneEl.querySelector('#sync-register')
    if (loginBtn) loginBtn.disabled = true
    if (registerBtn) registerBtn.disabled = true
    setAccountMsg(kind === 'register' ? 'Создаём аккаунт…' : 'Входим…')
    let res
    try {
      res = kind === 'register' ? await api.register(nick, pass) : await api.login(nick, pass)
    } catch (err) {
      res = { ok: false, message: String((err && err.message) || err) }
    }
    if (res && res.ok) {
      accountMsg = ''
      if (kind === 'register' && res.recoveryCode) accountPendingRc = res.recoveryCode
      let st = null
      try { st = await api.status() } catch (_) {}
      if (st && typeof st === 'object') accountStatus = st
      else {
        accountStatus = Object.assign({}, accountStatus || {}, {
          ok: true, loggedIn: true, nick: res.nick || nick, state: 'idle', conflicts: 0
        })
      }
      if (activeTab === 'account' && isOpen()) applyAccountStatus(accountStatus)
      if (typeof opts.toast === 'function') opts.toast(kind === 'register' ? 'Аккаунт создан' : 'Вы вошли')
      return
    }
    if (loginBtn) loginBtn.disabled = false
    if (registerBtn) registerBtn.disabled = false
    setAccountMsg((res && (res.message || res.error)) || 'Не удалось')
  }

  /* 2.34: смена пароля по коду восстановления и вход с новым паролем. */
  function recoverErrorText (res) {
    const code = res && res.error
    if (code === 'too_many') return 'слишком много попыток, попробуйте позже'
    if (code === 'bad_recovery') return 'неверный ник или код восстановления'
    if (code === 'bad_nick') return (res && res.message) || 'ник: проверьте ник'
    if (code === 'bad_password') return (res && res.message) || 'пароль: не короче 8 символов'
    if (res && res.message) return res.message
    return 'Не удалось войти по коду восстановления'
  }

  async function doAccountRecover () {
    const api = syncApi()
    if (!api) return
    const nickEl = paneEl.querySelector('#sync-recover-nick')
    const codeEl = paneEl.querySelector('#sync-recover-code')
    const passEl = paneEl.querySelector('#sync-recover-pass')
    const submitBtn = paneEl.querySelector('#sync-recover-submit')
    const nick = nickEl ? nickEl.value.trim() : ''
    const code = codeEl ? codeEl.value : ''
    const pass = passEl ? passEl.value : ''
    if (typeof api.recover !== 'function' || typeof api.login !== 'function') {
      setAccountMsg('Вход по коду восстановления недоступен в этой версии')
      return
    }
    const v = validateNickClient(nick)
    if (!v.ok) { setAccountMsg(v.error); if (nickEl) nickEl.focus(); return }
    const normCode = code.replace(/[\s-]+/g, '').toUpperCase()
    if (normCode.length !== 16) {
      setAccountMsg('код восстановления: 16 знаков')
      if (codeEl) codeEl.focus()
      return
    }
    if (!pass) { setAccountMsg('пароль: введите пароль'); if (passEl) passEl.focus(); return }
    if (pass.length < 8) {
      setAccountMsg('пароль: не короче 8 символов')
      if (passEl) passEl.focus()
      return
    }
    if (submitBtn) submitBtn.disabled = true
    setAccountMsg('Меняем пароль…')
    let res
    try {
      res = await api.recover(nick, normCode, pass)
    } catch (err) {
      res = { ok: false, message: String((err && err.message) || err) }
    }
    if (!res || !res.ok) {
      if (submitBtn) submitBtn.disabled = false
      setAccountMsg(recoverErrorText(res))
      return
    }
    // Пароль сменён — входим с новым паролем и обновляем экран статуса.
    setAccountMsg('Входим…')
    let loginRes
    try {
      loginRes = await api.login(nick, pass)
    } catch (err) {
      loginRes = { ok: false, message: String((err && err.message) || err) }
    }
    if (loginRes && loginRes.ok) {
      accountRecoverOpen = false
      accountMsg = ''
      let st = null
      try { st = await api.status() } catch (_) {}
      if (st && typeof st === 'object') accountStatus = st
      else {
        accountStatus = Object.assign({}, accountStatus || {}, {
          ok: true, loggedIn: true, nick: loginRes.nick || nick, state: 'idle', conflicts: 0
        })
      }
      if (activeTab === 'account' && isOpen()) applyAccountStatus(accountStatus)
      if (typeof opts.toast === 'function') opts.toast('Пароль изменён, вы вошли')
      return
    }
    if (submitBtn) submitBtn.disabled = false
    const msg = (loginRes && (loginRes.message || loginRes.error))
      ? String(loginRes.message || loginRes.error)
      : ''
    setAccountMsg(msg
      ? 'Пароль изменён, но войти не удалось: ' + msg
      : 'Пароль изменён, но войти не удалось - попробуйте войти с новым паролем')
  }

  async function doAccountNow () {
    const api = syncApi()
    if (!api) return
    setAccountMsg('')
    if (accountStatus) {
      accountStatus = Object.assign({}, accountStatus, { state: 'syncing' })
      applyAccountStatus(accountStatus)
    }
    startAccountPoll()
    let st = null
    try { st = await api.now() } catch (_) {}
    if (st && typeof st === 'object' && st.ok !== false) {
      accountStatus = st
      if (activeTab === 'account' && isOpen()) applyAccountStatus(st)
      if (st.state === 'syncing') startAccountPoll()
    }
  }

  async function doAccountLogout () {
    const api = syncApi()
    if (!api) return
    let res = null
    try { res = await api.logout() } catch (_) {}
    accountPendingRc = ''
    accountMsg = (res && res.ok === false) ? (res.message || 'Не удалось выйти') : ''
    let st = null
    try { st = await api.status() } catch (_) {}
    if (st && typeof st === 'object') {
      accountStatus = st
      if (activeTab === 'account' && isOpen()) applyAccountStatus(st)
    }
    if (typeof opts.toast === 'function') opts.toast('Вы вышли из аккаунта')
  }

  function paneAccount () {
    ensureAccountWatch()
    return '<div id="account-body">' + accountBodyHtml() + '</div>'
  }

  function bindAccountPane () {
    const api = syncApi()
    if (!api) return
    ensureAccountWatch()
    bindAccountBody()
    if (accountStatus && accountStatus.state === 'syncing') startAccountPoll()
    Promise.resolve(api.status()).then(st => {
      if (!st || typeof st !== 'object' || st.ok === false) return
      accountStatus = st
      if (activeTab === 'account' && isOpen()) applyAccountStatus(st)
    }).catch(() => {})
  }

  function paneAbout() {
    return [
      '<h2 class="settings-h">О программе</h2>',
      '<div class="settings-about-brand">',
      /* 1.14: знак вместо нарисованного треугольника */
      '  <span class="settings-about-logo" aria-hidden="true">' + BRAND_MARK_SVG + '</span>',
      '  <div>',
      '    <div class="settings-about-name">MindSheet</div>',
      '    <div class="settings-caption">версия ' + APP_VERSION + ' · движок mind-map ' + ENGINE_VERSION + '</div>',
      '  </div>',
      '</div>',
      '<div class="settings-field">',
      '  <div class="settings-label">Горячие клавиши</div>',
      '<table class="settings-keys">' + KEYS_TABLE.map(([k, v]) =>
        '<tr><td><kbd>' + esc(k) + '</kbd></td><td>' + esc(v) + '</td></tr>').join('') + '</table>',
      '</div>',
      '<p class="settings-caption">Движок: wanglin2/mind-map (MIT). Оболочка: MindSheet.</p>'
    ].join('')
  }

  /* ── рендер ──────────────────────────────────────────────── */
  const PANES = { theme: paneTheme, format: paneFormat, layout: paneLayout, plugins: panePlugins, files: paneFiles, mcp: paneMcp, ai: paneAi, account: paneAccount, about: paneAbout }

  function renderTabs() {
    tabsEl.innerHTML = ''
    TABS.forEach(t => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'settings-tab' + (t.id === activeTab ? ' is-active' : '')
      b.dataset.tab = t.id
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-selected', String(t.id === activeTab))
      /* 1.13 (§4.3): на экране — только иконка; подпись уходит в title/aria */
      b.innerHTML = t.icon || t.label
      b.title = t.label
      b.setAttribute('aria-label', t.label)
      b.addEventListener('click', () => selectTab(t.id))
      tabsEl.appendChild(b)
    })
  }

  /* 2.32: каждый раздел (h2.settings-h и всё до следующего h2) - в карточку
     section.settings-sect. Узлы не клонируются, id и обработчики остаются. */
  function wrapSections() {
    const nodes = [...paneEl.childNodes]
    if (!nodes.some(n => n.nodeType === 1 && n.classList.contains('settings-h'))) return
    const frag = document.createDocumentFragment()
    let cur = null
    nodes.forEach(n => {
      if (n.nodeType === 1 && n.classList.contains('settings-h')) {
        cur = document.createElement('section')
        cur.className = 'settings-sect'
        cur.appendChild(n)
        frag.appendChild(cur)
      } else if (cur) {
        cur.appendChild(n)
      } else if (n.nodeType === 1 || (n.textContent || '').trim()) {
        frag.appendChild(n)
      }
    })
    paneEl.appendChild(frag)
  }

  function renderPane() {
    paneEl.innerHTML = (PANES[activeTab] || paneTheme)()
    paneEl.dataset.tab = activeTab
    wrapSections()
    bindPane()
    requestAnimationFrame(updateScrollHint)
  }

  function renderFoot() {
    footEl.innerHTML =
      '<button type="button" class="btn" id="settings-reset">Сбросить…</button>' +
      '<div class="settings-foot-spacer"></div>' +
      '<button type="button" class="btn btn-primary" id="settings-done">Готово</button>'
    const resetBtn = footEl.querySelector('#settings-reset')
    if (resetBtn) resetBtn.addEventListener('click', reset)
    const doneBtn = footEl.querySelector('#settings-done')
    if (doneBtn) doneBtn.addEventListener('click', close)
  }

  function selectTab(id) {
    if (!PANES[id]) id = 'theme'
    stopAccountPoll()
    activeTab = id
    try { sessionStorage.setItem('prism.settings.tab', id) } catch (_) {}
    renderTabs()
    renderPane()
    paneEl.scrollTop = 0   // 2.19 (3.6): новая вкладка — с начала, а не с чужой прокрутки
    requestAnimationFrame(updateScrollHint)
  }

  /* Значения по настройкам — после любого изменения (без пересборки панели). */
  function syncControls() {
    tabsEl.querySelectorAll('.settings-tab').forEach(t => {
      const on = t.dataset.tab === activeTab
      t.classList.toggle('is-active', on)
      t.setAttribute('aria-selected', String(on))
    })
    if (activeTab === 'mcp') bindMcpPane()
    if (activeTab === 'format') {
      syncFormatPane(paneEl, settings.format)
      return
    }
    paneEl.querySelectorAll('[data-setting]').forEach(el => {
      const key = el.dataset.setting
      let val
      if (key === 'railMode') val = currentRailMode()
      else if (key.startsWith('plugins.')) val = settings.plugins[key.slice(8)]
      else if (key.startsWith('ui.')) val = settings.ui[key.slice(3)]
      else val = settings[key]
      if (el.type === 'checkbox') {
        el.checked = !!val
      } else if (el.type === 'range') {
        el.value = String(val)
        const out = paneEl.querySelector('#set-fit-padding-out')
        if (out) out.textContent = val + ' px'
      } else if (el.classList.contains('settings-seg')) {
        const on = String(el.dataset.value) === String(val)
        el.classList.toggle('is-active', on)
        el.setAttribute('aria-checked', String(on))
      }
    })
    // свотчи палитры — из живых токенов
    const cs = getComputedStyle(document.documentElement)
    paneEl.querySelectorAll('[data-preview]').forEach(sw => {
      const name = sw.dataset.preview
      const token = { bg0: '--bg-0', panel: '--panel', amber: '--amber', teal: '--teal', ink: '--ink' }[name]
      if (token) sw.style.background = cs.getPropertyValue(token).trim()
    })
  }

  /* ── события панели ──────────────────────────────────────── */
  let paneBound = false
  let fmtBound = null // какой paneEl уже слушает «Формат» (одна подписка на элемент)

  /* 1.15: вкладка MCP — состояние сервера и кнопки. Обработчики навешиваем
     при каждой отрисовке панели: элементы пересоздаются. */
  async function refreshMcpState() {
    const shell = typeof window !== 'undefined' ? window.prismShell : null
    if (!shell || !shell.fs) return
    const dot = paneEl.querySelector('.mcp-dot')
    const text = paneEl.querySelector('#mcp-state-text')
    const btn = paneEl.querySelector('#mcp-toggle')
    const rootEl = paneEl.querySelector('#mcp-root')
    try {
      const st = await shell.fs.mcpStatus()
      const on = !!(st && st.running)
      if (dot) dot.classList.toggle('is-on', on)
      if (text) text.textContent = on ? 'работает' : 'выключен'
      if (btn) btn.textContent = on ? 'Остановить сервер' : 'Включить сервер'
      if (rootEl && st && st.root) rootEl.textContent = st.root
      if (rootEl && st && st.script) {
        const cmd = paneEl.querySelector('#mcp-cmd')
        if (cmd) cmd.textContent = 'node ' + st.script
        const pre = paneEl.querySelector('#mcp-json')
        if (pre) {
          pre.textContent = JSON.stringify({
            mcpServers: { mindsheet: { command: 'node', args: [st.script] } }
          }, null, 2)
        }
      }
    } catch (err) {
      if (text) text.textContent = 'ошибка: ' + (err && err.message || err)
    }
  }

  function bindMcpPane() {
    const shell = typeof window !== 'undefined' ? window.prismShell : null
    if (!shell || !shell.fs) return
    const btn = paneEl.querySelector('#mcp-toggle')
    if (btn) {
      btn.addEventListener('click', async () => {
        btn.disabled = true
        try {
          const st = await shell.fs.mcpStatus()
          if (st && st.running) await shell.fs.mcpStop()
          else await shell.fs.mcpStart()
        } catch (_) {}
        btn.disabled = false
        await refreshMcpState()
      })
    }
    const reveal = paneEl.querySelector('#mcp-reveal')
    if (reveal) reveal.addEventListener('click', () => { shell.fs.reveal('') })
    const copy = paneEl.querySelector('#mcp-copy')
    if (copy) {
      copy.addEventListener('click', async () => {
        const pre = paneEl.querySelector('#mcp-json')
        if (!pre) return
        try {
          await navigator.clipboard.writeText(pre.textContent)
          copy.textContent = 'Скопировано'
          setTimeout(() => { copy.textContent = 'Копировать' }, 1400)
        } catch (_) {}
      })
    }
    refreshMcpState()
  }

  /* 2.2: состояние глобальной ⌥⌘N в «Раскладке и виде».
     Клавишу регистрирует главный процесс при старте; здесь только читаем
     capture:status (register → isRegistered, R1) и показываем честный ответ:
     если занята другим приложением — так и пишем, без выдуманного «готово». */
  async function refreshCaptureState() {
    const dot = paneEl.querySelector('#capture-state .mcp-dot')
    const text = paneEl.querySelector('#capture-state-text')
    const btn = paneEl.querySelector('#capture-open')
    if (!text) return
    const shell = typeof window !== 'undefined' ? window.prismShell : null
    if (!shell || typeof shell.captureStatus !== 'function') {
      if (dot) dot.classList.remove('is-on')
      text.textContent = 'недоступно в браузере'
      if (btn) btn.hidden = true
      return
    }
    try {
      const st = await shell.captureStatus()
      const on = !!(st && st.registered)
      if (dot) dot.classList.toggle('is-on', on)
      text.textContent = on
        ? 'зарегистрирована · ' + ((st && st.label) || '⌥⌘N') + ' работает в любом приложении'
        : 'не зарегистрирована · ' + ((st && st.error) || 'клавиша занята другим приложением')
      if (btn) btn.hidden = !!(st && st.visible)   // окно уже открыто — кнопка не нужна
      // 2.2: кнопка тянет то же окно, что и ⌥⌘N — для проверки без клавиши
      if (btn && !btn.dataset.bound) {
        btn.dataset.bound = '1'
        btn.addEventListener('click', () => {
          const s = window.prismShell
          if (s && typeof s.captureOpen === 'function') s.captureOpen().catch(() => {})
          close()
        })
      }
    } catch (err) {
      if (dot) dot.classList.remove('is-on')
      text.textContent = 'ошибка: ' + (err && err.message || err)
    }
  }

  /* 2.27: клик вне списка моделей закрывает его. Слушатель один на документ
     (ставится из bindAiPane по флагу dataset.aiBound), а узлы каждый раз
     ищутся живьём — панель перерисовывается, старые ссылки протухают. */
  function closeModelsOutside(ev) {
    const pop = paneEl.querySelector('#ai-models-pop')
    if (!pop || pop.hidden) return
    if (pop.contains(ev.target)) return
    const btn = paneEl.querySelector('#ai-models-btn')
    if (btn && btn.contains(ev.target)) return
    pop.hidden = true
    if (btn) btn.setAttribute('aria-expanded', 'false')
    const inp = paneEl.querySelector('#ai-model')
    if (inp) inp.setAttribute('aria-expanded', 'false')
  }

  /* 2.22 (A1): поля вкладки «ИИ» — сохраняем сразу (input/change), без
     перерисовки панели, чтобы не терять фокус; «Проверить» → IPC ai:test. */
  function bindAiPane() {
    const applyAi = () => {
      const get = id => {
        const el = paneEl.querySelector(id)
        return el ? el.value : ''
      }
      applyPatch({
        ai: {
          url: get('#ai-url'),
          model: get('#ai-model'),
          key: get('#ai-key')
        }
      }, { rerender: false })
    }
    paneEl.querySelectorAll('[data-ai]').forEach(inp => {
      inp.addEventListener('input', applyAi)
      inp.addEventListener('change', applyAi)
    })
    /* 2.24: режим инструментов — сегменты, пишут в settings.ai, не в корень */
    paneEl.querySelectorAll('[data-ai-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.aiMode
        applyPatch({ ai: { toolMode: mode } }, { rerender: false })
        paneEl.querySelectorAll('[data-ai-mode]').forEach(b => {
          const on = b.dataset.aiMode === mode
          b.classList.toggle('is-active', on)
          b.setAttribute('aria-checked', String(on))
        })
      })
    })
    /* 2.25: тумблер «Доступ в интернет» — сразу в settings.ai.web */
    const webBox = paneEl.querySelector('#ai-web')
    if (webBox) {
      webBox.addEventListener('change', () => {
        applyPatch({ ai: { web: !!webBox.checked } }, { rerender: false })
      })
    }
    const forget = paneEl.querySelector('#ai-forget-tools')
    if (forget) {
      forget.addEventListener('click', () => {
        const st = paneEl.querySelector('#ai-forget-status')
        try {
          const r = save({ ai: { toolsNo: [] } })
          if (st) st.textContent = r && r.saved ? 'список очищен' : 'не удалось сохранить'
        } catch (_) {
          if (st) st.textContent = 'не удалось сохранить'
        }
      })
    }
    const test = paneEl.querySelector('#ai-test')
    if (test) {
      test.addEventListener('click', async () => {
        const status = paneEl.querySelector('#ai-test-status')
        const url = ((paneEl.querySelector('#ai-url') || {}).value || '').trim()
        const key = ((paneEl.querySelector('#ai-key') || {}).value || '').trim()
        const shell = typeof window !== 'undefined' ? window.prismShell : null
        if (!shell || typeof shell.aiTest !== 'function') {
          if (status) status.textContent = 'проверка доступна только в приложении'
          return
        }
        test.disabled = true
        if (status) status.textContent = 'проверяю…'
        let res = null
        try {
          res = await shell.aiTest({ url, key })
        } catch (err) {
          res = { ok: false, error: String((err && err.message) || err) }
        }
        test.disabled = false
        if (res && res.ok) {
          /* 2.27: ai:test теперь отдаёт count — подпись «связь и число моделей» */
          const n = Number(res.count)
          if (status) status.textContent = n > 0 ? 'подключение есть · моделей: ' + n : 'подключение есть'
          if (typeof opts.toast === 'function') opts.toast('Ключ работает')
        } else {
          const msg = (res && res.error) || 'нет связи'
          if (status) status.textContent = 'ошибка: ' + msg
          if (typeof opts.toast === 'function') opts.toast('ИИ: ' + msg)
        }
      })
    }

    /* ── 2.27: список моделей — кнопка, фильтр, выбор ────────────────
       Кэш живёт в settings.ai (models/modelsHost/modelsAt): кнопка сначала
       показывает его и параллельно просит свежий список; ответ заменяет кэш.
       Ошибка при живом кэше — только текст в статусе, список остаётся. */
    const mBtn = paneEl.querySelector('#ai-models-btn')
    const mPop = paneEl.querySelector('#ai-models-pop')
    const mList = paneEl.querySelector('#ai-models-list')
    const mFilter = paneEl.querySelector('#ai-models-filter')
    const mStatus = paneEl.querySelector('#ai-models-status')
    const mFoot = paneEl.querySelector('#ai-models-foot')
    const mInput = paneEl.querySelector('#ai-model')
    /* total последнего ответа: кэш хранит только 200, а «показаны 200 из N»
       должно пережить перерисовку из кэша в этом же сеансе */
    let lastTotal = 0

    const cacheModels = () => {
      const ai = (load() || {}).ai || {}
      return Array.isArray(ai.models) ? ai.models : []
    }
    const fmtAt = ms => {
      if (!Number(ms)) return ''
      try {
        return new Date(Number(ms)).toLocaleString('ru-RU',
          { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      } catch (_) { return '' }
    }

    function renderModels (models, total, query) {
      if (!mList) return
      const q = String(query || '').trim().toLowerCase()
      const all = Array.isArray(models) ? models : []
      const shown = q ? all.filter(id => String(id).toLowerCase().includes(q)) : all
      const cur = ((load() || {}).ai || {}).model || ''
      mList.innerHTML = ''
      for (const id of shown) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'settings-model' + (id === cur ? ' is-active' : '')
        b.dataset.model = id
        b.setAttribute('role', 'option')
        b.setAttribute('aria-selected', String(id === cur))
        b.title = id
        b.textContent = id
        mList.appendChild(b)
      }
      if (!shown.length) {
        const empty = document.createElement('div')
        empty.className = 'settings-model-empty'
        empty.textContent = all.length ? 'ничего не найдено' : 'список ещё не запрошен'
        mList.appendChild(empty)
      }
      if (mFoot) {
        const t = Number(total) || all.length
        if (q) mFoot.textContent = 'найдено: ' + shown.length + ' из ' + all.length
        else if (t > all.length) mFoot.textContent = 'показаны ' + all.length + ' из ' + t
        else mFoot.textContent = 'моделей: ' + all.length
      }
    }

    function openModels (keepStatus) {
      if (!mPop) return
      const ai = (load() || {}).ai || {}
      const models = Array.isArray(ai.models) ? ai.models : []
      mPop.hidden = false
      if (mBtn) mBtn.setAttribute('aria-expanded', 'true')
      if (mInput) mInput.setAttribute('aria-expanded', 'true')
      if (mFilter) mFilter.value = ''
      renderModels(models, lastTotal || models.length, '')
      if (mStatus && !keepStatus) {
        if (!models.length) {
          mStatus.textContent = 'список ещё не запрошен'
        } else {
          const host = normBase((paneEl.querySelector('#ai-url') || {}).value || '')
          const at = fmtAt(ai.modelsAt)
          mStatus.textContent = (host && ai.modelsHost && ai.modelsHost !== host)
            ? 'кэш от другого адреса — обновите список'
            : 'обновлено ' + (at || '—')
        }
      }
      /* список — в потоке панели: подкручиваем панель к нему, а не клипаем */
      if (typeof mPop.scrollIntoView === 'function') mPop.scrollIntoView({ block: 'nearest' })
      if (mFilter && typeof mFilter.focus === 'function') mFilter.focus()
      else {
        const first = mList && mList.querySelector('.settings-model')
        if (first) first.focus()
      }
    }

    /* Esc из общего onKeydown зовёт это; узлы — живьём (панель перерисовывается) */
    closeModelsPop = () => {
      const pop = paneEl.querySelector('#ai-models-pop')
      if (!pop || pop.hidden) return false
      pop.hidden = true
      const btn = paneEl.querySelector('#ai-models-btn')
      if (btn) btn.setAttribute('aria-expanded', 'false')
      const inp = paneEl.querySelector('#ai-model')
      if (inp) inp.setAttribute('aria-expanded', 'false')
      return true
    }
    const closeModels = () => closeModelsPop()

    function setModel (id) {
      if (!id) return
      /* ВАЖНО: сначала DOM — applyAi() читает три поля сразу, и следующий
         ввод в #ai-url иначе вернул бы старую модель. */
      if (mInput) mInput.value = id
      applyPatch({ ai: { model: id } }, { rerender: false })
      closeModels()
      if (typeof opts.toast === 'function') opts.toast('Модель: ' + id)
    }

    if (mList) {
      mList.addEventListener('click', ev => {
        const row = ev.target.closest('.settings-model')
        if (row && mList.contains(row)) setModel(row.dataset.model)
      })
      mList.addEventListener('keydown', ev => {
        const rows = Array.from(mList.querySelectorAll('.settings-model'))
        if (!rows.length) return
        const i = rows.indexOf(document.activeElement)
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault()
          const dir = ev.key === 'ArrowDown' ? 1 : -1
          const next = i === -1 ? 0 : (i + dir + rows.length) % rows.length
          rows[next].focus()
        } else if (ev.key === 'Home' || ev.key === 'End') {
          ev.preventDefault()
          rows[ev.key === 'Home' ? 0 : rows.length - 1].focus()
        } else if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault()
          const row = rows[i === -1 ? 0 : i]
          if (row) setModel(row.dataset.model)
        }
      })
    }

    if (mFilter) {
      mFilter.addEventListener('input', () => renderModels(cacheModels(), cacheModels().length, mFilter.value))
      mFilter.addEventListener('keydown', ev => {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault()
          const first = mList && mList.querySelector('.settings-model')
          if (first) first.focus()
        } else if (ev.key === 'Enter') {
          const first = mList && mList.querySelector('.settings-model')
          if (first) { ev.preventDefault(); setModel(first.dataset.model) }
        }
      })
    }

    if (mBtn) {
      mBtn.addEventListener('click', async () => {
        if (mPop && !mPop.hidden) { closeModels(); return }
        openModels()                        // кэш показываем сразу, не дожидаясь сети
        const url = ((paneEl.querySelector('#ai-url') || {}).value || '').trim()
        const key = ((paneEl.querySelector('#ai-key') || {}).value || '').trim()
        const shell = typeof window !== 'undefined' ? window.prismShell : null
        if (!shell || typeof shell.aiModels !== 'function') {
          if (mStatus) mStatus.textContent = 'список доступен только в приложении'
          return
        }
        mBtn.disabled = true
        if (mStatus) mStatus.textContent = 'запрашиваю…'
        let res = null
        try {
          res = await shell.aiModels({ url, key })
        } catch (err) {
          res = { ok: false, error: String((err && err.message) || err) }
        }
        mBtn.disabled = false
        if (res && res.ok && Array.isArray(res.models) && res.models.length) {
          lastTotal = Number(res.total) || res.models.length
          applyPatch({ ai: { models: res.models, modelsHost: normBase(url), modelsAt: Date.now() } },
            { rerender: false })
          if (mStatus) mStatus.textContent = 'моделей: ' + lastTotal
          openModels(true)                  // перерисовать из свежего кэша; фильтр сбрасывается
        } else {
          const msg = (res && res.error) || 'нет связи'
          if (mStatus) mStatus.textContent = 'ошибка: ' + msg
          if (typeof opts.toast === 'function') opts.toast('ИИ: ' + msg)
        }
      })
    }

    /* Один документный слушатель на всё окно настроек: клик вне списка закрывает его */
    if (!paneEl.dataset.aiBound) {
      paneEl.dataset.aiBound = '1'
      document.addEventListener('click', closeModelsOutside)
    }
  }

  function bindPane() {
    // Один раз на панель: элементы пересоздаются, а слушатели живут на paneEl
    // (иначе после N перерисовок клик применился бы N раз).
    if (!paneBound) {
      paneBound = true
      paneEl.addEventListener('click', onClickInPane)
    }
    if (activeTab === 'format') {
      // 1.6.1: зовём ВСЕГДА при отрисовке вкладки — bindFormatPane сам решает,
      // вешать ли обработчики заново (см. boundPane). Раньше стояла проверка
      // fmtBound !== paneEl, и если paneEl переиспользовался, слушатели терялись.
      fmtBound = paneEl
      bindFormatPane(paneEl, {
        getSettings: () => settings,
        // формат — одной пачкой: settings.js сохранит и вызовет applySettings(…, {format})
        onFormat: format => applyPatch({ format }, { rerender: false }),
        rerender: () => renderPane()
      })
    }
    paneEl.querySelectorAll('input[type="range"]').forEach(r => {
      if (r.dataset.fmtPath) return // ползунки «Формата» — свои слушатели (format-settings.js)
      r.addEventListener('input', () => {
        applyPatch({ [r.dataset.setting]: Number(r.value) }, { rerender: false })
      })
    })
    paneEl.querySelectorAll('input[type="checkbox"]').forEach(c => {
      if (c.dataset.fmtToggle) return // тумблеры «Формата» — свои слушатели
      c.addEventListener('change', () => {
        const key = c.dataset.setting
        if (!key) return // 2.25: тумблеры вкладки «ИИ» (#ai-web) — свои слушатели
        const patch = key.startsWith('plugins.')
          ? { plugins: { [key.slice(8)]: c.checked } }
          : { ui: { [key.slice(3)]: c.checked } }
        applyPatch(patch, { rerender: false })
      })
    })
    const imp = paneEl.querySelector('#set-import')
    if (imp) {
      imp.addEventListener('click', ev => {
        ev.stopPropagation()
        const input = document.getElementById('file-input')
        if (input) input.click()
      })
    }
    if (activeTab === 'layout') refreshCaptureState()
    if (activeTab === 'ai') bindAiPane()
    if (activeTab === 'account') bindAccountPane()
    syncControls()
  }

  function onClickInPane(ev) {
    // «Формат»: свои чипы/сегменты/сброс — свои обработчики (format-settings.js)
    if (ev.target.closest('[data-fmt-color],[data-fmt-seg],#fmt-reset')) return
    const seg = ev.target.closest('.settings-seg')
    if (seg && paneEl.contains(seg)) {
      const key = seg.dataset.setting
      const raw = seg.dataset.value
      if (key === 'railMode') {
        // режим панели — через rail-state, не через localStorage настроек
        applyRailMode(raw)
        paneEl.querySelectorAll('.settings-seg[data-setting="railMode"]').forEach(b => {
          const on = b.dataset.value === raw
          b.classList.toggle('is-active', on)
          b.setAttribute('aria-checked', String(on))
        })
        return
      }
      let value = raw
      if (key === 'fontScale' || key === 'lineWidthScale') value = Number(raw)
      applyPatch({ [key]: value }, { rerender: false })
      return
    }
    const ex = ev.target.closest('[data-export]')
    if (ex && paneEl.contains(ex)) {
      ev.stopPropagation()
      runExport(ex.dataset.export)
    }
  }

  /* ── импорт/экспорт внутри окна ──────────────────────────── */
  async function runExport(format) {
    const api = io()
    if (!api || typeof api.export !== 'function') {
      if (typeof opts.toast === 'function') opts.toast('Файлы ещё не готовы')
      return
    }
    const res = await api.export(format)
    if (res && res.filename) dirtyFileLabel = 'экспорт: ' + res.filename
    renderPane()
  }

  async function importFile(file) {
    const api = io()
    if (!api || typeof api.importFile !== 'function' || !file) return
    const res = await api.importFile(file)
    if (res && res.ok) {
      dirtyFileLabel = 'импорт: ' + res.file
      if (typeof opts.onImported === 'function') opts.onImported(res)
    }
    if (isOpen()) renderPane()
  }

  /* ── открытие/закрытие ───────────────────────────────────── */
  function isOpen() {
    return !root.hidden && root.classList.contains('is-open')
  }

  function focusables() {
    return Array.from(root.querySelectorAll(
      'button:not([disabled]), [tabindex]:not([tabindex="-1"]), input, select, textarea, a[href]'
    )).filter(el => el.offsetParent !== null || el === document.activeElement)
  }

  function onKeydown(ev) {
    if (!isOpen()) return
    /* 2.27: Esc сначала закрывает список моделей — иначе он закрыл бы всё окно
       настроек (ветка ниже). Перехват обязан стоять до общего Esc. */
    if (ev.key === 'Escape' && closeModelsPop()) {
      ev.preventDefault()
      ev.stopPropagation()
      return
    }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      close()
      return
    }
    if (ev.key === 'Tab') {
      // Вперёд/назад по форме. Раньше стоял preventDefault без перевода фокуса —
      // Tab застревал на вкладке, а в движок уходил «создать узел» (§6, 1.3.2).
      const list = focusables()
      if (!list.length) return
      const cur = list.indexOf(document.activeElement)
      const step = ev.shiftKey ? -1 : 1
      let next = cur === -1
        ? (ev.shiftKey ? list.length - 1 : 0)
        : (cur + step + list.length) % list.length
      ev.preventDefault()
      ev.stopPropagation()
      if (activeTab === 'format') {
        // Радиогруппа «Формата» = один Tab-шаг: из группы фокус уходит дальше,
        // внутри группы — только на выбранную (иначе Tab застревает на 4 кнопках).
        const grp = document.activeElement.closest && document.activeElement.closest('[role="radiogroup"]')
        if (grp) {
          const members = new Set(Array.from(grp.querySelectorAll('button')))
          let k = 0
          while (k < list.length && members.has(list[next])) {
            next = (next + step + list.length) % list.length
            k++
          }
        }
      }
      // tabindex=-1 у невидимой радиокнопки группы: заголовок группы — вкладка
      const target = list[next]
      if (target && target.getAttribute('tabindex') === '-1') {
        const g = target.closest('[role="radiogroup"]')
        const pick = g && (g.querySelector('[data-fmt-seg][aria-checked="true"]') || g.querySelector('[data-fmt-seg]'))
        if (pick) { pick.focus(); return }
      }
      target.focus()
      return
    }
    if (ev.code === 'ArrowLeft' || ev.code === 'ArrowRight') {
      // Стрелки — только когда фокус на вкладках (иначе они листают значение слайдера).
      const activeEl = document.activeElement
      // «Формат»: стрелки в группе радиокнопок — выбрать соседнюю (как в macOS)
      const grp = activeEl && activeEl.closest && activeEl.closest('#settings .settings-pane [role="radiogroup"]')
      if (grp && activeEl.matches('[data-fmt-seg]')) {
        ev.preventDefault()
        ev.stopPropagation()
        const btns = Array.from(grp.querySelectorAll('[data-fmt-seg]'))
        const i = btns.indexOf(activeEl)
        const dir = ev.code === 'ArrowRight' ? 1 : -1
        const nextBtn = btns[(i + dir + btns.length) % btns.length]
        if (nextBtn) nextBtn.click()
        if (nextBtn) nextBtn.focus()
        return
      }
      if (activeEl && activeEl.closest('.settings-tabs')) {
        ev.preventDefault()
        const i = TABS.findIndex(t => t.id === activeTab)
        const next = (i + (ev.code === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length
        selectTab(TABS[next].id)
        const btn = tabsEl.querySelector('.settings-tab.is-active')
        if (btn) btn.focus()
      }
    }
  }

  function open(tab) {
    if (tab && PANES[tab]) activeTab = tab
    lastFocus = document.activeElement
    settings = load()
    applyUiFlags(settings)
    accountRecoverOpen = false
    accountMsg = ''
    root.hidden = false
    root.classList.remove('is-closing')   // 1.14: открыли во время закрытия
    root.classList.add('is-open')
    document.documentElement.dataset.settingsOpen = '1'
    renderTabs()
    renderPane()
    renderFoot()
    syncControls()
    // фокус — в первую вкладку (или «Готово»)
    const focusTarget = tabsEl.querySelector('.settings-tab.is-active') ||
      footEl.querySelector('#settings-done')
    if (focusTarget) focusTarget.focus()
    document.addEventListener('keydown', onKeydown, true)
    window.__settingsOpen = true
    return true
  }

  function close() {
    if (!isOpen()) {
      // страховка: hidden мог не выставиться
      root.hidden = true
      return false
    }
    /* 1.14: сначала проигрываем закрытие (170 мс), потом скрываем —
       иначе окно пропадает мгновенно и анимации не видно. */
    if (root.hidden) root.hidden = false   // страховка: без display анимации не бывает
    root.classList.remove('is-open')
    root.classList.add('is-closing')
    let closed = false
    const finishClose = () => {
      if (closed) return
      // окно успели открыть заново — не скрывать
      if (root.classList.contains('is-open')) { closed = true; root.classList.remove('is-closing'); return }
      closed = true
      root.classList.remove('is-closing')
      root.hidden = true
      delete document.documentElement.dataset.settingsOpen
    }
    /* Слушаем только карточку: animationend всплывает и от дочерних элементов
       (табы, панель, подвал), из-за чего закрытие затягивалось на ~640 мс. */
    const card = root.querySelector('.settings-card')
    if (card) {
      /* once:false — анимаций может быть несколько; снимаем после закрытия */
      const onEnd = ev => { if (ev.target === card) finishClose() }
      card.addEventListener('animationend', onEnd)
      setTimeout(() => card.removeEventListener('animationend', onEnd), 400)
    }
    setTimeout(finishClose, 230)   // страховка: animationend может не прийти
    document.removeEventListener('keydown', onKeydown, true)
    window.__settingsOpen = false
    stopAccountPoll()
    try {
      if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus()
      else {
        const b = document.getElementById('btn-settings')
        if (b) b.focus()
      }
    } catch (_) {}
    return true
  }

  function toggle(tab) {
    if (isOpen()) { close(); return false }
    open(tab)
    return true
  }

  /* ── скрим, крестик, файловый input ─────────────────────── */
  const scrim = root.querySelector('.settings-scrim')
  if (scrim) scrim.addEventListener('click', close)
  const xBtn = root.querySelector('#settings-close')
  if (xBtn) xBtn.addEventListener('click', close)

  const fileInput = document.getElementById('file-input')
  if (fileInput) {
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0]
      if (file) importFile(file)
      fileInput.value = ''
    })
  }

  /* Стартовое состояние: html[data-rail]/[data-stats] по сохранённым настройкам */
  applyUiFlags(settings)

  const api = {
    open,
    close,
    toggle,
    isOpen,
    reset,
    setTheme: mode => applyPatch({ theme: mode }, { rerender: true }),
    settings: () => JSON.parse(JSON.stringify(settings)),
    reload: () => {
      /* 2.34: синхронизация принесла новые настройки - применяем и в движке */
      settings = load()
      applyTheme(settings.theme)
      applyUiFlags(settings)
      try {
        if (typeof opts.applySettings === 'function') opts.applySettings(settings, { reset: true })
      } catch (_) {}
      if (isOpen()) { renderPane(); syncControls() }
    },
    importFile,
    exportFormat: runExport,
    errors: () => errors.slice(),
    /* settings.js сам слушает #file-input (settings.css не нужен); при
       пересоздании окна (не бывает в 1.2) — снять старые слушатели. */
    _detach: () => {
      document.removeEventListener('keydown', onKeydown, true)
      window.__settingsOpen = false
    }
  }
  window.__settings = api
  return api
}

export default initSettings