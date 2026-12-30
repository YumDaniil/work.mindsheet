// MindSheet v2.16 — большой просмотр картинки темы (ПЛАН-v2.8 §3–§4).
//
// ЧТО: клик по картинке темы открывает слой поверх окна — картинка целиком,
// «Скачать» и «Копировать», ✕ в углу. Esc / клик по фону / ✕ — закрыть.
//
// ЗАМЕТКА (2.8): движок рисует картинку темы как `<image>` внутри `g.smm-node`
// и сам вешает на неё click → `node_img_click` → выбирает тему. Поэтому
// слушатель — в фазе ПЕРЕХВАТА (true), иначе движок успевает среагировать
// раньше и просмотр не открывается:
//
//   document.addEventListener('click', ev => { … }, true)
//
// Адрес картинки: `<image>` получает `xlink:href`. В 2.8 там может лежать
// и data:URL (вариант А — так карта хранит картинку), и ключ
// `smm_img_key_…` (живой движок подменяет ключом после beforeAddHistory).
// Второй случай разрешаем через `mm.renderer.renderTree.data.imgMap`.
//
// Скачать:  Electron — window.prismShell.saveFile('prism-image.png', bytes);
//           браузер — ссылка <a download>.
// Копировать: navigator.clipboard.write([ClipboardItem]); при отказе —
//           честный тост «не получилось, скачайте».
//
// Публичный API (для проверки):
//   window.__viewer = initViewer(mm, { toast })
//   .open(src)  .close()  .isOpen()  .current()  .download()  .copy()
//   2.22 (M3): .removeBackground() — «Убрать фон» (macOS Vision, IPC image:removeBg)

const IMG_SELECTOR = 'g.smm-node image'

/* ── helpers ─────────────────────────────────────────────────── */

function noop () {}

/** data:image/... → { bytes: Uint8Array, type } — null, если не data URL. */
export function dataUrlToBytes (dataUrl) {
  try {
    const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl || ''))
    if (!m) return null
    const type = m[1] || 'image/png'
    if (m[2]) {
      const bin = atob(m[3])
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return { bytes, type }
    }
    return { bytes: new TextEncoder().encode(decodeURIComponent(m[3])), type }
  } catch (_) {
    return null
  }
}

/** data: URL → Blob (null, если не картинка). */
export function dataUrlToBlob (dataUrl) {
  const parsed = dataUrlToBytes(dataUrl)
  if (!parsed) return null
  return new Blob([parsed.bytes], { type: parsed.type })
}

/** Расширение по mime: png / jpg / gif / webp / svg. */
function extFor (type) {
  const t = String(type || '').toLowerCase()
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg'
  if (t.includes('gif')) return 'gif'
  if (t.includes('webp')) return 'webp'
  if (t.includes('svg')) return 'svg'
  return 'png'
}

/** Сообщить оболочке о файле для скачивания (в Electron — нативный диалог). */
function isElectronShell () {
  const ps = typeof window !== 'undefined' ? window.prismShell : null
  return !!(ps && typeof ps.saveFile === 'function')
}

/* ── initViewer ──────────────────────────────────────────────── */

/**
 * @param {object} mm   — экземпляр MindMap (ui.js: state.map)
 * @param {object} [opts] — { toast: (msg) => void }
 */
