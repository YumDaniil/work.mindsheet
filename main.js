// MindSheet v2.16 — точка входа.
//
// 1.9 (§7): приложение открывается В ОБЗОРЕ карт. Редактор (ui.js — 60 КБ,
// движок simple-mind-map) грузится только при входе в карту: #/map/<id>.
//
//   router.js     — маршруты #/ (обзор) и #/map/<id> (редактор)
//   browser.js    — экран обзора: сайдбар, карточки, поиск, корзина
//   library.js    — библиотека карт в localStorage['mindsheet.library']
//   thumbnails.js — миниатюры карт на canvas (без движка)
//   autosave.js   — запись карты через 2 с после последнего изменения
//   ui.js         — прежний редактор (шапка, док, листы, холст)
//
// Движок (vendor/simpleMindMap.iife.min.js) не изменяется — только публичный API.
// Проверка движка (версия, плагины) нужна только редактору и запускается при
// первом входе в карту: обзор должен работать, даже если vendor не загрузился.

const EXPECTED_ENGINE_VERSION = '0.14.0-fix.3'

function fail(msg) {
  console.error('[MindSheet] ' + msg)
  document.body.innerHTML =
    '<div style="font:13px -apple-system,sans-serif;color:#b4573f;padding:24px">' +
    'MindSheet: ' + msg +
    '</div>'
}

function assertEnvironment() {
  const bundle = window.SimpleMindMapBundle
  if (!bundle || typeof bundle.default !== 'function') {
    fail('движок не загружен — открой страницу через http-сервер (не file://).')
    return false
  }
  const MindMap = bundle.default
  const version = MindMap.version || '(неизвестно)'
  if (version !== EXPECTED_ENGINE_VERSION) {
    // Не падаем: версия может быть новее, но предупреждаем в консоли.
    console.warn(
      '[MindSheet] Версия движка ' + version +
      ' отличается от ожидаемой ' + EXPECTED_ENGINE_VERSION
    )
  }
  const need = ['search', 'miniMap', 'drag', 'keyboardNavigation']
  const registered = (MindMap.pluginList || []).map(p => p.instanceName)
  const missing = need.filter(n => !registered.includes(n))
  if (missing.length) {
    console.warn('[MindSheet] Не зарегистрированы плагины: ' + missing.join(', '))
  }
  return true
}

// Один раз за сессию: результат кэшируется, повторно плагины не пересчитываются.
let engineChecked = null
window.__prismCheckEngine = () => {
  if (engineChecked === null) engineChecked = assertEnvironment()
  return engineChecked
}

/* 2.32: прелоадер (ключ на экране не меньше 0.7 с, потом гаснет) */
let plShownAt = Date.now()
function hidePreloader() {
  const el = document.getElementById('ms-pl')
  if (!el || el.classList.contains('is-done')) return
  const wait = Math.max(0, 700 - (Date.now() - plShownAt))
  setTimeout(() => {
    el.classList.add('is-done')
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el) }, 600)
  }, wait)
}

function start() {
  // Обзор и редактор — один модуль маршрутов; редактор он поднимет сам.
  import('./router.js')
    .then(mod => {
      const router = mod.default || mod.router
      window.__router = router
      /* 1.15: start() асинхронный — сначала файловое хранилище */
      return Promise.resolve(router.start())
        .then(() => hidePreloader())
        .catch(err => {
          console.error('[MindSheet] router.start упал:', err)
          hidePreloader()
        })
    })
    .catch(err => {
      console.error('[MindSheet] router.js упал при загрузке:', err)
      hidePreloader()
    })
  setTimeout(hidePreloader, 2500)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start)
} else {
  start()
}

// Для проверки из консоли: обзор и оболочка появляются тут после старта.
window.__prismMain = { expectedVersion: EXPECTED_ENGINE_VERSION, version: '1.9.0' }