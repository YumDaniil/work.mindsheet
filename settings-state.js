// MindSheet v1.3.2 — состояние настроек (§5.3).
//
// Одна точка хранения для окна настроек на ⌘,:
//   localStorage['mindsheet.settings'] = {version:1, …DEFAULTS}
//
// Ключ ОТДЕЛЬНЫЙ от 'mindsheet.sheets' — сброс карт не трогает настройки
// и наоборот. Старый ключ первой части 'mindsheet.theme' (JSON-строка)
// читается как совместимость, но больше не пишется: тема живёт в settings.
//
// Инвариант: applyTheme() пишет dataset.theme=схема, dataset.themeMode=режим.
// Pre-paint-скрипт в index.html читает те же поля, поэтому reload не мигает.

export const SETTINGS_KEY = 'mindsheet.settings'
export const LEGACY_THEME_KEY = 'mindsheet.theme' // часть 1 — только чтение
export const SETTINGS_VERSION = 1
export const THEME_MODES = ['light', 'dark', 'system']

/** Множители сегментов §5.2 («Общие»). */
export const FONT_SCALES = [0.9, 1, 1.1]       // 90 % / 100 % / 110 %
export const LINE_SCALES = [0.8, 1, 1.2]       // тонкие / обычные / жирные
export const BRANCH_DIRECTIONS = ['right', 'both']

/* ── «Формат» (1.6, §5.1) ─────────────────────────────────────
   Одно место для перечней: их читают и format-settings.js (поля), и
   buildTheme (theme-prism.js). Пресеты — §4.6 плана. */
export const FORMAT_SHAPES = ['rectangle', 'roundedRectangle', 'pill', 'ellipse', 'diamond']
export const FORMAT_APPLY = ['all', 'root', 'second', 'deeper']
export const FORMAT_WIDTH_MODES = ['fixed', 'descending']
export const FORMAT_DASHES = ['solid', 'dash', 'dots']
export const FORMAT_WEIGHTS = ['normal', 'bold']
/* 2.11: цветовые гаммы карты — ключи PALETTES в theme-prism.js (значения
   дублируются строкой, чтобы settings-state.js не тянул модуль темы). */
export const PALETTE_IDS = ['prism', 'warm', 'cool', 'nature', 'night', 'vivid']
export const DEFAULT_PALETTE = 'prism'
/* 1.10 (§4): стили расположения карты — ключи движка (vendor/simpleMindMap).
   2.23 (L1): + fishbone («Рыбий скелет») — движок его умеет. */
export const LAYOUT_IDS = ['logicalStructure', 'mindMap', 'logicalStructureLeft',
  'organizationStructure', 'timeline', 'fishbone']
/* 1.7: пресетов больше нет — поле format.preset остаётся ради совместимости
   со старыми настройками (всегда 'custom'). */

/* 2.28: уровни размышления чата. Off отправляется как none; Ultra убран.
   Значения — none | low | medium | high | xhigh | max. */
