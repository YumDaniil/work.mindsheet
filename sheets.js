// MindSheet v1.1 — листы (SheetManager + полоса овалов внизу холста).
//
// Модель — ПЛАН-v1.1.md §3.3, «вариант A» (один живой MindMap-инстанс):
//   • N листов хранятся ДАННЫМИ: { id, title, data } где data = mm.getData(true)
//     ({layout, root, theme:{template,config}, view}) — формат `.mindsheet` без обёртки;
//   • в DOM живёт ровно один инстанс движка; switchTo() делает getData(true)
//     текущего листа → запись в его data → setFullData(data) нового;
//   • почему не «N живых инстансов» (вариант B): движок — singleton-подобный
//     (MindMap.keyCommand / renderer / эvent'ы вешаются глобально на document),
//     а полноценный destroy() убивает инстанс без возможности «оживить».
//     Один инстанс = одна история команд, один SVG, никакого расхождения темы.
//   • память камеры: view={transform, state:{scale,x,y,sx,sy}} сериализуется
//     движком (View.js:155) и восстанавливается setFullData → setTransformData.
//
// Persist: localStorage['mindsheet.sheets'] =
//   {app:'MindSheet', version:2, activeSheetId, sheets:[{id,title,data}]}
// (совместимо с `.mindsheet`: MindSheetFormats.WebExport читает sheets + activeSheetId).
//
// Движок не правим — только публичный API отдаётся через объект `api`.

import prismTheme, {
  BRANCHES, applyBranchStyling, METRICS, prismThemeFor, retintBranches, branchesFor,
  PALETTES, DEFAULT_PALETTE
} from './theme-prism.js'
/* 2.8: картинка едет внутри карты — перед записью ключ → data:URL. */
import { packForSave, unpackOnLoad } from './paste.js'

export const STORAGE_KEY = 'mindsheet.sheets'
const STORE_VERSION = 2
/* §4.5: лимита количества листов НЕТ (MAX_SHEETS удалён). Мягкий порог только
   для подсказки в тосте — не блокирует создание. */
const SOFT_WARN_SHEETS = 100
const VIEW_HISTORY_MAX = 50 // история посещений для ‹ (§4.1)

/* ──────────────────────────────────────────────
   Демо-данные для трёх стартовых листов
   ────────────────────────────────────────────── */
function tree(text, children) {
  return { data: { text }, children: children || [] }
}

const STARTER_SHEETS = [
  {
    title: 'MindSheet',
    root: {
      data: { text: 'MindSheet' },
      children: [
        {
          data: { text: 'Проекты' },
          children: [tree('MindSheet'), tree('Сайт'), tree('Боты')]
        },
        {
          data: { text: 'Идеи' },
          children: [tree('Режим фокуса'), tree('Быстрый ввод')]
        },
        {
          data: { text: 'Бренд' },
          children: [tree('Палитра'), tree('Шрифты'), tree('Голос')]
        }
      ]
    }
  },
  {
    title: 'План на неделю',
    root: {
      data: { text: 'Неделя' },
      children: [
        {
          data: { text: 'Понедельник' },
          children: [tree('Листы'), tree('Ревью темы')]
        },
        {
          data: { text: 'Среда' },
          children: [tree('Форматы .mindsheet'), tree('OPML')]
        },
        {
          data: { text: 'Пятница' },
          children: [tree('Сборка .app'), tree('Скриншоты')]
        }
      ]
    }
  },
  {
    title: 'Идеи продукта',
    root: {
      data: { text: 'Идеи' },
      children: [
        {
          data: { text: 'Презентации' },
          children: [tree('Тёмная тема'), tree('Экспорт PDF')]
        },
        {
          data: { text: 'Учёба' },
          children: [tree('Карточки'), tree('Повторение')]
        }
      ]
    }
  }
]

/* Уникальный короткий id: s_ + base36 времени + 3 случайных символа. */
export function makeId() {
  return (
    's_' +
    Date.now().toString(36).slice(-5) +
    Math.random().toString(36).slice(2, 5)
  )
}

/* Свежий пустой лист (корень = название листа). */
function blankRoot(title) {
  return { data: { text: title }, children: [] }
}

