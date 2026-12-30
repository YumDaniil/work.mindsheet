// MindSheet v2.21 — оболочка интерфейса поверх движка wanglin2/mind-map.
// Движок не правим: всё здесь — вызовы публичного API MindMap + обвязка DOM.
//
// Что нового против v1.1 (ПЛАН-v1.3.2, этапы 3–5 визуальной части):
//   • хром — плавающие слои поверх полотна: верхняя капсула и док без фона (§3, §4.1, §4.2, §4.7, §8);
//   • тёмная тема: html[data-theme] + mm.setThemeConfig() + перекраска ветвей (§7, §7.5);
//   • временный переключатель темы в правом верхнем углу (§4.6).
//
// Экспорт для проверки из headless-браузера: window.__mm (инстанс), window.__prism.

import prismTheme, {
  BRANCHES, BG, FONT, METRICS, LINE_GAP,
  applyBranchStyling, prismThemeFor, retintBranches, branchesFor, buildTheme,
  branchIndexOf, PALETTES, PALETTE_IDS, paletteBg, paletteTint, DEFAULT_PALETTE
} from './theme-prism.js'
import { SheetManager, STARTER_SHEETS } from './sheets.js'
import { initFormatIO } from './format-ui.js'
import {
  load as loadSettings, applyTheme, applyUiFlags, systemScheme
} from './settings-state.js'
import { initSettings } from './settings.js'
import { initSearch } from './search.js'
import { initRailState } from './rail-state.js'
import { initSheetStrip } from './sheet-strip.js'
import { initAnimations, zoomAnimStart, zoomAnimEnd, motionAllowed } from './animations.js'
import { initAutosave } from './autosave.js'
import { initPaste } from './paste.js'
import { initViewer } from './viewer.js'
import { initNotes } from './notes.js'
import { initExtras } from './extras.js'
import { initTasks } from './tasks.js'
import { initOutline } from './outline.js'
import { initPresent } from './present.js'
import { initGantt } from './gantt.js'
import { initAi } from './ai.js'
import { initAiChat } from './chat.js'
import { initDockMore } from './dock-more.js'
import { initMatrix } from './matrix.js'
import { initPrint } from './print.js'
import { historyApi } from './history.js'
import { EMOJI_ICON_GROUP } from './emoji-icons.js'
import { STICKER_ICON_GROUP } from './sticker-icons.js'

const MM_BUNDLE = window.SimpleMindMapBundle
const MindMap = MM_BUNDLE && MM_BUNDLE.default
if (!MindMap) {
  console.error('[MindSheet] Движок SimpleMindMapBundle не загружен — проверь vendor/')
  throw new Error('SimpleMindMapBundle missing')
}
// 1.9: версия/плагины движка проверяются здесь, а не в main.js — main теперь
// стартует обзор, которому движок не нужен.
try {
  if (typeof window.__prismCheckEngine === 'function') window.__prismCheckEngine()
} catch (_) {}

const state = {
  map: null,
  title: 'MindSheet',
  sheets: null,          // SheetManager
  settings: null,        // {theme, fontScale, lineWidthScale, branchDirection, …} (§5.3)
  settingsUI: null,      // api окна настроек (settings.js)
  errors: [],
  themeMode: 'system',   // 'light' | 'dark' | 'system'
  scheme: 'light',       // резолвнутая схема — что сейчас на экране
  startHasView: false,   // у стартового листа была сохранённая камера (1.6)
  initialDataUsed: false, // 2.16: редактор стартовал на данных карты, не на демо
  outline: null,          // 2.21 (N1): вид списком
  present: null,          // 2.21 (N2): презентация
  gantt: null,            // 2.22 (P1): диаграмма Ганта
  ai: null,                // 2.22 (A1): ИИ-диалог
  dockMore: null           // 2.23 (R8): меню «⋯» для узкого окна
}

/* 2.16 (ПЛАН-v2.16 §4.3): «MindSheet — MindSheet» не дублируем. */
function docTitle(name) {
  const t = String(name || '').trim() || 'Карта'
  return t === 'MindSheet' ? 'MindSheet' : t + ' — MindSheet'
}

/* Настройки движка из §5.2 «Раскладка и вид».
   2.12: сюда же гамма — фон полотна и заливка тем идут из неё. */
function scaleOpts() {
  const s = state.settings || {}
  return {
    fontScale: s.fontScale || 1,
    lineWidthScale: s.lineWidthScale || 1,
    palette: (s.format && s.format.palette) || DEFAULT_PALETTE
  }
}

/* Тост оболочки (общий для клавиш и полосы листов). */
function toast(msg) {
  const t = document.getElementById('toast')
  if (!t) return
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(t._timer)
  t._timer = setTimeout(() => t.classList.remove('show'), 1600)
}

/* Перехват ошибок — чтобы отчёт мог сказать «0 ошибок» по факту. */
function hookErrors() {
  window.addEventListener('error', e => state.errors.push(String(e.message || e)))
  window.addEventListener('unhandledrejection', e =>
    state.errors.push('promise: ' + String(e.reason))
  )
}

/* ─────────────────────────────────────────────
   Пост-обработка: линии
   ─────────────────────────────────────────────
   Толщина/цвет пишутся в данные узла (applyBranchStyling + перекраска при
   смене темы): движок берёт линию у РЕБЁНКА, а data-цвет выигрывает у темы
   при enableInheritAncestorLineStyle. Здесь только: opacity .9 (в теме этой
   опции нет), stroke-linecap и замер длины для анимации прорисовки.
*/
function decorateLines() {
  const paths = document.querySelectorAll('#map .smm-line-container > path')
  paths.forEach(p => {
    p.style.opacity = '0.9'
    p.style.strokeLinecap = 'round'
    /* 2.25 (часть 2): длина пути нужна dash-анимации прорисовки ветви.
       Раньше --len считался ОДИН раз и после смены темы/раскладки (путь
       стал короче — без L-хвоста под текстом, якоря переехали в центр)
       оставался старым: анимация «досвистывала» лишний хвост. Держим d, для
       которого посчитана длина, в data-len-d и пересчитываем, если путь
       изменился. */
    const d = String(p.getAttribute('d') || '')
    const stale = p.dataset.lenD !== d || !p.style.getPropertyValue('--len')
    if (!stale) return
    try {
      const len = p.getTotalLength()
      if (len > 0) {
        p.style.setProperty('--len', String(Math.ceil(len)))
        p.dataset.lenD = d
      }
    } catch (_) { /* getTotalLength может ругаться до layout — не критично */ }
  })
  return paths.length
}

/* ─────────────────────────────────────────────
   Счётчики: #stat-* живут в скрытом #stat-sink (§4.7 п.1),
   значения уходят в title капсулы дока.
   ───────────────────────────────────────────── */
function countNodes() {
  const data = state.map.getData(false)
  let n = 0
  const walk = node => {
    n++
    ;(node.children || []).forEach(walk)
  }
  if (data) walk(data)
  return n
}

/* ─────────────────────────────────────────────
   2.16 (ПЛАН-v2.16 §1.4 B): страховка от «двойной отрисовки».
   После node_tree_render_end число живых групп <g.smm-node> в DOM обязано
   совпасть с числом видимых узлов модели. Если нет — прошлый асинхронный
   рендер не отменился и его узлы остались в SVG: перерисовываем ещё раз
   (замерено: setFullData очищает осиротевшие группы).
   ───────────────────────────────────────────── */
function countVisibleNodes(root) {
  let n = 0
  const walk = node => {
    if (!node) return
    n++
    /* 2.21 (F2/O3.1): узел-обобщение движок рисует отдельным .smm-node,
       а в дереве оно лежит массивом в data.generalization. Без учёта
       DOM (12) ≠ модель (11) → verifyRenderedNodes звал setFullData и
       clearHistory, и ⌘Z не отменял обобщение. */
    const g = node.data && node.data.generalization
    if (Array.isArray(g)) n += g.length
    else if (g) n += 1
    if (node.data && node.data.expand === false) return // свёрнутые дети не в DOM
    ;(node.children || []).forEach(walk)
  }
  walk(root)
  return n
}

function domNodeCount() {
  // клоны анимаций (enter / ghost / collapsing) — не живые узлы: все они лежат
  // в слое g.prism-ghost-group. Раньше prism-node-collapsing не исключался:
  // после сворачивания ветви счёт не сходился (DOM + клоны ≠ модель), через
  // 80 мс шёл лишний setFullData и обрывал анимацию переезда узлов (2.34).
  let n = 0
  document.querySelectorAll('#map g.smm-node').forEach(el => {
    if (el.closest('.prism-ghost-group')) return
    if (el.classList.contains('prism-ghost-enter') ||
        el.classList.contains('prism-node-ghost') ||
        el.classList.contains('prism-node-collapsing')) return
    n++
  })
  return n
}

let verifyRetries = 0
let verifyTimer = 0

function verifyRenderedNodes() {
  const mm = state.map
  if (!mm || typeof mm.getData !== 'function') return
  let expect = 0
  try {
    expect = countVisibleNodes(mm.getData(false))
  } catch (_) {
    return
  }
  if (!expect) return
  if (domNodeCount() === expect) {
    verifyRetries = 0
    return
  }
  if (verifyRetries >= 2) return
  verifyRetries++
  if (verifyTimer) clearTimeout(verifyTimer)
  verifyTimer = setTimeout(() => {
    verifyTimer = 0
    try { state.map.setFullData(state.map.getData(true)) } catch (_) {}
  }, 80)
}

function refreshStats() {
  const nodes = countNodes()
  const lines = decorateLines()
  const set = (id, v) => {
    const el = document.getElementById(id)
    if (el) el.textContent = String(v)
  }
  set('stat-nodes', nodes)
  set('stat-lines', lines)
  refreshSheetStat()
  refreshDockInfo()
}

/* «лист 2/3» */
function refreshSheetStat() {
  const sm = state.sheets
  const el = document.getElementById('stat-sheet')
  if (!el || !sm) return
  el.textContent = (sm.activeIndex + 1) + '/' + sm.count
}

/* title капсулы «⚙ + +» (1.4 §5): подписи в доке нет, данные — только в title */
function refreshDockInfo() {
  const box = document.getElementById('dock-info')
  if (!box) return
  const get = id => (document.getElementById(id) || {}).textContent || '—'
  const sheet = get('stat-sheet')
  const plugins = get('stat-plugins')
  box.title = 'Лист ' + (sheet === '—' ? '—' : sheet) + ' · Плагины • ' + (plugins === '—' ? '—' : plugins) +
              ' · узлов ' + get('stat-nodes') + ' · линий ' + get('stat-lines')
  const stat = document.getElementById('dock-stat-text')
  if (stat) {
    /* 2.19: коротко — «1/2 · 4 · 3», иначе на 760 px капсула не влезает в док */
    stat.textContent = sheet + ' · ' + get('stat-nodes') + ' · ' + get('stat-lines')
  }
  const statBox = document.getElementById('dock-stat')
  if (statBox) {
    statBox.title = 'Лист ' + sheet + ' · узлов ' + get('stat-nodes') + ' · линий ' + get('stat-lines')
  }
}

/* ─────────────────────────────────────────────
   Тема: применение ко всему — CSS-токены, движок, данные ветвей, Electron
   ───────────────────────────────────────────── */
let appliedScheme = null // что сейчас реально стоит в движке (чтобы не гонять ре-рендер зря)

/* 2.12 (§3.3, R1): фон полотна задаётся в ДВУХ местах — темой движка
   (buildTheme → backgroundColor) и инлайном на #map (CSS #map берёт var(--bg-0),
   а инлайн его перекрывает). Поэтому ставим оба из одной функции, иначе
   смена гаммы оставит полотно старого цвета. Гамма — у открытой карты
   (map.palette перекрывает settings.format.palette, как при перекраске ветвей). */
function applyCanvasBg(scheme, paletteId) {
  const s = state.settings || {}
  /* 2.12: конкретная гамма важнее общей — при смене гаммы state.settings ещё
     может держать старую (patch приходит сразу после записи, но не гарантирован). */
  const p = PALETTES[paletteId] ? paletteId
    : PALETTES[mapPaletteOverride] ? mapPaletteOverride
      : ((s.format && s.format.palette) || DEFAULT_PALETTE)
  const color = paletteBg(p, scheme)
  const mapEl = document.getElementById('map')
  if (mapEl) mapEl.style.backgroundColor = color
  return color
}

/* Режим темы — параметр, а не только что-то в state: сюда приходят и
   system-слушатель, и окно настроек (§5), и window.__setTheme. */
function applyThemeToApp(mode, opts = {}) {
  const m = (mode === 'light' || mode === 'dark') ? mode : 'system'
  state.themeMode = m
  const scheme = applyTheme(m)
  state.scheme = scheme
  // 2.12: фон полотна — по гамме (инлайн; движок может держать свой стиль на #map)
  applyCanvasBg(scheme)

  applyEngineTheme(scheme, opts)

  // Electron: nativeTheme + фон окна (preload.js → ipcRenderer.invoke)
  try {
    if (window.prismShell && typeof window.prismShell.setTheme === 'function') {
      window.prismShell.setTheme(scheme)
    }
  } catch (err) {
    state.errors.push('setTheme: ' + err.message)
  }
  return scheme
}

/* Тема движка: mm.setThemeConfig всегда из КОНСТАНТ (см. шапку theme-prism.js).
   С 1.6 в тему идут настройки «Формат» (buildTheme), если они есть. */
function applyEngineTheme(scheme, opts = {}) {
  const mm = state.map
  if (!mm || !mm.svg) return
  const so = scaleOpts()
  const fmt = state.settings && state.settings.format
  /* 2.12: гамма — всегда та, которой карта открыта (map.palette > настроек). */
  const pal = paletteForCurrentMap()
  const theme = fmt
    ? buildTheme(formatWithActualLayout(fmt), scheme, {
        fontScale: opts.fontScale || so.fontScale,
        lineWidthScale: opts.lineWidthScale || so.lineWidthScale,
        palette: pal
      })
    : prismThemeFor(scheme, {
        fontScale: opts.fontScale || so.fontScale,
        lineWidthScale: opts.lineWidthScale || so.lineWidthScale,
        palette: pal
      })
  markProgrammatic(1200)
  try {
    mm.setThemeConfig(theme)
  } catch (err) {
    state.errors.push('setThemeConfig: ' + err.message)
    return
  }
  // 2.12: движок мог переписать инлайн-фон #map своим backgroundColor — вернуть цвет гаммы
  applyCanvasBg(scheme, pal)

  // Перекрасить данные ветвей light↔dark (§7.5).
  // Меняется только data.lineColor — служебное поле (не в nodeDataNoStylePropList),
  // поэтому COLOR_CHANGE... — нет: перерисовку даёт setFullData ниже.
  /* 2.11: перекраска по гамме — по номеру ветви (b0…b5), а не по старым
     id: иначе 'b2' не находился в таблице и цвета ветвей разъезжались. */
  if (appliedScheme !== scheme || opts.force || paletteForCurrentMap() !== appliedFormatPalette) {
    try {
      const palette = paletteForCurrentMap()
      let n = 0
      /* Есть ли дерево у данных (root) — не проверять по памяти: в этой
         сборке getData(true) отдавал объект без root, и дерево приходилось
         брать из рендерера; setFullData без root валит движок. */
      if (mm.renderer && mm.renderer.renderTree && mm.renderer.renderTree.children) {
        n = retintBranches(mm.renderer.renderTree, scheme, palette)
      }
      if (n) {
        const full = mm.getData(true)
        if (full && full.root) {
          mm.setFullData(full)
          decorateLines()
        } else {
          // данных для setFullData нет — перерисовать по живому дереву
          mm.renderer.render()
          decorateLines()
        }
      }
      appliedFormatPalette = palette
    } catch (err) {
      state.errors.push('retint: ' + err.message)
    }
    appliedScheme = scheme
    appliedGeometry = '' // узлы перерисованы движком — форму надо переставить
  }
  applyNodeShadow(state.settings && state.settings.format)

  // SVG-холст: старое значение background у движка могло остаться инлайном — снимаем,
  // цвет даёт CSS #map по токену темы (см. ui.css). Форма мм.svg — SVG-обёртка (node()).
  const wrap = mm.svg
  const svgEl = wrap && (typeof wrap.node === 'function' ? wrap.node() : wrap.instance || wrap.el)
  if (svgEl && svgEl.style) svgEl.style.background = 'transparent'
}