export const AI_EFFORT_VALUES = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
export const AI_EFFORT_LABELS = { none: 'Off', low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max' }

export const DEFAULTS = Object.freeze({
  version: SETTINGS_VERSION,
  theme: 'system',            // light | dark | system
  fontScale: 1,               // 0.9 | 1 | 1.1
  lineWidthScale: 1,          // 0.8 | 1 | 1.2
  branchDirection: 'right',   // right | both
  fitPadding: 60,             // 20…160 шаг 10
  // 1.6: вид карты — §5.1 плана (вкладка «Формат»)
  format: {
    theme: {
      shape: 'pill',          // rectangle | roundedRectangle | pill | ellipse | diamond
      fill: '#ffffff',        // цвет заливки (палитра Prism или свой)
      fillOpacity: 100,       // прозрачность фона, 0…100
      fillVisible: false,     // 1.11: фон под текстом по умолчанию ВЫКЛ — новый узел без белой плашки
      border: '#e2ddd4',      // цвет обводки
      borderWidth: 1,         // толщина обводки, 0…6
      radius: 20,             // скругление, 0…30
      shadow: false,          // тень узлов (CSS-класс fmt-shadow)
      applyTo: 'all'          // all | root | second | deeper
    },
    line: {
      color: '#d4884a',       // цвет линий
      widthMode: 'descending', // fixed | descending
      width: 2.4,             // 1…6 — постоянная / база убывающей
      step: 0.5,              // 0.1…1.0 — шаг убывания
      dash: 'solid',          // solid | dash | dots
      underText: true         // 1.7: линия под текстом — по умолчанию для новых
    },
    text: {
      sizeRoot: 16,           // 12…24
      sizeSecond: 14,
      sizeNode: 13,
      colorMode: 'auto',      // 1.11: auto — цвет по теме; custom — свой цвет пользователя
      color: '#1a1815',       // цвет при colorMode: 'custom'
      weight: 'normal'        // normal | bold
    },
    // 1.10 (§4): стиль расположения карты. Карта со своим map.layout переопределяет.
    layout: 'logicalStructure',
    // 2.11: цветовая гамма линий ветвей. Карта со своим map.palette переопределяет.
    palette: 'prism',
    preset: 'custom'          // 1.7: пресетов нет, поле только для совместимости
  },
  plugins: {
    search: true,
    miniMap: false,
    drag: true,
    keyboardNavigation: true
  },
  ui: {
    showRail: true,
    showStats: true,
    animations: true      // 1.5: плавные появление/удаление/ветки (§8.3)
  },
  // 2.22 (A1): ИИ со своим ключом. Ключ хранится только локально (этот Mac).
  ai: {
    url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    key: '',
    // 2.24: режим инструментов чата. auto — пробуем tools, при 400/422 про
    // «tool/function unsupported» запоминаем провайдера в toolsNo и уходим
    // в JSON-режим; on — никогда не откатываемся; off — всегда JSON.
    toolMode: 'auto',
    // «host|model», где tools уже не поддерживаются (максимум 20, старые вытесняются)
    toolsNo: [],
    // 2.25: доступ ИИ в интернет (web_search, open_url). По умолчанию включён:
    // запрос уходит в сеть только когда модель сама решила вызвать инструмент.
    // Выключенный тумблер возвращает ровно 17 инструментов 2.24, без веб-строк.
    web: true,
    // 2.28: уровень размышления чата. Off = none (отправляется как reasoning_effort);
    // low | medium | high | xhigh | max — остальные уровни.
    reasoningEffort: 'none',
    // 2.27: кэш списка моделей (GET /models) — для кнопки в чате и «Настроек → ИИ».
    // models ≤ 200 id без дублей по алфавиту; modelsHost — адрес API, для которого
    // снят кэш; modelsAt — Date.now() последнего успешного запроса.
    models: [],
    modelsHost: '',
    modelsAt: 0
  }
})

/** Системная схема: единственное место, где спрашиваем ОС. */
export function systemScheme() {
  const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)')
  return mq && mq.matches ? 'dark' : 'light'
}

/** Режим → схема ('system' → ОС). */
export function resolveTheme(mode) {
  return mode === 'dark' || mode === 'light' ? mode : systemScheme()
}

/* Глубокая копия только для простых объектов DEFAULTS. */
function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/* Слияние по ИЗВЕСТНЫМ полям DEFAULTS; неизвестные отбрасываются (§5.3).
   Значение чужого типа → значение по умолчанию. */
function mergeKnown(base, raw) {
  const out = clone(base)
  if (!raw || typeof raw !== 'object') return out
  for (const key of Object.keys(base)) {
    if (!(key in raw)) continue
    const def = base[key]
    const val = raw[key]
    if (Array.isArray(def)) {
      /* 2.24: массивы (settings.ai.toolsNo) раньше молча выбрасывались —
         mergeKnown собирает объект только по ключам DEFAULTS. Нормализацию
         элементов делает normalize(), здесь — только копия. */
      if (Array.isArray(val)) out[key] = val.slice()
    } else if (def && typeof def === 'object') {
      if (val && typeof val === 'object') out[key] = mergeKnown(def, val)
    } else if (typeof def === 'number') {
      const n = Number(val)
      if (Number.isFinite(n)) out[key] = n
    } else if (typeof def === 'string') {
      if (typeof val === 'string') out[key] = val
    } else if (typeof def === 'boolean') {
      if (typeof val === 'boolean') out[key] = val
    }
  }
  return out
}

