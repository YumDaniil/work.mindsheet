// MindSheet v2.23 (R8) — меню «⋯» в доке для узкого окна (≤900 px).
//
// Зачем: к 2.22 в доке 16 кнопок, и при 760×700 доку не хватало ширины —
// `#dock.scrollWidth` был 864, а «Настройки» (⚙) и «+ Новый лист» уезжали за
// правый край окна (771–857 при ширине 760). Складывать док в две строки
// нельзя: высота фиксирована (56 px), вторая строка легла бы на карту.
// Решение — на узком окне спрятать ⚙/+ и статистику, а те же два действия
// положить в меню «⋯», которое открывается вверх от дока.
//
// Сами кнопки остаются в DOM (их обработчики живут в ui.js), поэтому меню
// просто зовёт `.click()` — логика не дублируется и не расходится.

const ITEMS = [
  { id: 'settings', label: 'Настройки…', hint: '⌘,', target: 'btn-settings' },
  { id: 'add-sheet', label: 'Новый лист', hint: '', target: 'btn-add-sheet-dock' }
]

/**
 * @param {object} opts
 *   toast(msg) — тост оболочки (если кнопки-цели не нашлись)
 *   onPick(id) — необязательный наблюдатель для проверок
 * @returns {{open:Function, close:Function, isOpen:Function, items:Array, pick:Function}}
 */
export function initDockMore (opts = {}) {
  const btn = document.getElementById('btn-more-dock')
  const menu = document.getElementById('dock-more-menu')
  if (!btn || !menu) return null

  const toast = typeof opts.toast === 'function' ? opts.toast : () => {}
  let open = false

  const syncAria = () => btn.setAttribute('aria-expanded', open ? 'true' : 'false')

  /* Пункт вызывает настоящую кнопку дока: на узком окне она скрыта CSS,
     но .click() на скрытом элементе работает и её обработчик в ui.js срабатывает. */
  function pick (id) {
    const item = ITEMS.find(i => i.id === id)
    if (!item) return { ok: false, error: 'нет пункта ' + id }
    const target = document.getElementById(item.target)
    if (!target) {
      toast('Нет кнопки «' + item.label + '»')
      return { ok: false, error: 'нет #' + item.target }
    }
    target.click()
    if (typeof opts.onPick === 'function') opts.onPick(id)
    return { ok: true, id }
  }

  function openMenu () {
    if (open) return true
    open = true
    menu.hidden = false
    menu.classList.add('is-open')
    syncAria()
    return true
  }

  function closeMenu () {
    if (!open) return true
    open = false
    menu.hidden = true
    menu.classList.remove('is-open')
    syncAria()
    return true
  }

  // Наполнение: .menu-item/.menu-label/.menu-hint — те же классы, что у меню
  // экспорта (format-ui.css), поэтому вид и высота строк совпадают.
  for (const item of ITEMS) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'menu-item'
    el.setAttribute('role', 'menuitem')
    el.dataset.more = item.id
    const label = document.createElement('span')
    label.className = 'menu-label'
    label.textContent = item.label
    el.appendChild(label)
    if (item.hint) {
      const hint = document.createElement('span')
      hint.className = 'menu-hint'
      hint.textContent = item.hint
      el.appendChild(hint)
    }
    el.addEventListener('click', ev => {
      ev.preventDefault()
      ev.stopPropagation()
      closeMenu()
      pick(item.id)
    })
    menu.appendChild(el)
  }

  btn.addEventListener('click', ev => {
    ev.preventDefault()
    ev.stopPropagation()
    if (open) closeMenu()
    else openMenu()
  })

  document.addEventListener('click', ev => {
    if (!open) return
    if (menu.contains(ev.target)) return
    if (btn.contains(ev.target)) return
    closeMenu()
  })

  document.addEventListener('keydown', ev => {
    if (!open) return
    if (ev.key === 'Escape') {
      ev.stopPropagation()
      closeMenu()
      btn.focus()
    }
  })

  /* Окно расширили выше порога — «⋯» скрылся, меню не должно висеть. */
  window.addEventListener('resize', () => {
    if (!open) return
    if (btn.offsetParent === null) closeMenu()
  })

  syncAria()
  return {
    open: openMenu,
    close: closeMenu,
    isOpen: () => open,
    pick,
    items: ITEMS.map(i => ({ id: i.id, label: i.label }))
  }
}
