// MindSheet v1.7 — вкладка «Формат» в настройках (ПЛАН-v1.6 §3–§5, v1.7 §6).
//
// Три группы, каждая — свой блок полей:
//   Темы   — форма, заливка (палитра + свой цвет), прозрачность фона,
//            обводка (цвет + толщина), скругление, тень, «применить к»;
//   Линии  — цвет, режим толщины (постоянная/убывающая), толщина, шаг, стиль,
//            «под текстом»;
//   Текст  — размер по трём уровням, цвет, жирность, «Сбросить формат».
//
// 1.7: блок «Пресеты» убран целиком — вместе с готовыми наборами и чужими
// названиями. Кнопка «Сбросить формат» осталась и переехала в конец «Текста».
//
// Живое применение: каждое изменение → onPatch({format: …}) → settings.js
// сохранит в localStorage и вызовет ui.js applySettings → applyFormatTheme
// (buildTheme → setThemeConfig; форма/скругление — mm.reRender()).

import { DEFAULTS, PALETTE_IDS } from './settings-state.js'
/* 2.11: перечень гамм и их цвета — один источник (PALETTES в theme-prism.js).
   Импортируется только данные, модуль темы не тянет DOM. */
import { PALETTES } from './theme-prism.js'

/* Палитра Prism (§3.2.1/§7.5): те же цвета, что у ветвей и акцентов оболочки. */
const PALETTE = [
  { id: 'amber', label: 'Янтарь', color: '#d4884a' },
  { id: 'teal', label: 'Тил', color: '#5f8f88' },
  { id: 'sage', label: 'Шалфей', color: '#7d9668' },
  { id: 'clay', label: 'Глина', color: '#c06a4e' },
  { id: 'lilac', label: 'Сирень', color: '#8b7aa8' },
  { id: 'stone', label: 'Камень', color: '#9a948a' }
]

/* Фоновые цвета для заливки узлов — светлые, «бумажные». */
const FILLS = [
  { id: 'paper', label: 'Бумага', color: '#ffffff' },
  { id: 'sand', label: 'Песок', color: '#f4eee5' },
  { id: 'mint', label: 'Мята', color: '#e6efe9' },
  { id: 'sky', label: 'Небо', color: '#e4ebf2' },
  { id: 'blush', label: 'Румянец', color: '#f5e6e0' },
  { id: 'ink', label: 'Чернила', color: '#2a2723' }
]

const SHAPES = [
  { id: 'rectangle', label: 'Прямоугольник' },
  { id: 'roundedRectangle', label: 'Скруглённый' },
  { id: 'pill', label: 'Пилюля' },
  { id: 'ellipse', label: 'Эллипс' },
  { id: 'diamond', label: 'Ромб' }
]

const APPLY_TO = [
  { id: 'all', label: 'Все' },
  { id: 'root', label: 'Корень' },
  { id: 'second', label: 'Второй уровень' },
  { id: 'deeper', label: 'Глубже' }
]

const WIDTH_MODES = [
  { id: 'fixed', label: 'Постоянная' },
  { id: 'descending', label: 'Убывающая' }
]

const DASHES = [
  { id: 'solid', label: 'Сплошная' },
  { id: 'dash', label: 'Пунктир' },
  { id: 'dots', label: 'Точки' }
]

const WEIGHTS = [
  { id: 'normal', label: 'Обычная' },
  { id: 'bold', label: 'Полужирная' }
]

/* 1.6.1: панель, на которой уже висят обработчики bindFormatPane.
   Живёт на уровне модуля, потому что settings.js создаёт новую панель при
   каждой перерисовке, а зовёт bindFormatPane только один раз на элемент. */
let boundPane = null

function esc(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function clone(v) {
  return JSON.parse(JSON.stringify(v))
}

/** Значение по «пути» вида 'theme.fill' в объекте format. */
export function getPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj)
}

/** Глубокая копия format + установка значения по пути (для патча настроек). */
export function setPath(format, path, value) {
  const out = clone(format || DEFAULTS.format)
  const keys = String(path).split('.')
  let o = out
  for (let i = 0; i < keys.length - 1; i++) {
    if (!o[keys[i]] || typeof o[keys[i]] !== 'object') o[keys[i]] = {}
    o = o[keys[i]]
  }
  o[keys[keys.length - 1]] = value
  return out
}

