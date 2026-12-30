// MindSheet v2.16 — тема движка Prism: светлая и тёмная.
// Цифры светлой — ПЛАН-v1.1.md §3.2; тёмной — ПЛАН-v1.3.2.md §7.5.
// Движок не правим: это только themeConfig + пост-обработка стилей узлов.
//
// Почему множитель толщины, а не overrideConfig: в движке setThemeConfig(t, override)
// вызывает getThemeConfig() с ЖИВЫМ themeConfig, и объектные ветви (root/second/node)
// мутируются на месте. Второй вызов с {root:{fillColor}} дал бы ЖИВЫЕ root/borderColor.
// Поэтому полная тема всегда строится заново из констант (baseTheme) — никогда из live.

/* ─────────────────────────────────────────────────────────────
   1. Палитра холста — §3.2.1 (светлая)
   ───────────────────────────────────────────────────────────── */
export const BG = {
  bg0: '#f7f5f1', // фон полотна
  bg1: '#f2efea', // панели
  bg2: '#ece8e2', // вложенные блоки
  panel: '#ffffff', // карточки / модалки
  panel2: '#f0ece6', // поля ввода
  panel3: '#e7e2da', // подложка выбранного
  accent: '#c8804a', // янтарь (UI-акцент)
  accent2: '#5f8f88', // тил
  text: '#2a2723', // основной текст
  textDim: '#8d877d', // второстепенный
  line: '#e2ddd4', // разделитель
  lineSoft: '#ebe7e0', // мягкий разделитель
  error: '#b4573f',
  paper: '#ffffff', // плашка корня
  ink: '#2a2723', // чернила корня
  edge: '#d4884a' // линия связи
}

/* ─────────────────────────────────────────────────────────────
   1b. Палитра холста — тёмная (ПЛАН-v1.3.2 §7.5)
   ───────────────────────────────────────────────────────────── */
export const BG_DARK = {
  bg0: '#1a1917',
  bg1: '#232120',
  bg2: '#2c2a27',
  panel: '#262421',
  panel2: '#302d2a',
  panel3: '#3a3632',
  accent: '#d9945c',
  accent2: '#7aa9a1',
  text: '#ebe7e0',
  textDim: '#9c968b',
  line: '#3a3733',
  lineSoft: '#302e2b',
  error: '#d97762',
  paper: '#2a2825', // плашка корня (было #ffffff)
  ink: '#f2eee8', // чернила корня (было #2a2723)
  edge: '#d9945c'
}

/* ─────────────────────────────────────────────────────────────
   2. Шесть оттенков ветвей — светлая (§3.2.2) и тёмная (§7.5)
   ───────────────────────────────────────────────────────────── */
export const BRANCHES = [
  { id: 'amber', label: 'Янтарь', stroke: '#d4884a', glow: 0.22 },
  { id: 'teal', label: 'Тил', stroke: '#5f8f88', glow: 0.22 },
  { id: 'sage', label: 'Шалфей', stroke: '#7d9668', glow: 0.2 },
  { id: 'clay', label: 'Глина', stroke: '#c06a4e', glow: 0.2 },
  { id: 'lilac', label: 'Сирень', stroke: '#8b7aa8', glow: 0.2 },
  { id: 'stone', label: 'Камень', stroke: '#9a948a', glow: 0.16 }
]

// Те же id, чуть светлее на 6–8 % — чтобы линии читались на #1a1917
const DARK_STROKES = {
  amber: '#e09a5c',
  teal: '#7baba3',
  sage: '#97b083',
  clay: '#d48a6e',
  lilac: '#a897c2',
  stone: '#b2aca1'
}

export const BRANCHES_DARK = BRANCHES.map(b => ({ ...b, stroke: DARK_STROKES[b.id] || b.stroke }))

export const BRANCH_BY_ID = Object.fromEntries(BRANCHES.map(b => [b.id, b]))
export const BRANCH_BY_ID_DARK = Object.fromEntries(BRANCHES_DARK.map(b => [b.id, b]))

/* ─────────────────────────────────────────────────────────────
   2b. Цветовые гаммы карты (ПЛАН-v2.11 §4, фон — ПЛАН-v2.13 §2)
   ─────────────────────────────────────────────────────────────
   Набор — шесть цветов линий ветвей по порядку (индекс 0…5).
   2.12 (ПЛАН-v2.13 §2): у гаммы ещё фон полотна (bgLight / bgDark) и
   подложка тем (tint). Фон полотна меняется вместе с гаммой, текст — по
   теме (светлая/тёмная), как и раньше.
   'prism' — прежняя палитра ветвей один в один (BRANCHES[].stroke),
   поэтому старые карты выглядят как раньше. */