export class SheetManager {
  /**
   * @param {object} opts
   *   getMindMap() → инстанс MindMap (живой, движок уже создан)
   *   listEl      → список листов (#sheets-list внутри рейла) — сюда строки
   *   headEl      → шапка рейла (#rail-head): «ЛИСТЫ · N»
   *   addEl       → кнопка «+ Новый лист» (#btn-add-sheet в .rail-foot)
   *   stageEl     → .stage (для анимации смены листа)
   *   onChange(snapshot) → хук: пересчитать подвал, обновить топбар и т.п.
   *   onZoom(scale) → обновить индикатор масштаба после восстановления камеры
   *   toast(msg)  → показать тост оболочки
   *   barEl       → устаревший псевдоним listEl (совместимость)
   */
  constructor(opts = {}) {
    this.opts = opts
    this.sheets = []          // [{ id, title, data }]
    this.activeId = null
    this.initialDataUsed = false // 2.16: стартовали на данных карты из router
    this.renaming = null      // id листа, у которого открыт input
    this.viewHistory = []     // история посещений для ‹ (§4.1)
    this.errors = []
    this._barRaf = 0
    this._persistTimer = 0
    // 1.6: до какого момента перерисовки «служебные» (view_data_change не пишет камеру)
    this._programmaticUntil = 0
    this._historyNav = false  // идёт goBack — не пушим историю
    this._readStore()
    this._bindRailFoot()
    this._renderBar()
  }

  /* ── DOM рейла ─────────────────────────────── */
  _listEl() {
    return this.opts.listEl || this.opts.barEl || null
  }
  _headEl() {
    return this.opts.headEl || null
  }

  /* Кнопка «+» живёт в .rail-foot и подключается ОДИН раз (§4.4 п.2):
     _renderBar её не перерисовывает. */
  _bindRailFoot() {
    const add = this.opts.addEl || document.getElementById('btn-add-sheet')
    if (!add || add._prismBound) return
    add._prismBound = true
    add.addEventListener('click', ev => {
      ev.stopPropagation()
      this.add()
    })
  }

  /* ── доступ ───────────────────────────────── */
  get activeIndex() {
    return this.sheets.findIndex(s => s.id === this.activeId)
  }
  get active() {
    return this.sheets[this.activeIndex] || null
  }
  get count() {
    return this.sheets.length
  }
  _mm() {
    const mm = this.opts.getMindMap && this.opts.getMindMap()
    return mm || null
  }

  /* 1.6: тема листа в данных (view/theme) — та же, что сейчас на карте:
     сохранённый формат (buildTheme) или прежняя тема схемы. */
  _themeForScheme(scheme) {
    try {
      const f = this.opts.getThemeConfig
      const t = typeof f === 'function' ? f(scheme) : null
      if (t) return JSON.parse(JSON.stringify(t))
    } catch (_) {}
    return prismThemeFor(scheme, {})
  }

  /* ── построение данных листа ───────────────── */
  _scheme() {
    try {
      const f = this.opts.themeScheme
      const s = typeof f === 'function' ? f() : null
      if (s === 'dark' || s === 'light') return s
    } catch (_) {}
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  }

  /* 2.11: цветовая гамма для данных листа. opts.palette() даёт гамму
     открытой карты (map.palette > settings.format.palette). */
  _palette() {
    try {
      const f = this.opts.palette
      const p = typeof f === 'function' ? f() : null
      if (p && PALETTES[p]) return p
    } catch (_) {}
    return DEFAULT_PALETTE
  }

  _stamp(root) {
    // Цвета ветвей, dir:'right', толщина по глубине — как на старте (ui.js).
    // ВАЖНО: applyBranchStyling мутирует переданный объект → забираем копию,
    // иначе демо-дерево в STARTER_SHEETS «запоминает» цвета первого вызова.
    // scheme: цвета ветвей светлой/тёмной темы (§7.5).
    const scheme = this._scheme()
    const styled = applyBranchStyling(JSON.parse(JSON.stringify(root)), scheme, this._palette())
    return {
      layout: 'mindMap',
      root: styled,
      // template: 'default' — базовый шаблон движка; поверх идёт наш config.
      // (тему 'prism' регистрировать нельзя без правок vendor/, а `theme` в
      // getData(true) нужен лишь для round-trip.)
      theme: { template: 'default', config: this._themeForScheme(scheme) },
      view: null // null → при открытии подгоняем в кадр
    }
  }

  _starterData(i) {
    const src = STARTER_SHEETS[i % STARTER_SHEETS.length]
    return this._stamp(src.root)
  }