/* ─────────────────────────────────────────────
   «Формат» 1.6 (§2.4 вписывание + §3–§5 вид карты)
   ─────────────────────────────────────────────
   Что выяснено замерами (§2.5) и как обходим:

   1. Вписывание. Движок не слушает window.resize: ни его «resize»-событие,
      ни elRect не обновляются сами. Поэтому при смене размера окна зовём
      mm.resize() (он делает getElRectInfo + svg.size + render) и потом fit().
      Fit зависит от ПРОШЛОГО масштаба (проверено): при scale>1 он не пишет
      «fit по осям», а прижимает содержимое к левому верхнему углу. Поэтому
      перед fit ставим 100 % (reset) — тогда fit даёт вписанную по центру карту.

   2. Формат. setThemeConfig обновляет текст/цвет/толщину на лету, а ГЕОМЕТРИЮ
      (форма, скругление) — нет: она кэшируется в модели узла (_node). Для неё
      — полная перерисовка mm.reRender() (без setThemeConfig: тема уже стоит).
      Тень — CSS-класс на <html>, т.к. box-shadow в SVG-фигуру движка не входит.
*/

/* Применение «Формата» к движку. delay — для ползунков (R1: 80 мс). */
let formatTimer = 0

/* setThemeConfig самого движка перерисовывает и возвращает камеру к сохранению —
   на это время помечаем перерисовку «служебной» (sheets.js не пишет камеру). */
function markProgrammatic(ms) {
  try {
    if (state.sheets && typeof state.sheets.markProgrammatic === 'function') {
      state.sheets.markProgrammatic(ms)
    }
  } catch (_) {}
}

/* 2.19 (№ 28): при «Под текстом» (themeConfig.nodeUseLineStyle) движок в
   Node.getShape() ЖЁСТКО возвращает rectangle — любая выбранная форма
   откатывалась к прямоугольнику при следующей перерисовке (setThemeConfig
   вызывает render). Подменяем метод прототипа один раз: форму берём из
   стиля узла, как движок делает без nodeUseLineStyle.
   2.25 (часть 2): buildTheme не включал nodeUseLineStyle — getShape() у
   движка был естественный, патч оставался страховкой.
   2.26 (§2.7): режим снова включён (три горизонтальные раскладки), поэтому
   патч СНОВА РАБОТАЕТ: без него все темы стали бы прямоугольниками. */
function patchShapeUnderText(mm) {
  try {
    const tree = mm && mm.renderer && mm.renderer.renderTree
    if (!tree) return false
    /* renderTree — плоский узел данных; методы живут у его _node (класс r). */
    let inst = tree._node || null
    if (!inst && typeof mm.renderer.findNodeByUid === 'function') {
      inst = mm.renderer.findNodeByUid(tree.data && tree.data.uid)
    }
    if (!inst) return false
    let proto = Object.getPrototypeOf(inst)
    while (proto && typeof proto.getShape !== 'function') proto = Object.getPrototypeOf(proto)
    if (!proto || proto === Object.prototype) return false
    if (proto.__prismShapePatched) return true
    const orig = proto.getShape
    proto.getShape = function () {
      if (this.mindMap && this.mindMap.themeConfig && this.mindMap.themeConfig.nodeUseLineStyle) {
        try {
          if (this.style && typeof this.style.getStyle === 'function') {
            return this.style.getStyle('shape', false, false)
          }
        } catch (_) {}
      }
      return orig.call(this)
    }
    proto.__prismShapePatched = true
    return true
  } catch (_) { return false }
}

/* 2.26 (§2.4): веер детей садится на ЛИНИЮ родителя (его низ), а не на центр
   боксов. Движок ставит центр БЛОКА детей на cy родителя, поэтому низ ребёнка
   отставал от линии на (h_родителя − h_ребёнка)/2 — 1.5 px на ровных темах и
   8.5 px на теме в 2 строки (веер «уезжал» вниз целиком).
   Точка привязки — не центр блока, а низ веера: у одного ребёнка его низ, у
   нечётного числа — низ среднего (ветвь к нему строго горизонтальна), у чётного
   — середина промежутка между центральными (веер симметричен). Иначе одиночная
   ветвь уходила бы вниз на полвысоты бокса — ровно тот дефект, что чиним.
   Разницу считаем по ФАКТИЧЕСКИМ позициям, поэтому проход работает и для 1,
   и для 2, и для 3 детей любой высоты, и не даёт «лестницы»: на ровных темах
   поправка 0, ненулевая только там, где родитель выше/ниже блока.
   Проход — ПОСЛЕ doLayout: adjustTopValue (обобщения) уже отработал, мы его не
   ломаем; updateChildren двигает узел вместе с поддеревом. Родитель, у которого
   есть ребёнок с customLeft/customTop, пропускается целиком — иначе веер
   пересобирался бы вокруг оставшихся и соседи «прыгали» при перетаскивании.
   BOTTOM_ALIGN = false — аварийный выключатель (остаётся остаток ≤ 2.5 px). */
const BOTTOM_ALIGN = true

function alignChildrenByLine(mm, root) {
  if (!BOTTOM_ALIGN) return
  const L = mm && mm.renderer && mm.renderer.layout
  if (!root && L) root = L.root
  if (!root || !L || !mm.themeConfig || !mm.themeConfig.nodeUseLineStyle) return
  const twoSides = /mindMap/i.test(String((mm.getLayout && mm.getLayout()) || ''))
  const walk = (p) => {
    const all = p.children || []
    const kids = all.filter(k => !k.hasCustomPosition())
    /* Родитель с перетащенным ребёнком пропускается ЦЕЛИКОМ: иначе веер
       пересобирался бы вокруг оставшихся и соседи «прыгали» прямо во время
       перетаскивания (R1, V10). Ручная правка позиции не ломается. */
    if (kids.length && kids.length === all.length) {
      const groups = new Map()
      kids.forEach(k => {
        const key = twoSides ? String(k.dir || 'right') : ''
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(k)
      })
      groups.forEach(g => {
        /* Куда садится веер: нечётное число детей — НИЗ среднего ребёнка на линии
           родителя (ветвь к нему строго горизонтальна), чётное — на линии середина
           промежутка между двумя центральными (веер симметричен). Один ребёнок —
           его низ на линии. Именно это даёт «y0 = y1 = низ родителя» и отсутствие
           наклона у одиночной ветви. */
        const n = g.length
        const bottoms = g.map(k => k.top + k.height)
        let anchor
        if (n === 1) anchor = bottoms[0]
        else if (n % 2 === 1) anchor = bottoms[(n - 1) / 2]
        else anchor = (bottoms[n / 2 - 1] + g[n / 2].top) / 2
        const d = (p.top + p.height) - anchor        // линия родителя − низ веера
        if (Math.abs(d) > 0.5) L.updateChildren(g, 'top', d)
      })
    }
    ;(p.children || []).forEach(walk)
  }
  walk(root)
}

/* Обёртка doLayout: движок зовёт cb(root) последней задачей очереди _render
   (emit('node_tree_render_start') → doLayout(cb) → cb(root) → root.render()),
   поэтому наш проход успевает до отрисовки узлов и линий. Флаг не даёт
   обернуть дважды, если подписка сработает повторно на том же объекте. */
function patchLayoutAlign(mm) {
  const L = mm && mm.renderer && mm.renderer.layout
  if (!L || L.__prismLineAlign || typeof L.doLayout !== 'function') return false
  const orig = L.doLayout
  L.doLayout = function (cb) {
    return orig.call(this, (root) => {
      try { alignChildrenByLine(mm, root || this.root) } catch (e) { state.errors.push('line align: ' + (e && e.message)) }
      if (typeof cb === 'function') cb(root)
    })
  }
  L.__prismLineAlign = true
  return true
}

/*
  Форма БЕЗ полной перерисовки.
  Найдено: setThemeConfig геометрию не трогает, а mm.reRender() — полная
  перерисовка, и у неё асинхронный хвост, который перестраивает DOM (наши
  тики попадают в середину). Вместо этого правим форму у каждого узла прямо
  в SVG, формулами из vendor (форма считается от размеров узла, и ромб
  съедает полтекста, если не применить getShapePadding):
    • includedNodes() делегирует getRectInSvg() — узлы сдвинутся под новую форму;
    • createEllipse расставляет два хода-полуэллипса по контуру (заливка — fill-rule);
    • borderRadius → createRect; иначе — стандартная форма.
*/
function shapePathD(shape, radius, w, h, padX, padY) {
  const W = Math.max(1, w), H = Math.max(1, h)
  const round = (v) => Math.round(v * 100) / 100
  const fmtPt = (x, y) => round(x) + ',' + round(y)
  if (shape === 'pill') {
    const r = Math.min(H / 2, W / 2)
    return 'M' + fmtPt(r, 0) + ' L' + fmtPt(W - r, 0) +
      ' A' + round(r) + ',' + round(r) + ' 0 0,1 ' + fmtPt(W - r, H) +
      ' L' + fmtPt(r, H) + ' A' + round(r) + ',' + round(r) + ' 0 0,1 ' + fmtPt(r, 0) + ' Z'
  }
  if (shape === 'ellipse' || shape === 'circle') {
    const i = W / 2, n = H / 2
    return 'M' + fmtPt(i, 0) + ' A' + round(i) + ',' + round(n) + ' 0 0,1 ' + fmtPt(i, H) +
      ' M' + fmtPt(i, H) + ' A' + round(i) + ',' + round(n) + ' 0 0,1 ' + fmtPt(i, 0)
  }
  if (shape === 'diamond') {
    const px = padX || W / 4, pY = padY || H / 2
    return 'M' + fmtPt(px, 0) + ' L' + fmtPt(W, pY) + ' L' + fmtPt(px, H) + ' L' + fmtPt(0, pY) + ' Z'
  }
  if (shape === 'parallelogram') {
    const t = padX || 15
    return 'M' + fmtPt(t, 0) + ' L' + fmtPt(W, 0) + ' L' + fmtPt(W - t, H) + ' L' + fmtPt(0, H) + ' Z'
  }
  // rectangle / roundedRectangle — как createRect(): RRT с радиусом
  const r = Math.min(Math.max(0, Number(radius) || 0), Math.min(W, H) / 2)
  return 'M' + fmtPt(r, 0) + ' L' + fmtPt(W - r, 0) +
    ' C' + fmtPt(W - r, 0) + ' ' + fmtPt(W, 0) + ' ' + fmtPt(W, r) +
    ' L' + fmtPt(W, H - r) + ' C' + fmtPt(W, H - r) + ' ' + fmtPt(W, H) + ' ' + fmtPt(W - r, H) +
    ' L' + fmtPt(r, H) + ' C' + fmtPt(r, H) + ' ' + fmtPt(0, H) + ' ' + fmtPt(0, H - r) +
    ' L' + fmtPt(0, r) + ' C' + fmtPt(0, r) + ' ' + fmtPt(0, 0) + ' ' + fmtPt(r, 0) + ' Z'
}

/* Ширина/высота узла по его старому контуру (MAX x, MAX y из d). */
function pathSize(d) {
  const nums = String(d || '').match(/-?\d+(\.\d+)?/g) || []
  let maxX = 0, maxY = 0
  for (let i = 0; i + 1 < nums.length; i += 2) {
    maxX = Math.max(maxX, Number(nums[i])); maxY = Math.max(maxY, Number(nums[i + 1]))
  }
  return { w: maxX, h: maxY }
}

/* Модель узла по DOM-группе <g.smm-node> — движок строит их в том же порядке,
   что обход renderTree; ищем по совпадению серверных координат. */
function nodeForEl(el) {
  const mm = state.map
  const tree = mm && mm.renderer && mm.renderer.renderTree
  if (!tree) return null
  const m = /matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([-\d.]+),\s*([-\d.]+)\)/.exec(el.getAttribute('transform') || '')
  if (!m) return null
  const x = Number(m[1]), y = Number(m[2])
  let found = null
  const visit = (node) => {
    if (found) return
    const real = node._node
    if (real && Math.abs((real.left || 0) - x) < 0.6 && Math.abs((real.top || 0) - y) < 0.6) {
      found = node
      return
    }
    ;(node.children || []).forEach(visit)
  }
  visit(tree)
  return found
}

/* Подгонка контура и отступов всех видимых узлов под форму из «Формата». */
function applyShapesInPlace(format) {
  const mm = state.map
  if (!mm) return 0
  const f = (format && format.theme) || {}
  const shape = f.shape || 'roundedRectangle'
  const targets = new Set(f.applyTo === 'root' ? ['root']
    : f.applyTo === 'second' ? ['second']
      : f.applyTo === 'deeper' ? ['node'] : ['root', 'second', 'node'])
  // 2.19 (№ 28): радиусы по форме — 0 / 8 / 24 (пилюля сама подожмётся до h/2)
  const radius = shape === 'rectangle' ? 0 : shape === 'roundedRectangle' ? 8 : shape === 'pill' ? 24 : Math.max(0, Number(f.radius) || 0)
  let n = 0
  document.querySelectorAll('#map .smm-node').forEach(el => {
    const path = el.firstChild && el.firstChild.classList && el.firstChild.classList.contains('smm-node-shape')
      ? el.firstChild : el.querySelector('.smm-node-shape')
    if (!path) return
    const node = nodeForEl(el)
    const real = node && node._node
    const depth = real ? (real.isRoot ? 'root' : (real.parent && real.parent.isRoot ? 'second' : 'node')) : null
    if (depth === null || !targets.has(depth)) return

    // форма контура: у прямоугольных — <path d>, у ромба/параллелограмма —
    // движок даёт <polygon points>; тогда подменяем элемент на <path>.
    if (real && real.width && real.height) {
      // ромб/параллелограмм — с отступами как getShapePadding у движка
      const pad = shape === 'diamond' ? { px: real.width / 2, py: real.height / 2 }
        : shape === 'parallelogram' ? { px: 15, py: 0 } : null
      const d = shapePathD(shape, radius, real.width, real.height, pad && pad.px, pad && pad.py)
      let target = path
      if (path.tagName.toLowerCase() !== 'path') {
        target = document.createElementNS('http://www.w3.org/2000/svg', 'path')
        Array.from(path.attributes).forEach(a => {
          if (a.name !== 'points') target.setAttribute(a.name, a.value)
        })
        path.parentNode.replaceChild(target, path)
      }
      target.setAttribute('d', d)
      if (target.hasAttribute('points')) target.removeAttribute('points')
    }
    n++
  })
  return n
}

let appliedFormatKey = ''
/* 1.7: подрезка конца линии ветви на LINE_GAP.
   Движок зовёт это для КАЖДОГО пути линии (замерено в 1.7: 11 вызовов на
   11 ветвей), аргумент — только строка «M x,y C x,y x,y x,y».
   Укорачиваем последний отрезок по направлению к предыдущему опорному точке:
   конец сдвигается на LINE_GAP вдоль линии, кривая сохраняет форму. */
function trimLineEnd(path) {
  if (typeof path !== 'string') return path
  const nums = path.match(/-?[\d.]+/g)
  if (!nums || nums.length < 4) return path
  const n = nums.length
  const ex = Number(nums[n - 2]), ey = Number(nums[n - 1])
  const px = Number(nums[n - 4]), py = Number(nums[n - 3])
  const dx = ex - px, dy = ey - py
  const len = Math.hypot(dx, dy)
  if (!Number.isFinite(len) || len <= LINE_GAP) return path
  const tx = ex - (dx / len) * LINE_GAP
  const ty = ey - (dy / len) * LINE_GAP
  // меняем только последнюю пару координат — до неё путь не трогаем
  const at = path.lastIndexOf(nums[n - 2])
  if (at < 0) return path
  return path.slice(0, at) + tx.toFixed(2) + ',' + ty.toFixed(2)
}

/* ── 2.26 (§2.2): якорь КОРНЯ в режиме «под текстом» ────────────────────────
   Движок в renderLineCurve сдвигает на низ бокса и родителя, и ребёнка —
   кроме корня (`g = nuls && !node.isRoot ? g + node.height/2 : g`). Из-за
   этого единственная ветвь от корня всегда шла наискось к низу правой темы
   (на «Cardano» 16.5 px). Достать родителя в customTransformNodeLinePath
   нельзя — хук получает только строку d. Поэтому на время вызова setLineStyle
   (4-й аргумент — сам ребёнок, у него есть child.parent) запоминаем ребёнка. */
let lineChild = null

