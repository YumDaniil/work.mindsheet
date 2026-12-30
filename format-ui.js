// MindSheet v1.1 — меню «Экспорт» и кнопка «Импорт» в шапке (этап 3).
//
// Арт-дирекшн тот же, что у оболочки: popover в стиле Prism над кнопкой,
// пункты .mindsheet / OPML / .xmind / PNG / PDF и отдельная кнопка «↥ Импорт».
//
// data() — снимок листов без побочных эффектов (для проверки круга).

import {
  FORMAT_LABELS,
  downloadBlobFor,
  readFileBuffer,
  bufferToTextSafe,
  parseMindSheet,
  parseOPMLText,
  parseMarkdownText,
  parseDocxBytes,
  parseXMind,
  safeFileName,
  download,
  dataUrlToBlob,
  dataUrlToText,
  markdownSummariesToLines,
  exportTextpackBytes
} from './formats.js'
import { printMap, preparePrint } from './print.js'

/* 2.23 (П2): тот же лимит, что у drag&drop/меню в оболочке (main.js:59). */
const MAX_IMPORT_BYTES = 64 * 1024 * 1024

const EXPORT_ITEMS = [
  /* 2.23 (P1): печать карты — печатный слой #print-layer (print.js),
     меню ⌘P идёт сюда же через мост (page-bridge.js → io.print). */
  { id: 'print', label: 'Печать…', hint: '⌘P' },
  { id: 'mindsheet', label: '.mindsheet', hint: 'все листы, свой формат' },
  { id: 'opml', label: 'OPML', hint: 'OmniOutliner и другие' },
  { id: 'xmind', label: '.xmind', hint: 'все листы' },
  { id: 'png', label: 'PNG', hint: 'активный лист, картинка' },
  { id: 'pdf', label: 'PDF', hint: 'активный лист, документ' },
  { id: 'svg', label: 'SVG', hint: 'активный лист, вектор' },
  { id: 'md', label: 'Markdown', hint: 'активный лист, текст' },
  { id: 'docx', label: 'Word (.docx)', hint: 'активный лист, документ' },
  { id: 'xlsx', label: 'Excel (.xlsx)', hint: 'активный лист, таблица' },
  { id: 'textpack', label: 'TextBundle (.textpack)', hint: 'Markdown + info.json' },
  { id: 'freemind', label: 'FreeMind (.mm)', hint: 'активный лист, для FreeMind' }
]

/**
 * @param {object} opts
 *   getSheets()  → SheetManager
 *   getMindMap() → живой MindMap
 *   getTitle()   → название карты/активного листа
 *   toast(msg)   → тост оболочки
 *   onImported() → после импорта (обновить шапку/подвал)
 */