/* ── элементы полей ──────────────────────────────────────────── */

function colorRow(label, path, value, hint) {
  const chips = PALETTE.map(p =>
    '<button type="button" class="fmt-chip" data-fmt-color="' + path + '" data-value="' + p.color + '"' +
    ' title="' + esc(p.label) + '" aria-label="' + esc(p.label) + '"' +
    ' style="--chip:' + p.color + '"' + (String(value).toLowerCase() === p.color ? ' aria-pressed="true"' : ' aria-pressed="false"') +
    '></button>').join('')
  return [
    '<div class="fmt-field">',
    '  <div class="fmt-label">' + esc(label) + '</div>',
    '  <div class="fmt-color-row">',
    '    <input type="color" class="fmt-color" data-fmt-path="' + path + '" value="' + esc(value) + '" aria-label="' + esc(label) + '">',
    '    <div class="fmt-chips" role="group" aria-label="' + esc(label) + ' — палитра">' + chips + '</div>',
    '    <code class="fmt-hex">' + esc(value) + '</code>',
    '  </div>',
    hint ? '  <p class="fmt-hint">' + esc(hint) + '</p>' : '',
    '</div>'
  ].join('')
}

function fillRow(value) {
  const chips = FILLS.map(p =>
    '<button type="button" class="fmt-chip fmt-chip-fill" data-fmt-color="theme.fill" data-value="' + p.color + '"' +
    ' title="' + esc(p.label) + '" aria-label="' + esc(p.label) + '"' +
    ' style="--chip:' + p.color + '"' + (String(value).toLowerCase() === p.color ? ' aria-pressed="true"' : ' aria-pressed="false"') +
    '></button>').join('')
  return [
    '<div class="fmt-field">',
    '  <div class="fmt-label">Заливка</div>',
    '  <div class="fmt-color-row">',
    '    <input type="color" class="fmt-color" data-fmt-path="theme.fill" value="' + esc(value) + '" aria-label="Заливка">',
    '    <div class="fmt-chips" role="group" aria-label="Заливка — палитра">' + chips + '</div>',
    '    <code class="fmt-hex">' + esc(value) + '</code>',
    '  </div>',
    '  <p class="fmt-hint">Цвет узлов (фоны тем). Прозрачность — ниже.</p>',
    '</div>'
  ].join('')
}

function rangeRow(label, path, value, min, max, step, unit, hint) {
  return [
    '<div class="fmt-field">',
    '  <div class="fmt-label">' + esc(label) + '</div>',
    '  <div class="fmt-range-row">',
    '    <input type="range" class="fmt-range" data-fmt-path="' + path + '" min="' + min + '" max="' + max +
    '" step="' + step + '" value="' + value + '" aria-label="' + esc(label) + '">',
    '    <output class="fmt-range-out" data-fmt-out="' + path + '">' + esc(value) + (unit || '') + '</output>',
    '  </div>',
    hint ? '  <p class="fmt-hint">' + esc(hint) + '</p>' : '',
    '</div>'
  ].join('')
}

function segRow(label, path, options, current, hint) {
  // Ровер (как macOS/Polaris): в группе один Tab-шаг — tabindex 0 у выбранной,
  // -1 у остальных; переключение — стрелками (settings.js onKeydown).
  const btns = options.map(o => {
    const on = String(o.id) === String(current)
    return '<button type="button" class="fmt-seg' + (on ? ' is-active' : '') + '"' +
      ' role="radio" aria-checked="' + on + '" tabindex="' + (on ? '0' : '-1') + '"' +
      ' data-fmt-seg="' + path + '" data-value="' + o.id + '"' +
      (o.hint ? ' title="' + esc(o.hint) + '"' : '') + '>' + esc(o.label) + '</button>'
  }).join('')
  return [
    '<div class="fmt-field">',
    '  <div class="fmt-label">' + esc(label) + '</div>',
    '  <div class="fmt-seg-row" role="radiogroup" aria-label="' + esc(label) + '">' + btns + '</div>',
    hint ? '  <p class="fmt-hint">' + esc(hint) + '</p>' : '',
    '</div>'
  ].join('')
}