function patchLineAnchor(mm) {
  const L = mm && mm.renderer && mm.renderer.layout
  if (!L || L.__prismLineAnchor || typeof L.setLineStyle !== 'function') return false
  const orig = L.setLineStyle
  L.setLineStyle = function (lines, line, d, child) {
    lineChild = child || null
    try { return orig.call(this, lines, line, d, child) }
    finally { lineChild = null }
  }
  L.__prismLineAnchor = true          // защита от двойной обёртки
  return true
}

/* Ветвь от КОРНЯ: движок оставил старт в центре (cy), переносим на низ бокса.
   Сдвигаем только точку старта и ПЕРВУЮ контрольную (они принадлежат родителю);
   вторая контрольная и конец — уже линия ребёнка, их не трогаем.
   Заодно выходим из дуги скругления на радиус рамки: тогда линия начинается
   на нижней кромке рамки, а не «изнутри» угла. */
function underLinePath(d) {
  const c = lineChild
  const p = c && c.parent
  const cfg = state.map && state.map.themeConfig
  if (!p || !p.isRoot || !cfg || !cfg.nodeUseLineStyle || typeof d !== 'string') return d
  const dy = p.height / 2                                   // cy → bottom
  const r = Number((cfg.root || {}).borderRadius) || 0
  /* Выходим из дуги скругления: у правой ветви — влево от правого края, у левой
     (раскладка «Слева») — вправо от левого. Направление берём у ребёнка. */
  const toLeft = !!c && (c.left + c.width) <= p.left
  const dx = (r > 0 && p.width > 2 * r) ? (toLeft ? r : -r) : 0
  return shiftPathStart(d, dx, dy)
}

/* Сдвиг начала пути. Формат движка: «M x0,y0 C c1x,c1y c2x,c2y x1,y1» (+ «L …»
   хвост), у корня без rootLineKeepSameInCurve — «M x0,y0 Q cx,cy x1,y1».
   Числа в пути идут ровно в этом порядке, поэтому:
     i = 0 → x0 (+dx), i = 1 → y0 (+dy), i = 3 → c1y (+dy, только у кривой).
   Остальные числа (вторая контрольная, конец, хвост) — уже линия ребёнка. */
function shiftPathStart(d, dx, dy) {
  const curved = /[CQ]/.test(d)
  const re = /-?\d+(?:\.\d+)?/g
  const hits = []
  let m, i = 0
  while ((m = re.exec(d))) {
    let v = Number(m[0])
    if (i === 0) v += dx
    else if (i === 1 || (i === 3 && curved)) v += dy
    hits.push([m.index, m[0].length, Math.round(v * 100) / 100])
    i++
  }
  let s = d
  for (let k = hits.length - 1; k >= 0; k--) {
    const [at, len, v] = hits[k]
    s = s.slice(0, at) + v + s.slice(at + len)
  }
  return s
}

/* 2.26 (§3, R8): тема собирается по ФАКТИЧЕСКОЙ раскладке карты (map.layout >
   настроек). Без подстановки карта со своим layout — например «Сверху вниз»
   при настройках «По уровням» — получила бы из настроек режим «под текстом»,
   а в вертикальной раскладке движок рисует хвост по ВЕРХНЕМУ краю темы.
   Возвращаем копию только когда раскладки расходятся (лишних объектов нет). */
function formatWithActualLayout(format) {
  const mm = state.map
  const actual = mm && typeof mm.getLayout === 'function' ? mm.getLayout() : ''
  if (!format || !actual) return format
  if (String(format.layout || '') === String(actual)) return format
  return Object.assign({}, format, { layout: actual })
}

function applyFormatTheme(format, opts = {}) {
  const mm = state.map
  if (!mm || !format) return false
  // «Сбросить…» вызывает applySettings дважды (сброс + тема) — второй вызов
  // с тем же форматом ничего не делает (иначе лишняя перерисовка и камера).
  const sameKey = JSON.stringify(format) + '|' + state.scheme
  if (!opts.immediate && sameKey === appliedFormatKey) return true
  appliedFormatKey = sameKey
  clearTimeout(formatTimer)
  const run = () => {
    const theme = buildTheme(formatWithActualLayout(format), state.scheme, optsWithPalette(format.palette)) // 2.12: фон/заливка по гамме
    /* 1.7 (§3–§4): «линия останавливается перед темой».
       Движок кончает путь ровно на краю формы ребёнка (p.left), поэтому при
       выключенном «Под текстом» подрезаем КОНЕЦ пути на LINE_GAP — иначе линия
       упирается в буквы (плашка прозрачная, границы формы не видно).
       2.25 (часть 2): тема не включала nodeUseLineStyle — конец был в середине
       края формы, подрезать было нечего. Условие то же: underText → без хука.
       2.26 (§2.2): при «под текстом» хук нужен снова — но другой: underLinePath
       переносит СТАРТ ветви от корня с центра бокса на его низ (движок делает
       это всем, кроме корня). */
    const underText = !!(format.line && format.line.underText)
    /* 2.23 (L1): «Рыбий скелет» — кости движок рисует своим путём (косые
       линии от хребта), а trimLineEnd подрезает последний отрезок по
       направлению кривой. На косой кости это могло бы съесть конец, поэтому
       на fishbone хук отключаем — кости рисует движок (nodeUseLineStyle его
       не читает вовсе). */
    const fishbone = String(format.layout || '').indexOf('fishbone') === 0
    mm.opt.customTransformNodeLinePath = fishbone ? null : (underText ? underLinePath : trimLineEnd)
    /* 2.26: setLayout создаёт НОВЫЙ объект раскладки, поэтому обёртки якоря и
       выравнивания вешаем на каждом применении формата и на каждом старте
       перерисовки (флаги __prismLineAnchor / __prismLineAlign не дают обернуть
       дважды). */
    patchLineAnchor(mm)
    patchLayoutAlign(mm)
    const needGeometry = opts.forceGeometry || geometryKey(format) !== appliedGeometry
    // служебная перерисовка: камера из неё не сохраняется (см. markProgrammatic)
    markProgrammatic(900)
    patchShapeUnderText(mm)
    try {
      mm.setThemeConfig(theme)
      // 2.12: тема несёт backgroundColor гаммы, но инлайн #map мог остаться старым
      // (когда сюда пришёл формат мимо applySettings) — сверяем оба.
      applyCanvasBg(state.scheme, format.palette)
      } catch (err) {
      state.errors.push('format: ' + err.message)
      return
      }
      /* 2.11: смена гаммы перекрашивает ветви ДО работы со строками линий ниже —
       иначе она вернула бы старый цвет (format.line.color). */
      if (format.palette && format.palette !== appliedFormatPalette) {
      appliedFormatPalette = format.palette
      if (applyPaletteToMap(format.palette) < 0) appliedFormatPalette = ''
      }
    shapeFormatForRender = format
    if (needGeometry && !opts.noShape) {
      try {
        applyShapesInPlace(format)
        appliedGeometry = geometryKey(format)
      } catch (err) {
        state.errors.push('format shape: ' + err.message)
      }
    }
    applyNodeShadow(format)
    try {
      // Линии: цвет/толщина/штрих. Сначала — данным узлов (у ветвей уже есть
      // data.lineWidth/lineColor из applyBranchStyling, а данные сильнее темы),
      // потом renderLine(t) перерисовывает путь каждой ветви.
      const tree = mm.renderer && mm.renderer.renderTree
      const l = format.line || {}
      const widths = { root: theme.root.lineWidth, second: theme.second.lineWidth, node: theme.node.lineWidth }
      // «Под текстом»: к теме уровня есть lineWidth, а data узла сильнее темы,
      // поэтому толщина по уровню снимается данным (тогда значение — из темы).
      const widthByDepth = d => (d === 1 ? widths.second : d >= 2 ? widths.node : undefined)
      if (tree) {
        const visit = (node, depth) => {
          const real = node && node._node
          if (real && real.nodeData && real.nodeData.data && depth > 0) {
            const d = real.nodeData.data
            if (l.underText) delete d.lineColor // «под текстом» — один цвет, как в теме
            const w = widthByDepth(depth)
            if (d.lineWidth !== undefined) {
              if (w !== undefined) d.lineWidth = w
            } else if (w !== undefined) {
              d.lineWidth = w
            }
            if (d.lineColor !== undefined && l.color) d.lineColor = l.color
          }
          if (node && typeof node.renderLine === 'function') node.renderLine(true)
          ;(node && node.children || []).forEach(c => visit(c, depth + 1))
        }
        visit(tree, 0)
      }
      // Корневой псевдоузел рендерера — линия от корня к первым ветвям:
      // толщина из темы, иначе у неё остаётся data/item-стиль первой ветви.
      // renderLine берёт данные РЕБЁНКА, поэтому у ветвей на время линии
      // от корня data.lineWidth = толщина корня, потом — их собственная.
      const rootChildren = (tree && mm.renderer.renderTree && mm.renderer.renderTree.children) || []
      const saved = []
      rootChildren.forEach(c => {
        const d = c._node && c._node.nodeData && c._node.nodeData.data
        if (!d) return
        saved.push([d, d.lineWidth])
        d.lineWidth = theme.root.lineWidth
      })
      if (mm.renderer && mm.renderer.root && typeof mm.renderer.root.renderLine === 'function') {
        mm.renderer.root.renderLine()
      }
      saved.forEach(([d, v]) => {
        // «под текстом» — снимаем данные: толщина ветви снова из темы (second)
        if (l.underText && !v) delete d.lineWidth
        else d.lineWidth = v
      })
      rootChildren.forEach(c => {
        const real = c._node
        if (real && real.nodeData && real.nodeData.data) {
          if (l.underText && real.nodeData.data.lineWidth === undefined) {
            real.nodeData.data.lineWidth = widths.second
          }
        }
        if (c && typeof c.renderLine === 'function') c.renderLine()
      })
      if (mm.draw && typeof mm.draw.run === 'function') mm.draw.run()
      if (mm.renderer && typeof mm.renderer.setStyle === 'function') mm.renderer.setStyle()
    } catch (err) {
      state.errors.push('format lines: ' + err.message)
    }
    decorateLines()
    refreshStats()
  }
  if (opts.immediate) run()
  else formatTimer = setTimeout(run, 80)
  return true
}
let appliedGeometry = ''
let appliedFormatPalette = ''
/* 2.19 (№ 28): формат для повторной подгонки контуров после перерисовки.
   Движок рисует roundedRectangle как полную пилюлю (radius = h/2), а наш
   «скруглённый» — с радиусом 8; после каждого render_end возвращаем контур. */
let shapeFormatForRender = null
function reapplyShapeAfterRender() {
  try {
    /* 2.21 (F3/B5): двигатель после перерисовки рисует свою форму
       (скруглённый прямоугольник r=20) для ВСЕХ форм — эллипс, ромб,
       прямоугольник и т.д. Контур подгоняем под формат всегда, а не
       только для roundedRectangle/pill. */
    const f = shapeFormatForRender
    if (f && f.theme && f.theme.shape) applyShapesInPlace(f)
  } catch (_) {}
}
function geometryKey(fmt) {
  const f = (fmt && fmt.theme) || {}
  return String(f.shape || '') + '|' + String(f.radius) + '|' + String(f.applyTo || '')
}

/* Тень тем — класс на <html>: правило font-size ниже инжектится в initFormatShadowCss. */
function applyNodeShadow(format) {
  const on = !!(format && format.theme && format.theme.shadow)
  document.documentElement.classList.toggle('fmt-shadow', on)
}

/* Тень, как в макетах: мягкое пятно под плашкой (SVG не умеет box-shadow). */
function initFormatShadowCss() {
  if (document.getElementById('fmt-shadow-css')) return
  const st = document.createElement('style')
  st.id = 'fmt-shadow-css'
  st.textContent =
    'html.fmt-shadow #map .smm-node-shape{' +
    'filter: drop-shadow(0 2px 3px rgba(42,39,35,.18));}'
  document.head.appendChild(st)
}

/* ─────────────────────────────────────────────
   Вписывание карты в окно (ПЛАН-v1.6 §2.4)
   ─────────────────────────────────────────────
   Где применимо: при первом запуске (у листа нет камеры), после смены
   размера окна и по кнопке ⌄. Если пользователь сам двигал камеру
   (viewTouched: translate/scale, не от fit), при смене размера её сохраняем;
   а если камеру не трогали — вписываем заново (иначе «разделённая» камера от
   другого окна остаётся и карта режется краем — гипотеза B плана).
*/

let viewTouched = false       // человек двигал камеру после последнего fit
let fittedFor = ''            // 'w×h', для которого карта вписана

/* Вписывание: перед fit — 100 % (при масштабе >1 fit прижимает карту к
   левому верхнему углу, а не вписывает — проверено замером). */
function fitMap(tag) {
  const mm = state.map
  if (!mm) return false
  try {
    const sheets = state.sheets
    if (sheets && typeof sheets.markProgrammatic === 'function') sheets.markProgrammatic(900)
    mm.elRect = mm.el.getBoundingClientRect()
    if (currentScale() !== 1) mm.view.reset()
    mm.view.fit(() => mm.draw.rbox())
    viewTouched = false
    fittedFor = Math.round(mm.elRect.width) + '×' + Math.round(mm.elRect.height)
    setZoomUI(currentScale())
    decorateLines()
    return true
  } catch (err) {
    state.errors.push('fit(' + tag + '): ' + (err && err.message))
    return false
  }
}

function initMapFit() {
  const mm = state.map
  if (!mm) return
  // движок не слушает window.resize: размер SVG правится только mm.resize().
  // Вписывание — отдельным таймером (в фоне Electron window 'resize' может
  // прийти раньше, чем новый размер холста: тогда fit посчитался бы по старому).
  const engineResize = () => {
    try { mm.resize() } catch (err) { state.errors.push('map resize: ' + (err && err.message)) }
  }

  // «Человек двигал камеру» — только события view от translate/scale.
  // Время служебной перерисовки (тема/формат/вписывание) не считается.
  try {
    mm.on('translate', () => { viewTouched = true })
    mm.on('scale', () => { viewTouched = true })
  } catch (_) {}
  viewTouched = false

  let resizeTimer = 0
  const onResize = () => {
    // 1.9: пока редактор скрыт (обзор на экране), #map имеет размер 0×0 —
    // движок на таком размере падает («容器元素el的宽高不能为0»). Пересчёт
    // размера сделает router после показа (он шлёт resize + fit сам).
    if (typeof window.__prismEditorVisible === 'function' && !window.__prismEditorVisible()) return
    engineResize()
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      const size = Math.round(mm.el.getBoundingClientRect().width) + '×' +
        Math.round(mm.el.getBoundingClientRect().height)
      // камеру не трогали (или это та же раскладка) — вписываем заново
      if (!viewTouched || size === fittedFor) fitMap('resize')
      else setZoomUI(currentScale())
    }, 220)
  }
  window.addEventListener('resize', onResize)

  // первый кадр после конструктора: размер окна уже окончательный
  requestAnimationFrame(() => requestAnimationFrame(() => {
    fitMap('first-frame')
  }))

  /* 2.23 (F1): один поздний fit на подъём редактора.
     После reload верхние темы оказывались под полосой листов (y=7): к моменту
     второго fit в router.js (160 мс) полоса/рейл ещё меняли геометрию, и fit
     считался по «раннему» размеру. Третий замер — через 650 мс, когда всё
     встало. Условия: человек не двигал камеру (viewTouched), не идёт
     презентация/Pitch и редактор видим. Один раз за boot, без циклов. */
  setTimeout(() => {
    try {
      if (viewTouched) return
      const de = document.documentElement
      if (de.classList.contains('is-presenting') || de.classList.contains('is-pitch')) return
      if (typeof window.__prismEditorVisible === 'function' && !window.__prismEditorVisible()) return
      const rect = mm.el.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      fitMap('settle-late')
    } catch (err) {
      state.errors.push('fit(settle-late): ' + (err && err.message))
    }
  }, 650)
}

/* ─────────────────────────────────────────────
   Настройки → движок (§5.2 «Раскладка и вид», «Плагины»)
   ───────────────────────────────────────────── */

/* Шрифт и толщина линий. Толщина «данными»: data.lineWidth задан у большинства
   узлов — тема его не перебьёт, поэтому масштабируем data.lineWidth на живом
   дереве без COMMAND (без записи в историю) и перерисовываем один раз. */
const LINE_BASE = { 1: METRICS.lineWidths.root, 2: METRICS.lineWidths.second }
let appliedLineScale = 1