export function initViewer (mm, opts = {}) {
  const toast = typeof opts.toast === 'function' ? opts.toast : noop

  let root = null
  let imgEl = null
  let captionEl = null
  let btnDownload = null
  let btnCopy = null
  let btnRemoveBg = null
  let src = ''
  let bound = false
  /* 2.22 (M3): <g class="smm-node"> картинки, из которой открыт просмотр */
  let host = null

  /* масштаб колесом и перетаскивание увеличенной картинки */
  let zoom = 1
  let panX = 0
  let panY = 0
  let dragging = false
  let dragStart = null

  /** Ключ `smm_img_key_…` → data:URL из живого дерева. */
  function resolveSrc (href) {
    if (!href) return ''
    if (/^data:image\//i.test(href)) return href
    if (!/^smm_img_key_/.test(href)) return href          // http(s) и прочее — как есть
    try {
      const tree = mm && mm.renderer && mm.renderer.renderTree
      const data = tree && tree.data
      const map = (data && data.imgMap) || {}
      if (map[href]) return map[href]
      // 2.8: старые карты несли imgMap на `data` узла
      if (data && data.data && data.data.imgMap && data.data.imgMap[href]) {
        return data.data.imgMap[href]
      }
    } catch (_) {}
    return ''
  }

  /** Какой <image> под кликом — ближайший вверх до g.smm-node. */
  function imageFromEvent (ev) {
    const t = ev.target
    if (!t) return null
    if (t.tagName === 'image' && t.closest && t.closest('g.smm-node')) return t
    // Клик мог прийти по обёртке <svg> внутри узла — ищем в ней
    const host = t.closest ? t.closest('g.smm-node') : null
    if (!host) return null
    const img = host.querySelector('image')
    return img || null
  }

  function build () {
    if (root) return root
    const canRemoveBg = !!(typeof window !== 'undefined' && window.prismShell &&
      typeof window.prismShell.removeBg === 'function')
    root = document.createElement('div')
    root.id = 'prism-viewer'
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-modal', 'true')
    root.setAttribute('aria-label', 'Просмотр картинки')
    root.hidden = true
    root.innerHTML =
      '<div class="pv-caption" aria-hidden="true"></div>' +
      '<button type="button" class="pv-close" aria-label="Закрыть (Esc)" title="Закрыть (Esc)">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
        'stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>' +
      '</button>' +
      '<div class="pv-stage"><img class="pv-img" alt="Картинка темы" draggable="false"></div>' +
      '<div class="pv-actions">' +
        '<button type="button" class="pv-btn pv-download">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
          'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M12 3v12M7 11l5 5 5-5M4 20h16"></path></svg>Скачать</button>' +
        '<button type="button" class="pv-btn pv-copy">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
          'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<rect x="8" y="8" width="12" height="12" rx="2"></rect>' +
          '<path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"></path></svg>Копировать</button>' +
        (canRemoveBg
          ? '<button type="button" class="pv-btn pv-removebg">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
              'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
              '<path d="M4 20l4.5-4.5M14 6l4 4M9.5 14.5l7-7a2.8 2.8 0 0 1 4 4l-7 7z"></path>' +
              '<path d="M4 4h6M4 8h3"></path></svg>Убрать фон</button>'
          : '') +
      '</div>'
    document.body.appendChild(root)
    imgEl = root.querySelector('.pv-img')
    captionEl = root.querySelector('.pv-caption')
    btnDownload = root.querySelector('.pv-download')
    btnCopy = root.querySelector('.pv-copy')
    btnRemoveBg = root.querySelector('.pv-removebg')

    // клик по фону/картинке закрывает; по кнопкам — нет
    root.querySelector('.pv-close').addEventListener('click', ev => {
      ev.preventDefault(); ev.stopPropagation(); close()
    })
    root.querySelector('.pv-stage').addEventListener('click', () => close())
    btnDownload.addEventListener('click', ev => {
      ev.preventDefault(); ev.stopPropagation(); download().catch(() => {})
    })
    btnCopy.addEventListener('click', ev => {
      ev.preventDefault(); ev.stopPropagation(); copy().catch(() => {})
    })
    if (btnRemoveBg) {
      btnRemoveBg.addEventListener('click', ev => {
        ev.preventDefault(); ev.stopPropagation(); removeBackground().catch(() => {})
      })
    }

    bindZoom()
    return root
  }

  function applyTransform () {
    if (!imgEl) return
    imgEl.style.transform = zoom === 1 && !panX && !panY
      ? ''
      : 'translate(' + panX + 'px,' + panY + 'px) scale(' + zoom + ')'
    if (root) root.classList.toggle('is-zoomed', zoom > 1)
  }

  function resetTransform () {
    zoom = 1; panX = 0; panY = 0
    if (root) root.classList.remove('is-panning')
    applyTransform()
  }

  /** Колесо — плавно увеличить вокруг центра; перетаскивание — сдвиг. */
  function bindZoom () {
    const stage = root.querySelector('.pv-stage')
    stage.addEventListener('wheel', ev => {
      ev.preventDefault()
      const step = ev.deltaY < 0 ? 0.15 : -0.15
      zoom = Math.min(8, Math.max(0.2, zoom + step * zoom))
      if (zoom <= 1.001) { panX = 0; panY = 0 }
      applyTransform()
    }, { passive: false })
    stage.addEventListener('mousedown', ev => {
      if (zoom <= 1) return
      dragging = true
      dragStart = { x: ev.clientX - panX, y: ev.clientY - panY }
      root.classList.add('is-panning')
      ev.preventDefault()
    })
    window.addEventListener('mousemove', ev => {
      if (!dragging) return
      panX = ev.clientX - dragStart.x
      panY = ev.clientY - dragStart.y
      applyTransform()
    })
    window.addEventListener('mouseup', () => {
      if (!dragging) return
      dragging = false
      if (root) root.classList.remove('is-panning')
    })
  }

  function onDocClick (ev) {
    // Слой создаётся при первом открытии — до этого его ещё нет.
    const img = imageFromEvent(ev)
    if (!img) return
    const href = img.getAttribute('xlink:href') || img.getAttribute('href') || ''
    const url = resolveSrc(href)
    if (!url) return
    // Движок сам ловит клик на <image> и выбирает тему — гасим до него
    ev.preventDefault()
    ev.stopPropagation()
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation()
    open(url, img.closest ? img.closest('g.smm-node') : null)
  }

  function onKey (ev) {
    if (!root || root.hidden) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation()
      close()
    }
  }

  function bind () {
    if (bound) return
    bound = true
    document.addEventListener('click', onDocClick, true)
    document.addEventListener('keydown', onKey, true)
  }

  /* ── публичные действия ─────────────────────────────────── */

  function open (url, hostEl) {
    if (!url) return false
    build()
    src = url
    host = hostEl || null
    resetTransform()
    imgEl.src = url
    const natural = String(url).length
    captionEl.textContent = ''
    // короткая подпись: «PNG · нажмите Esc чтобы закрыть»
    if (imgEl && imgEl.decode) {
      imgEl.decode().then(() => {
        if (root && !root.hidden && imgEl.naturalWidth) {
          const ext = /^data:image\/([a-z0-9+.-]+)/i.exec(url)
          const kind = ext ? ext[1].toUpperCase().replace('JPEG', 'JPG') : 'Картинка'
          captionEl.textContent = kind + ' · ' + imgEl.naturalWidth + ' × ' +
            imgEl.naturalHeight + ' · Esc — закрыть'
        }
      }).catch(() => {})
    }
    root.hidden = false
    document.documentElement.classList.add('prism-viewer-open')
    // класс на следующем кадре — чтобы сработал переход opacity
    requestAnimationFrame(() => { if (root) root.classList.add('is-open') })
    const focusTarget = btnDownload || root.querySelector('.pv-close')
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }) } catch (_) {}
    }
    try { window.__prismViewerOpened = (window.__prismViewerOpened || 0) + 1 } catch (_) {}
    return true
  }

  function close () {
    if (!root || root.hidden) return false
    root.classList.remove('is-open')
    root.hidden = true
    document.documentElement.classList.remove('prism-viewer-open')
    resetTransform()
    if (imgEl) imgEl.removeAttribute('src')
    src = ''
    return true
  }

  function isOpen () {
    return !!(root && !root.hidden)
  }

  function current () {
    return isOpen() ? src : ''
  }

  /** Скачать. Electron — нативный диалог, браузер — <a download>. */
  async function download () {
    const url = src
    if (!url) return false
    const parsed = dataUrlToBytes(url)
    const type = parsed ? parsed.type : 'image/png'
    const name = 'prism-image.' + extFor(type)
    if (isElectronShell() && parsed) {
      try {
        const res = await window.prismShell.saveFile(name, parsed.bytes)
        if (res && res.canceled) return false
        if (res && res.ok) {
          toast('Картинка сохранена')
          try { window.__prismViewerDownloads = (window.__prismViewerDownloads || 0) + 1 } catch (_) {}
          return true
        }
      } catch (_) {
        // падаем в браузерный путь
      }
    }
    // браузер (или data:URL не разобрался) — обычная ссылка
    try {
      const a = document.createElement('a')
      a.href = url
      a.download = name
      a.rel = 'noopener'
      document.body.appendChild(a)
      a.click()
      a.remove()
      try { window.__prismViewerDownloads = (window.__prismViewerDownloads || 0) + 1 } catch (_) {}
      return true
    } catch (_) {
      toast('Не получилось скачать — правый клик по картинке')
      return false
    }
  }

  /** Скопировать в буфер обмена. При отказе — честный тост. */
  async function copy () {
    const url = src
    if (!url) return false
    const blob = dataUrlToBlob(url)
    if (!blob) {
      toast('Не получилось скопировать — скачайте')
      return false
    }
    // 1) современный путь (работает в Electron)
    try {
      if (navigator.clipboard && typeof window.ClipboardItem === 'function') {
        const png = blob.type === 'image/png'
          ? blob
          : await toPngBlob(blob)                        // ClipboardItem требует png
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': png })])
        toast('Картинка в буфере')
        return true
      }
    } catch (_) {
      // 2) дальше — отказ
    }
    toast('Не получилось скопировать — скачайте')
    return false
  }

  /** Любую картинку перерисовать в PNG (для ClipboardItem). */
  function toPngBlob (blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob)
      const img = new Image()
      img.onload = () => {
        try {
          const c = document.createElement('canvas')
          c.width = img.naturalWidth || 1
          c.height = img.naturalHeight || 1
          c.getContext('2d').drawImage(img, 0, 0)
          c.toBlob(b => {
            URL.revokeObjectURL(url)
            b ? resolve(b) : reject(new Error('toBlob failed'))
          }, 'image/png')
        } catch (err) {
          URL.revokeObjectURL(url)
          reject(err)
        }
      }
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')) }
      img.src = url
    })
  }

  /* ── 2.22 (M3): удаление фона через macOS Vision (IPC image:removeBg) ── */

  /** Инстанс узла движка по его <g class="smm-node"> (обход renderTree). */
  function instFromHost (hostEl) {
    if (!hostEl || !mm || !mm.renderer) return null
    const rt = mm.renderer.renderTree
    if (!rt) return null
    let found = null
    const walk = n => {
      if (found || !n) return
      const inst = n._node
      if (inst && inst.group && inst.group.node === hostEl) { found = inst; return }
      ;(n.children || []).forEach(walk)
    }
    try { walk(rt) } catch (_) {}
    return found
  }

  function measureUrl (url) {
    return new Promise(resolve => {
      try {
        const im = new Image()
        im.onload = () => resolve({ width: im.naturalWidth || im.width || 1, height: im.naturalHeight || im.height || 1 })
        im.onerror = () => resolve(null)
        im.src = url
      } catch (_) { resolve(null) }
    })
  }

  async function removeBackground () {
    const url = src
    if (!url) return false
    const ps = typeof window !== 'undefined' ? window.prismShell : null
    if (!ps || typeof ps.removeBg !== 'function') {
      toast('Не получилось')
      return false
    }
    if (btnRemoveBg) { btnRemoveBg.disabled = true; btnRemoveBg.classList.add('is-busy') }
    try {
      const res = await ps.removeBg(url)
      if (!res || !res.ok || !res.dataUrl) {
        toast('Не получилось')
        return false
      }
      const newUrl = res.dataUrl
      src = newUrl
      if (imgEl) {
        imgEl.src = newUrl
        try {
          imgEl.decode().then(() => {
            if (root && !root.hidden && imgEl.naturalWidth) {
              captionEl.textContent = 'PNG · ' + imgEl.naturalWidth + ' × ' + imgEl.naturalHeight + ' · Esc — закрыть'
            }
          }).catch(() => {})
        } catch (_) {}
      }
      /* Картинка узла: SET_NODE_IMAGE, как paste.js (url — data:URL, размер — прежний слот) */
      const inst = instFromHost(host)
      if (inst && mm && typeof mm.execCommand === 'function') {
        const d = (inst.nodeData && inst.nodeData.data) || {}
        const old = d.imageSize || {}
        let width = Number(old.width) || 0
        let height = Number(old.height) || 0
        if (!width || !height) {
          const nat = await measureUrl(newUrl)
          if (nat && window.__paste && typeof window.__paste.slotSize === 'function') {
            const s = window.__paste.slotSize(nat.width, nat.height)
            width = s.width; height = s.height
          } else {
            width = width || 96
            height = height || 72
          }
        }
        try {
          mm.execCommand('SET_NODE_IMAGE', inst, { url: newUrl, title: '', width, height })
        } catch (_) {}
      }
      toast('Фон убран')
      try { window.__prismViewerRemoveBg = (window.__prismViewerRemoveBg || 0) + 1 } catch (_) {}
      return true
    } catch (_) {
      toast('Не получилось')
      return false
    } finally {
      if (btnRemoveBg) { btnRemoveBg.disabled = false; btnRemoveBg.classList.remove('is-busy') }
    }
  }

  bind()

  return {
    open,
    close,
    isOpen,
    current,
    download,
    copy,
    resolveSrc,
    removeBackground,
    _root: () => root
  }
}

export default initViewer