function toggleRow(label, path, on, hint) {
  return '<label class="fmt-toggle-row">' +
    '<span class="fmt-toggle-text">' + esc(label) +
    (hint ? '<span class="fmt-hint">' + esc(hint) + '</span>' : '') + '</span>' +
    '<input type="checkbox" class="fmt-toggle" role="switch" data-fmt-toggle="' + path + '"' +
    (on ? ' checked' : '') + ' aria-label="' + esc(label) + '">' +
    '<span class="fmt-switch" aria-hidden="true"></span>' +
    '</label>'
}

/* ── группы ──────────────────────────────────────────────────── */

/* 1.8: настройки упрощены. Осталось только то, что пользователь меняет руками:
   форма, фон, обводка, линии, размер текста. Убраны: «применить к» (всегда ко
   всем), «шаг убывания» (фиксированный), скругление (задаётся формой),
   три размера текста (один ползунок масштабирует все три), жирность.
   Значения этих полей остаются в схеме и применяются — их просто больше не
   видно, чтобы панель не пугала длиной. */
/* 1.10 (§4): стили расположения карты — пять понятных вариантов.
   Приоритет: стиль карты (map.layout) > общий (settings.format.layout) >
   logicalStructure. Тот же перечень использует меню «⋮ → Стиль» в обзоре. */
export const LAYOUTS = [
  { id: 'logicalStructure', label: 'По уровням', hint: 'все темы справа, одна под другой' },
  { id: 'mindMap', label: 'В две стороны', hint: 'от центра вправо и влево' },
  { id: 'logicalStructureLeft', label: 'Слева', hint: 'все темы слева' },
  { id: 'organizationStructure', label: 'Сверху вниз', hint: 'как схема подчинения' },
  { id: 'timeline', label: 'Шкала', hint: 'по горизонтали, как лента времени' },
  /* 2.23 (L1): «Рыбий скелет» — движок умеет fishbone (K.LAYOUT.FISHBONE,
     класс Fg в карте px). Кости рисует сам движок; см. ui.js про
     customTransformNodeLinePath на косых линиях. */
  { id: 'fishbone', label: 'Рыбий скелет', hint: 'причины и следствия по костям' }
]

export const LAYOUT_IDS = LAYOUTS.map(o => o.id)
export const DEFAULT_LAYOUT = 'logicalStructure'

/* 2.11: цветовая гамма карты — шесть готовых наборов, у каждого превью
   из шести полосок (цвета линий ветвей по порядку). Тёмная тема осветляет
   их сама — превью показывает «светлую» палитру на любом фоне. */
function paletteRow(current) {
  const active = PALETTE_IDS.includes(current) ? current : 'prism'
  const btns = PALETTE_IDS.map(id => {
    const p = PALETTES[id] || { label: id, colors: [] }
    const bars = p.colors.map((c, i) =>
      '<span class="fmt-pal-bar" style="--pal:' + c + '" data-i="' + i + '"></span>').join('')
    const on = id === active
    return '<button type="button" class="fmt-palette' + (on ? ' is-active' : '') + '"' +
      ' data-fmt-palette="' + id + '" data-value="' + id + '"' +
      ' role="radio" aria-checked="' + on + '" aria-pressed="' + on + '"' +
      ' tabindex="' + (on ? '0' : '-1') + '"' +
      ' title="' + esc(p.label) + '" aria-label="' + esc(p.label) + '">' +
      '<span class="fmt-pal-bars" aria-hidden="true">' + bars + '</span>' +
      '<span class="fmt-pal-label">' + esc(p.label) + '</span>' +
      '</button>'
  }).join('')
  return [
    '<div class="fmt-field">',
    '  <div class="fmt-label">Цвета</div>',
    '  <div class="fmt-palette-grid" role="radiogroup" aria-label="Цвета линий и фон">' + btns + '</div>',
    '  <p class="fmt-hint">Цвета линий и фон карты. Текст следует теме</p>',
    '</div>'
  ].join('')
}