export function initFormatIO(opts) {
  const state = { busy: false, lastImport: null, menuOpen: false }
  const errors = []

  const snapshot = () => {
    const sm = opts.getSheets()
    sm.snapshotActive() // данные живого листа → data листа
    return {
      activeSheetId: sm.activeId,
      sheets: sm.sheets.map(s => ({ id: s.id, title: s.title, data: s.data }))
    }
  }

  const btnExport = document.getElementById('btn-export')
  const btnImport = document.getElementById('btn-import')
  const input = document.getElementById('file-input')
  const menu = document.getElementById('export-menu')

  /* ── меню ──────────────────────────────────────── */
  function buildMenu() {
    if (!menu) return
    menu.innerHTML = ''
    menu.setAttribute('role', 'menu')
    EXPORT_ITEMS.forEach(item => {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'menu-item'
      el.setAttribute('role', 'menuitem')
      el.dataset.format = item.id
      const main = document.createElement('span')
      main.className = 'menu-label'
      main.textContent = item.label
      const hint = document.createElement('span')
      hint.className = 'menu-hint'
      hint.textContent = item.hint
      el.append(main, hint)
      el.addEventListener('click', ev => {
        ev.stopPropagation()
        closeMenu()
        runExport(item.id)
      })
      menu.appendChild(el)
    })
  }

  function openMenu() {
    if (!menu) return
    menu.classList.add('is-open')
    menu.removeAttribute('hidden')
    btnExport && btnExport.setAttribute('aria-expanded', 'true')
    state.menuOpen = true
  }
  function closeMenu() {
    if (!menu) return
    menu.classList.remove('is-open')
    menu.setAttribute('hidden', '')
    btnExport && btnExport.setAttribute('aria-expanded', 'false')
    state.menuOpen = false
  }
  function toggleMenu() {
    if (state.menuOpen) closeMenu()
    else openMenu()
  }

  /* ── экспорт ───────────────────────────────────── */
  async function runExport(format) {
    if (state.busy) return { ok: false, error: 'занято' }
    state.busy = true
    if (btnExport) btnExport.disabled = true
    try {
      const snap = snapshot()
      const title = opts.getTitle()
      const mm = opts.getMindMap()
      /* 2.23 (P1): печать — свой печатный слой (SVG-снимок карты + заголовок),
         затем window.print(). Диалог здесь не открываем в dryRun. */
      if (format === 'print') {
        const res = await printMap(mm, title, { toast: opts.toast })
        if (res && res.ok) opts.toast('Печать: ' + (res.mode || 'svg').toUpperCase() + ' · ' + (title || ''))
        return { ok: !!(res && res.ok), format: 'print', mode: res && res.mode, error: res && res.error }
      }
      /* 2.17: растровые/векторные и текстовые выгрузки движка отдают data:URL.
         Разбираем его и сохраняем штатным download() — в Electron клик по
         <a download> перехватывает мост и показывает «Сохранить как…». */
      if (format === 'png' || format === 'pdf' || format === 'svg' || format === 'md' || format === 'textpack') {
        const base = safeFileName(title || 'mindsheet')
        if (format === 'png') {
          const dataUrl = await mm.doExport.png(title || base, false)
          download(dataUrlToBlob(dataUrl, 'image/png'), base + '.png')
        } else if (format === 'pdf') {
          const dataUrl = await mm.doExport.pdf(title || base, false)
          download(dataUrlToBlob(dataUrl, 'application/pdf'), base + '.pdf')
        } else if (format === 'svg') {
          const dataUrl = await mm.doExport.svg(title || base, false)
          download(dataUrlToBlob(dataUrl, 'image/svg+xml'), base + '.svg')
        } else {
          const dataUrl = await mm.doExport.md()
          /* 2.22 (F3): обобщение движок пишет в строку заголовка (`# Тест [Итог]`) —
             выносим его отдельной цитатой (`> Итог`). */
          const text = markdownSummariesToLines(dataUrlToText(dataUrl))
          if (format === 'textpack') {
            /* 2.22 (E2): TextBundle (.textpack) = ZIP: text.md + info.json. */
            const bytes = exportTextpackBytes(snap, text)
            download(new Blob([bytes], { type: 'application/zip' }), base + '.textpack')
            opts.toast('TextBundle — ' + base + '.textpack')
            return { ok: true, format, filename: base + '.textpack' }
          }
          download(new Blob([text], { type: 'text/markdown;charset=utf-8' }), base + '.md')
        }
        opts.toast(format.toUpperCase() + ' — ' + base + '.' + format)
        return { ok: true, format, filename: base + '.' + format }
      }
      const filename = downloadBlobFor(format, snap, title)
      opts.toast('Экспорт ' + filename)
      return { ok: true, format, filename }
    } catch (err) {
      errors.push('export ' + format + ': ' + err.message)
      opts.toast('Экспорт не удался: ' + err.message)
      return { ok: false, format, error: err.message }
    } finally {
      state.busy = false
      if (btnExport) btnExport.disabled = false
    }
  }

  /* ── импорт ────────────────────────────────────── */
  function detectFormat(file) {
    const name = (file.name || '').toLowerCase()
    /* 2.23 (П2): .md/.docx — до проверки ZIP (внутри .docx тот самый PK);
       .doc — понятная ошибка, а не ZIP-путь. */
    if (name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.mdown')) return 'markdown'
    if (name.endsWith('.docx')) return 'docx'
    if (name.endsWith('.doc')) return 'doc'
    if (name.endsWith('.mindsheet') || name.endsWith('.xnote') || name.endsWith('.json')) return 'mindsheet'
    if (name.endsWith('.opml')) return 'opml'
    if (name.endsWith('.xmind') || name.endsWith('.zip')) return 'xmind'
    return 'unknown'
  }

  async function importFile(file) {
    if (state.busy) return { ok: false, error: 'занято' }
    state.busy = true
    if (btnImport) btnImport.disabled = true
    try {
      if (file.size > MAX_IMPORT_BYTES) {
        throw new Error('файл больше 64 МБ — импорт не поддерживается')
      }
      const buf = await readFileBuffer(file)
      const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength))
      const isZip = head[0] === 0x50 && head[1] === 0x4b
      let format = detectFormat(file)
      if (format === 'unknown' || (format === 'mindsheet' && isZip)) {
        if (isZip) format = 'xmind'
        else if (head[0] === 0x3c /* '<' */) format = 'opml'
        else format = 'mindsheet'
      }

      let parsed
      if (format === 'xmind') parsed = await parseXMind(buf, safeFileName(file.name))
      else if (format === 'opml') parsed = parseOPMLText(bufferToTextSafe(buf))
      else if (format === 'markdown') parsed = parseMarkdownText(bufferToTextSafe(buf), safeFileName(file.name))
      else if (format === 'docx') parsed = await parseDocxBytes(buf, safeFileName(file.name))
      else if (format === 'doc') throw new Error('Старый .doc не поддерживается — сохраните как .docx')
      else parsed = parseMindSheet(bufferToTextSafe(buf))

      const sm = opts.getSheets()
      const ok = sm.loadFrom(parsed.sheets, parsed.activeSheetId)
      if (!ok) throw new Error('листы не загрузились в движок')

      state.lastImport = {
        file: file.name,
        format,
        sheets: parsed.sheets.length,
        nodes: parsed.sheets.reduce((n, s) => n + countData(s.data), 0),
        accepted: parsed.accepted
      }
      if (typeof opts.onImported === 'function') opts.onImported(state.lastImport)
      opts.toast('Импорт: листов ' + parsed.sheets.length + ' · ' + file.name)
      return { ok: true, ...state.lastImport }
    } catch (err) {
      errors.push('import: ' + err.message)
      opts.toast('Импорт не удался: ' + err.message)
      return { ok: false, error: err.message }
    } finally {
      state.busy = false
      if (btnImport) btnImport.disabled = false
      if (input) input.value = '' // повторный выбор того же файла
    }
  }

  function countData(data) {
    let n = 0
    const walk = node => { n++; (node.children || []).forEach(walk) }
    if (data && data.root) walk(data.root)
    return n
  }

  /* ── кнопки ──────────────────────────────────────
     Кнопок импорта/экспорта в шапке больше нет (§4.1 п.3): экспорт вызывает
     док ↥ и окно настроек (api.export / api.importFile), импорт — файл из
     настроек. Input #file-input живёт в index.html и слушает settings.js;
     здесь — только запасной путь, если кнопка импорта вернётся. */
  if (btnExport) {
    btnExport.addEventListener('click', ev => {
      ev.stopPropagation()
      toggleMenu()
    })
  }
  buildMenu()
  closeMenu()
  document.addEventListener('click', ev => {
    if (!state.menuOpen) return
    if (menu && menu.contains(ev.target)) return
    if (btnExport && btnExport.contains(ev.target)) return
    closeMenu()
  })
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && state.menuOpen) closeMenu()
  })

  if (btnImport && input) {
    btnImport.addEventListener('click', ev => {
      ev.stopPropagation()
      closeMenu()
      input.click()
    })
  }

  const api = {
    data: snapshot,
    snapshot,
    export: runExport,
    importFile,
    openMenu,
    closeMenu,
    isMenuOpen: () => state.menuOpen,
    lastImport: () => state.lastImport,
    errors: () => errors.slice(),
    formats: FORMAT_LABELS
  }
  return api
}

export default initFormatIO