  /* 2.16: единая сборка листов из файла/библиотеки.
     id СОХРАНЯЕТСЯ (п.3 плана): раньше здесь всегда генерировался новый id,
     поэтому activeSheetId из файла никогда не совпадал и карта открывалась
     на первом листе, а id листов менялись при каждом открытии. */
  _normalizeSheets(sheets, opts = {}) {
    const unpack = opts.unpack !== false
    const seen = new Set()
    const out = []
    ;(Array.isArray(sheets) ? sheets : []).forEach((s, i) => {
      if (!s || !s.data || !s.data.root || !s.data.root.data ||
          typeof s.data.root.data.text !== 'string') return
      let id = String(s.id || makeId())
      if (seen.has(id)) id = id + '_' + i.toString(36)
      seen.add(id)
      out.push({
        id,
        title: String(s.title || 'Лист').slice(0, 48),
        data: unpack ? unpackOnLoad(s.data) : s.data
      })
    })
    return out
  }

  /* 2.16: тема из настроек — активному листу до первого рендера (как loadFrom). */
  _applyThemeTo(sheet) {
    if (!sheet || !sheet.data || !sheet.data.root) return
    try {
      const scheme = this._scheme()
      sheet.data.theme = { template: 'default', config: this._themeForScheme(scheme) }
      retintBranches(sheet.data.root, scheme, this._palette())
    } catch (_) {}
  }