export const PALETTES = {
  prism: {
    label: 'MindSheet',
    bgLight: '#f7f5f1', // тёплый бумажный
    bgDark: '#1a1917',
    tint: '#f0ece6', // подложка тем (если включён «Фон у тем»)
    colors: ['#d4884a', '#5f8f88', '#7d9668', '#c06a4e', '#8b7aa8', '#9a948a']
  },
  warm: {
    label: 'Тёплый',
    bgLight: '#fbf3e8', // кремовый, пустыня
    bgDark: '#1f1a15',
    tint: '#f5ead9',
    colors: ['#c8603a', '#d4884a', '#b98033', '#8f4a2e', '#c47a52', '#d9b67a']
  },
  cool: {
    label: 'Холодный',
    bgLight: '#f2f5fa', // голубоватый, лёд
    bgDark: '#141820',
    tint: '#eaf0f7',
    colors: ['#3f5f8f', '#5b7a9e', '#7d93ab', '#9db4c7', '#4a8f94', '#8d9aa8']
  },
  nature: {
    label: 'Природный',
    bgLight: '#f4f7ef', // зеленоватый, лес
    bgDark: '#151a14',
    tint: '#e9f0e2',
    colors: ['#7d9668', '#5f7a4a', '#94a86a', '#8a6f4a', '#7a7469', '#b3c47a']
  },
  night: {
    label: 'Ночной',
    bgLight: '#f4f2f8', // сиреневый, сумерки
    bgDark: '#12101a',
    tint: '#ece8f4',
    colors: ['#3b4a8f', '#6a4a9e', '#8f3f7a', '#2f7f8f', '#7a6aa8', '#5f6b7a']
  },
  vivid: {
    label: 'Яркий',
    bgLight: '#fdf8f2', // тёплый светлый, бумага под краски
    bgDark: '#1a1614',
    tint: '#f7efe4',
    colors: ['#e8743b', '#e05a6a', '#d946a8', '#e2b93b', '#8fc73b', '#3bb9d9']
  }
}

/** Фон полотна для гаммы (2.12, ПЛАН-v2.13 §3.1). Неизвестная гамма → prism. */
export function paletteBg(paletteId, scheme) {
  const p = PALETTES[paletteId] || PALETTES[DEFAULT_PALETTE]
  return scheme === 'dark' ? p.bgDark : p.bgLight
}

/** Подложка тем для гаммы (2.12): чуть отличается от фона полотна. */
export function paletteTint(paletteId) {
  return (PALETTES[paletteId] || PALETTES[DEFAULT_PALETTE]).tint
}

export const PALETTE_IDS = Object.keys(PALETTES)
export const DEFAULT_PALETTE = 'prism'

/* Тёмная тема: те же цвета, светлее на 10 % по HSL-светлоте (потолок 85 %),
   иначе тёмные цвета палитры (ночной индиго, кора) тонут на #1a1917. */
export const DARK_LIGHTEN = 0.10

/** '#rrggbb' → [h, s, l] (h 0…360, s/l 0…1). */
function hexToHsl(hex) {
  const h = String(hex || '').replace('#', '')
  const full = h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h
  const r = parseInt(full.slice(0, 2), 16) / 255
  const g = parseInt(full.slice(2, 4), 16) / 255
  const b = parseInt(full.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  let s = 0, hue = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) hue = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) hue = ((b - r) / d + 2) / 6
    else hue = ((r - g) / d + 4) / 6
  }
  return [hue * 360, s, l]
}

function hue2rgb(p, q, t) {
  let x = t
  if (x < 0) x += 1
  if (x > 1) x -= 1
  if (x < 1 / 6) return p + (q - p) * 6 * x
  if (x < 1 / 2) return q
  if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
  return p
}

/** [h, s, l] → '#rrggbb'. */
function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360 / 360
  let r, g, b
  if (s === 0) {
    r = g = b = l
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    r = hue2rgb(p, q, hue + 1 / 3)
    g = hue2rgb(p, q, hue)
    b = hue2rgb(p, q, hue - 1 / 3)
  }
  const to = v => {
    const n = Math.round(Math.max(0, Math.min(1, v)) * 255)
    return (n < 16 ? '0' : '') + n.toString(16)
  }
  return '#' + to(r) + to(g) + to(b)
}

/**
 * Осветлить цвет по HSL-светлоте. amount — доля 0…1 (0.10 = +10 %).
 * @param {string} hex
 * @param {number} amount
 * @returns {string} '#rrggbb'
 */
export function lighten(hex, amount = DARK_LIGHTEN) {
  if (!HEX_RE.test(String(hex || ''))) return hex
  const [h, s, l] = hexToHsl(hex)
  const next = Math.min(0.85, l + Math.max(0, Number(amount) || 0))
  return hslToHex(h, s, next)
}

/** Строки палитры для схемы: светлая — как есть, тёмная — осветлённые. */
export function paletteColors(paletteId, scheme = 'light') {
  const p = PALETTES[paletteId] || PALETTES[DEFAULT_PALETTE]
  return scheme === 'dark' ? p.colors.map(c => lighten(c, DARK_LIGHTEN)) : p.colors.slice()
}

export const PALETTE_IDS_LIGHT = PALETTE_IDS
/**
 * Таблица шести ветвей для палитры и схемы. id ветви — её индекс 'b0'…'b5'
 * (id не зависит от палитры: при её смене перекраска идёт по индексу).
 * @param {'light'|'dark'} scheme
 * @param {string} [paletteId]
 */
export function paletteBranches(paletteId, scheme = 'light') {
  const colors = paletteColors(paletteId, scheme)
  return colors.map((stroke, i) => ({
    id: 'b' + i,
    index: i,
    label: (PALETTES[paletteId] || PALETTES[DEFAULT_PALETTE]).label + ' ' + (i + 1),
    stroke,
    glow: i === 5 ? 0.16 : (i === 0 || i === 1 ? 0.22 : 0.2)
  }))
}

/** Общая таблица цветов ветвей: 'light' → BRANCHES, 'dark' → BRANCHES_DARK.
 *  С paletteId (2.11) — цвета выбранной гаммы, id ветвей 'b0'…'b5'. */