function applyLineWidthScale(scale) {
  const mm = state.map
  if (!mm) return false
  const w = Number(scale) > 0 ? Number(scale) : 1
  try {
    if (mm.themeConfig && mm.themeConfig.root) {
      mm.themeConfig.root.lineWidth = Math.round(METRICS.lineWidths.root * w * 100) / 100
    }
    const tree = mm.renderer && mm.renderer.renderTree
    const source = tree || (typeof mm.getData === 'function' ? mm.getData(false) : null)
    if (source) {
      const visit = (node, depth) => {
        const d = node && node.data
        if (d && typeof d.lineWidth === 'number' && d.lineWidth > 0) {
          const base = LINE_BASE[depth] || METRICS.lineWidths.node
          d.lineWidth = Math.round(base * w * 100) / 100
        }
        ;(node.children || []).forEach(ch => visit(ch, depth + 1))
      }
      visit(source, 1)
      // Движок задаёт толщину из СВОЕГО стиля (node.getStyle('lineWidth')), а не
      // из data — Path2D-линия обновится только после пересчёта Draw.run.
      // Метод нестандартный, поэтому защищаемся: нет — остаётся render().
      if (mm.draw && typeof mm.draw.run === 'function') mm.draw.run(true)
    }
    if (mm.render) mm.render()
    else if (typeof mm.setThemeConfig === 'function') mm.setThemeConfig(prismThemeFor(state.scheme, optsWithPalette(state.settings && state.settings.format && state.settings.format.palette)))
    if (typeof mm.renderer.setStyle === 'function') mm.renderer.setStyle()
    appliedLineScale = w
    decorateLines()
    return true
  } catch (err) {
    state.errors.push('lineWidth: ' + err.message)
    return false
  }
}

/* Направление веток: 'right' — все дети корня вправо; 'both' — движок сам
   чередует влево/вправо (MindMap.js). data.dir у детей корня важнее темы. */
function applyBranchDirection(dir) {
  const mm = state.map
  if (!mm) return false
  const both = dir === 'both'
  try {
    const tree = mm.renderer && mm.renderer.renderTree
    const root = tree || (typeof mm.getData === 'function' ? mm.getData(false) : null)
    if (root && Array.isArray(root.children)) {
      root.children.forEach(child => {
        if (!child.data) child.data = {}
        if (both) delete child.data.dir
        else child.data.dir = 'right'
      })
    }
    if (mm.render) mm.render()
    decorateLines()
    return true
  } catch (err) {
    state.errors.push('direction: ' + err.message)
    return false
  }
}

/* 2.19 (№ 69): мини-карта — наш SVG-обзор в углу полотна (у плагина
   движка MiniMap нет DOM-узла, он только считает картинку для внешнего UI).
   Рисуем прямоугольники тем по их реальным координатам и рамку видимой
   части; клик по мини-карте переводит камеру в это место. */
let miniMapBound = false
let miniMapFrame = 0
let miniMapGeo = null

function miniMapOn() {
  return !!(state.settings && state.settings.plugins && state.settings.plugins.miniMap === true)
}
function scheduleMiniMap() {
  const box = document.getElementById('mini-map')
  if (!box || box.hidden) return
  if (miniMapFrame) return
  miniMapFrame = requestAnimationFrame(() => { miniMapFrame = 0; drawMiniMap() })
}
function miniMapNodes() {
  const mm = state.map
  const tree = mm && mm.renderer && mm.renderer.renderTree
  if (!tree) return []
  const out = []
  const visit = node => {
    if (!node) return
    const real = node._node || node
    if (real && typeof real.left === 'number' && typeof real.top === 'number' &&
        real.width > 0 && real.height > 0) {
      out.push({ left: real.left, top: real.top, width: real.width, height: real.height, root: !!real.isRoot })
    }
    ;(node.children || []).forEach(visit)
  }
  visit(tree)
  return out
}
function drawMiniMap() {
  const box = document.getElementById('mini-map')
  const mm = state.map
  if (!box || box.hidden || !mm || !mm.view) return
  const W = box.clientWidth || 168
  const H = box.clientHeight || 110
  const nodes = miniMapNodes()
  if (!nodes.length) { box.innerHTML = ''; return }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  nodes.forEach(n => {
    minX = Math.min(minX, n.left); minY = Math.min(minY, n.top)
    maxX = Math.max(maxX, n.left + n.width); maxY = Math.max(maxY, n.top + n.height)
  })
  const pad = 8
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY)
  const k = Math.min((W - pad * 2) / bw, (H - pad * 2) / bh)
  const ox = (W - bw * k) / 2 - minX * k
  const oy = (H - bh * k) / 2 - minY * k

  let tr = null
  try { tr = mm.view.getTransformData() } catch (_) {}
  const st = tr && tr.state ? tr.state : { x: 0, y: 0, scale: 1 }
  const scale = st.scale || 1
  const vx = -st.x / scale, vy = -st.y / scale
  const vw = (mm.width || 0) / scale, vh = (mm.height || 0) / scale
  const rx = Math.max(0, ox + vx * k)
  const ry = Math.max(0, oy + vy * k)
  const rw = Math.max(4, Math.min(W - rx, vw * k))
  const rh = Math.max(4, Math.min(H - ry, vh * k))

  let svg = '<svg class="mini-map-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true">'
  nodes.forEach(n => {
    const x = ox + n.left * k, y = oy + n.top * k
    const w = Math.max(3, n.width * k), h = Math.max(2, n.height * k)
    svg += '<rect class="mini-map-node' + (n.root ? ' is-root' : '') + '" x="' + x.toFixed(1) +
      '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1.5"></rect>'
  })
  svg += '<rect class="mini-map-view" x="' + rx.toFixed(1) + '" y="' + ry.toFixed(1) +
    '" width="' + rw.toFixed(1) + '" height="' + rh.toFixed(1) + '" rx="3"></rect>'
  svg += '</svg>'
  box.innerHTML = svg
  miniMapGeo = { k, ox, oy, minX, minY }
}
function initMiniMap() {
  const box = document.getElementById('mini-map')
  if (!box) return
  if (!miniMapBound) {
    miniMapBound = true
    const mm = state.map
    if (mm && typeof mm.on === 'function') {
      mm.on('view_data_change', scheduleMiniMap)
      mm.on('node_tree_render_end', scheduleMiniMap)
      mm.on('data_change', scheduleMiniMap)
    }
    window.addEventListener('resize', scheduleMiniMap)
    box.addEventListener('pointerdown', ev => {
      const mm2 = state.map
      const geo = miniMapGeo
      if (!mm2 || !mm2.view || !geo) return
      ev.preventDefault()
      const r = box.getBoundingClientRect()
      const cx = ev.clientX - r.left, cy = ev.clientY - r.top
      const wx = geo.minX + (cx - geo.ox) / geo.k
      const wy = geo.minY + (cy - geo.oy) / geo.k
      const scale = (mm2.view.scale || 1)
      try {
        mm2.view.translateXTo((mm2.width || 0) / 2 - wx * scale)
        mm2.view.translateYTo((mm2.height || 0) / 2 - wy * scale)
      } catch (_) {}
      scheduleMiniMap()
    })
  }
  scheduleMiniMap()
}

/* Плагины: выключатель скрывает UI и действует СРАЗУ (2.19, № 69). */
function applyPluginVisibility(plugins) {
  const mm = state.map
  const p = plugins || {}
  if (!mm) return
  try {
    const showMini = p.miniMap === true
    const box = document.getElementById('mini-map')
    if (box) {
      box.hidden = !showMini
      if (showMini) { initMiniMap(); scheduleMiniMap() }
    }
    if (mm.miniMap && mm.miniMap.el) mm.miniMap.el.style.display = showMini ? '' : 'none'

    const searchOn = p.search !== false
    const btnSearch = document.getElementById('btn-search-dock')
    if (btnSearch) {
      btnSearch.hidden = !searchOn
      btnSearch.style.display = searchOn ? '' : 'none'
    }
    if (mm.search && mm.search.el) mm.search.el.style.display = searchOn ? '' : 'none'
    if (!searchOn && searchUI && typeof searchUI.isOpen === 'function' && searchUI.isOpen()) {
      try { searchUI.close() } catch (_) {}
    }

    /* drag: у плагина движка нет флага включения — снимаем/вешаем обработчики */
    if (mm.drag) {
      if (p.drag === false) {
        if (!mm.drag.__prismOff) {
          if (typeof mm.drag.unBindEvent === 'function') mm.drag.unBindEvent()
          mm.drag.__prismOff = true
        }
      } else if (mm.drag.__prismOff) {
        if (typeof mm.drag.bindEvent === 'function') mm.drag.bindEvent()
        mm.drag.__prismOff = false
      }
    }
    /* клавиши навигации: свойство isEnable движок не читает — снимаем шорткаты */
    if (mm.keyboardNavigation) {
      if (p.keyboardNavigation === false) {
        if (!mm.keyboardNavigation.__prismOff) {
          if (typeof mm.keyboardNavigation.removeShortcut === 'function') mm.keyboardNavigation.removeShortcut()
          mm.keyboardNavigation.__prismOff = true
        }
      } else if (mm.keyboardNavigation.__prismOff) {
        if (typeof mm.keyboardNavigation.addShortcut === 'function') mm.keyboardNavigation.addShortcut()
        mm.keyboardNavigation.__prismOff = false
      }
    }
  } catch (err) {
    state.errors.push('plugins: ' + err.message)
  }
}

/* ─────────────────────────────────────────────
   2.11: цветовая гамма карты (ПЛАН-v2.11 §3–§4)
   ─────────────────────────────────────────────
   Гамма меняет ТОЛЬКО data.lineColor ветвей. Тело каждой ветви решается по
   data.prismBranch ('b0'…'b5'; старые карты — 'amber' и т.п.). Узлы без
   метки получают ветвь по месту в дереве: ребёнок корня → его индекс,
   глубже — ближайший предок с меткой. Если в карте нет ни одной метки,
   ветви размечаются заново (applyBranchStyling). Возвращает число узлов. */
function paintBranches(root, scheme, paletteId) {
  if (!root) return 0
  const branches = branchesFor(scheme, paletteId)
  const hasMarks = (() => {
    let found = false
    const scan = n => {
      if (found) return
      if (n && n.data && n.data.prismBranch !== undefined) { found = true; return }
      ;(n && n.children || []).forEach(scan)
    }
    scan(root)
    return found
  })()
  if (!hasMarks) {
    applyBranchStyling(root, scheme, paletteId)
    return branches.length
  }
  let n = 0
  const visit = (node, inherited) => {
    ;(node && node.children || []).forEach((child, i) => {
      const d = child.data || (child.data = {})
      let idx = branchIndexOf(d.prismBranch)
      if (idx < 0) idx = inherited >= 0 ? inherited : branchIndexOf('b' + i)
      d.prismBranch = 'b' + idx
      d.lineColor = branches[idx % branches.length].stroke
      n++
      visit(child, idx)
    })
  }
  visit(root, -1)
  return n
}

/* Смена гаммы на лету: данные ветвей → setFullData (как смена темы).
   Возвращает число перекрашенных узлов или -1 (движка нет / ошибка). */
function applyPaletteToMap(paletteId) {
  const mm = state.map
  if (!mm || typeof mm.getData !== 'function') return -1
  /* 2.12: смена гаммы — сразу и фон полотна (инлайн #map), до перекраски
     ветвей: она может занять кадр, а фон должен меняться мгновенно. */
  if (paletteId) applyCanvasBg(state.scheme, paletteId)
  let n = 0
  try {
    markProgrammatic(900)
    const full = mm.getData(true)
    const root = (full && full.root) || (mm.renderer && mm.renderer.renderTree) || null
    if (!root) return -1
    n = paintBranches(root, state.scheme, paletteId)
    if (full && full.root) mm.setFullData(full)
  } catch (err) {
    state.errors.push('palette: ' + err.message)
    return -1
  }
  appliedGeometry = '' // узлы перерисованы движком
  decorateLines()
  /* 2.12 (§3.2): тема тоже знает гамму — иначе следующий setThemeConfig из
     любого другого пути вернёт полотну прежний backgroundColor. */
  try {
    const fmt = state.settings && state.settings.format
    mm.setThemeConfig(fmt
      ? buildTheme(fmt, state.scheme, optsWithPalette(paletteId))
      : prismThemeFor(state.scheme, optsWithPalette(paletteId)))
  } catch (err) {
    state.errors.push('palette theme: ' + err.message)
  }
  applyCanvasBg(state.scheme, paletteId)
  return n
}

/** scaleOpts() + конкретная гамма (смена гаммы на лету). */
function optsWithPalette(paletteId) {
  return { ...scaleOpts(), palette: paletteId || DEFAULT_PALETTE }
}

/* Гамма, которой красятся данные листа. Карта со своим map.palette
   перекрывает общую (ПЛАН-v2.11 §5); её цвета держим как есть. */
let mapPaletteOverride = ''
export function setMapPaletteOverride(id) {
  mapPaletteOverride = PALETTES[id] ? id : ''
}
function paletteForCurrentMap() {
  if (mapPaletteOverride) return mapPaletteOverride
  return (state.settings && state.settings.format && state.settings.format.palette) || 'prism'
}

/* Один вход для окна настроек: применяет всё, что не CSS. */
function applySettings(s, patch = {}) {
  const prev = state.settings || {}
  state.settings = s
  applyUiFlags(s)
  // 1.6: «Формат» — своя тема (buildTheme) и своя геометрия. Порядок важен:
  // формат применяем ПЕРВЫМ, а общий путь темы ниже не должен перебить его тему.
  const formatChanged = !patch || patch.reset || patch.format !== undefined
  if (formatChanged && s.format) {
    // сброс настроек или пресет — сразу; ползунок — сам держит 80 мс
    applyFormatTheme(s.format, { immediate: !!(patch && (patch.reset || patch.format)) })
    // 1.10 (§4): смена стиля карты на лету — setLayout + fit через 120 мс
    const prevLayout = prev.format && prev.format.layout
    const nextLayout = s.format.layout
    if (state.map && typeof state.map.setLayout === 'function' &&
        (prevLayout !== nextLayout || (patch && patch.reset && nextLayout))) {
      try {
        state.map.setLayout(nextLayout || 'logicalStructure')
        /* 2.26 (§2.1, R8): тема собрана ВЫШЕ, до смены раскладки, а
           nodeUseLineStyle зависит от фактической раскладки. setLayout уже
           поставил новую (opt.layout меняется синхронно) — пересобираем тему,
           иначе карта «Сверху вниз» осталась бы с подчёркиванием от прежней
           горизонтальной. immediate — чтобы не ждать 80 мс ползунка. */
        try { applyFormatTheme(s.format, { immediate: true }) } catch (err) { state.errors.push('layout theme: ' + err.message) }
        setTimeout(() => {
          try {
            if (state.map && state.map.view && typeof state.map.view.fit === 'function') {
              state.map.view.fit()
            }
          } catch (_) {}
        }, 120)
      } catch (err) {
        state.errors.push('layout: ' + err.message)
      }
    }
  }
  if (!patch || patch.theme !== undefined || patch.reset) {
    applyThemeToApp(s.theme, { force: false })
  } else if ((formatChanged || (patch && (patch['text.colorMode'] !== undefined || patch['text.color'] !== undefined))) &&
             state.map && state.map.svg) {
    /* 1.11 (§2): смена «Авто / Свой цвет» приходит точечно (patch text.colorMode),
       и она тоже должна перестроить тему движка — иначе на карте ничего не
       поменяется до следующего переключения темы. */
    try {
      const fmt = s.format
      state.map.setThemeConfig(fmt
        ? buildTheme(fmt, state.scheme, optsWithPalette(s.format.palette))
        : prismThemeFor(state.scheme, optsWithPalette()))
      applyCanvasBg(state.scheme) // 2.12: движок пишет backgroundColor — вернуть гамму
    } catch (err) {
      state.errors.push('colorMode: ' + err.message)
    }
  }
  /* 2.11 (§3): цветовая гамма. Смена темы красит данные ветвей сама
     (applyEngineTheme → retintBranches с гаммой); здесь — только правка
     patch.palette. Без этого условия гамма перекрашивалась по СТАРОЙ схеме
     (state.scheme обновляется только в applyThemeToApp ниже) и тёмная
     «отмена» светлую перекраску. */
  {
    const nextPal = s.format && s.format.palette
    if (patch && patch.palette !== undefined && nextPal && state.map && state.map.svg) {
      if (applyPaletteToMap(nextPal) >= 0) appliedFormatPalette = nextPal
    }
  }
  if ((!patch || patch.fontScale !== undefined || patch.lineWidthScale !== undefined ||
      patch.theme !== undefined || patch.reset) && state.map && state.map.svg) {
    try {
      const fmt = s.format
      state.map.setThemeConfig(fmt
        ? buildTheme(fmt, state.scheme, optsWithPalette(s.format.palette))
        : prismThemeFor(state.scheme, optsWithPalette()))
      applyCanvasBg(state.scheme) // 2.12: фон полотна — по гамме
    } catch (_) {}
    if (prev.lineWidthScale !== s.lineWidthScale || patch.reset) applyLineWidthScale(s.lineWidthScale)
  }
  if ((!patch || patch.branchDirection !== undefined || patch.reset) &&
      (prev.branchDirection !== s.branchDirection || patch.reset)) {
    applyBranchDirection(s.branchDirection)
  }
  if ((!patch || patch.fitPadding !== undefined || patch.reset) && state.map) {
    if (typeof state.map.setConfig === 'function') state.map.setConfig({ fitPadding: s.fitPadding })
    else state.map.fitPadding = s.fitPadding
  }
  if (!patch || patch.plugins || patch.reset) applyPluginVisibility(s.plugins)
}

