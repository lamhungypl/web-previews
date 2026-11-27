import { Download, Expand } from 'lucide-react'
import { useState } from 'react'

import { type GalleryItem, ImageGalleryOverlay } from '@/components/ImageGalleryOverlay'
import { formatBytes } from '@/lib/image'
import type { SliceGrid } from '@/lib/slices'
import { cn } from '@/lib/utils'

export interface SliceTileResult {
  blob: Blob
  height: number
  label: string
  url: string
  width: number
}

interface SliceResultGridProps {
  /** Gap between tiles, px. */
  gap: number
  grid: SliceGrid
  onDownload: (index: number) => void
  /** Encoded tiles in `grid.tiles` order; null while (re-)encoding. */
  tiles: null | SliceTileResult[]
}

/**
 * The exported tiles laid out large, in the same rows/columns they were cut
 * from. Each tile opens the zoomable gallery and has its own download button.
 */
export function SliceResultGrid({ gap, grid, onDownload, tiles }: SliceResultGridProps) {
  const [openIndex, setOpenIndex] = useState<null | number>(null)

  const gallery: GalleryItem[] = (tiles ?? []).map((tile) => ({
    meta: `${tile.width} × ${tile.height} · ${formatBytes(tile.blob.size)}`,
    src: tile.url,
    title: tile.label,
  }))

  return (
    <>
      <div className="flex justify-center rounded-lg border bg-muted p-3">
        <TileMosaic
          grid={grid}
          tiles={tiles}
          gap={gap}
          maxHeight="70vh"
          renderTile={(result, index) => (
            <>
              <button
                type="button"
                onClick={() => setOpenIndex(index)}
                title={`${result.label} · ${result.width} × ${result.height} · ${formatBytes(result.blob.size)}`}
                className="block size-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <img
                  src={result.url}
                  alt={result.label}
                  className="size-full object-contain"
                />
              </button>
              <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/55 px-1 py-0.5 font-mono text-[10px] leading-none text-white opacity-0 transition-opacity group-hover:opacity-100">
                {result.label}
              </span>
              <button
                type="button"
                onClick={() => onDownload(index)}
                title={`Download ${result.label}`}
                aria-label={`Download ${result.label}`}
                className="absolute top-1 right-1 rounded bg-black/55 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Download className="size-3.5" />
              </button>
            </>
          )}
        />
      </div>

      {openIndex !== null && openIndex < gallery.length ? (
        <ImageGalleryOverlay
          items={gallery}
          index={openIndex}
          onIndexChange={setOpenIndex}
          onClose={() => setOpenIndex(null)}
        />
      ) : null}
    </>
  )
}

interface SliceResultThumbProps {
  grid: SliceGrid
  meta: string
  onExpand: () => void
  tiles: null | SliceTileResult[]
}

/**
 * Preview-strip cell for the sliced result: the tiles as a small mosaic, the
 * same size as the Source thumbnail. Clicking expands it into the large grid.
 */
export function SliceResultThumb({ grid, meta, onExpand, tiles }: SliceResultThumbProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="text-xs font-medium">Result</span>
        <span className="truncate text-xs text-muted-foreground">{meta}</span>
      </div>
      <button
        type="button"
        onClick={onExpand}
        title="Expand the result"
        className="group relative flex h-44 items-center justify-center overflow-hidden rounded-md border bg-muted p-2 transition-colors hover:border-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
      >
        <TileMosaic
          grid={grid}
          tiles={tiles}
          gap={3}
          // h-44 (176px) minus the p-2 padding.
          maxHeight="160px"
          renderTile={(result) => (
            <img src={result.url} alt="" className="size-full object-contain" />
          )}
        />
        <span className="absolute top-1.5 right-1.5 rounded bg-black/55 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Expand className="size-3.5" />
        </span>
      </button>
    </div>
  )
}

interface TileMosaicProps {
  gap: number
  grid: SliceGrid
  /** CSS length the mosaic's height must fit within. */
  maxHeight: string
  renderTile: (tile: SliceTileResult, index: number) => React.ReactNode
  tiles: null | SliceTileResult[]
}

/**
 * Tiles in their original rows/columns with a gap between them. Columns are
 * sized in proportion to their natural width, so every tile keeps its place
 * and relative size; the width is capped so the height fits `maxHeight`.
 */
function TileMosaic({ gap, grid, maxHeight, renderTile, tiles }: TileMosaicProps) {
  const totalWidth = grid.colWidths.reduce((a, b) => a + b, 0)
  const totalHeight = grid.rowHeights.reduce((a, b) => a + b, 0)
  return (
    <div
      className="grid w-full"
      style={{
        gap,
        gridTemplateColumns: grid.colWidths.map((w) => `minmax(0, ${w}fr)`).join(' '),
        maxWidth: `min(100%, calc(${maxHeight} * ${totalWidth / totalHeight}))`,
      }}
    >
      {grid.tiles.map((tile, index) => {
        const result = tiles?.[index]
        return (
          <div
            key={`${tile.row}-${tile.col}`}
            className={cn(
              'group relative overflow-hidden bg-background',
              gap >= 6 ? 'rounded-sm shadow-sm ring-1 ring-border' : 'rounded-[2px]',
            )}
            style={{ aspectRatio: `${tile.area.width} / ${tile.area.height}` }}
          >
            {result ? (
              renderTile(result, index)
            ) : (
              <div className="size-full animate-pulse bg-muted-foreground/10" />
            )}
          </div>
        )
      })}
    </div>
  )
}