export function branchesFor(scheme, paletteId) {
  if (paletteId) return paletteBranches(paletteId, scheme)
  return scheme === 'dark' ? BRANCHES_DARK : BRANCHES
}

/** Таблица «id → stroke» для перекраски data.lineColor.
 *  С paletteId — по индексу ветви ('b0'…'b5'); без — прежняя, по id. */
export function branchStrokes(scheme, paletteId) {
  if (paletteId) {
    const out = {}
    paletteBranches(paletteId, scheme).forEach(b => { out[b.id] = b.stroke })
    return out
  }
  return scheme === 'dark' ? DARK_STROKES : Object.fromEntries(BRANCHES.map(b => [b.id, b.stroke]))
}

/* Номер ветви из данных узла: 'b2' → 2; старый id ('amber') → его место
   в прежней палитре; число — как есть; иначе -1 (красить нечем). */
const LEGACY_BRANCH_INDEX = Object.fromEntries(BRANCHES.map((b, i) => [b.id, i]))

export function branchIndexOf(value) {
  if (typeof value === 'number' && value >= 0) return Math.floor(value) % 6
  const s = String(value == null ? '' : value)
  const m = /^b(\d+)$/.exec(s)
  if (m) return Number(m[1]) % 6
  if (s in LEGACY_BRANCH_INDEX) return LEGACY_BRANCH_INDEX[s]
  return -1
}


/* ─────────────────────────────────────────────────────────────
   3. Метрики — §3.2.3 (XMetric)
   ───────────────────────────────────────────────────────────── */
export const METRICS = {
  lineWidths: { root: 2.4, second: 1.9, node: 1.5 },
  lineOpacity: 0.9,
  radius: { root: 10, second: 12, node: 10 },
  gapY: { second: 22, node: 12 }, // дети корня 26 задаётся marginY второй ветви
  gapX: { second: 88, node: 64 },
  textWrap: 280,
  zoom: { min: 30, max: 250 }
}

/* Системный шрифт. Дефолт движка — «微软雅黑, Microsoft YaHei»: на macOS его нет,
   canvas-замер ширины врёт → подпись обрезается. §3.2.4 требует system.
   2.32: шрифт интерфейса и карты — Manrope (лежит файлами в fonts/); ui.js
   ждёт его загрузку до boot(), иначе замер ширины шёл бы по запасному шрифту. */
export const FONT =
  '"Manrope", -apple-system, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif'
export const FONT_DISPLAY = '"Playfair Display", Georgia, "Iowan Old Style", "Palatino Linotype", "Palatino", serif'
export const FONT_MONO = 'ui-monospace, "SF Mono", Menlo, monospace'

/* ─────────────────────────────────────────────────────────────
   4. themeConfig движка — §3.2.6, обобщён на две схемы
   ───────────────────────────────────────────────────────────── */

/** Базовая тема из констант. Никогда не мутируется после экспорта. */
function makeBaseTheme(p, scheme) {
  const d = scheme === 'dark'
  return {
    // холст
    backgroundColor: p.bg0,
    backgroundImage: 'none',

    // линии
    lineStyle: 'curve',
    rootLineKeepSameInCurve: true, // корень без «шеи» (型, а не (型))
    lineWidth: METRICS.lineWidths.node, // 1.5 — база для 3+ уровня
    lineColor: p.edge,
    lineDasharray: 'none',
    showLineMarker: false,

    // текст
    fontFamily: FONT,
    color: p.text,
    textAutoWrapWidth: METRICS.textWrap, // 280 вместо 500

    // подсветка активного узла — янтарь, а не бирюза движка
    hoverRectColor: p.accent,
    hoverRectRadius: 12,

    // ── корень ──────────────────────────────────────────────
    root: {
      shape: 'roundedRectangle',
      fillColor: p.paper,
      color: p.ink,
      fontFamily: FONT,
      fontSize: 16,
      fontWeight: 'bold',
      fontStyle: 'normal',
      borderColor: p.line,
      borderWidth: 1,
      borderDasharray: 'none',
      borderRadius: METRICS.radius.root,
      paddingX: 18,
      paddingY: 10,
      textAlign: 'center',
      lineWidth: METRICS.lineWidths.root,
      lineColor: p.edge,
      hoverRectColor: p.accent,
      hoverRectRadius: METRICS.radius.root
    },

    // ── 2-й уровень ─────────────────────────────────────────
    second: {
      shape: 'roundedRectangle',
      fillColor: p.panel,
      color: d ? p.text : p.ink,
      fontFamily: FONT,
      fontSize: 14,
      fontWeight: 'normal',
      fontStyle: 'normal',
      borderColor: p.line,
      borderWidth: 1,
      borderDasharray: 'none',
      borderRadius: METRICS.radius.second,
      marginX: METRICS.gapX.second, // 88
      marginY: METRICS.gapY.second, // 22
      paddingX: 14,
      paddingY: 8,
      textAlign: 'left',
      lineWidth: METRICS.lineWidths.second,
      lineColor: p.edge,
      hoverRectColor: p.accent,
      hoverRectRadius: METRICS.radius.second
    },

    // ── 3-й уровень и глубже ────────────────────────────────
    node: {
      shape: 'rectangle',
      fillColor: 'transparent',
      color: d ? p.text : p.text,
      fontFamily: FONT,
      fontSize: 13,
      fontWeight: 'normal',
      fontStyle: 'normal',
      borderColor: 'transparent',
      borderWidth: 0,
      borderDasharray: 'none',
      borderRadius: METRICS.radius.node,
      marginX: METRICS.gapX.node, // 64
      marginY: METRICS.gapY.node, // 12
      paddingX: 10,
      paddingY: 5,
      textAlign: 'left',
      lineWidth: METRICS.lineWidths.node,
      lineColor: p.edge,
      hoverRectColor: p.accent,
      hoverRectRadius: METRICS.radius.node
    },

    // ──概要 / generalization (не используется, но чтобы тема была полной) ──
    generalization: {
      shape: 'roundedRectangle',
      fillColor: p.panel2,
      color: d ? p.text : p.text,
      fontFamily: FONT,
      fontSize: 13,
      borderColor: p.line,
      borderWidth: 1,
      borderRadius: METRICS.radius.second
    }
  }
}