/* Слушатель системной темы: действует, только пока режим = system.
   Chrome шлёт 'change' и по root-элементу НЕ обновляет элементы <html>/<body>
   (баг/особенность headless-эмуляции) — поэтому подключаемся и к объекту
   matchMedia элемента, и к отдельному экземпляру, а если оба молчат — запасной
   опрос раз в секунду: дёшево (одно чтение bool) и гарантирует «без reload». */
let mqDark = null
let systemPollTimer = 0
let lastSystemMatches = null

function bindSystemTheme() {
  mqDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  if (!mqDark) return
  const onSystemChange = () => {
    if (state.themeMode !== 'system') return
    applyThemeToApp('system', { force: false })
  }
  if (mqDark.addEventListener) {
    mqDark.addEventListener('change', onSystemChange)
  } else if (mqDark.addListener) {
    mqDark.addListener(onSystemChange) // старый WebKit
  }
  lastSystemMatches = mqDark.matches
  clearInterval(systemPollTimer)
  systemPollTimer = setInterval(() => {
    if (state.themeMode !== 'system') return
    const now = !!mqDark.matches
    if (now === lastSystemMatches) return
    lastSystemMatches = now
    onSystemChange()
  }, 1000)
  window.__systemThemeBound = true
}

/* Программный вход темы (меню Electron «Вид → Тема», ⌥⌘1/2/3):
   пишем в настройки, чтобы выбор пережил reload (§5.3), и применяем. */
function initThemeSwitch() {
  window.__setTheme = mode => {
    if (state.settingsUI && mode !== state.themeMode) {
      state.settingsUI.setTheme(mode)   // settings.js: save → applySettings
      return state.scheme
    }
    return applyThemeToApp(mode, { force: false })
  }
}

/* ─────────────────────────────────────────────
   Масштаб
   ───────────────────────────────────────────── */
function currentScale() {
  return state.map.view.scale || 1
}

function setZoomUI(scale) {
  const el = document.getElementById('btn-zoom-reset')
  if (el) el.textContent = Math.round(scale * 100) + '%'
}

/* 2.34: плавный зум — на время вызова view.* вешаем на g.smm-container
   CSS-переход transform (см. animations.js). При html.anim-off или
   prefers-reduced-motion zoomAnimStart вернёт false и всё будет мгновенно. */
function zoomIn() {
  zoomAnimStart()
  state.map.view.enlarge()
  setZoomUI(currentScale())
}

function zoomOut() {
  zoomAnimStart()
  state.map.view.narrow()
  setZoomUI(currentScale())
}

/* #btn-zoom-reset — ровно 100 %, в центре (§8.3) */
function zoomReset() {
  zoomAnimStart()
  state.map.view.reset()
  setZoomUI(currentScale())
}

/* #btn-zoom-fit — вписать карту целиком.
   2.34: с активным transition замеры fit (draw.rbox → getBoundingClientRect)
   взялись бы из промежуточного кадра перехода. Поэтому fit считаем без
   перехода, затем (если движение разрешено) возвращаем камеру на прежнее
   место, включаем переход и ставим конечную камеру — CSS ведёт её от старой
   к новой, как и у остальных кнопок масштаба. */
function zoomFit() {
  const mm = state.map
  const v = mm && mm.view
  const animate = !!(v && motionAllowed())
  const old = animate ? { scale: v.scale, x: v.x, y: v.y } : null
  zoomAnimEnd()
  if (typeof fitMap === 'function') fitMap('button')
  else {
    try {
      state.map.elRect = state.map.el.getBoundingClientRect()
      state.map.view.fit(() => state.map.draw.rbox())
    } catch (err) {
      state.errors.push('fit: ' + err.message)
    }
    setZoomUI(currentScale())
    decorateLines()
  }
  if (!animate) return
  const fin = { scale: v.scale, x: v.x, y: v.y }
  if (fin.scale === old.scale && fin.x === old.x && fin.y === old.y) return
  v.scale = old.scale; v.x = old.x; v.y = old.y
  v.transform()
  // сброс стиля на старую камеру до включения перехода
  const cont = document.querySelector('#map g.smm-container')
  if (cont) void cont.getBoundingClientRect()
  if (!zoomAnimStart()) {
    // переход не включился (неожиданно) — оставить конечную камеру
    v.scale = fin.scale; v.x = fin.x; v.y = fin.y
    v.transform()
    setZoomUI(fin.scale)
    return
  }
  v.scale = fin.scale; v.x = fin.x; v.y = fin.y
  v.transform()
  setZoomUI(fin.scale)
}

/* ─────────────────────────────────────────────
   Заголовок карты (редактируемый)
   ───────────────────────────────────────────── */
function initTitle() {
  const el = document.getElementById('map-title')
  if (!el) return
  el.textContent = state.title
  el.setAttribute('contenteditable', 'true')
  el.setAttribute('spellcheck', 'false')

  const commit = () => {
    const v = (el.textContent || '').replace(/\s+/g, ' ').trim()
    state.title = v || 'Без названия'
    el.textContent = state.title
    document.title = docTitle(state.title)
    if (state.map && state.map.renderer && state.map.renderer.root) {
      try {
        state.map.execCommand('SET_NODE_TEXT', state.map.renderer.root, state.title)
      } catch (_) { /* корень мог быть не готов */ }
    }
    // Шапка = название активного листа
    if (state.sheets) state.sheets.rename(state.sheets.activeId, state.title)
  }

  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault()
      el.blur()
    } else if (e.key === 'Escape') {
      el.textContent = state.title
      el.blur()
    }
    e.stopPropagation() // не даём Tab/Enter уйти в движок
  })
  el.addEventListener('blur', commit)
}

/* ─────────────────────────────────────────────
   1.9 (§7.4): кнопка «Все карты» — возврат в обзор.
   Стоит на месте убранной капсулы (x=80). Маршрутом занимается router.js:
   запись #/ вызовет сохранение карты и показ обзора. ⌘⇧H — там же (R5: ⌘[ занят).
   ───────────────────────────────────────────── */
function initHomeButton() {
  const btn = document.getElementById('btn-home')
  if (!btn) return
  btn.addEventListener('click', ev => {
    ev.preventDefault()
    if (window.__router && typeof window.__router.goHome === 'function') window.__router.goHome()
    else location.hash = '#/'
  })
}

/* Подставить в шапку название активного листа. */
function syncTitleFromSheet() {
  const el = document.getElementById('map-title')
  const sm = state.sheets
  if (!sm || !sm.active) return
  state.title = sm.active.title
  if (el && document.activeElement !== el) el.textContent = state.title
  document.title = docTitle(state.title)
}

/* ─────────────────────────────────────────────
   ⌘[ — предыдущий лист (история посещений)
   ─────────────────────────────────────────────
   Капсула ‹ убрана в 1.3 (§3.1): goBack()/canGoBack() живы в SheetManager,
   мышью недоступны — только клавишей. Не перехватываем в полях ввода
   (F2-редактор узла, #map-title, #search-input) — R5.
   ───────────────────────────────────────────── */
function initBackShortcut() {
  window.addEventListener('keydown', ev => {
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return
    if (ev.code !== 'BracketLeft') return
    const t = ev.target
    const tag = t && (t.tagName || '').toLowerCase()
    if (t && (tag === 'input' || tag === 'textarea' || t.isContentEditable)) return
    ev.preventDefault()
    ev.stopPropagation()
    const sm = state.sheets
    if (!sm || typeof sm.goBack !== 'function') return
    if (!sm.goBack()) toast('Ранее не было другого листа')
  }, true)
}

/* 2.19 (№ 21): ⌘⇧Z / Ctrl+Shift+Z — повтор (redo). Движок назначил
   Control+z (undo) и Control+y (redo); на macOS ⌘⇧Z не был занят.
   В полях ввода не перехватываем — там это отмена ввода текста. */
function initRedoShortcut() {
  window.addEventListener('keydown', ev => {
    if (!(ev.metaKey || ev.ctrlKey) || !ev.shiftKey || ev.altKey) return
    if (ev.code !== 'KeyZ') return
    const t = ev.target
    const tag = t && (t.tagName || '').toLowerCase()
    if (t && (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable)) return
    if (document.documentElement.dataset.settingsOpen) return
    ev.preventDefault()
    ev.stopPropagation()
    const mm = state.map
    if (!mm || typeof mm.execCommand !== 'function') return
    try { redo() } catch (_) {}
  }, true)
}

/* ─────────────────────────────────────────────
   2.14: стрелки не центруют карту
   ─────────────────────────────────────────────
   Стрелки движка: плагин keyboardNavigation → renderer.focus(dir) →
   execCommand('GO_TARGET_NODE', node). Обработчик у этой команды лежит в
   command.commands['GO_TARGET_NODE'] и был ЗАРАНЕЕ ЗАБАЙНДЕН
   (this.goTargetNode = this.goTargetNode.bind(this) в конструкторе renderer),
   поэтому подмена renderer.goTargetNode на него НЕ действует — exec идёт
   мимо неё (замер 2.14: подмена метода камеру не остановила).

   Правильная точка — сама команда: забираем её обработчик и ставим свой,
   который глушит renderer.moveNodeToCenter только на время перехода.
   Замер: 3× ArrowDown = −59 px по y каждое (до правки) → (0, 0) после.

   R3: при setFullData renderer пересоздаётся (свежий renderer заново
   регистрирует GO_TARGET_NODE через constructors/plugin), поэтому функция
   сама себя проверяет флагом на command и вешается повторно. */
function patchNoCenterOnArrowNav (mm) {
  if (!mm || !mm.renderer || !mm.command || !mm.command.commands) return false
  const cmd = mm.command
  const list = cmd.commands['GO_TARGET_NODE']
  if (!Array.isArray(list) || !list.length) return false
  if (cmd.__prismNoCenter) return true
  const r = mm.renderer
  const origMove = r.moveNodeToCenter.bind(r)
  const base = list[0]
  cmd.remove('GO_TARGET_NODE', base)
  cmd.add('GO_TARGET_NODE', function (uid, cb) {
    const prevMove = mm.renderer.moveNodeToCenter
    mm.renderer.moveNodeToCenter = () => {}
    try { return base(uid, cb) }
    finally { mm.renderer.moveNodeToCenter = prevMove || origMove }
  })
  cmd.__prismNoCenter = true
  return true
}

/* 2.14 (R1): стрелка к теме за краем кадра — без центрования её не видно.
   Подкручиваем камеру ровно настолько, чтобы тема вошла в кадр с полем 40 px.
   Если тема уже видна — ни пикселя. */
function ensureVisible (mm, node) {
  if (!mm || !node || !mm.draw || typeof mm.draw.transform !== 'function') return false
  const { scaleX, translateX, translateY } = mm.draw.transform()
  const pad = 40
  const x = node.left * scaleX + translateX
  const y = node.top * scaleX + translateY
  const w = node.width * scaleX
  const h = node.height * scaleX
  let dx = 0
  let dy = 0
  if (x < pad) dx = pad - x
  else if (x + w > mm.width - pad) dx = mm.width - pad - (x + w)
  if (y < pad) dy = pad - y
  else if (y + h > mm.height - pad) dy = mm.height - pad - (y + h)
  if (dx || dy) {
    if (typeof mm.view.translateX === 'function') mm.view.translateX(dx)
    if (typeof mm.view.translateY === 'function') mm.view.translateY(dy)
    return true
  }
  return false
}

/* ─────────────────────────────────────────────
   2.18: focus mode (ПЛАН-v2.18 §5)
   ─────────────────────────────────────────────
   Кнопка в доке «Фокус» и ⌘⇧F: активная тема и её поддерево остаются,
   остальные node.group.node получают .prism-dim (CSS: opacity .18,
   saturate .4). Повторное нажатие или Esc — выключить. Пересчёт после
   перерисовки дерева/изменения данных — как у заметок и задач. */
const focus = { on: false, rootUid: null }

function liveNodeList() {
  const out = []
  const rt = state.map && state.map.renderer && state.map.renderer.renderTree
  if (!rt) return out
  const walk = n => {
    if (n && n._node) out.push(n._node)
    ;(n && n.children || []).forEach(walk)
  }
  try { walk(rt) } catch (_) {}
  return out
}

/** uid всех узлов поддерева (корень включительно) по модели карты. */
function subtreeUids(rootUid) {
  const uids = new Set()
  const mm = state.map
  let tree = null
  try { tree = mm && typeof mm.getData === 'function' ? mm.getData(false) : null } catch (_) {}
  if (!tree) return uids
  const find = node => {
    if (!node) return null
    if (node.data && String(node.data.uid) === String(rootUid)) return node
    const kids = node.children || []
    for (let i = 0; i < kids.length; i++) {
      const f = find(kids[i])
      if (f) return f
    }
    return null
  }
  const top = find(tree)
  if (!top) return uids
  const collect = n => {
    if (!n) return
    if (n.data && n.data.uid != null) uids.add(String(n.data.uid))
    ;(n.children || []).forEach(collect)
  }
  collect(top)
  return uids
}

function syncFocusButton() {
  const btn = document.getElementById('btn-focus-dock')
  if (!btn) return
  btn.classList.toggle('is-active', focus.on)
  btn.setAttribute('aria-pressed', focus.on ? 'true' : 'false')
  btn.title = focus.on ? 'Выключить фокус (Esc)' : 'Фокус на ветке (⌘⇧F)'
  btn.setAttribute('aria-label', focus.on ? 'Выключить фокус' : 'Фокус на ветке')
}

function applyFocus() {
  const mm = state.map
  if (!mm || !mm.renderer) return 0
  const nodes = liveNodeList()
  if (!focus.on) {
    nodes.forEach(n => {
      if (n.group && n.group.node) n.group.node.classList.remove('prism-dim')
    })
    syncFocusButton()
    return 0
  }
  const keep = subtreeUids(focus.rootUid)
  if (!keep.size) {
    // ветка исчезла (удалена/сменился лист) — фокус снимаем
    focus.on = false
    focus.rootUid = null
    nodes.forEach(n => {
      if (n.group && n.group.node) n.group.node.classList.remove('prism-dim')
    })
    syncFocusButton()
    return 0
  }
  let dim = 0
  nodes.forEach(n => {
    const g = n.group && n.group.node
    if (!g) return
    const inFocus = keep.has(String(n.uid))
    g.classList.toggle('prism-dim', !inFocus)
    if (!inFocus) dim++
  })
  syncFocusButton()
  return dim
}

function setFocus(on, nodeOrUid) {
  const mm = state.map
  if (!mm) return false
  if (!on) {
    const was = focus.on
    focus.on = false
    focus.rootUid = null
    applyFocus()
    if (was) toast('Фокус выключен')
    return true
  }
  let node = typeof nodeOrUid === 'object' && nodeOrUid ? nodeOrUid : null
  if (!node) {
    const uid = nodeOrUid != null ? String(nodeOrUid) : null
    const list = (mm.renderer && mm.renderer.activeNodeList) || []
    if (uid && mm.renderer && typeof mm.renderer.findNodeByUid === 'function') {
      node = mm.renderer.findNodeByUid(uid)
    }
    if (!node) node = list[0] || null
  }
  if (!node) { toast('Выберите тему для фокуса'); return false }
  focus.on = true
  focus.rootUid = String(node.uid)
  const dim = applyFocus()
  syncFocusButton()
  toast('Фокус · Esc — выйти' + (dim ? '' : ' (вся карта)'))
  return true
}

