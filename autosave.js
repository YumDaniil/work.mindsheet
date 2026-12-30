// MindSheet v2.16 — автосохранение карты в библиотеку (ПЛАН-v2.8 §7.3).
//
// ui.js не знает про библиотеку: здесь одна подписка на живые события движка и
// менеджера листов. Любое изменение перезапускает таймер — 2 с ПОСЛЕ последнего
// изменения, затем router.saveNow() пишет карту под её id в библиотеку.

import { AUTOSAVE_MS } from './router.js'

const ENGINE_EVENTS = [
  'data_change',       // правка текста, добавление/удаление узлов
  'view_data_change',  // камера (движение, масштаб)
  'back_forward'       // undo/redo
]
const SHEET_REASONS = ['switch', 'remove', 'rename', 'load', 'add', 'duplicate']

// Менеджер листов: каждый повод перерисовать список (добавить/удалить/переименовать/
// переключить/загрузить) — это изменение карты. 'load' сюда не входит: его
// сохранение уже сделал router при входе в карту. Чужой onChange (полоса овалов)
// не теряем — зовём после своей пометки.
function bindSheets(sm, tick) {
  if (!sm || !sm.opts) return
  const prev = sm.opts.onChange
  sm.opts.onChange = snap => {
    if (typeof prev === 'function') prev(snap)
    const reason = snap && snap.reason
    if (reason && reason !== 'load' && SHEET_REASONS.includes(reason)) tick()
  }
}

/**
 * @param {object} opts
 *   getMindMap() → MindMap
 *   getSheets()  → SheetManager (уже создан ui.js)
 *   save()       → router.saveNow()
 * @returns {{ flush(): void, stop(): void, pending(): boolean }}
 */
export function initAutosave(opts = {}) {
  const getMm = opts.getMindMap || (() => null)
  const getSheets = opts.getSheets || (() => null)
  const save = opts.save || (() => false)
  const afterSave = typeof opts.afterSave === 'function' ? opts.afterSave : null
  let timer = 0
  let stopped = false
  let mmBound = null

  const flush = () => {
    clearTimeout(timer)
    timer = 0
    if (stopped) return
    let ok = false
    try {
      ok = save()
    } catch (err) {
      console.warn('[MindSheet] автосохранение:', err && err.message)
    }
    /* 2.22 (P2): после успешного сохранения — политика снапшотов истории
       (history.js: ≥ 10 мин с прошлого и контент изменился). */
    if (ok && afterSave) {
      try {
        const res = afterSave()
        if (res && typeof res.catch === 'function') res.catch(() => {})
      } catch (err) {
        console.warn('[MindSheet] история версий:', err && err.message)
      }
    }
  }

  const tick = () => {
    if (stopped) return
    clearTimeout(timer)
    timer = setTimeout(flush, AUTOSAVE_MS)
  }

  // Движок создаётся один раз — подписка одна.
  const bindEngine = mm => {
    if (!mm || mm === mmBound || typeof mm.on !== 'function') return
    mmBound = mm
    ENGINE_EVENTS.forEach(name => mm.on(name, tick))
  }
  // Автосохранение заводится в boot() ui.js, когда оба уже есть. Страховка:
  // если движок появился позже (редкий случай) — подписываемся на первом изменении.
  if (getMm()) bindEngine(getMm())
  bindSheets(getSheets(), tick)

  // Уход страницы — записать сразу (падение/закрытие не должны терять работу)
  const onHide = () => {
    if (timer) flush()
  }
  window.addEventListener('pagehide', onHide)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer) flush()
  })

  return {
    flush,
    stop() {
      stopped = true
      clearTimeout(timer)
      timer = 0
    },
    pending: () => !!timer,
    // для проверки из консоли: тот же путь, что у таймера
    _tick: tick,
    _flush: flush
  }
}

export default initAutosave