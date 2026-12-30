// MindSheet v2.16 — миниатюры карт (ПЛАН-v2.8 §5).
//
// БЕЗ запуска движка (§5.1 п.1): 20 карт = 20 тяжёлых инстансов, поэтому
// раскладка своя и простая — корень слева, дети справа, отступы по уровням.
// Миниатюра — обзор, не точная копия: силуэт ветвей узнаваем.
//
// Цвета ветвей — из theme-prism.js (BRANCHES / BRANCHES_DARK): у каждого
// ребёнка корня своя ветвь (как applyBranchStyling в редакторе), вся её подветвь — того же цвета.
//
// Кэш (§5.2): Map<id, {updated, dataURL}> — перерисовка только при смене updated.

import { branchesFor } from './theme-prism.js'

/* Размер полотна миниатюры — §4.2: превью 184×92. */
export const THUMB_W = 184
export const THUMB_H = 92

/* Отступы простой раскладки (единицы «карты», потом масштабируются). */
const GAP_X = 1
const LEAF_GAP_Y = 0.45
const MIN_GAP_Y = 0.22
const NODE_H = 0.34
const ROOT_W = 1.15
const NODE_W = 1.5
const DETAIL_LIMIT = 160 // больше узлов не рисуем — превью всё равно не прочитается

const cache = new Map()

/* ── раскладка ──────────────────────────────────────── */

/** Высота поддерева в единицах карты: лист = шаг, ветка = сумма детей + зазор. */
function measure(node, depth) {
  const kids = (node && node.children) || []
  if (!kids.length) return { h: NODE_H, self: NODE_H }
  const gap = Math.max(MIN_GAP_Y, LEAF_GAP_Y - depth * 0.05)
  let h = 0
  kids.forEach((c, i) => {
    h += measure(c, depth + 1).h
    if (i < kids.length - 1) h += gap
  })
  return { h: Math.max(h, NODE_H), self: NODE_H }
}

function layout(root) {
  const out = []
  let count = 0
  const place = (node, depth, top, colorOf) => {
    if (!node || count >= DETAIL_LIMIT) return top
    count++
    const m = measure(node, depth)
    const y = top + m.h / 2
    const self = {
      depth,
      x: depth === 0 ? 0 : depth * GAP_X + 0,
      y,
      w: depth === 0 ? ROOT_W : NODE_W,
      h: NODE_H,
      color: colorOf,
      text: textOf(node)
    }
    out.push(self)
    const kids = node.children || []
    if (!kids.length) return top + m.h
    const gap = Math.max(MIN_GAP_Y, LEAF_GAP_Y - depth * 0.05)
    let cy = top
    kids.forEach((c, i) => {
      // цвет ветви: дети корня — по индексу (янтарь, тил, шалфей…), дальше наследуют
      const col = depth === 0 ? i : colorOf
      cy = place(c, depth + 1, cy, col)
      if (i < kids.length - 1) cy += gap
    })
    return Math.max(top + m.h, cy)
  }
  place(root, 0, 0, 0)
  return out
}

function textOf(node) {
  const d = (node && node.data) || {}
  const raw = typeof d.text === 'string' ? d.text : ''
  // RichText: data.text = HTML — вырезаем теги
  return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

/* ── рисование ──────────────────────────────────────── */

function pickRoot(data) {
  if (!data || !Array.isArray(data.sheets) || !data.sheets.length) return null
  const sheet =
    data.sheets.find(s => s.id === data.activeSheetId) || data.sheets[0]
  return (sheet && sheet.data && sheet.data.root) || null
}

function paint(canvas, nodes, scheme, dpr) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return 0
  const W = THUMB_W
  const H = THUMB_H
  canvas.width = Math.round(W * dpr)
  canvas.height = Math.round(H * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)

  if (!nodes.length) return 0

  const branches = branchesFor(scheme)
  const dark = scheme === 'dark'
  const ink = dark ? '#d9d4cb' : '#4a463f'
  const pad = 8

  // bounding box в единицах карты
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  nodes.forEach(n => {
    minX = Math.min(minX, n.x)
    maxX = Math.max(maxX, n.x + n.w)
    minY = Math.min(minY, n.y - n.h / 2)
    maxY = Math.max(maxY, n.y + n.h / 2)
  })
  const bw = Math.max(0.001, maxX - minX)
  const bh = Math.max(0.001, maxY - minY)
  const s = Math.min((W - pad * 2) / bw, (H - pad * 2) / bh)
  const ox = (W - bw * s) / 2 - minX * s
  const oy = (H - bh * s) / 2 - minY * s
  const X = v => ox + v * s
  const Y = v => oy + v * s

  // 1) связи: от правого края родителя к левому краю ребёнка, кубическая кривая
  ctx.lineCap = 'round'
  for (let i = 1; i < nodes.length; i++) {
    const n = nodes[i]
    const parent = parentOf(nodes, n)
    if (!parent) continue
    const col = branches[n.color % branches.length] || branches[0]
    const x1 = X(parent.x + parent.w)
    const y1 = Y(parent.y)
    const x2 = X(n.x)
    const y2 = Y(n.y)
    ctx.strokeStyle = col.stroke
    ctx.globalAlpha = 0.9
    ctx.lineWidth = Math.max(0.8, (n.depth === 1 ? 1.6 : 1.1) * Math.min(1.2, s * 0.9))
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    const mx = (x1 + x2) / 2
    ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  // 2) узлы: маленькие прямоугольники; корень и первые темы читаются цветом
  nodes.forEach(n => {
    const w = Math.max(2, n.w * s)
    const h = Math.max(2, n.h * s)
    const x = X(n.x)
    const y = Y(n.y - n.h / 2)
    const r = Math.min(2.5, h / 2)
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r)
    else ctx.rect(x, y, w, h)
    if (n.depth === 0) {
      const col = branches[0]
      ctx.fillStyle = dark ? 'rgba(235,231,224,.92)' : 'rgba(42,39,35,.86)'
      ctx.fill()
      ctx.strokeStyle = col.stroke
      ctx.lineWidth = 1
      ctx.stroke()
    } else {
      const col = branches[n.color % branches.length] || branches[0]
      ctx.globalAlpha = n.depth === 1 ? 0.9 : 0.55
      ctx.fillStyle = n.depth === 1 ? col.stroke : ink
      ctx.fill()
      ctx.globalAlpha = 1
    }
  })

  return nodes.length
}