/** Светлая тема — ровно как v1.1 (§3.2.6). */
export const prismTheme = makeBaseTheme(BG, 'light')

/** Тёмная тема из того же состава полей (§7.5). */
export const prismThemeDark = makeBaseTheme(BG_DARK, 'dark')

/* Множители масштаба текста/толщины (§5.2 «Общие»): 0.9 / 1 / 1.1 и 0.8 / 1 / 1.2. */
const LEVELS = ['root', 'second', 'node']

/* 2.26 (§2.1): раскладки, где «линия под текстом» осмысленна. В горизонтальных
   ветвь идёт от линии родителя к линии ребёнка и хвост ложится под фразу.
   В вертикальных (`organizationStructure`) движок рисует хвост по ВЕРХНЕМУ
   краю темы — линия шла бы поверх плашки, поэтому там режим выключен.
   `timeline` и `fishbone` nodeUseLineStyle вообще не читают. */
export const UNDER_LINE_LAYOUTS = ['logicalStructure', 'logicalStructureLeft', 'mindMap']
export const isUnderLineLayout = (layout) => UNDER_LINE_LAYOUTS.indexOf(String(layout || '')) !== -1

/* 1.7: просвет между концом линии и краем темы, когда «Под текстом» ВЫКЛ.
   Движок кончает путь ровно на краю формы, линия казалась наехавшей на
   буквы. 10 — читаемый зазор при масштабе карты ~0.83. */
export const LINE_GAP = 10

/* 1.7 (§3–§4): поля темы. Раньше было paddingX 15, paddingY 5 у всех
   уровней — линия упиралась в буквы. Теперь:
   • PAD_X_GAP  (22) — «не под текстом»: линия стоит ДО темы;
   • PAD_X_UNDER (12) — «под текстом»: тема уже, линия уходит под буквы;
   • PAD_Y (8) — одинаково: воздух над и под текстом.
   Разница 22 − 12 = 10 плюс LINE_GAP 10 даёт 20 ед. (≈17 px) видимого хода.

   2.26 (§2.3): PAD_Y_UNDER (6) — плотная посадка, когда линия идёт НИЗОМ бокса
   и служит подчёркиванием. Линия = низ бокса, текст = центр бокса, значит
   между низом глифов и линией ровно paddingY (+ полстроки интерлиньяжа ≈ 1 px):
   при 14 px шрифте визуально ≈ 7 px — как в образце MindNode. Это ЕДИНСТВЕННЫЙ
   регулятор просвета: покажется тесно — вернуть 8 одной строкой, проверки
   меряют отношение, не абсолют. */
export const PAD_X_GAP = 22
export const PAD_X_UNDER = 12
export const PAD_Y = 8          // «с просветом» и корень
export const PAD_Y_UNDER = 6    // 2.26: под текстом — плотная посадка

/**
 * Полная тема для схемы + масштабов. Всегда новый объект из констант —
 * можно смело передавать в mm.setThemeConfig() (см. шапку файла).
 * 2.12: opts.palette — гамма; её фон полотна перекрывает bg0 темы.
 * @param {'light'|'dark'} scheme
 * @param {{fontScale?: number, lineWidthScale?: number, palette?: string}} opts
 */
export function prismThemeFor(scheme, opts = {}) {
  const f = Number(opts.fontScale) > 0 ? Number(opts.fontScale) : 1
  const w = Number(opts.lineWidthScale) > 0 ? Number(opts.lineWidthScale) : 1
  const src = scheme === 'dark' ? prismThemeDark : prismTheme
  const out = { ...src }
  for (const level of LEVELS) {
    const lv = { ...src[level] }
    lv.fontSize = Math.round(src[level].fontSize * f * 10) / 10
    lv.lineWidth = Math.round(src[level].lineWidth * w * 100) / 100
    out[level] = lv
  }
  out.lineWidth = Math.round(src.lineWidth * w * 100) / 100
  /* 2.12 (§3.2): фон полотна — из гаммы, а не bg0 темы. Без opts.palette
     фон прежний (BG.bg0 / BG_DARK.bg0 = фон гаммы prism, вид не меняется). */
  if (opts.palette) out.backgroundColor = paletteBg(opts.palette, scheme)
  return out
}

/* ─────────────────────────────────────────────────────────────
   5. Пометить первую ветвь/вторую и глубже для пост-обработки
   ─────────────────────────────────────────────────────────────
   Движок: enableInheritAncestorLineStyle=true по умолчанию → если на узле
   задан data.lineColor, он наследуется вниз. Но толщина lineWidth — ОДНО число
   на уровень. Толщину раскладываем так:
     • depth 1 (второй уровень) → data.lineWidth = 2.4 (цвет ветви из Palette)
     • depth 2 → data.lineWidth = 1.9
     • depth ≥3 → data.lineWidth = 1.5 (наследуется от второй ветви)
   Толщина + цвет ставятся на РЕБЁНКА (в движке линия принадлежит ребёнку:
   childNode.getSelfStyle('lineWidth')).
*/