function toggleFocus() {
  return setFocus(!focus.on)
}

function focusBlocksEscape(ev) {
  const t = ev && ev.target
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return true
  const settings = document.getElementById('settings')
  if (settings && !settings.hidden) return true
  const pop = document.getElementById('prism-extras-pop')
  if (pop && !pop.hidden) return true
  const search = document.getElementById('search-pop')
  if (search && !search.hidden) return true
  const noteEditor = document.getElementById('prism-note-editor')
  if (noteEditor && !noteEditor.hidden) return true
  return false
}

function initFocus() {
  const btn = document.getElementById('btn-focus-dock')
  if (btn) btn.addEventListener('click', ev => {
    ev.preventDefault()
    toggleFocus()
  })
  window.addEventListener('keydown', ev => {
    if (!(ev.metaKey || ev.ctrlKey) || !ev.shiftKey || ev.altKey) return
    if (ev.code !== 'KeyF') return
    const t = ev.target
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
    ev.preventDefault()
    ev.stopPropagation()
    toggleFocus()
  }, true)
  window.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' && ev.keyCode !== 27) return
    if (!focus.on) return
    if (focusBlocksEscape(ev)) return
    setFocus(false)
  }, true)
  try {
    state.map.on('node_tree_render_end', () => { if (focus.on) applyFocus() })
    state.map.on('data_change', () => { if (focus.on) applyFocus() })
    state.map.on('back_forward', () => { if (focus.on) applyFocus() })
  } catch (err) {
    state.errors.push('focus: ' + err.message)
  }
  syncFocusButton()
  window.__focus = {
    toggle: toggleFocus,
    set: (on, uid) => setFocus(on !== false, uid),
    on: () => focus.on,
    rootUid: () => focus.rootUid,
    sync: () => applyFocus(),
    dimCount: () => document.querySelectorAll('#map g.smm-node.prism-dim').length
  }
}

/* ─────────────────────────────────────────────
   2.18: вложение-ссылка — клик по скрепке (node_attachmentClick)
   2.22 (M2): вложение-файл (file:///…) — открыть системной программой
   ─────────────────────────────────────────────
   Движок эмитит событие, когда нажата иконка вложения у темы. http(s) —
   системный браузер (prismShell.openExternal), file:// — shell.openPath
   (открыть файл той программой, что назначена в macOS). В режиме --smoke
   ничего не открываем — только запоминаем адрес и путь. */
let lastAttachmentOpen = ''
let lastAttachmentPath = ''

function openAttachmentFromNode(node) {
  const d = (node && node.nodeData && node.nodeData.data) || {}
  const url = typeof d.attachmentUrl === 'string' ? d.attachmentUrl.trim() : ''
  if (!url) return false
  const isFile = /^file:\/\//i.test(url)
  if (!isFile && !/^https?:\/\//i.test(url)) return false
  lastAttachmentOpen = url
  if (isFile) {
    let filePath = ''
    try { filePath = decodeURIComponent(url.slice(7)) } catch (_) { filePath = url.slice(7) }
    lastAttachmentPath = filePath
    if (window.__mindsheetSmoke) return true
    const ps = window.prismShell
    if (ps && typeof ps.openPath === 'function') {
      try { ps.openPath(filePath); return true } catch (_) {}
    }
    return false
  }
  lastAttachmentPath = ''
  if (window.__mindsheetSmoke) return true
  const ps = window.prismShell
  if (ps && typeof ps.openExternal === 'function') {
    try { ps.openExternal(url); return true } catch (_) {}
  }
  try {
    window.open(url, '_blank', 'noopener')
    return true
  } catch (_) {
    return false
  }
}

/* 2.22 (F2): ⌘A в редакторе текста темы (Quill / RichText движка).
   Quill/движок гасит ⌘A или выделяет только абзац. В фазе перехвата (capture)
   ловим ⌘A/Ctrl+A, если фокус внутри .ql-editor (или виден .ql-editor), и
   выделяем всё содержимое редактора целиком. */
function themeTextEditor() {
  const active = document.activeElement
  if (active && active.closest) {
    const inside = active.closest('.ql-editor') || active.closest('.smm-richtext-node-edit-wrap')
    if (inside) {
      const q = (inside.classList && inside.classList.contains('ql-editor'))
        ? inside
        : (inside.querySelector ? inside.querySelector('.ql-editor') : null)
      if (q) return q
    }
  }
  const list = document.querySelectorAll('.ql-editor')
  for (const q of list) {
    const wrap = q.closest ? q.closest('.smm-richtext-node-edit-wrap') : null
    if (!wrap || !wrap.isConnected) continue
    if (wrap.offsetWidth || wrap.offsetHeight || (wrap.getClientRects && wrap.getClientRects().length)) return q
  }
  return null
}

function selectAllInThemeEditor(ed) {
  try {
    const r = document.createRange()
    r.selectNodeContents(ed)
    const s = window.getSelection()
    if (!s) return false
    s.removeAllRanges()
    s.addRange(r)
    return true
  } catch (_) {
    return false
  }
}

function initSelectAllShortcut() {
  document.addEventListener('keydown', ev => {
    if (!(ev.metaKey || ev.ctrlKey) || ev.shiftKey || ev.altKey) return
    if (ev.code !== 'KeyA') return
    const ed = themeTextEditor()
    if (!ed) return
    ev.preventDefault()
    ev.stopPropagation()
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation()
    selectAllInThemeEditor(ed)
  }, true)
}

/* Перевешиваем штатные, чтобы показать тост и передать цвет ветви в новый
   узел. F2 уже есть в TextEdit.js — не дублируем.
   ───────────────────────────────────────────── */
function initShortcuts() {
  const mm = state.map

  const inheritFrom = node => {
    const d = (node && node.nodeData && node.nodeData.data) || {}
    const branches = branchesFor(state.scheme)
    return {
      dir: 'right',
      lineColor: d.lineColor || branches[0].stroke,
      prismBranch: d.prismBranch || branches[0].id,
      lineWidth: d.lineWidth || METRICS.lineWidths.second
    }
  }

  /* 2.1 (§1.3.3): после создания темы сразу открываем её текст на ввод.
     Иначе приходится дополнительно жать F2 — на сорока темах это минуты. */
  const openTextOfActive = () => {
    const act = mm.renderer.activeNodeList && mm.renderer.activeNodeList[0]
    if (!act) return
    try {
      if (mm.renderer.textEdit && typeof mm.renderer.textEdit.showTextEdit === 'function') {
        mm.renderer.textEdit.showTextEdit({ node: act, isInserting: true })
      } else if (mm.renderer.textEdit && typeof mm.renderer.textEdit.show === 'function') {
        mm.renderer.textEdit.show({ node: act, isInserting: true })
      }
    } catch (_) { /* редактор не критичен для создания темы */ }
  }

  const wrap = (label, cmd, editAfter) => {
    const before = countNodes()
    const active = mm.renderer.activeNodeList && mm.renderer.activeNodeList[0]
    const style = inheritFrom(active)
    mm.execCommand(cmd, undefined, [], style)
    setTimeout(() => {
      refreshStats()
      decorateLines()
      refreshUndoButtons()
      const after = countNodes()
      if (after !== before) {
        toast(label + ' · узлов ' + after)
        if (editAfter) openTextOfActive()
      }
    }, 60)
  }

  // KeyCommand.addShortcut ПУШИТ обработчик в массив — сначала removeShortcut.
  const rebind = (key, fn) => {
    mm.keyCommand.removeShortcut(key)
    mm.keyCommand.addShortcut(key, fn)
  }

  // ВАЖНО: rebind('Enter') перебил бы ДВИЖКОВЫЙ обработчик Enter — он в этой
  // сборке `hideEditTextBox()` (закрыть F2-редактор без переименования), и
  // F2-правка узла ломалась бы (Enter вставлял бы тему вместо сохранения).
  // Enter = «тема» и так делает движок (INSERT_NODE), текст нового узла —
  // defaultInsertBelowSecondLevelNodeText: 'Подтема'… для подтемы; для темы —
  // 'Тема' (defaultInsertSecondLevelNodeText в этой сборке = первый уровень).
  rebind('Tab', () => wrap('Tab — подтема', 'INSERT_CHILD_NODE', true))
  /* 2.1 (§1.3.2): Enter — СЕСТРИНСКАЯ тема (то же, что делает движок), но с
     тостом и сразу открытым вводом. Внутри редактора текста Enter не трогаем:
     там он переносит строку (см. customCheckEnableShortcut). */
  rebind('Enter', () => wrap('Enter — тема', 'INSERT_NODE', true))
  rebind('Del|Backspace', () => {
    const active = mm.renderer.activeNodeList && mm.renderer.activeNodeList[0]
    if (active && active.isRoot) {
      toast('Корень удалить нельзя')
      return
    }
    const before = countNodes()
    mm.execCommand('REMOVE_NODE')
    setTimeout(() => {
      const after = countNodes()
      refreshStats()
      decorateLines()
      refreshUndoButtons()
      if (after !== before) toast('Delete — удалён')
    }, 60)
  })

  // Если выделения нет — Tab/Enter/F2 работают от корня (удобство оболочки).
  const ensureActive = () => {
    if (!mm.renderer.activeNodeList || !mm.renderer.activeNodeList.length) {
      const root = mm.renderer.root
      if (root && typeof root.active === 'function') root.active()
    }
  }

  // Открытое окно настроек — не карта: Tab/Enter там навигация по форме,
  // а не «создать узел». Без этого Tab на вкладке ⌘, создавал тему
  // (строкой ниже стоял preventDefault — фокус не уходил на следующее поле).
  const inSettings = ev => {
    const s = document.getElementById('settings')
    if (!s || !window.__settingsOpen) return false
    return s.contains(ev.target) || !ev.target || ev.target === document.body
  }

  document.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName) || ''
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return
    if (inSettings(e)) return
    if (['Tab', 'Enter', 'Delete', 'Backspace', 'F2'].includes(e.key)) {
      ensureActive()
      if (e.key === 'Tab') e.preventDefault() // Tab не должен уводить фокус из окна
    }
  }, true)
}

/* ─────────────────────────────────────────────
   История: ⟲ / ⟳ → BACK / FORWARD
   Наличие — по mm.command.history.activeHistoryIndex / history.length
   (класс истории движка живёт в mm.command, не в renderer).
   ───────────────────────────────────────────── */
function historyState() {
  const h = state.map && state.map.command
  if (!h || !Array.isArray(h.history)) return { back: false, forward: false }
  const i = h.activeHistoryIndex
  return {
    back: typeof i === 'number' ? i > 0 : false,
    forward: typeof i === 'number' ? i < h.history.length - 1 : false
  }
}

function refreshUndoButtons() {
  const { back, forward } = historyState()
  const u = document.getElementById('btn-undo')
  const r = document.getElementById('btn-redo')
  if (u) u.disabled = !back
  if (r) r.disabled = !forward
}

function undo() {
  if (!historyState().back) { toast('Отменять нечего'); return }
  try {
    state.map.execCommand('BACK')
  } catch (err) {
    state.errors.push('BACK: ' + err.message)
    return
  }
  setTimeout(() => { refreshStats(); decorateLines(); refreshUndoButtons() }, 60)
}

function redo() {
  if (!historyState().forward) { toast('Повторять нечего'); return }
  try {
    state.map.execCommand('FORWARD')
  } catch (err) {
    state.errors.push('FORWARD: ' + err.message)
    return
  }
  setTimeout(() => { refreshStats(); decorateLines(); refreshUndoButtons() }, 60)
}

/* ─────────────────────────────────────────────
   Поиск: панель из search.js (§3.2, §5) — поле + список, все листы.
   Экземпляр создаётся в boot() после движка и листов: searchUI.
   ───────────────────────────────────────────── */
let searchUI = null
let railUI = null
let stripUI = null

/* ─────────────────────────────────────────────
   Плагины: MiniMap, Search, Drag, KeyboardNavigation
   ───────────────────────────────────────────── */
function reportPlugins() {
  const mm = state.map
  const found = {
    search: !!mm.search,
    miniMap: !!mm.miniMap,
    drag: !!mm.drag,
    keyboardNavigation: !!mm.keyboardNavigation
  }
  const short = { search: 'поиск', miniMap: 'карта', drag: 'drag', keyboardNavigation: 'клавиши' }
  const status = Object.entries(found)
    .map(([k, v]) => short[k] + (v ? '✓' : '✗'))
    .join(' · ')
  const el = document.getElementById('stat-plugins')
  if (el) el.textContent = status
  refreshDockInfo()
  return found
}

/* Снять плагин и с живого инстанса, и из статического списка. */
function unregisterPlugin(instanceName, mm) {
  const MM = window.SimpleMindMapBundle.default
  const idx = MM.pluginList.findIndex(p => p.instanceName === instanceName)
  if (idx === -1) return false
  const inst = mm ? mm[instanceName] : null
  if (inst && typeof inst.beforePluginDestroy === 'function') {
    try { inst.beforePluginDestroy() } catch (_) {}
  }
  if (inst && typeof inst.restore === 'function') {
    try { inst.restore() } catch (_) {}
  }
  if (mm) delete mm[instanceName]
  MM.pluginList.splice(idx, 1)
  return true
}

/* ─────────────────────────────────────────────
   ⌘, — окно настроек (§5)
   Пользователь подтвердил: ЗАПЯТАЯ, не точка — ловим по физической клавише
   e.code === 'Comma' (в русской раскладке e.key будет 'б', потому code важнее),
   а в меню Electron — accelerator 'CmdOrCtrl+,' (shell-v1.3.2/electron/main.js).
   ⌘. (Period) настроек НЕ открывает.
   Ловим на window в самой ранней фазе (capture), чтобы macOS/движок не съели
   клавишу; окно само решает open/close (toggle).
   ───────────────────────────────────────────── */
function toggleSettings(tab) {
  const ui = state.settingsUI
  if (ui && typeof ui.toggle === 'function') return ui.toggle(tab)
  return false
}

function initSettingsShortcut() {
  window.addEventListener('keydown', ev => {
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return
    if (ev.code !== 'Comma' && ev.key !== ',') return
    const t = ev.target
    const inText = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
    // при открытом окне настроек ⌘, тоже закрывает — toggle
    if (inText && !document.documentElement.dataset.settingsOpen) return
    ev.preventDefault()
    ev.stopPropagation()
    toggleSettings()
  }, true)
}

/* ─────────────────────────────────────────────
   Инициализация
   ───────────────────────────────────────────── */