function layoutRow(current, palette) {
  return [
    '<section class="fmt-group" data-group="layout">',
    '  <h3 class="fmt-group-h">Стиль карты</h3>',
    segRow('Расположение', 'layout', LAYOUTS, current,
      'По уровням — все темы справа. В две стороны — от центра вправо и влево'),
    paletteRow(palette),
    '</section>'
  ].join('')
}

function groupThemes(f) {
  const t = f.theme
  return [
    '<section class="fmt-group" data-group="themes">',
    '  <h3 class="fmt-group-h">Темы</h3>',
    segRow('Форма', 'theme.shape', SHAPES, t.shape),
    /* 1.11 (§1): фон под текстом по умолчанию выключен — новый узел не должен
       появляться белым прямоугольником. Палитра заливки показывается только
       когда фон включён. */
    toggleRow('Фон у тем', 'theme.fillVisible', t.fillVisible === true,
      'выключено — только текст и рамка, без плашки'),
    /* Палитра видна всегда, но при выключенном фоне блокируется — чтобы
       переключатель не «прыгал» и было видно, какой цвет выбрался бы. */
    '<div class="fmt-sub' + (t.fillVisible === true ? '' : ' is-muted') + '">',
    fillRow(t.fill),
    rangeRow('Прозрачность', 'theme.fillOpacity', t.fillOpacity, 0, 100, 1, ' %'),
    '</div>',
    colorRow('Рамка', 'theme.border', t.border),
    rangeRow('Толщина рамки', 'theme.borderWidth', t.borderWidth, 0, 6, 0.5, ' px'),
    '</section>'
  ].join('')
}

function groupLines(f) {
  const l = f.line
  return [
    '<section class="fmt-group" data-group="lines">',
    '  <h3 class="fmt-group-h">Линии</h3>',
    colorRow('Цвет', 'line.color', l.color),
    segRow('Толщина', 'line.widthMode', WIDTH_MODES, l.widthMode),
    rangeRow('Значение', 'line.width', l.width, 1, 6, 0.1, ''),
    toggleRow('Линия под текстом (как MindNode)', 'line.underText', l.underText,
      'включено — ветвь идёт по низу темы, текст над линией; выключено — линия останавливается за 10 px до темы. В «Сверху вниз», «Шкале» и «Рыбьем скелете» вид прежний'),
    '</section>'
  ].join('')
}

/* Текст: один ползунок «размер» вместо трёх. Меняет все три уровня вместе,
   сохраняя их относительную разницу (16/14/13 при 16). */
function groupText(f) {
  const x = f.text
  const auto = x.colorMode !== 'custom'
  return [
    '<section class="fmt-group" data-group="text">',
    '  <h3 class="fmt-group-h">Текст</h3>',
    rangeRow('Размер', 'text.sizeRoot', x.sizeRoot, 12, 24, 1, '',
      'один размер на все уровни'),
    /* 1.11 (§2): цвет по умолчанию автоматический — белый на тёмной теме,
       чёрный на светлой. Переключатель «Свой цвет» позволяет задать свой;
       при смене темы свой цвет сохраняется. */
    toggleRow('Свой цвет', 'text.customColor', !auto,
      auto ? 'включено — следовать теме: белый на тёмной, чёрный на светлой' : 'выключено — цвет идёт за темой'),
    !auto ? colorRow('Цвет', 'text.color', x.color || '#1a1815') : '',
    '  <div class="fmt-actions">',
    '    <button type="button" class="btn" id="fmt-reset">Сбросить формат</button>',
    '    <span class="fmt-hint fmt-hint-inline">возвращает вид MindSheet по умолчанию</span>',
    '  </div>',
    '</section>'
  ].join('')
}

/**
 * HTML панели «Формат».
 * @param {object} settings  полные настройки (settings.format)
 */
export function renderFormatPane(settings) {
  const f = (settings && settings.format) || DEFAULTS.format
  return [
    '<h2 class="settings-h">Формат</h2>',
    '<p class="settings-note">Как выглядит карта. Меняется сразу, без кнопки «Применить».</p>',
    layoutRow(f.layout || DEFAULT_LAYOUT, f.palette || DEFAULTS.format.palette),
    groupThemes(f),
    groupLines(f),
    groupText(f)
  ].join('')
}