/* Раздача цветов шести ветвям по порядку слева→направо (как Palette.all). */
function colorForBranch(index, branches) {
  return branches[index % branches.length]
}

/* ВАЖНО: раскладка 'mindMap' у движка по умолчанию чередует ветви —
   index % 2 === 0 → вправо, иначе влево (src/layouts/MindMap.js:56-60).
   Карта растёт строго слева-направо, поэтому dir='right' ставим ВСЕМ
   детям корня явно. Без этого «Бренд» уезжает влево и линия рисуется назад. */
const GROW_RIGHT = 'right'

/* Обход дерева: назначает branch-id на 2-м уровне, направление и толщину.
   scheme: 'light' (по умолчанию) | 'dark' — какой таблицей ветвей красить.
   paletteId (2.11): цветовая гамма; без него — прежняя палитра по id ветви. */
export function applyBranchStyling(root, scheme = 'light', paletteId) {
  if (!root || !root.children) return root
  const branches = branchesFor(scheme, paletteId)
  root.children.forEach((child, i) => {
    const branch = colorForBranch(i, branches)
    child.data = child.data || {}
    child.data.prismBranch = branch.id
    child.data.dir = GROW_RIGHT // строго вправо, как в эталоне
    // depth 1 — толщина 2.4, цвет ветви
    child.data.lineColor = branch.stroke
    child.data.lineWidth = METRICS.lineWidths.root
    // глубинные узлы: смотрим глубину относительно второго уровня
    walk(child, 2, branch, branches)
  })
  return root
}

function walk(node, depth, branch, branches) {
  if (!node.children) return
  node.children.forEach(child => {
    child.data = child.data || {}
    child.data.prismBranch = branch.id
    child.data.dir = GROW_RIGHT
    if (child.data.lineColor === undefined) child.data.lineColor = branch.stroke
    if (child.data.lineWidth === undefined) {
      child.data.lineWidth = depth >= 3 ? METRICS.lineWidths.node : METRICS.lineWidths.second
    }
    walk(child, depth + 1, branch, branches)
  })
}

/* ─────────────────────────────────────────────────────────────
   6. Перекраска данных под тему (§7.5, «applyThemeBranches»)
   ─────────────────────────────────────────────────────────────
   Движок берёт цвет линии у РЕБЁНКА из data.lineColor (наследуется вниз).
   Значит при смене light↔dark старые data.lineColor остаются светлыми.
   Эта функция меняет ТОЛЬКО цвет (data — удаление nodeDataNoStylePropList —
   переживает changeTheme), поэтому обойдётся без лишнего setFullData.
   Возвращает число перекрашенных узлов.

   2.11: с paletteId красит по НОМЕРУ ветви (data.prismBranch: 'b0'…'b5',
   либо старый id 'amber' → его место в прежней палитре), а не по id —
   так смена гаммы перекрашивает все ветви. Если ветвь узнать нельзя,
   её цвет снимается (undefined → берётся цвет ветви из темы). */
export function retintBranches(root, scheme, paletteId) {
  if (!root) return 0
  const strokes = branchStrokes(scheme, paletteId)
  const byIndex = paletteId ? paletteBranches(paletteId, scheme).map(b => b.stroke) : null
  let n = 0
  const visit = node => {
    const data = node && node.data
    if (data && byIndex) {
      const idx = branchIndexOf(data.prismBranch)
      if (idx >= 0) {
        data.prismBranch = 'b' + idx
        data.lineColor = byIndex[idx]
        n++
      } else if ('lineColor' in data) {
        delete data.lineColor
        n++
      }
    } else if (data && data.prismBranch && strokes[data.prismBranch]) {
      data.lineColor = strokes[data.prismBranch]
      n++
    }
    ;(node.children || []).forEach(visit)
  }
  visit(root)
  return n
}

/** Значения тёмных линий — для проверок из консоли/тестов. */
export const DARK_LINE_COLORS = Object.values(DARK_STROKES)

/* ─────────────────────────────────────────────────────────────
   7. «Формат» 1.6 — buildTheme(format, scheme) (§3–§5 плана)
   ─────────────────────────────────────────────────────────────
   Настройки вкладки «Формат» → полная тема движка. Как и prismThemeFor,
   строится ИЗ КОНСТАНТ (рус. шапка файла), уже с масштабами «Раскладка и вид».

   Движок держит ТОЛЬКО три уровня темы: root / second / node (всё глубже —
   node). Поэтому «по уровням» в интерфейсе — ровно три значения.

   Формы движка (vendor: K.SHAPE): rectangle, roundedRectangle, ellipse,
   diamond, parallelogram, octagon… Список плана («пилюля») — это
   roundedRectangle с borderRadius = высота/2 (40 → пилюля).

   ВАЖНО (проверено 1.6): setThemeConfig текстом/цветом/толщиной линий
   обновляет узлы на лету, но ГЕОМЕТРИЮ (shape / borderRadius) —
   только полной перерисовкой mm.reRender() (см. ui.js applyFormatTheme).
   fillColor/borderColor берутся с data-свойства узла, если оно есть,
   поэтому «формы/заливки» ставятся в тему И в данные ветвей.
*/

