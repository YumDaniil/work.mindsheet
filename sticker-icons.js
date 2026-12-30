// MindSheet v2.23 — стикеры-картинки (S1).
//
// Шестая группа иконок в пикере: плоские SVG вместо эмодзи. Устроено так же,
// как emoji-icons.js: opt.iconList — ДОПОЛНЕНИЕ к 4 базовым группам движка,
// getNodeIconListIcon ищет группу по type и иконку по name (ключ data.icon —
// «sticker_flagRu»).
//
// ПРАВИЛА (ПЛАН-v2.23 §4):
//   • viewBox 0 0 36 36, только path/circle/rect/line/text с фиксированными
//     цветами — БЕЗ defs, id, градиентов и внешних ссылок: движок вставляет
//     строку в тему много раз, id конфликтуют;
//   • имена — только латиница/цифры, БЕЗ «_»: движок делит ключ по «_»
//     (type_name), поэтому flagRu, а не flag_ru;
//   • 28 штук: 8 флагов, 4 бейджа, 3 медали, 2 сердца, 2 стрелки, 4 погоды,
//     2 животных, 3 предмета (подарок, ракета, лампочка).
//     «Мишень» и «кубок» остались в наборе эмодзи (🎯 🏆) — не дублируем.

const NS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"'
const SANS = '-apple-system,Helvetica,Arial,sans-serif'

function svg (inner) {
  return '<svg ' + NS + '>' + inner + '</svg>'
}

/* Флаг: скруглённая плашка + полосы/фигуры сверху + тонкая рамка-контур. */
function flag (inner) {
  return svg('<rect x="2" y="7" width="32" height="22" rx="3" fill="#ffffff"/>' + inner +
    '<rect x="2.5" y="7.5" width="31" height="21" rx="2.5" fill="none" stroke="rgba(0,0,0,.14)"/>')
}

function badge (bg, ink, text, size) {
  return svg(
    '<rect x="2.5" y="9" width="31" height="18" rx="6" fill="' + bg + '"/>' +
    '<text x="18" y="21.8" font-family="' + SANS + '" font-size="' + (size || 10) +
    '" font-weight="700" text-anchor="middle" fill="' + ink + '" letter-spacing=".3">' + text + '</text>'
  )
}

function medal (band, disc, ink, mark) {
  return svg(
    '<path d="M11 3.5l5.2 9.2h3.6L25 3.5h-4.2l-2.3 4.4-2.3-4.4z" fill="' + band + '"/>' +
    '<circle cx="18" cy="22.5" r="9" fill="' + disc + '"/>' +
    '<circle cx="18" cy="22.5" r="6.4" fill="none" stroke="' + ink + '" stroke-opacity=".45" stroke-width="1.4"/>' +
    '<text x="18" y="26.2" font-family="' + SANS + '" font-size="9.5" font-weight="700" text-anchor="middle" fill="' + ink + '">' + mark + '</text>'
  )
}

function heart (color) {
  return svg('<path d="M18 29.2c-.5 0-.9-.2-1.3-.5C12 24.7 4.5 19 4.5 13.2 4.5 9.2 7.6 6 11.6 6c2.7 0 5 1.5 6.4 3.8C19.4 7.5 21.7 6 24.4 6c4 0 7.1 3.2 7.1 7.2 0 5.8-7.5 11.5-12.2 15.5-.4.3-.8.5-1.3.5z" fill="' + color + '"/>' +
    '<path d="M12.4 10.6c-1.7.3-2.9 1.8-2.9 3.5" fill="none" stroke="#ffffff" stroke-opacity=".55" stroke-width="1.6" stroke-linecap="round"/>')
}

function arrow (dir, color) {
  const up = dir === 'up'
  const d = up
    ? 'M18 5.5l10 10.8h-6v13.2h-8V16.3H8z'
    : 'M18 30.5L8 19.7h6V6.5h8v13.2h6z'
  return svg('<path d="' + d + '" fill="' + color + '"/>')
}