function boot() {
  hookErrors()

  /* MindMapLayoutPro переписывает dir у детей корня — снимаем ДО создания инстанса. */
  unregisterPlugin('mindMapLayoutPro', null)

  // Настройки (§5.3) ДО движка: тема, шрифт, линии, рейл. Pre-paint уже поставил
  // ту же схему на <html>; здесь — полное состояние и флаги интерфейса.
  state.settings = loadSettings()
  applyUiFlags(state.settings)
  state.themeMode = state.settings.theme
  state.scheme = applyTheme(state.themeMode)
  // 1.6: «Формат» начинается с того, что уже стоит (форма/заливка/линии пресета)
  appliedGeometry = geometryKey(state.settings.format)
  initFormatShadowCss()
  applyNodeShadow(state.settings.format)

  // Демо-дерево на случай пустого/битого хранилища — в цветах ТЕКУЩЕЙ схемы
  const demoTree = {
    data: { text: 'MindSheet' },
    children: [
      {
        data: { text: 'Проекты' },
        children: [
          { data: { text: 'MindSheet' }, children: [] },
          { data: { text: 'Сайт' }, children: [] },
          { data: { text: 'Боты' }, children: [] }
        ]
      },
      {
        data: { text: 'Идеи' },
        children: [
          { data: { text: 'Режим фокуса' }, children: [] },
          { data: { text: 'Быстрый ввод' }, children: [] }
        ]
      },
      {
        data: { text: 'Бренд' },
        children: [
          { data: { text: 'Палитра' }, children: [] },
          { data: { text: 'Шрифты' }, children: [] },
          { data: { text: 'Голос' }, children: [] }
        ]
      }
    ]
  }
  const fallbackData = applyBranchStyling(JSON.parse(JSON.stringify(demoTree)), state.scheme)

  /* 2.16 (ПЛАН-v2.16 §1.4 A): router прочитал карту с диска ДО импорта ui.js
     и положил её в window.__prismInitialData. Стартуем сразу с ней — демо-листы
     STARTER_SHEETS не создаются вовсе. Глобал удаляем после использования. */
  let initialData = null
  try {
    initialData = window.__prismInitialData || null
    delete window.__prismInitialData
  } catch (_) {
    initialData = null
  }

  // SheetManager читает localStorage (или создаёт 3 стартовых листа) ДО конструктора
  const sheets = new SheetManager({
    getMindMap: () => state.map,
    initialData,
    listEl: document.getElementById('sheets-list'),
    // R6 (§7): _renderHead() делает head.innerHTML = '' — пишем в #rail-title,
    // а не в #rail-head, иначе кнопки 📎/… умрут после первого add()/rename().
    headEl: document.getElementById('rail-title'),
    addEl: document.getElementById('btn-add-sheet'),
    stageEl: document.querySelector('.stage'),
    toast,
    /* 1.9 (§7.3): данные карты живут в библиотеке. router.js подставляет данные
       карты через loadFrom() и пишет их под id карты. Старый ключ
       'mindsheet.sheets' после миграции не трогаем (страховка R3) —
       флаг ставит router перед импортом ui.js. */
    noPersist: (() => {
      try { return sessionStorage.getItem('__prismSkipPersist') === '1' } catch (_) { return false }
    })(),
    themeScheme: () => state.scheme,
    themeMode: () => state.themeMode,
    /* 2.11: гамма листа = settings.format.palette (сама карта может нести
       свой map.palette — тогда её цвета остаются, их не перекрашиваем). */
    palette: () => paletteForCurrentMap(),
    // 1.6: тема листа (сохраняется в данных) = текущий «Формат» + схема
    getThemeConfig: (scheme) => buildTheme(state.settings && state.settings.format,
      scheme || state.scheme, optsWithPalette(paletteForCurrentMap())),
    onZoom: scale => setZoomUI(scale),
    onChange: (snap) => {
      refreshSheetStat()
      refreshDockInfo()
      syncTitleFromSheet()
      refreshUndoButtons()
      // После setFullData узлы пересозданы — рамка поиска (R10) снимается сама.
      if (searchUI) searchUI.clearHighlight()
      // Полоса овалов над доком (§3.5): switch → подсветка + автопрокрутка,
      // остальное (add/remove/rename/load) → полная перерисовка (в кадр,
      // чтобы не рвать плавную прокрутку).
      if (stripUI && snap) {
        try {
          if (snap.reason === 'switch') stripUI.syncActive()
          else stripUI.renderDeferred()
        } catch (err) {
          state.errors.push('strip.onChange: ' + err.message)
        }
      }
    }
  })
  state.sheets = sheets
  state.initialDataUsed = !!sheets.initialDataUsed
  window.__sheets = sheets

  const startData = (sheets.active && sheets.active.data && sheets.active.data.root)
    ? sheets.active.data
    : fallbackData

  state.map = new MindMap({
    el: document.getElementById('map'),
    data: startData.root,
    layout: (state.settings.format && state.settings.format.layout) || 'logicalStructure',
    // Камера первого листа из хранилища — штатной опцией движка
    viewData: (startData.view && startData.view.state) ? startData.view : null,
    theme: 'default',
    themeConfig: buildTheme(state.settings.format, state.scheme, optsWithPalette()),
    minZoomRatio: 30,
    maxZoomRatio: 250,
    scaleRatio: 0.15,
    /* 1.4.3: прокрутка тачпадом медленнее (просьба пользователя — «не так
       быстро крутилась»). Движок берёт translateRatio как множитель сдвига
       камеры от жеста двумя пальцами. 0.5 — ровно вдвое медленнее.
       Для не-тачпада действует mousewheelMoveStep (было 100). */
    translateRatio: 0.5,
    mousewheelMoveStep: 50,
    fitPadding: state.settings.fitPadding || 60,
    /* 1.7 (§3–§4): конец линии — перед темой, а не на её краю.
       Сюда приходит только строка пути.
       2.26 (§2.2): при «Линии под текстом» нужен другой хук — underLinePath
       (переносит старт ветви от корня на низ его бокса). trimLineEnd остаётся
       для «не под текстом»: там конец подрезается на LINE_GAP.
       2.23 (L1): на fishbone хук не ставим — кости рисует движок. */
    customTransformNodeLinePath: (String((state.settings.format && state.settings.format.layout) || '').indexOf('fishbone') === 0)
      ? null
      : ((state.settings.format && state.settings.format.line && state.settings.format.line.underText)
        ? underLinePath : trimLineEnd),
    /* 1.3.3 §6: камера двигается БЕЗ ограничений по краям (просьба пользователя).
       Движок клампит translate в limitMindMapInCanvas() → checkNeedMindMapInCanvas(),
       а тот при наличии скроллбара возвращает isLimitMindMapInCanvasWhenHasScrollbar
       (по умолчанию TRUE). Гасим оба флага. Сброс вида — кнопка ⟲ в доке (R1). */
    isLimitMindMapInCanvas: false,
    isLimitMindMapInCanvasWhenHasScrollbar: false,
    defaultInsertSecondLevelNodeText: 'Тема',
    defaultInsertBelowSecondLevelNodeText: 'Подтема',
    /* 2.17: текст нового обобщения по умолчанию — по-русски (движок по умолчанию «概要») */
    defaultGeneralizationText: 'Обобщение',
    /* 2.21 (N3): наша группа эмодзи-иконок дополняет 4 базовые группы движка.
       2.23 (S1): + группа «Стикеры» (28 плоских SVG) — всего 6 групп в пикере. */
    iconList: [EMOJI_ICON_GROUP, STICKER_ICON_GROUP],
    /* Движок отвечает на горячие клавиши ТОЛЬКО когда мышь над полотном —
       для клавиатурной работы (и headless-проверки) это ломает сценарий. */
    enableShortcutOnlyWhenMouseInSvg: false,
    /* KeyCommand.defaultEnableCheck пропускает клавиши только при e.target
       === document.body; у нас - .app/.stage/#map, разрешаем всё, кроме полей.
       1.3.2: редактор темы (.smm-node-edit-wrap > .ql-editor) — contentEditable,
       старый гейт глушил для него Enter/Tab и редактор не закрывался (§4).
       Поэтому сначала проверяем «внутри редактора темы», и только потом
       isContentEditable — поиск, название, настройки по-прежнему не трогаем. */
    customCheckEnableShortcut: e => {
      const t = e.target
      if (!t || t === document.body) return true
      const tag = (t.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return false
      // Редактор текста темы — пропускаем всегда, иначе Enter/Tab не закроют ввод
      const mmState = state.map
      const editClasses = mmState && mmState.editNodeClassList
      const isNodeEditor =
        (t.closest && t.closest('.smm-node-edit-wrap, .ql-editor')) ||
        (editClasses && [...editClasses].some(cls => t.classList && t.classList.contains(cls)))
      if (isNodeEditor) return true
      // Всё остальное contentEditable (поиск, название, настройки) — не трогаем
      if (t.isContentEditable) return false
      return true
    }
  })
  window.__mm = state.map

  /* 2.19 (№ 28): патч формы — как только появилось дерево (и на каждом
     старте перерисовки, если renderer пересоздан). Плюс возвращаем контур
     после перерисовки: движок рисует roundedRectangle как пилюлю.
     2.26 (§2.2, §2.4): там же вешаем обёртки якоря корня и выравнивания по
     линии — setLayout создаёт новый объект раскладки, флаги не дают обернуть
     дважды. */
  try {
    patchShapeUnderText(state.map)
    patchLineAnchor(state.map)
    patchLayoutAlign(state.map)
    shapeFormatForRender = state.settings.format
    state.map.on('node_tree_render_start', () => {
      patchShapeUnderText(state.map); patchLineAnchor(state.map); patchLayoutAlign(state.map)
    })
    state.map.on('node_tree_render_end', () => { patchShapeUnderText(state.map); reapplyShapeAfterRender() })
  } catch (_) {}

  /* 2.19 (3.3): фон тегов. Плагин движка красит тег случайным hsl(…,50%,50%)
     и всегда пишет белый текст (на зелёном/голубом — 2.34/2.67). Подменяем
     opt.tagsColorMap на Proxy: любой тег получает тёмный цвет из палитры
     (белый текст на них ≥ 6.3), цвет стабилен для одного и того же слова. */
  try {
    const TAG_BG = ['#2f6b3f', '#2b666e', '#7a4a12', '#5a3d8a', '#8a3d3d',
      '#2f5a86', '#4a6428', '#6b4a2f', '#7a3d6b', '#3d5f6b']
    state.map.opt.tagsColorMap = new Proxy({}, {
      get (t, prop) {
        if (typeof prop !== 'string' || !prop) return undefined
        let h = 0
        for (let i = 0; i < prop.length; i++) h = (h * 31 + prop.charCodeAt(i)) >>> 0
        return TAG_BG[h % TAG_BG.length]
      }
    })
  } catch (err) {
    state.errors.push('tagsColorMap: ' + err.message)
  }

  /* ПЛАН-v1.5 §4–§8: анимации тем и ветвей.
     Первый node_tree_render_end — только снимок uid, без движения (R6).
     Вызов сразу после конструктора: подписка успевает раньше первого рендера. */
  try {
    initAnimations(state.map)
  } catch (err) {
    state.errors.push('animations: ' + err.message)
  }

  /* 2.3 (§3): ⌘V с картинкой вставляет <img> в текст активной темы (сжатие
     до 800 px, лимит 1 МБ), Ctrl/⌘+клик по ссылке открывает системный браузер.
     Движок уже живой (state.map); тост — тот же, что у клавиш/полосы. */
  try {
    window.__paste = initPaste(state.map, { toast })
  } catch (err) {
    state.errors.push('paste: ' + err.message)
  }
  /* 2.8: клик по картинке темы — большой просмотр со «Скачать»/«Копировать».
     Слушатель в фазе перехвата: движок сам ловит клик на <image> и выбирает
     тему, поэтому перехватываем раньше (см. viewer.js). */
  try {
    window.__viewer = initViewer(state.map, { toast })
  } catch (err) {
    state.errors.push('viewer: ' + err.message)
  }
  /* 2.5 («Версия 2.5»): заметка к теме — маркер у темы с `data.note`,
     подсказка по наведению и панель редактирования по двойному клику.
     Подписка — сразу после конструктора, до первого node_tree_render_end. */
  try {
    window.__notes = initNotes(state.map, { toast })
  } catch (err) {
    state.errors.push('notes: ' + err.message)
  }
  /* 2.17: панель действий активной темы — теги, иконки, ссылка, связь,
     обобщение. Всё через execCommand → история и автосохранение. */
  try {
    window.__extras = initExtras(state.map, { toast })
  } catch (err) {
    state.errors.push('extras: ' + err.message)
  }
  /* 2.18: задачи-галочки — HTML-слой маркеров над картой (как заметки). */
  try {
    window.__tasks = initTasks(state.map)
  } catch (err) {
    state.errors.push('tasks: ' + err.message)
  }
  /* 2.21: вид списком (outline) и презентация (demonstrate). */
  try {
    state.outline = initOutline(state.map, { toast })
    window.__outline = state.outline
  } catch (err) {
    state.errors.push('outline: ' + err.message)
  }
  try {
    state.present = initPresent(state.map, { toast })
    window.__present = state.present
  } catch (err) {
    state.errors.push('present: ' + err.message)
  }
  /* 2.22: диаграмма Ганта (P1), ИИ (A1), история версий (P2). */
  try {
    state.gantt = initGantt(state.map, { toast })
    window.__gantt = state.gantt
  } catch (err) {
    state.errors.push('gantt: ' + err.message)
  }
  /* 2.23 (L2): «Матрица» — вид-таблица ветвей (matrix.js).
     2.23 (P1): печать (print.js) — готовит #print-layer; io.print зовёт
     меню ⌘P через мост. window.__print / window.__matrix — для проверок. */
  try {
    state.matrix = initMatrix(state.map, { toast })
    window.__matrix = state.matrix
  } catch (err) {
    state.errors.push('matrix: ' + err.message)
  }
  try {
    state.print = initPrint(state.map, { toast })
    window.__print = state.print
  } catch (err) {
    state.errors.push('print: ' + err.message)
  }
  try {
    state.ai = initAi(state.map, { toast })
    window.__ai = state.ai
  } catch (err) {
    state.errors.push('ai: ' + err.message)
  }
  /* 2.24 (A): панель чата с ИИ и агентный цикл. Цикл — на странице: только
     она знает карту, листы, выделение и несохранённый снимок (router.snapshot). */
  try {
    state.aiChat = initAiChat(state.map, {
      toast,
      getSheets: () => state.sheets,
      snapshot: () => (window.__router && typeof window.__router.snapshot === 'function'
        ? window.__router.snapshot()
        : null)
    })
    window.__aiChat = state.aiChat
  } catch (err) {
    state.errors.push('aiChat: ' + err.message)
  }
  /* 2.18: клик по скрепке вложения — открыть URL в браузере. */
  try {
    state.map.on('node_attachmentClick', node => { openAttachmentFromNode(node) })
  } catch (err) {
    state.errors.push('attachmentClick: ' + err.message)
  }
  // 1.3.3 §6: страховка — движок клампит translate в transform() через
  // limitMindMapInCanvas(). Если опция не применилась (плагин/обновление
  // движка), нейтрализуем кламп прямо на экземпляре view.
  try {
    if (state.map.view && typeof state.map.view.limitMindMapInCanvas === 'function') {
      state.map.view.limitMindMapInCanvas = function () {}
    }
  } catch (e) { /* движок другой версии — остаётся опция из конструктора */ }
  appliedScheme = state.scheme

  /* 2.14: стрелки не центруют карту — забираем у команды GO_TARGET_NODE её
     обработчик и глушим moveNodeToCenter на время перехода.
     renderer пересоздаётся на setFullData, поэтому вызов повторяется после
     каждой перерисовки (см. state.map.on('node_tree_render_end') ниже). */
  try { patchNoCenterOnArrowNav(state.map) } catch (err) {
    state.errors.push('noCenter: ' + err.message)
  }
  try {
    state.map.on('node_active', node => {
      patchNoCenterOnArrowNav(state.map)
      if (node) ensureVisible(state.map, node)
    })
  } catch (err) {
    state.errors.push('ensureVisible: ' + err.message)
  }

  // Камера/масштаб
  state.map.on('scale', s => setZoomUI(s))
  state.map.on('node_tree_render_end', () => {
    // R3: setFullData мог пересоздать renderer — патч ставим заново
    try { patchNoCenterOnArrowNav(state.map) } catch (_) {}
    decorateLines()
    refreshStats()
    refreshUndoButtons()
    // 2.5: маркеры заметок ставятся после каждой перерисовки дерева
    if (window.__notes && typeof window.__notes.sync === 'function') window.__notes.sync()
    // 2.18: маркеры задач и прогресс — тоже
    if (window.__tasks && typeof window.__tasks.sync === 'function') window.__tasks.sync()
    // 2.16: сверка DOM с моделью — страховка от осиротевшего демо-рендера
    verifyRenderedNodes()
  })
  state.map.on('data_change', () => { refreshStats(); refreshUndoButtons() })
  state.map.on('back_forward', () => refreshUndoButtons())

  // Оболочка
  initTitle()
  initShortcuts()
  initSelectAllShortcut()
  initThemeSwitch()
  initBackShortcut()
  initRedoShortcut()
  initSettingsShortcut()
  initHomeButton()
  // 2.18: focus mode — кнопка в доке, ⌘⇧F, Esc
  try { initFocus() } catch (err) { state.errors.push('focusInit: ' + err.message) }

  // Панель поиска: все листы, регистр не важен, ⌘K (§3.2)
  searchUI = initSearch({
    getSheets: () => state.sheets,
    getMindMap: () => state.map,
    toast,
    isBlocked: () => !!(state.settingsUI && typeof state.settingsUI.isOpen === 'function' && state.settingsUI.isOpen()),
    // 2.19 (№ 69): тумблер «Поиск ⌘K» выключен — не открывать и по горячей клавише
    isEnabled: () => !(state.settings && state.settings.plugins && state.settings.plugins.search === false),
    // §4.4, R16: при открытии поиска панель уезжает сразу, при закрытии — 3-с таймер
    onOpen: () => { if (railUI) railUI.beforeSearch() },
    onClose: () => { if (railUI) railUI.afterSearch() }
  })

  // Панель листов: автоскрытие · 📎 · полоса овалов над доком (ПЛАН-v1.3.2 §3-§5)
  railUI = initRailState({
    railEl: document.getElementById('rail'),
    stripEl: document.getElementById('sheet-strip'),
    pinEl: document.getElementById('rail-pin'),
    collapseEl: document.getElementById('rail-collapse'),
    edgeEl: document.getElementById('rail-edge'),
    toast,
    getShowRail: () => !!(state.settings && state.settings.ui && state.settings.ui.showRail !== false),
    isBlocked: () => searchUI && typeof searchUI.isOpen === 'function' && searchUI.isOpen(),
    // панель ↔ полоса: полоса показывает/убирает себя сразу (ПЛАН-v1.3.2 §3.6)
    onModeChange: mode => { if (stripUI) stripUI.onModeChange(mode) }
  })
  window.__rail = railUI

  // Полоса овалов: тот же SheetManager, перерисовка — по onChange (§3.4, R9)
  stripUI = initSheetStrip({
    root: document.getElementById('sheet-strip'),
    // живой менеджер: attach() ниже подменяет sheets.sheets — читаем на вызов
    getSheets: () => state.sheets,
    getRailState: () => railUI,
    toast
  })
  window.__stripUI = stripUI

  reportPlugins()
  refreshUndoButtons()

  // Листы: привязать к уже созданному инстансу
  sheets.attach({ ignoreView: true })
  syncTitleFromSheet()
  refreshSheetStat()

  // Док: масштаб, история, поиск, экспорт, настройки, новый лист
  document.getElementById('btn-zoom-in').addEventListener('click', zoomIn)
  document.getElementById('btn-zoom-out').addEventListener('click', zoomOut)
  document.getElementById('btn-zoom-reset').addEventListener('click', zoomReset)
  document.getElementById('btn-zoom-fit').addEventListener('click', zoomFit)
  document.getElementById('btn-undo').addEventListener('click', undo)
  document.getElementById('btn-redo').addEventListener('click', redo)
  // Поиск по узлам всех листов (§3.2, §5): своя панель, ⌘K, кнопка в нижнем доке.
  // Кнопка в шапке убрана в 1.3.2 — остаётся только копия в доке.
  const btnSearchDock = document.getElementById('btn-search-dock')
  if (btnSearchDock) btnSearchDock.addEventListener('click', () => searchUI.toggle())
  const btnSettings = document.getElementById('btn-settings')
  if (btnSettings) btnSettings.addEventListener('click', () => toggleSettings())
  const btnAddDock = document.getElementById('btn-add-sheet-dock')
  if (btnAddDock) btnAddDock.addEventListener('click', () => sheets.add())

  /* 2.23 (R8): «⋯» в доке — те же «Настройки…» и «Новый лист» для окна ≤900 px.
     Кнопки-цели остаются в DOM (CSS их только прячет), меню зовёт их .click(). */
  try {
    state.dockMore = initDockMore({ toast })
    window.__dockMore = state.dockMore
  } catch (err) {
    state.errors.push('dock-more: ' + err.message)
  }

  // Меню «Экспорт» (.mindsheet / OPML / .xmind / PNG / PDF) — format-ui.js
  const io = initFormatIO({
    getSheets: () => state.sheets,
    getMindMap: () => state.map,
    getTitle: () => state.title,
    toast,
    onImported: () => {
      syncTitleFromSheet()
      refreshSheetStat()
      refreshStats()
    }
  })

  /* 2.23 (P1): печать — мост меню ⌘P (page-bridge.js → io.print) и снимок
     печатного слоя (io.preparePrint) поверх того же io, что и «Экспорт». */
  if (state.print) {
    io.preparePrint = title => state.print.prepare(title || state.title)
    io.print = () => io.export('print')
  }

  // Окно настроек на ⌘, (§5): модальный слой внутри окна, не новое окно Electron.
  state.settingsUI = initSettings({
    getSheets: () => state.sheets,
    getMindMap: () => state.map,
    getIo: () => io,
    getTitle: () => state.title,
    toast,
    applySettings: (s, patch) => applySettings(s, patch),
    getRail: () => railUI,
    onImported: () => {
      syncTitleFromSheet()
      refreshSheetStat()
      refreshStats()
    },
    onReset: () => {
      syncTitleFromSheet()
      refreshSheetStat()
      refreshStats()
      setZoomUI(currentScale())
    }
  })

  // Первичная подгонка: карта по центру и целиком в кадре.
  // Если у листа сохранена камера — не трогаем (setFullData восстановит).
  // 1.6 (§2.4): перед fit — reset до 100 %: при масштабе >1 fit у движка
  // прижимает карту к левому верхнему углу, а не вписывает. И elRect — свежий.
  state.startHasView = !!(startData.view && startData.view.state)
  const fitOnce = (tag) => {
    if (!fitMap(tag)) console.warn('[MindSheet] fit (' + tag + ') не удался')
    refreshStats()
    refreshUndoButtons()
  }
  const startHasView = state.startHasView
  if (!startHasView) {
    const fitOnRender = () => {
      state.map.off('node_tree_render_end', fitOnRender)
      setTimeout(() => fitOnce('render_end'), 0)
    }
    state.map.on('node_tree_render_end', fitOnRender)
    setTimeout(() => fitOnce('boot'), 80)
    setTimeout(() => fitOnce('late'), 400)
  } else {
    decorateLines()
    refreshStats()
    setZoomUI(currentScale())
    // 1.6 §2.4 (гипотеза B): сохранённая камера восстановлена как есть —
    // если она от другого размера окна, карта режется. Камеру, вписанную в
    // предыдущем окне, впишем заново при первом же кадре (initMapFit).
  }

  // 1.6 §2.4: движок сам resize окна не отслеживает — подписываемся и
  // пересчитываем размер холста + вписываем (двойной rAF уже после конструктора)
  try {
    initMiniMap()
    initMapFit()
    // Electron: главный процесс дублирует resize окна событием моста —
    // если window 'resize' не дошёл, страница всё равно пересчитает холст
    if (window.prismShell && typeof window.prismShell.onWindowResize === 'function') {
      window.prismShell.onWindowResize(() => {
        if (window.innerWidth === state.map.width && window.innerHeight === state.map.height) return
        window.dispatchEvent(new Event('resize'))
      })
    }
  } catch (err) {
    state.errors.push('mapFit: ' + err.message)
  }

  // Системная тема: слушаем смену схемы ОС
  bindSystemTheme()

  // Разложить режим на документ и в Electron (движок уже в этой схеме)
  applyThemeToApp(state.themeMode, { force: false })
  appliedScheme = state.scheme
  // Применённые в прошлый раз масштабы/направление — без записи в историю
  if (state.settings.lineWidthScale !== 1) applyLineWidthScale(state.settings.lineWidthScale)
  if (state.settings.branchDirection === 'both') applyBranchDirection('both')
  applyPluginVisibility(state.settings.plugins)

  /* ── Притухание дока: ровно 1000 мс после ухода курсора со ВСЕГО дока (§3.3) ──
     Класс на <html>, правило — только на .dock-group/.dock-divider. Отсчёт от
     pointerleave с #dock (не с кнопок): переход между группами внутри дока
     pointerleave не даёт. На старте — сразу планируем, курсор ещё не в доке. */
  const dock = document.getElementById('dock')
  const strip = document.getElementById('sheet-strip')
  const DOCK_IDLE_MS = 1000
  let dockTimer = null
  function dockBright() {
    document.documentElement.classList.remove('dock-idle')
    if (dockTimer) { clearTimeout(dockTimer); dockTimer = null }
  }
  function dockScheduleIdle() {
    if (dockTimer) clearTimeout(dockTimer)
    dockTimer = setTimeout(() => {
      document.documentElement.classList.add('dock-idle')
      dockTimer = null
    }, DOCK_IDLE_MS)
  }
  /* 1.3.3 §5: единый таймер на всю нижнюю зону — #dock + #sheet-strip.
     Курсор в ЛЮБОЙ из них держит полную яркость и дока, и овалов. */
  if (dock || strip) {
    ;[dock, strip].forEach(el => {
      if (!el) return
      el.addEventListener('pointerenter', dockBright)
      el.addEventListener('pointerleave', () => {
        // если курсор всё ещё в другой части зоны — не гасим
        const other = el === dock ? strip : dock
        if (other && other.matches(':hover')) return
        dockScheduleIdle()
      })
    })
    dockScheduleIdle()
  }

  /* ── 2.32: автоскрытие правой части дока ──────────────────────────────
     Курсор вне нижней зоны (высота #dock + 44 px сверху) дольше 3 с - правая
     часть дока плавно уезжает вниз и гаснет. Курсор снова в зоне (или фокус /
     открытое меню внутри дока) - элементы возвращаются. Притухание dock-idle
     остаётся поверх, как было. Скрываемые элементы помечаются классом dock-hide
     при инициализации; CSS - в конце ui.css (блок "2.32: автоскрытие правой
     части дока"). */
  const DOCK_COLLAPSE_MS = 3000
  const DOCK_ZONE_GRAB = 44
  const DOCK_MOVE_STEP_MS = 60
  let dockCollapseTimer = null
  let dockLastMoveAt = 0
  let dockInZone = false

  function dockMarkHidden() {
    const mark = el => { if (el) el.classList.add('dock-hide') }
    ;['dock-stat', 'btn-search-dock', 'btn-focus-dock', 'btn-ai-dock', 'btn-export']
      .forEach(id => mark(document.getElementById(id)))
    const viewCap = document.querySelector('#dock .dock-view-capsule')
    if (viewCap) mark(viewCap.closest('#dock .dock-group') || viewCap)
    document.querySelectorAll('#dock .dock-divider').forEach(mark)
  }

  function dockMenuOpen() {
    const em = document.getElementById('export-menu')
    const mm = document.getElementById('dock-more-menu')
    return !!((em && !em.hidden) || (mm && !mm.hidden))
  }

  function dockFocusInside() {
    const a = document.activeElement
    return !!(dock && a && dock.contains(a))
  }

  function dockHovered() {
    try { return !!(dock && dock.matches(':hover')) } catch (_) { return false }
  }

  function dockShow() {
    document.documentElement.classList.remove('dock-collapsed')
    if (dockCollapseTimer) { clearTimeout(dockCollapseTimer); dockCollapseTimer = null }
  }

  function dockScheduleCollapse() {
    if (dockCollapseTimer) return
    if (document.documentElement.classList.contains('dock-collapsed')) return
    dockCollapseTimer = setTimeout(() => {
      dockCollapseTimer = null
      if (dockInZone || dockHovered() || dockMenuOpen() || dockFocusInside()) return
      document.documentElement.classList.add('dock-collapsed')
    }, DOCK_COLLAPSE_MS)
  }

  function dockZoneAt(y) {
    const h = dock ? dock.getBoundingClientRect().height : 56
    return y >= window.innerHeight - (h + DOCK_ZONE_GRAB)
  }

  function dockOnMove(e) {
    const now = (window.performance && performance.now) ? performance.now() : Date.now()
    if (now - dockLastMoveAt < DOCK_MOVE_STEP_MS) return
    dockLastMoveAt = now
    // :hover ловит и открытые меню дока: они лежат внутри #dock и уходят вверх
    const inside = dockZoneAt(e.clientY) || dockHovered()
    dockInZone = inside
    if (inside) { dockShow(); return }
    // меню открыто или фокус с клавиатуры внутри дока - не сворачиваем
    if (dockMenuOpen() || dockFocusInside()) { dockShow(); return }
    dockScheduleCollapse()
  }

  if (dock) {
    dockMarkHidden()
    window.addEventListener('pointermove', dockOnMove, { passive: true })
    window.addEventListener('mousemove', dockOnMove, { passive: true })
    dock.addEventListener('pointerenter', dockShow)
    ;['export-menu', 'dock-more-menu'].forEach(id => {
      const m = document.getElementById(id)
      if (m) m.addEventListener('pointerenter', dockShow)
    })
    dock.addEventListener('focusin', dockShow)
    dock.addEventListener('focusout', () => {
      // фокус ушёл из дока: если курсор вне зоны, отсчёт запускается заново
      setTimeout(() => {
        if (dockFocusInside() || dockHovered() || dockMenuOpen()) return
        dockInZone = false
        dockScheduleCollapse()
      }, 0)
    })
    document.addEventListener('mouseleave', () => {
      dockInZone = false
      if (dockMenuOpen() || dockFocusInside()) return
      dockScheduleCollapse()
    })
    // на старте курсор ещё не двигали - сворачиваем через 3 с
    dockScheduleCollapse()
  }

  /* 1.9 (§7.3): автосохранение в библиотеку. Движок — уже живой (state.map),
     менеджер листов создан выше; router.saveNow() пишет карту под её id.
     Через 2 с после последнего изменения. */
  try {
    const autosave = initAutosave({
      getMindMap: () => state.map,
      getSheets: () => state.sheets,
      save: () => (window.__router && typeof window.__router.saveNow === 'function'
        ? window.__router.saveNow()
        : false),
      /* 2.22 (P2): после автосохранения — снапшот истории по политике */
      afterSave: () => historyApi.maybeAutoSnapshot()
    })
    window.__autosave = autosave
  } catch (err) {
    state.errors.push('autosave: ' + err.message)
  }

  window.__prism = {
    state,
    theme: prismTheme,
    branches: BRANCHES,
    bg: BG,
    font: FONT,
    countNodes,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,
    undo,
    redo,
    decorateLines,
    plugins: reportPlugins,
    sheets,
    io,
    settingsUI: () => state.settingsUI,
    search: () => searchUI,
    settings: () => JSON.parse(JSON.stringify(state.settings || {})),
    openSettings: tab => toggleSettings(tab),
    themeMode: () => state.themeMode,
    scheme: () => state.scheme,
    setTheme: (mode) => window.__setTheme(mode),
    systemScheme,
    historyState,
    sheetErrorLog: () => (state.sheets ? state.sheets.errors.slice() : []),
    rail: () => railUI,
    strip: () => stripUI,
    // 2.18: последняя открытая ссылка вложения (проверка клика по скрепке)
    lastAttachment: () => lastAttachmentOpen,
    // 2.22: путь вложения-файла (file:///… → decodeURIComponent)
    lastAttachmentPath: () => lastAttachmentPath,
    focus: () => window.__focus,
    outline: () => state.outline,
    present: () => state.present,
    gantt: () => state.gantt,
    matrix: () => state.matrix,
    print: () => state.print,
    ai: () => state.ai,
    aiChat: () => state.aiChat,
    // 1.6: «Формат» — программно, как из вкладки настроек (для проверок)
    applyFormat: (format, opts) => applyFormatTheme(format || (state.settings && state.settings.format), opts),
    fit: () => zoomFit(),
    /* 1.9: отсечь демо-листы стартера, если карта пришла пустой (первый вход в новую
       карту): sheets.js подставляет 3 демо-листа при пустом/битом хранилище —
       в библиотеку они попадать не должны. Возвращает data или null, если чисто. */
    pruneSheets: (data) => {
      try {
        const sheets = (data && data.sheets) || []
        if (sheets.length !== STARTER_SHEETS.length) return null
        const same = STARTER_SHEETS.every((st, i) => sheets[i] && sheets[i].title === st.title)
        if (!same) return null
        const keep = sheets[0]
        return {
          app: 'MindSheet',
          version: 2,
          activeSheetId: keep.id,
          sheets: [{ id: keep.id, title: keep.title, data: keep.data }]
        }
      } catch (_) {
        return null
      }
    },
    errors: () => state.errors.slice()
  }
  window.__io = io
  // 1.9: редактор поднят — router ждёт этот флаг (см. router.js bootEditor)
  window.__prism.uiReady = true
}

/* 2.32: карта рисуется шрифтом Manrope; движок меряет ширину подписей
   по факту загрузки шрифта, поэтому ждём его до boot() (не дольше 1.5 с). */
function bootWhenFonts() {
  let started = false
  const start = () => { if (!started) { started = true; boot() } }
  try {
    if (document.fonts && document.fonts.load) {
      Promise.all([
        document.fonts.load('400 16px Manrope'),
        document.fonts.load('700 16px Manrope')
      ]).then(start, start)
      setTimeout(start, 1500)
      return
    }
  } catch (_) {}
  start()
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootWhenFonts)
} else {
  bootWhenFonts()
}