export const SHAPE_OPTIONS = [
  { id: 'rectangle', label: 'Прямоугольник' },
  { id: 'roundedRectangle', label: 'Скруглённый' },
  { id: 'pill', label: 'Пилюля' },
  { id: 'ellipse', label: 'Эллипс' },
  { id: 'diamond', label: 'Ромб' }
]

/** id формы из UI → shape движка. */
export function engineShape(shape) {
  return shape === 'pill' ? 'roundedRectangle' : (shape || 'roundedRectangle')
}

/** Скругление для формы (2.19, № 28): три «прямоугольные» формы должны
   различаться контуром — прямоугольник 0, скруглённый 8, пилюля 24
   (движок сам подрежет радиус до половины высоты узла). */
export function radiusFor(shape, radius) {
  if (shape === 'rectangle') return 0
  if (shape === 'roundedRectangle') return 8
  if (shape === 'pill') return 24
  return Math.max(0, Number(radius) || 0)
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i

/** '#abc' / '#aabbcc' + прозрачность 0…1 → 'rgba(r,g,b,a)'. */
export function withOpacity(hex, opacity = 1) {
  const a = Math.max(0, Math.min(1, Number(opacity)))
  const h = HEX_RE.test(String(hex || '')) ? String(hex) : '#ffffff'
  let r, g, b
  if (h.length === 4) {
    r = parseInt(h[1] + h[1], 16); g = parseInt(h[2] + h[2], 16); b = parseInt(h[3] + h[3], 16)
  } else {
    r = parseInt(h.slice(1, 3), 16); g = parseInt(h.slice(3, 5), 16); b = parseInt(h.slice(5, 7), 16)
  }
  if (a >= 1) return rgbOf(h)
  if (a <= 0) return 'transparent'
  return 'rgba(' + r + ',' + g + ',' + b + ',' + (Math.round(a * 100) / 100) + ')'
}

/* 1.10 (§2): '#aabbcc' → 'rgb(r, g, b)'. Движок кэширует цвет текста узла
   строкой; hex он хранит как есть, а 'rgb()' — валидный цвет для строкового
   стиля. Возвращаемые значения читаемы пробелом, как отдаёт браузер. */
function rgbOf(hex) {
  const h = String(hex).toLowerCase()
  if (h.length === 4) {
    const r = parseInt(h[1] + h[1], 16), g = parseInt(h[2] + h[2], 16), b = parseInt(h[3] + h[3], 16)
    return 'rgb(' + r + ', ' + g + ', ' + b + ')'
  }
  return 'rgb(' + parseInt(h.slice(1, 3), 16) + ', ' + parseInt(h.slice(3, 5), 16) + ', ' + parseInt(h.slice(5, 7), 16) + ')'
}

/** Стиль штриха линий по выбору: solid | dash | dots. */
export function dashFor(style) {
  return style === 'dash' ? '6,4' : style === 'dots' ? '2,4' : 'none'
}

/**
 * Толщины трёх уровней: постоянная — одно значение; убывающая — база и шаг,
 * но не ниже 1 (движок толщину 0/отрицательную не рисует).
 */
export function lineWidths(line) {
  const l = line || {}
  const base = Math.max(1, Number(l.width) || 1)
  if (l.widthMode === 'descending') {
    const step = Math.max(0.1, Number(l.step) || 0.5)
    return {
      root: Math.round(base * 100) / 100,
      second: Math.round(Math.max(1, base - step) * 100) / 100,
      node: Math.round(Math.max(1, base - step * 2) * 100) / 100
    }
  }
  return { root: base, second: base, node: base }
}

/** «Применить к» → какие из трёх блоков темы трогать. */
function targetsFor(applyTo) {
  if (applyTo === 'root') return ['root']
  if (applyTo === 'second') return ['second']
  if (applyTo === 'deeper') return ['node']
  return ['root', 'second', 'node']
}

/**
 * Полная тема из настроек «Формат».
 * 2.12 (§3.2): фон полотна — из гаммы (format.palette или opts.palette),
 * заливка тем при fillVisible — подложка гаммы (tint), а не белый.
 * @param {object} format  settings.format (см. settings-state.js DEFAULTS)
 * @param {'light'|'dark'} scheme
 * @param {{fontScale?: number, lineWidthScale?: number, palette?: string}} opts
 * @returns {object} themeConfig для mm.setThemeConfig()
 */
export function buildTheme(format, scheme, opts = {}) {
  const t = prismThemeFor(scheme, opts)
  const f = (format && format.theme) || {}
  const l = (format && format.line) || {}
  const x = (format && format.text) || {}
  /* 2.12: гамма карты — из настроек, иначе из opts (движок/лист). */
  const paletteId = (format && PALETTES[format.palette] ? format.palette : '') ||
    (opts && PALETTES[opts.palette] ? opts.palette : DEFAULT_PALETTE)
  const tint = paletteTint(paletteId)

  const shape = engineShape(f.shape)
  const radius = radiusFor(f.shape, f.radius)
  const underText = !!l.underText
  /* 2.26 (§2.1): режим «линия под текстом» включается ТОЛЬКО в трёх
     горизонтальных раскладках. Раскладка — фактическая (applyFormatTheme
     подставляет mm.getLayout(); см. ui.js formatWithActualLayout). */
  const underLine = underText && isUnderLineLayout(format && format.layout)
  const widths = lineWidths(l)
  const dash = dashFor(l.dash)
  const levels = { root: 0, second: 1, node: 2 }
  /* 1.8: в панели остался ОДИН ползунок «Размер». Раскладываем его по трём
     уровням, сохраняя разницу: корень = значение, второй −2, глубже −3
     (как было 16 / 14 / 13). Если пользователь раньше сам правил размеры
     по уровням, у него разница могла быть другой — тогда берём её долю. */
  const rootSize = Number(x.sizeRoot) || 16
  const offsetSecond = Number.isFinite(Number(x.sizeRoot - x.sizeSecond)) ? (x.sizeRoot - x.sizeSecond) : 2
  const offsetNode = Number.isFinite(Number(x.sizeRoot - x.sizeNode)) ? (x.sizeRoot - x.sizeNode) : 3
  const sizes = [rootSize, Math.max(10, rootSize - offsetSecond), Math.max(10, rootSize - offsetNode)]

  // «Применить к» касается ТОЛЬКО вида темы (форма, заливка, обводка),
  // текст и линии — всегда все три уровня.
  const shapeTargets = new Set(targetsFor(f.applyTo))

  for (const level of LEVELS) {
    const lv = t[level]
    const i = levels[level]

    if (shapeTargets.has(level)) {
      lv.shape = shape
      lv.borderRadius = radius
      /* 1.11 (§1): белая плашка под текстом убирается совсем — новый узел
         появляется без фона, только текст и (если задана) обводка. Раньше
         заливка шла из настроек (по умолчанию белая #ffffff при 100 %), и в
         тёмной теме новый узел выглядел как белый прямоугольник.
         Теперь фон управляется отдельно: fillVisible (вкл/выкл) + fill/opacity.
         2.12 (§2, §3.4): по умолчанию «Фон у тем» красит подложку гаммы
         (tint), иначе темы сольются с фоном полотна. Свой цвет (f.fill,
         отличный от белого дефолта) по-прежнему выигрывает. */
      /* 2.19 (№ 29): «Фон у тем» — это явный выбор пользователя, и плашка
         должна быть видна и при «Под текстом» (иначе настройка молча
         игнорировалась). Прозрачность в настройках — проценты 0…100,
         withOpacity ждёт 0…1 (раньше 30/60 обрезались к 1 — ползунок не действовал). */
      const showFill = f.fillVisible === true
      const fillHex = f.fillNeutral === true || String(f.fill).toLowerCase() === '#ffffff'
        ? tint
        : f.fill
      const fillAlpha = Number(f.fillOpacity)
      lv.fillColor = showFill ? withOpacity(fillHex, (Number.isFinite(fillAlpha) ? fillAlpha : 100) / 100) : 'transparent'
      /* 2.26 (§2.7): рамка гасится у всех тем, кроме КОРНЯ. В образце MindNode
         корень — единственная тема в рамке, остальные — текст над линией; там
         же нижняя кромка рамки служит линией, из её правого конца выходит ветвь.
         У кого рамка выключена (borderWidth: 0), ничего не увидит — его выбор
         сохраняется. */
      const isRootLevel = level === 'root'
      lv.borderColor = (underText && !isRootLevel) ? 'transparent' : (f.border || 'transparent')
      lv.borderWidth = (underText && !isRootLevel) ? 0 : Math.max(0, Number(f.borderWidth) || 0)
      lv.borderDasharray = 'none'
    } else {
      // «Применить к»: неуказанные уровни получают прежний вид 1.5
      // (белая плашка, тонкая рамка), а не заливку выбранного уровня.
      const base = prismTheme[level]
      lv.fillColor = base.fillColor
      lv.borderColor = base.borderColor
      lv.borderWidth = base.borderWidth
    }

    const size = Number(sizes[i])
    if (size >= 8 && size <= 40) lv.fontSize = Math.round(size * 10) / 10
    // 1.10 (§2): цвет текста идёт за темой — пользовательский не берём.
    // На непрозрачной заливке — контраст к ней (яркость > 140 → тёмный текст).
    let textColor
    /* 1.11 (§2): «Авто» — цвет идёт за темой карты; «Свой» — берём цвет
       пользователя как есть (он сохраняется при переключении темы).
       Хаос с непрозрачной заливкой решает только режим «Авто»: если под
       текстом есть плотная плашка, берём контраст к ней, иначе — белый на
       тёмной теме, чёрный на светлой. */
    if (x.colorMode === 'custom' && typeof x.color === 'string' && x.color) {
      textColor = x.color
    } else {
      const fillOpacity = Number(f && f.fillOpacity)
      /* 2.19 (№ 29): цвет текста зависит от РЕАЛЬНОЙ заливки. Если плашка
         полупрозрачная (≤ 50 %) или выключена — текст остаётся цветом схемы
         (светлый на тёмной, тёмный на светлой), а не «под фон». */
      const fillOn = f.fillVisible === true && fillOpacity > 50
      if (fillOn) {
        /* 2.12/2.19: контраст считаем к реальной плашке (свой цвет или tint). */
        const fillHex2 = f.fillNeutral === true || String(f.fill).toLowerCase() === '#ffffff'
          ? tint
          : f.fill
        const hex = String(fillHex2 || '#ffffff').replace('#', '')
        const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex
        const r = parseInt(full.slice(0, 2), 16) || 0
        const g = parseInt(full.slice(2, 4), 16) || 0
        const b = parseInt(full.slice(4, 6), 16) || 0
        textColor = (0.299 * r + 0.587 * g + 0.114 * b) > 140 ? '#1a1815' : '#f2efe9'
      } else {
        textColor = scheme === 'dark' ? '#f2efe9' : '#1a1815'
      }
    }
    lv.color = textColor
    if (x.weight === 'bold' || x.weight === 'normal') lv.fontWeight = x.weight

    lv.lineWidth = widths[level]
    if (typeof l.color === 'string' && l.color) lv.lineColor = l.color
    lv.lineDasharray = dash

    // 1.7 (§3): поля темы — запас между краем формы и текстом, чтобы линия
    // не упиралась в буквы. Без «под текстом» — шире (линия стоит до темы),
    // с ним — уже: линия должна зайти под буквы, а не только под плашку.
    // 2.26 (§2.3): в режиме «под текстом» линия = низ бокса, поэтому paddingY
    // задаёт просвет «низ глифов → линия»: у корня остаётся 8 (он в рамке),
    // у остальных — 6 (плотная посадка, как в MindNode).
    lv.paddingX = underText ? PAD_X_UNDER : PAD_X_GAP
    lv.paddingY = underLine ? (level === 'root' ? PAD_Y : PAD_Y_UNDER) : PAD_Y
  }

  // 1.7 (§3): линия от КОРНЯ начинается на его правом краю, а не в середине
  // (движок при false берёт n + a/2 — это центр, и путь идёт ПОВЕРХ слова
  // «Prism»; замер 1.7: 44 точки пути внутри рамки текста корня).
  t.rootLineStartPositionKeepSameInCurve = true

  /* 1.10 (§2): общий цвет текста темы. Движок берёт `color` уровня, но
     foreignObject (HTML-текст узла) красится общим themeConfig.color —
     без этой строки он остаётся светлым и на светлой теме. */
  t.color = t.root.color

  /* 2.26 (§2.1–§2.2): ВЕТВИ «ПОД ТЕКСТОМ», как в MindNode.
     nodeUseLineStyle — режим движка «тема = нижняя линия»: якоря ветвей уходят
     с середины края на НИЗ бокса (top + height), а у ребёнка добавляется
     L-хвост под всей фразой — ровно то подчёркивание, которое нужно.
     Что чиним по сравнению с 2.24 (там режим включался «как есть»):
       1) у КОРНЯ движок оставляет старт в центре (`&& !node.isRoot`) — путь
          уходил к низу правой темы на height/2 (на «Cardano» — 16.5 px).
          Старт переносим хуком underLinePath (ui.js, patchLineAnchor);
       2) раскладка центрирует БЛОК детей по центрам боксов — низ среднего
          ребёнка отставал от линии родителя на (h_родителя − h_блока)/2
          (8.5 px у темы в 2 строки). Выравниваем по линии проходом
          alignChildrenByLine после doLayout (ui.js, patchLayoutAlign);
       3) формы откатывались к прямоугольнику — patchShapeUnderText снова
          активен и возвращает форму из стиля (§2.7).
     Включаем только в трёх горизонтальных раскладках: в вертикальных движок
     рисует хвост по ВЕРХНЕМУ краю темы (линия поверх плашки), timeline/fishbone
     этот режим не читают вовсе. */
  t.nodeUseLineStyle = underLine
  /* 2.25/2.26: справочные поля — движок их НЕ читает (это наши поля, оставлены
     ради совместимости сохранённых тем и для ui.js: lineGap — величина
     подрезки конца хуком trimLineEnd).
     «Не под текстом»: линия останавливается ПЕРЕД темой — между краем формы
     и линией остаётся просвет lineGap. Движок сам отступ не делает
     (конец пути = p.left), поэтому конец пути подрезается на lineGap.
     В режиме 2.26 (underLine) конец пути — уже низ бокса + хвост, подрезать
     нечего: lineGap = 0, хук underLinePath. */
  t.lineUnderText = underText
  t.lineGap = underText ? 0 : LINE_GAP

  // 1.10 (§4): база для 3+ уровня; цвет линии — тоже на уровне темы.
  t.lineWidth = widths.node
  if (typeof l.color === 'string' && l.color) t.lineColor = l.color
  t.lineDasharray = dash

  /* 2.12 (§3.2): фон полотна — из гаммы. Ставится последним, чтобы его не
     перебил ни prismThemeFor, ни строка t.color выше. */
  t.backgroundColor = paletteBg(paletteId, scheme)

  /* 1.10 (§2): цвет текста идёт за темой. Движок берёт цвет из data.color
     узла, если он там есть, — а он там остался от прежних настроек «Формат»
     (там раньше был свой цвет текста). Поэтому чистим data.color по всему
     дереву: тогда движок возьмёт цвет уровня из темы, который мы посчитали
     выше. Без этого переключение темы цвет не меняет. */
  try {
    const mm = typeof window !== 'undefined' ? window.__mm : null
    const tree = mm && mm.renderer && mm.renderer.renderTree
    if (tree && tree.data) {
      const clear = (n) => {
        if (!n || typeof n !== 'object') return
        if (n.data && typeof n.data === 'object' && 'color' in n.data) delete n.data.color
        if (Array.isArray(n.children)) n.children.forEach(clear)
      }
      clear(tree)
    }
  } catch (err) {
    /* дерева ещё нет (первый рендер) — нечего чистить */
  }
  return t
}

export default prismTheme