/** Проверка «попал ли режим в перечень» и мягкая нормализация. */
function normalize(s) {
  const out = mergeKnown(DEFAULTS, s)
  if (!THEME_MODES.includes(out.theme)) out.theme = DEFAULTS.theme
  if (!FONT_SCALES.includes(out.fontScale)) out.fontScale = 1
  if (!LINE_SCALES.includes(out.lineWidthScale)) out.lineWidthScale = 1
  if (!BRANCH_DIRECTIONS.includes(out.branchDirection)) out.branchDirection = DEFAULTS.branchDirection
  out.fitPadding = Math.max(20, Math.min(160, Math.round(out.fitPadding / 10) * 10))
  out.format = normalizeFormat(out.format)
  // 2.24: режим инструментов и список провайдеров без tools
  if (!['auto', 'on', 'off'].includes(out.ai.toolMode)) out.ai.toolMode = 'auto'
  const rawToolsNo = (s && s.ai && Array.isArray(s.ai.toolsNo)) ? s.ai.toolsNo : out.ai.toolsNo
  out.ai.toolsNo = (Array.isArray(rawToolsNo) ? rawToolsNo : [])
    .filter(x => typeof x === 'string' && x)
    .slice(-20)
  /* 2.27: уровень размышления и кэш списка моделей. Ключи обязаны быть в
     DEFAULTS.ai — mergeKnown собирает объект только по ним (урок 2.24). */
  if (!AI_EFFORT_VALUES.includes(out.ai.reasoningEffort)) out.ai.reasoningEffort = 'none'
  const rawM = (s && s.ai && Array.isArray(s.ai.models)) ? s.ai.models : out.ai.models
  const seenM = new Set()
  out.ai.models = []
  for (const raw of (Array.isArray(rawM) ? rawM : [])) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || id.length > 120) continue
    if (seenM.has(id.toLowerCase())) continue
    seenM.add(id.toLowerCase())
    out.ai.models.push(id)
    if (out.ai.models.length >= 200) break
  }
  out.ai.modelsHost = typeof out.ai.modelsHost === 'string' ? out.ai.modelsHost.trim().replace(/\/+$/, '') : ''
  out.ai.modelsAt = Number.isFinite(Number(out.ai.modelsAt)) ? Number(out.ai.modelsAt) : 0
  out.version = SETTINGS_VERSION
  return out
}

/* «Формат»: каждый перечень — закрытый, числа — в своих границах.
   Чужое значение из localStorage не ломает карту, а заменяется дефолтом. */
function clampNum(v, def, min, max) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, n))
}

function normalizeFormat(raw) {
  const out = mergeKnown(DEFAULTS.format, raw)
  const f = out.theme
  if (!FORMAT_SHAPES.includes(f.shape)) f.shape = DEFAULTS.format.theme.shape
  if (!FORMAT_APPLY.includes(f.applyTo)) f.applyTo = 'all'
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(f.fill))) f.fill = DEFAULTS.format.theme.fill
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(f.border))) f.border = DEFAULTS.format.theme.border
  f.fillOpacity = Math.round(clampNum(f.fillOpacity, 100, 0, 100))
  f.borderWidth = clampNum(f.borderWidth, 1, 0, 6)
  f.radius = Math.round(clampNum(f.radius, 20, 0, 30))
  f.shadow = !!f.shadow
  f.fillVisible = f.fillVisible === true

  const x0 = out.text
  x0.colorMode = (x0.colorMode === 'custom') ? 'custom' : 'auto'

  const l = out.line
  if (!FORMAT_WIDTH_MODES.includes(l.widthMode)) l.widthMode = DEFAULTS.format.line.widthMode
  if (!FORMAT_DASHES.includes(l.dash)) l.dash = 'solid'
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(l.color))) l.color = DEFAULTS.format.line.color
  l.width = Math.round(clampNum(l.width, 2.4, 1, 6) * 10) / 10
  l.step = Math.round(clampNum(l.step, 0.5, 0.1, 1) * 10) / 10
  l.underText = !!l.underText

  const x = out.text
  if (!FORMAT_WEIGHTS.includes(x.weight)) x.weight = 'normal'
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(x.color))) x.color = DEFAULTS.format.text.color
  x.sizeRoot = Math.round(clampNum(x.sizeRoot, 16, 12, 24))
  x.sizeSecond = Math.round(clampNum(x.sizeSecond, 14, 12, 24))
  x.sizeNode = Math.round(clampNum(x.sizeNode, 13, 12, 24))

  // 1.10 (§4): стиль карты — только пять известных ключей движка
  if (!LAYOUT_IDS.includes(out.layout)) out.layout = DEFAULTS.format.layout
  // 2.11: цветовая гамма — только из закрытого перечня
  if (!PALETTE_IDS.includes(out.palette)) out.palette = DEFAULT_PALETTE

  // 1.7: пресетов нет — поле остаётся 'custom'. Так старые настройки
  // (preset: 'prism'/'minimal' и т.п.) не ломаются и не тянут за собой имена.
  out.preset = 'custom'
  return out
}