/* ── значения полей обратно в DOM (после смены пресета/сброса) ── */

export function syncFormatPane(paneEl, format) {
  if (!paneEl || !format) return
  paneEl.querySelectorAll('[data-fmt-path]').forEach(el => {
    const v = getPath(format, el.dataset.fmtPath)
    if (v === undefined) return
    if (el.type === 'range') {
      el.value = String(v)
      const out = paneEl.querySelector('[data-fmt-out="' + el.dataset.fmtPath + '"]')
      if (out) out.textContent = String(v) + (el.dataset.fmtPath.includes('Opacity') ? ' %'
        : el.dataset.fmtPath === 'theme.borderWidth' ? ' px' : '')
    } else {
      el.value = String(v)
      const hex = el.parentElement && el.parentElement.querySelector('.fmt-hex')
      if (hex) hex.textContent = String(v)
    }
  })
  paneEl.querySelectorAll('[data-fmt-toggle]').forEach(el => {
    el.checked = !!getPath(format, el.dataset.fmtToggle)
  })
  paneEl.querySelectorAll('[data-fmt-seg]').forEach(el => {
    const on = String(getPath(format, el.dataset.fmtSeg)) === el.dataset.value
    el.classList.toggle('is-active', on)
    el.setAttribute('aria-checked', String(on))
  })
  paneEl.querySelectorAll('[data-fmt-color]').forEach(el => {
    const cur = String(getPath(format, el.dataset.fmtColor)).toLowerCase()
    el.setAttribute('aria-pressed', String(cur === el.dataset.value))
  })
  // 2.11: активная гамма
  const pal = PALETTE_IDS.includes(format.palette) ? format.palette : 'prism'
  paneEl.querySelectorAll('[data-fmt-palette]').forEach(el => {
    const on = el.dataset.fmtPalette === pal
    el.classList.toggle('is-active', on)
    el.setAttribute('aria-checked', String(on))
    el.setAttribute('aria-pressed', String(on))
    el.tabIndex = on ? 0 : -1
  })
}

/* Слушатели полей панели «Формат».
 * @param {HTMLElement} paneEl  .settings-pane (живёт между перерисовками)
 * @param {object} handlers
 *   getSettings() → полные настройки
 *   onFormat(format) — новый format целиком (settings.js: save + apply)
 *   rerender() — перерисовать панель (после пресета/сброса)
 */