  /* ── localStorage ──────────────────────────── */
  _readStore() {
    /* 2.16 (ПЛАН-v2.16 §1.4 A): router отдаёт карту ДО старта редактора.
       Тогда STARTER_SHEETS не создаются вовсе — демо-дерево не успевает
       отрисоваться и не остаётся под загруженной картой. */
    const initial = this.opts && this.opts.initialData
    if (initial && Array.isArray(initial.sheets) && initial.sheets.length) {
      const list = this._normalizeSheets(initial.sheets)
      if (list.length) {
        this.sheets = list
        const want = list.find(s => s.id === String(initial.activeSheetId))
        this.activeId = (want || list[0]).id
        this.initialDataUsed = true
        this._applyThemeTo(want || list[0])
        return
      }
    }

    let parsed = null
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) parsed = JSON.parse(raw)
    } catch (err) {
      this.errors.push('read store: ' + err.message)
      parsed = null
    }
    // Лист валиден, если у него есть корень И текст корня (RichText плагин
  // движка в handleDataToRichText делает text.replace → падает на undefined).
  const ok =
      parsed &&
      Array.isArray(parsed.sheets) &&
      parsed.sheets.length > 0 &&
      parsed.sheets.every(
        s => s && s.id && s.data && s.data.root && s.data && s.data.root.data &&
             typeof s.data.root.data.text === 'string'
      )

    if (ok) {
      this.sheets = parsed.sheets.map(s => ({
        id: String(s.id),
        title: String(s.title || 'Лист'),
        data: s.data
      }))
      this.activeId =
        this.sheets.find(s => s.id === parsed.activeSheetId)?.id ||
        this.sheets[0].id
      return
    }

    this._useStarterSheets()
  }

  /* Три стартовых листа (первый запуск или битый ключ). */
  _useStarterSheets() {
    this.sheets = STARTER_SHEETS.map((s, i) => ({
      id: makeId() + i.toString(36),
      title: s.title,
      data: this._starterData(i)
    }))
    this.activeId = this.sheets[0].id
    this._persistNow()
  }

  /* Записать данные живого инстанса в активный лист. */
  snapshotActive() {
    const mm = this._mm()
    const sheet = this.active
    if (!mm || !sheet) return
    try {
      const full = mm.getData(true)
      if (full && full.root) {
        // 1.6: getData(true) отдаёт view текущей камеры ДВИЖКА. Движок при
        // setThemeConfig перерисовывает и шлёт view.transform() — это не
        // движение камеры пользователем, в файл оно попадать не должно.
        const prev = sheet.data && sheet.data.view
        full.view = (this._programmaticUntil || 0) > Date.now() && prev ? prev : (full.view || null)
        // 2.8: картинки — data:URL прямо в узле (ключ в imgMap движок после
        // перезагрузки не прочитает). Копия: полный снимок не трогаем.
        sheet.data = packForSave(full)
      }
    } catch (err) {
      this.errors.push('snapshot: ' + err.message)
    }
  }

  _persistNow() {
    // 1.9: данные карты живут в библиотеке (localStorage['mindsheet.library'])
    // и пишутся router.js под id текущей карты. Старый ключ
    // 'mindsheet.sheets' после миграции больше НЕ перезаписывается:
    // он остаётся страховкой с данными на момент перехода на 1.9.
    if (this.opts.noPersist) return
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          app: 'MindSheet',
          version: STORE_VERSION,
          activeSheetId: this.activeId,
          sheets: this.sheets.map(s => ({
            id: s.id,
            title: s.title,
            data: s.data
          }))
        })
      )
    } catch (err) {
      this.errors.push('persist: ' + err.message)
    }
  }

  /** Дебаунс записи: движок кидает data_change на каждый символ в F2. */
  persist() {
    clearTimeout(this._persistTimer)
    this._persistTimer = setTimeout(() => {
      this.snapshotActive()
      this._persistNow()
    }, 250)
  }

  /**
   * 1.6 (§2.4): пометить ближайшие ms как «служебную перерисовку» — setThemeConfig /
   * setFullData / fit: view_data_change от движка не считается движением камеры.
   * Вызывает ui.js перед сменой темы, формата и вписыванием.
   */
  markProgrammatic(ms = 800) {
    this._programmaticUntil = Date.now() + Math.max(0, ms | 0)
  }

  /* ── переключение ──────────────────────────── */
  switchTo(idOrIndex, opts = {}) {
    const target =
      typeof idOrIndex === 'number'
        ? this.sheets[Math.max(0, Math.min(this.sheets.length - 1, idOrIndex))]
        : this.sheets.find(s => s.id === idOrIndex)
    if (!target) return false
    if (target.id === this.activeId && !opts.force) return false

    const mm = this._mm()
    if (!mm) return false

    // 0) история посещений: предыдущий id — ДО смены (кроме возврата назад)
    if (!this._historyNav && !opts.fromHistory && this.activeId && this.activeId !== target.id) {
      if (this.viewHistory[this.viewHistory.length - 1] !== this.activeId) {
        this.viewHistory.push(this.activeId)
        if (this.viewHistory.length > VIEW_HISTORY_MAX) this.viewHistory.shift()
      }
    }

    // 1) текущий лист → данные
    this.snapshotActive()

    // 2) data → движок. Тема — ИЗ НАСТРОЕК, а не из листа: иначе тёмный режим
    // «выключался» бы при каждом переходе (§4.6 п.6). Цвета ветвей под текущую
    // схему (§7.5) — светлые data.lineColor перекрашиваем, тёмные оставляем.
    const next = target.data && target.data.root ? target.data : this._stamp(blankRoot(target.title))
    try {
      const scheme = this._scheme()
      next.theme = { template: 'default', config: this._themeForScheme(scheme) }
      retintBranches(next.root, scheme, this._palette())
      mm.setFullData(JSON.parse(JSON.stringify(next)))
    } catch (err) {
      this.errors.push('setFullData: ' + err.message)
      return false
    }
    this.activeId = target.id

    // 3) камера: есть сохранённая — восстановить; нет — подогнать в кадр.
    // После setFullData у листа с view появится и view-камера, а лист без view
    // надо подогнать ПОСЛЕ рендера, иначе draw.rbox() пуст (исключение съедает
    // ответ движка, отрисовка не стартует). Поэтому fit — на node_tree_render_end.
    const hasView = !!(next.view && next.view.state)
    let fitted = hasView
    const onRendered = () => {
      if (fitted) return
      fitted = true
      mm.off('node_tree_render_end', onRendered)
      try {
        mm.view.fit(() => mm.draw.rbox())
        if (typeof this.opts.onZoom === 'function') this.opts.onZoom(mm.view.scale || 1)
      } catch (err) {
        this.errors.push('fit: ' + err.message)
      }
    }
    if (!hasView) mm.on('node_tree_render_end', onRendered)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = mm.el
        if (el) mm.elRect = el.getBoundingClientRect()
        // страховка: если рендер уже был (событие не придёт) — подогнать сейчас
        setTimeout(onRendered, 120)
        try {
          if (typeof this.opts.onZoom === 'function') this.opts.onZoom(mm.view.scale || 1)
        } catch (_) {}
        this._flashBoard()
        this._notify({ reason: 'switch' })
      })
    })

    this._renderBar()
    this._scrollActiveIntoView()
    this._persistNow()
    return true
  }

  /* ⌘1 → первый лист … ⌘8 → восьмой; ⌘9 при 10+ листах → ПОСЛЕДНИЙ (§4.5 п.3). */
  switchByNumber(n) {
    const total = this.sheets.length
    if (!total) return false
    const idx = (n === 9 && total > 9) ? total - 1 : n - 1
    if (idx < 0 || idx >= total) {
      this._toast('Листа ' + n + ' нет — всего ' + total)
      return false
    }
    return this.switchTo(idx)
  }

  /* ── история посещений: ‹ ──────────────────── */
  canGoBack() {
    return this.viewHistory.length > 0
  }

  /* Назад на предыдущий лист. Возвращает true, если переключились. */
  goBack() {
    if (!this.viewHistory.length) return false
    const id = this.viewHistory.pop()
    if (!id) return false
    if (!this.sheets.some(s => s.id === id)) return this.goBack() // лист удалили — шаг дальше
    this._historyNav = true
    let ok = false
    try {
      ok = this.switchTo(id, { force: true, fromHistory: true })
    } finally {
      this._historyNav = false
    }
    return ok
  }

  _flashBoard() {
    const stage = this.opts.stageEl
    const map = document.getElementById('map')
    const el = map || stage
    if (!el) return
    el.classList.remove('board-in')
    void el.offsetWidth // рестарт CSS-анимации
    el.classList.add('board-in')
  }

  /* ── изменение списка ──────────────────────── */
  add(title) {
    // §4.5: лимита нет — только мягкая подсказка при > 100 листах
    this.snapshotActive()
    // «Лист 4», «Лист 5»… — номер по порядку, а не по текущему количеству
    const name = (title || '').trim() || 'Лист ' + (this._nextSheetNumber())
    const sheet = {
      id: makeId(),
      title: name,
      data: this._stamp(blankRoot(name))
    }
    // §6.4: новый лист появляется ПОД активным, не в конце
    const at = Math.max(0, this.activeIndex) + 1
    this.sheets.splice(at, 0, sheet)
    this._persistNow()
    this.switchTo(sheet.id, { force: true })
    this._toast('Лист «' + name + '» создан')
    if (this.sheets.length > SOFT_WARN_SHEETS) {
      this._toast(this.sheets.length + ' листов — список в рейле прокручивается')
    }
    return sheet
  }

  /* ПЛАН-v1.3.2 §4.2 п.2 (Q2): копия листа прямо за исходным, активной становится
     копия. Данные — глубокая копия (JSON), чтобы правка копии не задела оригинал. */
  duplicate(idOrIndex) {
    const src = typeof idOrIndex === 'number'
      ? this.sheets[idOrIndex]
      : this.sheets.find(s => s.id === idOrIndex)
    if (!src) return false
    this.snapshotActive()
    const title = (src.title + ' (копия)').slice(0, 48)
    const copy = {
      id: makeId(),
      title,
      data: JSON.parse(JSON.stringify(src.data))
    }
    const at = this.sheets.indexOf(src) + 1
    this.sheets.splice(at, 0, copy)
    this._persistNow()
    this.switchTo(copy.id, { force: true })
    this._toast('Лист «' + title + '» дублирован')
    return copy
  }

  /* 3.1.1: вставить копии листов из другой карты («Скопировать как лист»).
     sheetList: [{ title, data }]. Имя: «<имя> (Из карты «<карта>»)», занятое —
     « (2)», « (3)»… Копии встают после активного листа; активным становится
     первый вставленный. Возвращает массив добавленных листов. */
  pasteSheets(sheetList, sourceTitle) {
    if (!Array.isArray(sheetList) || !sheetList.length) return []
    this.snapshotActive()
    const from = String(sourceTitle == null ? '' : sourceTitle).trim() || 'Карта'
    let at = Math.max(0, this.activeIndex) + 1
    const added = []
    sheetList.forEach(src => {
      if (!src || !src.data || !src.data.root) return
      const base = (String(src.title || 'Лист').trim() || 'Лист') + ' (Из карты «' + from + '»)'
      const title = this._uniqueSheetTitle(base)
      const sheet = { id: makeId(), title, data: JSON.parse(JSON.stringify(src.data)) }
      this.sheets.splice(at, 0, sheet)
      at++
      added.push(sheet)
    })
    if (!added.length) return []
    this._renderBar()
    this._persistNow()
    this.switchTo(added[0].id, { force: true })
    this._notify({ reason: 'add' })
    return added
  }

  /* 3.1.1: имя листа не длиннее 48 знаков; если занято — « (2)», « (3)»… */
  _uniqueSheetTitle(base) {
    const MAX = 48
    const taken = new Set(this.sheets.map(s => s.title))
    const first = base.slice(0, MAX)
    if (!taken.has(first)) return first
    for (let n = 2; n < 1000; n++) {
      const suf = ' (' + n + ')'
      const cand = base.slice(0, MAX - suf.length) + suf
      if (!taken.has(cand)) return cand
    }
    return first
  }

  /* Первый свободный номер для названия «Лист N». */
  _nextSheetNumber() {
    let n = this.sheets.length + 1
    const taken = new Set(this.sheets.map(s => s.title))
    while (taken.has('Лист ' + n)) n++
    return n
  }

  remove(idOrIndex) {
    if (this.sheets.length <= 1) {
      this._toast('Нельзя удалить единственный лист')
      return false
    }
    const idx =
      typeof idOrIndex === 'number'
        ? idOrIndex
        : this.sheets.findIndex(s => s.id === idOrIndex)
    if (idx < 0 || idx >= this.sheets.length) return false

    const wasActive = this.sheets[idx].id === this.activeId
    const removed = this.sheets.splice(idx, 1)[0]

    if (wasActive) {
      const next = this.sheets[Math.min(idx, this.sheets.length - 1)]
      this.activeId = next.id
      const mm = this._mm()
      if (mm) {
        try {
          mm.setFullData(JSON.parse(JSON.stringify(next.data)))
        } catch (err) {
          this.errors.push('setFullData: ' + err.message)
        }
        requestAnimationFrame(() => {
          const el = mm.el
          if (el) mm.elRect = el.getBoundingClientRect()
          try {
            if (!(next.data.view && next.data.view.state)) {
              mm.view.reset()
              mm.view.fit(() => mm.draw.rbox())
            }
            if (typeof this.opts.onZoom === 'function') this.opts.onZoom(mm.view.scale || 1)
          } catch (_) {}
          this._flashBoard()
          this._notify({ reason: 'remove' })
        })
      }
    }

    this._renderBar()
    this._persistNow()
    this._notify({ reason: 'remove' }) // подвал: «лист 2/3» после splice
    this._toast('Лист «' + removed.title + '» удалён')
    return true
  }

  rename(idOrIndex, title) {
    const sheet =
      typeof idOrIndex === 'number' ? this.sheets[idOrIndex] : this.sheets.find(s => s.id === idOrIndex)
    if (!sheet) return false
    const v = String(title || '').replace(/\s+/g, ' ').trim()
    if (!v) return false
    sheet.title = v.slice(0, 48)
    this._renderBar()
    this._persistNow()
    this._notify({ reason: 'rename' })
    return true
  }

  /** Вернуть ли самая‑первая позиция данные из хранилища (для тестов). */
  toJSON() {
    this.snapshotActive()
    return {
      app: 'MindSheet',
      version: STORE_VERSION,
      activeSheetId: this.activeId,
      sheets: this.sheets.map(s => ({ id: s.id, title: s.title, data: s.data }))
    }
  }

  /* ── замена всех листов (импорт файла, этап 3) ─────────────
     sheets: [{ id?, title, data }] — данные уже валидные (data.root.data.text).
     Возвращает true, если карта перерисована. Активный лист — по id или 0-й. */
  loadFrom(sheets, activeSheetId) {
    const list = this._normalizeSheets(sheets)
    if (!list.length) return false
    const mm = this._mm()
    if (!mm) return false
    this.sheets = list
    const want = this.sheets.find(s => s.id === String(activeSheetId))
    this.activeId = (want || this.sheets[0]).id
    const next = (want || this.sheets[0]).data

    // Приоритет темы настроек над темой файла (§4.6 п.6)
    try {
      const scheme = this._scheme()
      next.theme = { template: 'default', config: this._themeForScheme(scheme) }
      retintBranches(next.root, scheme, this._palette())
    } catch (_) {}

    try {
      mm.setFullData(JSON.parse(JSON.stringify(next)))
    } catch (err) {
      this.errors.push('loadFrom setFullData: ' + err.message)
      return false
    }
    // после setFullData history движка ссылается на старую карту — сбрасываем
    try { mm.execCommand('CLEAR_ACTIVE_NODE') } catch (_) {}
    this._renderBar()
    this._persistNow()
    requestAnimationFrame(() => {
      const el = mm.el
      if (el) mm.elRect = el.getBoundingClientRect()
      try {
        if (!(next.view && next.view.state)) {
          mm.view.reset()
          mm.view.fit(() => mm.draw.rbox())
        }
        if (typeof this.opts.onZoom === 'function') this.opts.onZoom(mm.view.scale || 1)
      } catch (_) {}
      this._flashBoard()
      this._notify({ reason: 'load' })
    })
    return true
  }

  /* ── список листов в левом рейле (§4.4, §6.4) ─────────
     Каждый лист — карточка .sheet-item: номер + название + ×.
     «+» живёт в .rail-foot (подключён один раз, здесь не создаётся). */
  _renderBar() {
    const list = this._listEl()
    this._renderHead()
    if (!list) return
    // при перерисовке сохранить фокус, если он в поле переименования
    const focusedRename = list.querySelector('input.sheet-rename')
    const selStart = focusedRename ? focusedRename.selectionStart : null
    const focusId = focusedRename ? focusedRename.dataset.sheetId : null

    list.innerHTML = ''
    list.setAttribute('role', 'tablist')
    list.setAttribute('aria-label', 'Листы')
    list.dataset.onlyOne = this.sheets.length <= 1 ? '1' : '0'

    this.sheets.forEach((sheet, i) => {
      const isActive = sheet.id === this.activeId
      const item = document.createElement('div')
      item.className = 'sheet-item' + (isActive ? ' is-active' : '')
      item.dataset.sheetId = sheet.id
      item.setAttribute('role', 'tab')
      item.setAttribute('aria-selected', String(isActive))
      item.tabIndex = isActive ? 0 : -1
      item.title = sheet.title + (i < 9 ? ' — ⌘' + (i + 1) : '')

      const num = document.createElement('span')
      num.className = 'sheet-num'
      num.textContent = String(i + 1)
      item.appendChild(num)

      const label = document.createElement('span')
      label.className = 'sheet-label'
      label.textContent = sheet.title
      item.appendChild(label)

      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'sheet-close'
      close.tabIndex = -1
      close.title = this.sheets.length <= 1 ? 'Нельзя удалить единственный лист' : 'Удалить лист'
      close.setAttribute('aria-label', 'Удалить лист ' + sheet.title)
      close.textContent = '×'
      close.addEventListener('click', ev => {
        ev.stopPropagation()
        ev.preventDefault()
        this.remove(sheet.id)
      })
      item.appendChild(close)

      item.addEventListener('click', ev => {
        if (ev.target.closest('.sheet-close')) return
        if (sheet.id !== this.activeId) this.switchTo(sheet.id)
      })
      item.addEventListener('dblclick', ev => {
        ev.preventDefault()
        ev.stopPropagation()
        this._startRename(sheet.id)
      })
      item.addEventListener('keydown', ev => {
        if (ev.target !== item) return
        if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'F2') {
          ev.preventDefault()
          if (ev.key === 'F2') this._startRename(sheet.id)
          else this.switchTo(sheet.id)
        } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault()
          const step = ev.key === 'ArrowDown' ? 1 : -1
          const next = this.sheets[i + step]
          if (next) {
            this.switchTo(next.id)
            const el = list.querySelector('[data-sheet-id="' + next.id + '"]')
            if (el) el.focus()
          }
        }
      })

      list.appendChild(item)
    })

    if (focusId) {
      // после перерисовки вернуть каретку в input переименования
      const item = list.querySelector('[data-sheet-id="' + focusId + '"]')
      const input = item && item.querySelector('input')
      if (input) {
        input.focus()
        if (selStart != null) {
          try { input.setSelectionRange(selStart, selStart) } catch (_) {}
        }
      }
    } else if (this.renaming) {
      this.renaming = null
    }
  }

  /* Шапка рейла: «ЛИСТЫ · N» (§3.3). */
  _renderHead() {
    const head = this._headEl()
    if (!head) return
    head.innerHTML = ''
    const title = document.createElement('span')
    title.textContent = 'Листы'
    const dot = document.createElement('span')
    dot.setAttribute('aria-hidden', 'true')
    dot.textContent = '·'
    const count = document.createElement('b')
    count.id = 'rail-count'
    count.textContent = String(this.sheets.length)
    head.append(title, dot, count)
    head.title = 'Листов: ' + this.sheets.length
  }

  /* Активный лист — в видимой части списка (§4.4 п.3).
     Прокручиваем САМ список: страница не скроллится (overflow:hidden), а
     scrollIntoView({block:'nearest'}) в такую цепочку не доходит.
     Сначала мгновенно (значение всегда верное — и в headless, где плавная
     прокрутка отключена), затем «догоняем» плавно, если браузер умеет. */
  _scrollActiveIntoView() {
    const list = this._listEl()
    if (!list) return
    const el = list.querySelector('.sheet-item.is-active')
    if (!el) return
    let delta = 0
    try {
      const lr = list.getBoundingClientRect()
      const er = el.getBoundingClientRect()
      if (er.top < lr.top) delta = er.top - lr.top - 2
      else if (er.bottom > lr.bottom) delta = er.bottom - lr.bottom + 2
    } catch (_) { return }
    if (Math.abs(delta) < 1) return
    const max = Math.max(0, list.scrollHeight - list.clientHeight)
    const top = Math.max(0, Math.min(max, list.scrollTop + Math.round(delta)))
    // мгновенно — позиция верна всегда (headless не анимирует вообще)
    list.scrollTop = top
  }

  _startRename(id) {
    const list = this._listEl()
    const item = list && list.querySelector('[data-sheet-id="' + id + '"]')
    const label = item && item.querySelector('.sheet-label')
    if (!label) return
    const sheet = this.sheets.find(s => s.id === id)
    if (!sheet) return

    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'sheet-rename'
    input.value = sheet.title
    input.maxLength = 48
    input.dataset.sheetId = id
    input.setAttribute('aria-label', 'Название листа')
    label.replaceWith(input)
    this.renaming = id

    let done = false
    const commit = ok => {
      if (done) return
      done = true
      this.renaming = null
      if (ok) this.rename(id, input.value)
      else this._renderBar()
    }
    input.addEventListener('keydown', ev => {
      ev.stopPropagation() // Enter/Tab/Esc не должны уходить в движок
      if (ev.key === 'Enter') commit(true)
      else if (ev.key === 'Escape') commit(false)
    })
    input.addEventListener('blur', () => commit(true))
    input.addEventListener('click', ev => ev.stopPropagation())
    input.addEventListener('dblclick', ev => ev.stopPropagation())
    input.focus()
    input.select()
  }

  _notify(payload) {
    try {
      if (typeof this.opts.onChange === 'function') this.opts.onChange({
        sheets: this.sheets,
        activeId: this.activeId,
        activeIndex: this.activeIndex,
        active: this.active,
        ...payload
      })
    } catch (err) {
      this.errors.push('onChange: ' + err.message)
    }
  }

  _toast(msg) {
    if (typeof this.opts.toast === 'function') this.opts.toast(msg)
  }

  /* ── автосохранение по событиям движка ───────
     setThemeConfig() самого движка зовёт render(null, 'changeTheme'): при
     перерисовке view.transform() + view_data_change, а setFullData (выбор
     цвета при light↔dark) возвращает СТАРУЮ камеру. Для 1.6 (§2.4) важно
     отличать «камеру двигал человек» от «движок перерисовал»: сохранённая
     «вписанная» камера не должна затираться служебной перерисовкой.
     Пока идёт такая перерисовка (_programmaticUntil), view_data_change не
     пишет камеру — повод сохранять камеру даёт только реальное движение. */
  bindEngine() {
    const mm = this._mm()
    if (!mm) return
    const save = () => this.persist()
    const quiet = () => (this._programmaticUntil || 0) > Date.now()
    mm.on('data_change', () => { if (quiet()) this._programmaticChanged = true; save() })
    mm.on('view_data_change', () => {
      if (quiet()) { this._programmaticChanged = true; return } // движок перерисовал — не кaмера
      save()
    })
    mm.on('node_click', save) // смена выделения — тоже фиксируем (дебаунс)
    // Ctrl/⌘+1…9 — до глобального перехвата движка (KeyCommand: e.stopPropagation)
    window.addEventListener(
      'keydown',
      ev => {
        if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return
        const m = /^(?:Digit|Numpad)([1-9])$/.exec(ev.code || '')
        if (!m) return
        const t = ev.target
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
        if (document.documentElement.dataset.settingsOpen === '1') return // настройки открыты
        ev.preventDefault()
        ev.stopPropagation()
        this.switchByNumber(Number(m[1]))
      },
      true
    )
  }

  /** Первичное подключение к уже созданному инстансу: данные — из стора. */
  attach(opts = {}) {
    const mm = this._mm()
    if (!mm) throw new Error('SheetManager.attach: нет MindMap')
    const first = this.active
    // ignoreView: конструктор уже получил data.root (а в layout/theme — своё);
    // повторно применять view незачем — если его применить, а затем ui.js
    // подгонит кадр, сохранённая камера будет стёрта. Fit от нас.
    if (opts.ignoreView !== true && first && first.data && first.data.root) {
      mm.setFullData(JSON.parse(JSON.stringify(first.data)))
    }
    this.bindEngine()
    this._renderBar()
    return this
  }
}

export { STARTER_SHEETS, BRANCHES }
export default SheetManager