/**
 * Прочитать настройки. Нет ключа / битый JSON → DEFAULTS (плюс строка в errors
 * у вызывающего — здесь просто возвращаем значение).
 */
export function load() {
  let raw = null
  try {
    const text = localStorage.getItem(SETTINGS_KEY)
    if (text) raw = JSON.parse(text)
  } catch (_) {
    raw = null
  }
  if (!raw) {
    // совместимость с частью 1: тема лежала в 'mindsheet.theme'
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_THEME_KEY) || 'null')
      if (THEME_MODES.includes(legacy)) raw = { theme: legacy }
    } catch (_) { /* нет — DEFAULTS */ }
  }
  return normalize(raw)
}

/** Записать всё состояние целиком. Возвращает true, если запись удалась. */
export function saveAll(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalize(settings)))
    return true
  } catch (_) {
    return false
  }
}

/**
 * Слить патч в сохранённое состояние, нормализовать и записать.
 * @param {object} patch  например {theme:'dark'} или {plugins:{search:false}}
 * @returns {{settings:object, saved:boolean}}
 */
export function save(patch) {
  const current = load()
  const next = normalize(mergeKnown(current, patch))
  const saved = saveAll(next)
  // старый ключ темы убираем: единственный источник — mindsheet.settings
  try { localStorage.removeItem(LEGACY_THEME_KEY) } catch (_) {}
  return { settings: next, saved }
}

/**
 * Применить режим темы к документу.
 * @param {'light'|'dark'|'system'} mode
 * @returns {'light'|'dark'} резолвнутая схема
 */
let themeFadeTimer = null

export function applyTheme(mode) {
  const m = THEME_MODES.includes(mode) ? mode : 'system'
  const scheme = resolveTheme(m)
  const html = document.documentElement
  /* 2.32: плавная смена темы - на ~0.38 с включаем переходы цвета (CSS html.theme-fade) */
  if (html.dataset.theme && html.dataset.theme !== scheme) {
    html.classList.add('theme-fade')
    clearTimeout(themeFadeTimer)
    themeFadeTimer = setTimeout(() => html.classList.remove('theme-fade'), 380)
  }
  html.dataset.theme = scheme
  html.dataset.themeMode = m
  html.style.colorScheme = scheme
  return scheme
}

/** Эффективная схема, записанная на <html> прямо сейчас. */
export function currentScheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

/**
 * Применить то, что касается ТОЛЬКО CSS: html[data-rail], html[data-stats].
 * (fontScale / lineWidthScale / branchDirection — это движок, их делают ui.js.)
 */
export function applyUiFlags(settings) {
  const html = document.documentElement
  const ui = (settings && settings.ui) || DEFAULTS.ui
  // Если панель в состоянии 'strip' (полоса овалов), pre-paint уже поставил
  // data-rail='strip' — не затираем его, иначе после перезагрузки вместо полосы
  // мелькает панель. Состояние 'stripe' восстанавливает rail-state.js.
  if (ui.showRail === false) {
    /* 2.19 (№ 69): выключили — прячем и панель, и полосу, и сразу (не только
       после reload). Запоминаем режим «полоса», чтобы вернуть его при вкл. */
    if (html.dataset.rail === 'strip') html.dataset.railWas = 'strip'
    html.dataset.rail = 'off'
  } else if (html.dataset.rail !== 'strip') {
    html.dataset.rail = (html.dataset.rail === 'off' && html.dataset.railWas === 'strip') ? 'strip' : 'on'
  }
  html.dataset.stats = ui.showStats === false ? 'off' : 'on'
  // 1.5 §8.3: «Анимации» — класс anim-off глушит все keyframes (CSS animations.css)
  html.classList.toggle('anim-off', ui.animations === false)
}