export function bindFormatPane(paneEl, handlers) {
  if (!paneEl) return
  // 1.6.1: одна подписка на элемент. settings.js запоминает paneEl в fmtBound,
  // поэтому после ухода с вкладки и возврата bindPane() повторно НЕ вызывается —
  // а панель к тому моменту перерисована полностью (innerHTML), и старые
  // слушатели умерли вместе с элементами. Отсюда был баг: сменил заливку один
  // раз — дальше ни один чип не срабатывает. Модуль сам помнит, где уже висят
  // обработчики, и перевешивает их на новую панель.
  if (paneEl === boundPane) return
  boundPane = paneEl
  const fmt = () => (handlers.getSettings && handlers.getSettings().format) || DEFAULTS.format
  const apply = (format) => {
    if (handlers.onFormat) handlers.onFormat(format)
  }
  const patchOne = (path, value) => {
    // любая ручная правка → пресет больше не «как есть»
    let next = setPath(fmt(), path, value)
    /* 2.19 (№ 31): ползунок «Размер» один на все уровни — двигаем и второй,
       и глубокий уровень вместе с корнем (корень, −2, −3), иначе менялся
       только корень, а подписи уровней оставались прежними. */
    if (path === 'text.sizeRoot') {
      const v = Number(value) || 16
      const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
      next = setPath(next, 'text.sizeSecond', clamp(v - 2, 12, 24))
      next = setPath(next, 'text.sizeNode', clamp(v - 3, 12, 24))
    }
    if (path !== 'preset') next.preset = 'custom'
    apply(next)
  }

  paneEl.addEventListener('input', ev => {
    const el = ev.target
    if (el.matches('[data-fmt-path][type="range"]')) {
      const v = Number(el.value)
      const out = paneEl.querySelector('[data-fmt-out="' + el.dataset.fmtPath + '"]')
      if (out) out.textContent = String(v) + (el.dataset.fmtPath.includes('Opacity') ? ' %'
        : el.dataset.fmtPath === 'theme.borderWidth' ? ' px' : '')
      // слайдеры шлют input каждый пиксель — ui.js держит 80 мс задержку (R1)
      patchOne(el.dataset.fmtPath, v)
      return
    }
    if (el.matches('[data-fmt-path][type="color"]')) {
      const hex = el.parentElement && el.parentElement.querySelector('.fmt-hex')
      if (hex) hex.textContent = el.value
      patchOne(el.dataset.fmtPath, el.value)
    }
  })

  paneEl.addEventListener('change', ev => {
    const el = ev.target
    if (el.matches('[data-fmt-path][type="color"]')) {
      patchOne(el.dataset.fmtPath, el.value)
      return
    }
    if (el.matches('[data-fmt-toggle]')) {
      /* 1.11: переключатель «Свой цвет» хранится не как булево, а как режим
         text.colorMode ('auto' | 'custom') — так его читает buildTheme. */
      const path = el.dataset.fmtToggle
      if (path === 'text.customColor') {
        patchOne('text.colorMode', el.checked ? 'custom' : 'auto')
      } else if (path === 'theme.fillVisible') {
        patchOne('theme.fillVisible', el.checked)
        /* 2.20 (O-1): блок «Заливка/Прозрачность» разблокируется сразу,
           без перерисовки вкладки. */
        const group = el.closest ? el.closest('.fmt-group') : null
        const sub = group ? group.querySelector('.fmt-sub') : null
        if (sub) sub.classList.toggle('is-muted', !el.checked)
      } else {
        patchOne(path, el.checked)
      }
      /* Поля, которые показываются только при включённом переключателе
         (палитра заливки, поле цвета), перерисовываем: перерисовку делают
         вызывающие — ui.js перерисует вкладку после patch. */
    }
  })

  paneEl.addEventListener('click', ev => {
    const chip = ev.target.closest('[data-fmt-color]')
    if (chip && paneEl.contains(chip)) {
      ev.preventDefault()
      paneEl.querySelectorAll('[data-fmt-color="' + chip.dataset.fmtColor + '"]').forEach(c => {
        c.setAttribute('aria-pressed', String(c === chip))
      })
      const input = paneEl.querySelector('input[data-fmt-path="' + chip.dataset.fmtColor + '"]')
      if (input) input.value = chip.dataset.value
      const row = chip.closest('.fmt-color-row')
      const hex = row && row.querySelector('.fmt-hex')
      if (hex) hex.textContent = chip.dataset.value
      patchOne(chip.dataset.fmtColor, chip.dataset.value)
      return
    }
    const pal = ev.target.closest('[data-fmt-palette]')
    if (pal && paneEl.contains(pal)) {
      ev.preventDefault()
      paneEl.querySelectorAll('[data-fmt-palette]').forEach(b => {
        const on = b === pal
        b.classList.toggle('is-active', on)
        b.setAttribute('aria-checked', String(on))
        b.setAttribute('aria-pressed', String(on))
        b.tabIndex = on ? 0 : -1
      })
      patchOne('palette', pal.dataset.fmtPalette)
      return
    }
    const seg = ev.target.closest('[data-fmt-seg]')
    if (seg && paneEl.contains(seg)) {
      ev.preventDefault()
      paneEl.querySelectorAll('[data-fmt-seg="' + seg.dataset.fmtSeg + '"]').forEach(b => {
        const on = b === seg
        b.classList.toggle('is-active', on)
        b.setAttribute('aria-checked', String(on))
      })
      patchOne(seg.dataset.fmtSeg, seg.dataset.value)
      return
    }
    if (ev.target.closest('#fmt-reset')) {
      ev.preventDefault()
      // 1.7: сброс — это DEFAULTS.format (прежний «вид Prism»). Копия из
      // константы, чтобы правки на странице не испортили DEFAULTS.
      apply(clone(DEFAULTS.format))
      if (handlers.rerender) handlers.rerender()
    }
  })
}

export default renderFormatPane
