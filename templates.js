// MindSheet v2.18 — шаблоны новых карт (ПЛАН-v2.18 §6).
//
// Пять стартеров: пустая карта, план проекта, учёба, встреча, поездка.
// Шаблон — только ДАННЫЕ листа (дерево узлов), без стилей и без привязки
// к движку: templateData(tpl, scheme) собирает ту же структуру, что и
// blankMapData() в library.js:
//   { app:'MindSheet', version:2, activeSheetId, sheets:[{ id, title, data: {
//       layout:'logicalStructure', root, theme, view:null, scheme } }] }
// Дальше её принимает library.create(title, { data }) — как обычную карту.
//
// Публичный API:
//   TEMPLATES          — [{ id, title, hint, tree }]
//   templateById(id)   — шаблон или null
//   templateData(tpl, scheme) — data карты для library.create()
//   nodeCount(tree)    — число узлов шаблона (проверка)

function n(text, children) {
  return { data: { text }, children: children || [] }
}

/* ───────────────────────── шаблоны ───────────────────────── */

export const TEMPLATES = [
  {
    id: 'empty',
    title: 'Карта',
    menuTitle: 'Пустая карта',
    hint: 'как раньше: один корень',
    tree: n('Карта')
  },
  {
    id: 'project',
    title: 'План проекта',
    hint: 'цели, сроки, команда, риски',
    tree: n('План проекта', [
      n('Цели', [
        n('Цель 1'),
        n('Цель 2'),
        n('Цель 3')
      ]),
      n('Сроки', [
        n('Этап 1'),
        n('Этап 2')
      ]),
      n('Команда', [
        n('Я'),
        n('Помощник'),
        n('Тестировщик')
      ]),
      n('Риски', [
        n('Сроки'),
        n('Объём')
      ])
    ])
  },
  {
    id: 'study',
    title: 'Учёба',
    hint: 'предметы, домашка, экзамен',
    tree: n('Учёба', [
      n('Предметы', [
        n('Математика', [
          n('Алгебра'),
          n('Геометрия')
        ]),
        n('Русский язык', [
          n('Сочинение'),
          n('Изложение')
        ]),
        n('История', [
          n('Даты'),
          n('Карты')
        ])
      ]),
      n('Домашка', [
        n('Математика — задачи'),
        n('Русский — упражнение')
      ]),
      n('Экзамен', [
        n('Дата'),
        n('Темы')
      ])
    ])
  },
  {
    id: 'meeting',
    title: 'Встреча',
    hint: 'участники, вопросы, решения, задачи',
    tree: n('Встреча', [
      n('Участники', [
        n('Я'),
        n('Коллеги')
      ]),
      n('Вопросы', [
        n('Что сделано'),
        n('Что мешает'),
        n('Что дальше')
      ]),
      n('Решения', [
        n('Решение 1')
      ]),
      n('Задачи', [
        n('Задача 1'),
        n('Задача 2')
      ])
    ])
  },
  {
    id: 'trip',
    title: 'Поездка',
    hint: 'маршрут, жильё, бюджет, что взять',
    tree: n('Поездка', [
      n('Маршрут', [
        n('Туда'),
        n('Обратно')
      ]),
      n('Жильё', [
        n('Отель')
      ]),
      n('Бюджет', [
        n('Билеты'),
        n('Жильё'),
        n('Еда')
      ]),
      n('Что взять', [
        n('Документы'),
        n('Зарядки'),
        n('Одежда')
      ])
    ])
  }
]

export function templateById(id) {
  const key = String(id || '')
  return TEMPLATES.find(t => t.id === key) || null
}

/** Глубокая копия дерева шаблона (данные не должны делиться с массивом). */
function cloneTree(tree) {
  const copy = t => {
    const out = { data: { text: (t.data && t.data.text) || '' }, children: [] }
    ;(t.children || []).forEach(c => out.children.push(copy(c)))
    return out
  }
  return copy(tree)
}

function sheetId() {
  const suffix = 'k0' + Math.random().toString(36).slice(2, 5)
  return 's_' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5) + suffix
}

/** Число узлов дерева шаблона. */
export function nodeCount(tree) {
  let n = 0
  const walk = t => {
    if (!t) return
    n++
    ;(t.children || []).forEach(walk)
  }
  walk(tree)
  return n
}

/**
 * Данные карты из шаблона — по образцу blankMapData() (library.js).
 * @param {object} tpl — элемент TEMPLATES (или его id)
 * @param {'light'|'dark'} [scheme]
 */
export function templateData(tpl, scheme) {
  const t = typeof tpl === 'string' ? templateById(tpl) : tpl
  if (!t || !t.tree) throw new Error('templates: неизвестный шаблон')
  const id = sheetId()
  const title = String(t.title || 'Карта')
  return {
    app: 'MindSheet',
    version: 2,
    activeSheetId: id,
    sheets: [
      {
        id,
        title,
        data: {
          layout: 'logicalStructure',
          root: cloneTree(t.tree),
          theme: { template: 'default', config: null },
          view: null,
          scheme: scheme === 'dark' ? 'dark' : 'light'
        }
      }
    ]
  }
}

export default { TEMPLATES, templateById, templateData, nodeCount }