const cloudPath = 'M11.5 26.5h14.2a6.3 6.3 0 0 0 .7-12.6 8.3 8.3 0 0 0-15.8-1.6 7.1 7.1 0 0 0 .9 14.2z'

function cloud (fill) {
  return svg('<path d="' + cloudPath + '" fill="' + fill + '"/>')
}

function snowflake (color) {
  const lines = [0, 60, 120].map(a =>
    '<line x1="18" y1="5" x2="18" y2="31" stroke="' + color + '" stroke-width="2.2" stroke-linecap="round" transform="rotate(' + a + ' 18 18)"/>'
  ).join('')
  return svg(lines + '<circle cx="18" cy="18" r="3" fill="' + color + '"/>')
}

const STICKERS = [
  /* ── флаги ── */
  ['flagRu', flag(
    '<rect x="2" y="14.3" width="32" height="7.6" fill="#1c57c9"/>' +
    '<rect x="2" y="21.9" width="32" height="7.1" fill="#d9382e"/>'
  )],
  ['flagUs', flag(
    '<rect x="2" y="7" width="32" height="3.6" fill="#d9382e"/>' +
    '<rect x="2" y="14.2" width="32" height="3.6" fill="#d9382e"/>' +
    '<rect x="2" y="21.4" width="32" height="3.6" fill="#d9382e"/>' +
    '<rect x="2" y="27.6" width="32" height="1.4" fill="#d9382e"/>' +
    '<rect x="2" y="7" width="13.5" height="12.4" fill="#22386e"/>' +
    '<circle cx="6" cy="10.6" r="1.3" fill="#fff"/><circle cx="10" cy="10.6" r="1.3" fill="#fff"/>' +
    '<circle cx="8" cy="14.2" r="1.3" fill="#fff"/><circle cx="12" cy="14.2" r="1.3" fill="#fff"/>' +
    '<circle cx="6" cy="17.4" r="1.3" fill="#fff"/><circle cx="10" cy="17.4" r="1.3" fill="#fff"/>'
  )],
  ['flagEu', flag(
    '<rect x="2" y="7" width="32" height="22" rx="3" fill="#1a3fa0"/>' +
    '<circle cx="18" cy="9.6" r="1.5" fill="#f6d041"/><circle cx="24" cy="11.4" r="1.5" fill="#f6d041"/>' +
    '<circle cx="26.4" cy="16.6" r="1.5" fill="#f6d041"/><circle cx="24" cy="22" r="1.5" fill="#f6d041"/>' +
    '<circle cx="18" cy="23.8" r="1.5" fill="#f6d041"/><circle cx="12" cy="22" r="1.5" fill="#f6d041"/>' +
    '<circle cx="9.6" cy="16.6" r="1.5" fill="#f6d041"/><circle cx="12" cy="11.4" r="1.5" fill="#f6d041"/>'
  )],
  ['flagDe', flag(
    '<rect x="2" y="7" width="32" height="7.33" fill="#1b1b1b"/>' +
    '<rect x="2" y="14.33" width="32" height="7.34" fill="#d9382e"/>' +
    '<rect x="2" y="21.67" width="32" height="7.33" fill="#f2c230"/>'
  )],
  ['flagFr', flag(
    '<rect x="2" y="7" width="10.7" height="22" fill="#1c57c9"/>' +
    '<rect x="23.3" y="7" width="10.7" height="22" fill="#d9382e"/>'
  )],
  ['flagJp', flag('<circle cx="18" cy="18" r="6.4" fill="#d9382e"/>')],
  ['flagCn', flag(
    '<rect x="2" y="7" width="32" height="22" rx="3" fill="#d9382e"/>' +
    '<path d="M13 10.6l1.9 4 4.4.5-3.3 3 .9 4.3-3.9-2.2-3.9 2.2.9-4.3-3.3-3 4.4-.5z" fill="#f6d041"/>' +
    '<circle cx="23.5" cy="12.5" r="1.4" fill="#f6d041"/><circle cx="26" cy="16.5" r="1.4" fill="#f6d041"/>' +
    '<circle cx="25" cy="21.5" r="1.4" fill="#f6d041"/><circle cx="22" cy="24.6" r="1.4" fill="#f6d041"/>'
  )],
  ['flagGb', flag(
    '<rect x="2" y="7" width="32" height="22" rx="3" fill="#1a3fa0"/>' +
    '<path d="M2 7l32 22M34 7L2 29" stroke="#ffffff" stroke-width="4.4"/>' +
    '<path d="M18 7v22M2 18h32" stroke="#ffffff" stroke-width="7"/>' +
    '<path d="M18 7v22M2 18h32" stroke="#d9382e" stroke-width="4"/>'
  )],

  /* ── бейджи ── */
  ['badgeNew', badge('#1f9d55', '#ffffff', 'NEW')],
  ['badgeHot', badge('#e2542c', '#ffffff', 'HOT')],
  ['badgeTop', badge('#2f6ede', '#ffffff', 'TOP')],
  ['badge100', badge('#7a4a12', '#ffe9a8', '100', 11)],

  /* ── медали ── */
  ['medalGold', medal('#c0392b', '#f2c230', '#7a4a12', '1')],
  ['medalSilver', medal('#4a5568', '#c9d1dc', '#3b4658', '2')],
  ['medalBronze', medal('#8a4b2a', '#cd7f4e', '#4a2515', '3')],

  /* ── сердца ── */
  ['heartRed', heart('#d9382e')],
  ['heartPink', heart('#ec6f9a')],

  /* ── стрелки ── */
  ['arrowUp', arrow('up', '#2f6b3f')],
  ['arrowDown', arrow('down', '#b4573f')],

  /* ── погода ── */
  ['sun', svg(
    '<circle cx="18" cy="18" r="6.4" fill="#f2b30f"/>' +
    '<g stroke="#f2b30f" stroke-width="2.4" stroke-linecap="round">' +
    '<line x1="18" y1="4.5" x2="18" y2="8"/><line x1="18" y1="28" x2="18" y2="31.5"/>' +
    '<line x1="4.5" y1="18" x2="8" y2="18"/><line x1="28" y1="18" x2="31.5" y2="18"/>' +
    '<line x1="8.5" y1="8.5" x2="11" y2="11"/><line x1="25" y1="25" x2="27.5" y2="27.5"/>' +
    '<line x1="27.5" y1="8.5" x2="25" y2="11"/><line x1="11" y1="25" x2="8.5" y2="27.5"/>' +
    '</g>'
  )],
  ['cloud', cloud('#9aa7b6')],
  ['rain', svg(
    '<path d="' + cloudPath + '" fill="#8d9bab"/>' +
    '<g stroke="#2f6ede" stroke-width="2.2" stroke-linecap="round">' +
    '<line x1="12.5" y1="28.6" x2="11" y2="32.4"/><line x1="18" y1="28.6" x2="16.5" y2="32.4"/>' +
    '<line x1="23.5" y1="28.6" x2="22" y2="32.4"/></g>'
  )],
  ['snow', snowflake('#3d86c6')],

  /* ── животные ── */
  ['cat', svg(
    '<path d="M8 15.5L6.5 6.5l7.2 4.4a12 12 0 0 1 8.6 0l7.2-4.4-1.5 9a10.5 10.5 0 1 1-20 0z" fill="#e8a13c"/>' +
    '<circle cx="13.2" cy="19.2" r="1.7" fill="#2a2119"/><circle cx="22.8" cy="19.2" r="1.7" fill="#2a2119"/>' +
    '<path d="M18 22.2l-1.7 1.5h3.4z" fill="#c0392b"/>' +
    '<path d="M9.2 22.6l4.2 1M9.2 25.6l4.2-1M26.8 22.6l-4.2 1M26.8 25.6l-4.2-1" stroke="#f6f1e7" stroke-width="1.2" stroke-linecap="round"/>'
  )],
  ['dog', svg(
    '<ellipse cx="8.4" cy="16.5" rx="4.2" ry="7.4" fill="#8a5a33" transform="rotate(-12 8.4 16.5)"/>' +
    '<ellipse cx="27.6" cy="16.5" rx="4.2" ry="7.4" fill="#8a5a33" transform="rotate(12 27.6 16.5)"/>' +
    '<ellipse cx="18" cy="19.5" rx="9.4" ry="9.6" fill="#c8894f"/>' +
    '<circle cx="14.4" cy="17.4" r="1.6" fill="#2a2119"/><circle cx="21.6" cy="17.4" r="1.6" fill="#2a2119"/>' +
    '<ellipse cx="18" cy="22.6" rx="3" ry="2.2" fill="#2a2119"/>' +
    '<path d="M18 24.8v2.2M18 27l-2.4 1.2M18 27l2.4 1.2" stroke="#2a2119" stroke-width="1.3" stroke-linecap="round" fill="none"/>'
  )],

  /* ── предметы ── */
  ['gift', svg(
    '<rect x="5" y="15" width="26" height="15" rx="2.5" fill="#c0392b"/>' +
    '<rect x="3.5" y="11" width="29" height="5.4" rx="2" fill="#d9564a"/>' +
    '<rect x="15.8" y="11" width="4.4" height="19" fill="#f6d041"/>' +
    '<path d="M18 11c-2.6-4.4-8-4.6-8-1.4 0 2.4 4 2.4 8 1.4zm0 0c2.6-4.4 8-4.6 8-1.4 0 2.4-4 2.4-8 1.4z" fill="#f6d041"/>'
  )],
  ['rocket', svg(
    '<path d="M18 3.5c5 3 7.6 8.6 7.6 14.6L18 24l-7.6-5.9C10.4 12.1 13 6.5 18 3.5z" fill="#d9dee6"/>' +
    '<path d="M18 3.5c1.9 1.1 3.5 2.7 4.7 4.7l-4.7 2.5-4.7-2.5C14.5 6.2 16.1 4.6 18 3.5z" fill="#c0392b"/>' +
    '<circle cx="18" cy="14.4" r="2.6" fill="#3d86c6"/>' +
    '<path d="M10.6 18.4L6.6 24l5.6-1.3zM25.4 18.4l4 5.6-5.6-1.3z" fill="#c0392b"/>' +
    '<path d="M18 25.4c1.6 1.9 1.6 4.2 0 6.6-1.6-2.4-1.6-4.7 0-6.6z" fill="#f2b30f"/>'
  )],
  ['bulb', svg(
    '<path d="M18 5a9.4 9.4 0 0 0-5.6 17c.9.7 1.4 1.7 1.5 2.8h8.2c.1-1.1.6-2.1 1.5-2.8A9.4 9.4 0 0 0 18 5z" fill="#f2c230"/>' +
    '<rect x="13.6" y="25.8" width="8.8" height="2.6" rx="1.3" fill="#8d9bab"/>' +
    '<rect x="14.6" y="29.2" width="6.8" height="2.2" rx="1.1" fill="#6f7b89"/>' +
    '<path d="M15.6 10.4c0-1.6 1.1-3 2.6-3.4" fill="none" stroke="#ffffff" stroke-opacity=".7" stroke-width="1.8" stroke-linecap="round"/>' +
    '<path d="M12.4 9.4l1.4 2.6M23.6 9.4l-1.4 2.6M10.4 15.6l2.7.9M25.6 15.6l-2.7.9" stroke="#f2b30f" stroke-width="1.8" stroke-linecap="round"/>'
  )]
]

export const STICKER_ICON_GROUP = {
  name: 'Стикеры',
  type: 'sticker',
  list: STICKERS.map(([name, icon]) => ({ name, icon }))
}

export const STICKER_NAMES = STICKERS.map(([name]) => name)

export default STICKER_ICON_GROUP
