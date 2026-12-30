// MindSheet v2.21 — эмодзи-иконки для тем (N3).
//
// opt.iconList у движка — ДОПОЛНЕНИЕ к 4 базовым группам (priority,
// progress, expression, sign): getNodeIconListIcon ищет в
// [...базовые, ...opt.iconList]. Группа ниже даёт 5-ю группу «Эмодзи»
// в пикере (extras.js iconGroups) и рендер на теме (data.icon =
// ['emoji_smile']). Иконка — SVG-строка с <text>: движок сам решает,
// что это SVG (проверка /^<svg/), и вставляет в тему.

const FONT = 'Apple Color Emoji,Noto Color Emoji,Segoe UI Emoji,sans-serif'

function emojiSvg (char) {
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36">' +
    '<text x="18" y="28" font-size="30" text-anchor="middle" font-family="' + FONT + '">' +
    char + '</text></svg>'
}

const EMOJIS = [
  ['smile', '😀'],
  ['grin', '😁'],
  ['wink', '😉'],
  ['heart_eyes', '😍'],
  ['thinking', '🤔'],
  ['cool', '😎'],
  ['sad', '😢'],
  ['angry', '😠'],
  ['sleep', '😴'],
  ['wow', '😮'],
  ['thumbs_up', '👍'],
  ['thumbs_down', '👎'],
  ['heart', '❤️'],
  ['star', '⭐'],
  ['check', '✅'],
  ['cross', '❌'],
  ['warn', '⚠️'],
  ['fire', '🔥'],
  ['bulb', '💡'],
  ['target', '🎯'],
  ['pin', '📌'],
  ['paperclip', '📎'],
  ['lock', '🔒'],
  ['key', '🔑'],
  ['trophy', '🏆'],
  ['party', '🎉'],
  ['coffee', '☕'],
  ['clock', '⏰'],
  // 2.22 (S1): набор расширен с 28 до 64 — жесты, предметы, погода, еда, животные
  ['laugh', '😂'],
  ['rofl', '🤣'],
  ['kiss', '😘'],
  ['cry', '😭'],
  ['scared', '😨'],
  ['sick', '🤒'],
  ['nerd', '🤓'],
  ['handshake', '🤝'],
  ['clap', '👏'],
  ['pray', '🙏'],
  ['ok_hand', '👌'],
  ['wave', '👋'],
  ['point_right', '👉'],
  ['muscle', '💪'],
  ['eyes', '👀'],
  ['brain', '🧠'],
  ['rocket', '🚀'],
  ['gem', '💎'],
  ['gift', '🎁'],
  ['book', '📚'],
  ['pencil', '✏️'],
  ['calendar', '📅'],
  ['mail', '✉️'],
  ['phone', '📱'],
  ['laptop', '💻'],
  ['camera', '📷'],
  ['music', '🎵'],
  ['sun', '☀️'],
  ['moon', '🌙'],
  ['cloud', '☁️'],
  ['rain', '🌧️'],
  ['snow', '❄️'],
  ['pizza', '🍕'],
  ['apple', '🍎'],
  ['cat', '🐱'],
  ['dog', '🐶']
]

export const EMOJI_ICON_GROUP = {
  name: 'Эмодзи',
  type: 'emoji',
  list: EMOJIS.map(([name, char]) => ({ name, icon: emojiSvg(char) }))
}

export default EMOJI_ICON_GROUP