/* Родитель — ближайший узел глубины depth-1, стоящий левее в порядке обхода:
   раскладка кладёт поддерево подряд, поэтому достаточно идти назад. */
function parentOf(nodes, n) {
  for (let i = nodes.indexOf(n) - 1; i >= 0; i--) {
    if (nodes[i].depth === n.depth - 1) return nodes[i]
  }
  return null
}

/* ── публичный API ──────────────────────────────────── */

/**
 * Вызывается после вставки canvas в DOM (у него уже есть getBoundingClientRect).
 * На маленьком экране карточка может быть уже, чем 184 — тогда рисуем под неё.
 */
function sizeFor(canvas) {
  const rect = canvas.getBoundingClientRect && canvas.getBoundingClientRect()
  const w = rect && rect.width ? Math.round(rect.width) : THUMB_W
  const h = rect && rect.height ? Math.round(rect.height) : THUMB_H
  return { w: w || THUMB_W, h: h || THUMB_H }
}

/* dpr только для читаемости: 1 в headless-проверках (пиксели 1:1), 2 в Electron. */
function dprFor() {
  const d = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  return Math.max(1, Math.min(2, Math.round(d * 2) / 2))
}

/**
 * Нарисовать миниатюру карты в canvas.
 * @param {HTMLCanvasElement} canvas
 * @param {object} mapData  data карты ({sheets:[{id,title,data:{root}}]})
 * @param {object} [opts]   { scheme: 'light'|'dark' }
 * @returns {number} число нарисованных узлов (0 — карта пустая/непонятная)
 */
export function renderThumb(canvas, mapData, opts = {}) {
  if (!canvas) return 0
  const root = pickRoot(mapData)
  const scheme =
    opts.scheme ||
    (mapData && mapData.scheme) ||
    (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  if (!root) {
    const ctx = canvas.getContext('2d')
    canvas.width = THUMB_W
    canvas.height = THUMB_H
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
    return 0
  }
  const nodes = layout(root)
  return paint(canvas, nodes, scheme, dprFor())
}

/**
 * Кэш (§5.2). Возвращает dataURL для листа-списка или null, если карта менялась
 * и её надо перерисовать живым canvas (в сетке canvas обязателен по §4.3).
 */
export function cachedThumb(id, updated, mapData, opts = {}) {
  const hit = cache.get(id)
  if (hit && hit.updated === updated) return hit.dataURL
  const c = document.createElement('canvas')
  renderThumb(c, mapData, opts)
  const dataURL = c.toDataURL('image/png')
  cache.set(id, { updated, dataURL })
  return dataURL
}

export function hasCached(id, updated) {
  const hit = cache.get(id)
  return !!hit && hit.updated === updated
}

export function dropCache(id) {
  if (id) cache.delete(id)
  else cache.clear()
}

/* Для проверки из консоли: сколько узлов рисовал бы силуэт (без DOM). */
export function thumbNodeCount(mapData) {
  const root = pickRoot(mapData)
  return root ? layout(root).length : 0
}

export default { renderThumb, cachedThumb, hasCached, dropCache, thumbNodeCount, THUMB_W, THUMB_H }