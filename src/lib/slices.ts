// Pure model behind the Image Studio slicer: a set of vertical (x) and
// horizontal (y) cut lines over the image, and the tile grid they produce.

import type { PixelArea } from '@/lib/image'

export type CutAxis = 'x' | 'y'

export interface CutLine {
  /** Stable across drags so React keys and the selection survive reordering. */
  id: string
  /** Position as a fraction (0..1) of the image's width (x) or height (y). */
  pos: number
}

export interface Cuts {
  x: CutLine[]
  y: CutLine[]
}

export interface SliceTile {
  area: PixelArea
  /** 0-based column / row in the grid. */
  col: number
  row: number
}

export interface SliceGrid {
  /** Natural pixel width of each column, left to right. */
  colWidths: number[]
  /** Natural pixel height of each row, top to bottom. */
  rowHeights: number[]
  tiles: SliceTile[]
}

export const EMPTY_CUTS: Cuts = { x: [], y: [] }

let nextId = 0
export function cutId(): string {
  nextId += 1
  return `cut-${nextId}`
}

/** Fractions that split an axis into `parts` equal pieces. */
export function evenCutLines(parts: number): CutLine[] {
  const n = Math.max(1, Math.floor(parts))
  return Array.from({ length: n - 1 }, (_, i) => ({ id: cutId(), pos: (i + 1) / n }))
}

/** Where a new line on this axis lands: the middle of the widest gap. */
export function widestGapMidpoint(lines: CutLine[]): number {
  const edges = [0, ...lines.map((l) => l.pos).sort((a, b) => a - b), 1]
  let best = 0.5
  let bestGap = -1
  for (let i = 1; i < edges.length; i++) {
    const gap = edges[i] - edges[i - 1]
    if (gap > bestGap) {
      bestGap = gap
      best = (edges[i] + edges[i - 1]) / 2
    }
  }
  return best
}

/**
 * Pixel boundaries along an axis, including both ends. Lines are rounded to
 * whole pixels, and lines that coincide (or sit on an edge) collapse, so no
 * zero-size tile is ever produced.
 */
export function axisBoundaries(lines: CutLine[], size: number): number[] {
  const inner = lines
    .map((l) => Math.round(l.pos * size))
    .filter((px) => px > 0 && px < size)
  return [...new Set([0, ...inner, size])].sort((a, b) => a - b)
}

export function sliceGrid(
  cuts: Cuts,
  natural: { height: number; width: number },
): SliceGrid {
  const xs = axisBoundaries(cuts.x, natural.width)
  const ys = axisBoundaries(cuts.y, natural.height)
  const colWidths = xs.slice(1).map((x, i) => x - xs[i])
  const rowHeights = ys.slice(1).map((y, i) => y - ys[i])
  const tiles: SliceTile[] = []
  rowHeights.forEach((height, row) => {
    colWidths.forEach((width, col) => {
      tiles.push({ area: { height, width, x: xs[col], y: ys[row] }, col, row })
    })
  })
  return { colWidths, rowHeights, tiles }
}

/** `r01-c02`-style label, 1-based and padded so filenames sort correctly. */
export function tileLabel(tile: SliceTile, grid: SliceGrid): string {
  const pad = (n: number, total: number) =>
    String(n + 1).padStart(String(total).length, '0')
  return `r${pad(tile.row, grid.rowHeights.length)}-c${pad(tile.col, grid.colWidths.length)}`
}
