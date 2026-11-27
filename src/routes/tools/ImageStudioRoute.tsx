import { zipSync } from 'fflate'
import {
  Download,
  FlipHorizontal,
  Grid3x3,
  ImageIcon,
  Maximize2,
  Minimize2,
  Plus,
  RotateCw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import ReactCrop, {
  centerCrop,
  type Crop,
  makeAspectCrop,
  type PercentCrop,
} from 'react-image-crop'
import { toast } from 'sonner'

import { FilePicker } from '@/components/FilePicker'
import type { GalleryItem } from '@/components/ImageGalleryOverlay'
import { ImagePreviewStrip } from '@/components/ImagePreviewStrip'
import { SliceOverlay } from '@/components/SliceOverlay'
import {
  SliceResultGrid,
  SliceResultThumb,
  type SliceTileResult,
} from '@/components/SliceResultGrid'
import { Button } from '@/components/ui/button'
import {
  computeOutputSize,
  exportImage,
  exportRegions,
  extensionFor,
  formatBytes,
  type OutputFormat,
  type PixelArea,
  transformImage,
} from '@/lib/image'
import {
  type CutAxis,
  cutId,
  type Cuts,
  EMPTY_CUTS,
  evenCutLines,
  sliceGrid,
  tileLabel,
  widestGapMidpoint,
} from '@/lib/slices'
import { cn } from '@/lib/utils'

import 'react-image-crop/dist/ReactCrop.css'

const ASPECTS: { label: string; value: number | undefined }[] = [
  { label: 'Free', value: undefined },
  { label: '1:1', value: 1 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
]

const FORMATS: OutputFormat[] = ['image/jpeg', 'image/png', 'image/webp']

/** Smallest `maxEdge` worth honouring; below this the input is treated as empty. */
const MIN_MAX_EDGE = 16
/** Quiet period before re-encoding, so dragging a slider doesn't thrash the CPU. */
const EXPORT_DEBOUNCE_MS = 300

type Region = 'crop' | 'full' | 'slice'

/** Gap between tiles in the sliced preview, px. */
const SLICE_PREVIEW_GAP = 8

interface SliceExport {
  /** Settings these tiles were produced from; see `sliceKey`. */
  key: string
  tiles: SliceTileResult[]
}

interface Natural {
  height: number
  width: number
}

interface ExportResult {
  blob: Blob
  height: number
  /** Settings this blob was produced from; see `exportKey`. */
  key: string
  url: string
  width: number
}

/**
 * Crop + re-encode in one tool: the crop surface is the main stage, the region
 * can be widened to the whole image (what the old standalone converter did),
 * and the preview strip below re-exports on every change so the size/quality
 * trade-off is visible without a round trip.
 */
export function ImageStudioRoute() {
  const [src, setSrc] = useState<null | string>(null)
  const [fileName, setFileName] = useState('image')
  const [originalSize, setOriginalSize] = useState(0)
  const [natural, setNatural] = useState<Natural | null>(null)

  const [region, setRegion] = useState<Region>('crop')
  const [crop, setCrop] = useState<Crop>()
  const [completedCrop, setCompletedCrop] = useState<PercentCrop | null>(null)
  const [aspect, setAspect] = useState<number | undefined>(1)

  const [format, setFormat] = useState<OutputFormat>('image/jpeg')
  const [quality, setQuality] = useState(0.92)
  const [maxEdge, setMaxEdge] = useState<'' | number>('')

  /** 'fit' = scale-to-viewport (default). Number = absolute zoom vs. natural size. */
  const [displayZoom, setDisplayZoom] = useState<'fit' | number>('fit')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ExportResult | null>(null)
  const [failedKey, setFailedKey] = useState<null | string>(null)

  const [cuts, setCuts] = useState<Cuts>(EMPTY_CUTS)
  const [selectedCutId, setSelectedCutId] = useState<null | string>(null)
  const [gridCols, setGridCols] = useState(2)
  const [gridRows, setGridRows] = useState(2)
  const [slices, setSlices] = useState<null | SliceExport>(null)
  /** Sliced result shown as a large grid under the source instead of beside it. */
  const [sliceExpanded, setSliceExpanded] = useState(false)
  const [sliceFailedKey, setSliceFailedKey] = useState<null | string>(null)

  const imgRef = useRef<HTMLImageElement>(null)
  const srcRef = useRef<null | string>(null)
  const resultUrlRef = useRef<null | string>(null)
  const sliceUrlsRef = useRef<string[]>([])

  // Object URLs outlive React state, so release them on unmount.
  useEffect(() => {
    return () => {
      if (srcRef.current) URL.revokeObjectURL(srcRef.current)
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current)
      sliceUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [])

  function replaceSrc(next: null | string) {
    if (srcRef.current) URL.revokeObjectURL(srcRef.current)
    srcRef.current = next
    setSrc(next)
  }

  function clearResult() {
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current)
    resultUrlRef.current = null
    setResult(null)
    setFailedKey(null)
    sliceUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    sliceUrlsRef.current = []
    setSlices(null)
    setSliceFailedKey(null)
  }

  function resetCuts() {
    setCuts(EMPTY_CUTS)
    setSelectedCutId(null)
  }

  function applyEvenGrid() {
    setCuts({ x: evenCutLines(gridCols), y: evenCutLines(gridRows) })
    setSelectedCutId(null)
  }

  function addCut(axis: CutAxis) {
    const line = { id: cutId(), pos: widestGapMidpoint(cuts[axis]) }
    setCuts({ ...cuts, [axis]: [...cuts[axis], line] })
    setSelectedCutId(line.id)
  }

  function setCutPx(axis: CutAxis, id: string, px: number) {
    if (!natural || !Number.isFinite(px)) return
    const size = axis === 'x' ? natural.width : natural.height
    const pos = Math.min(size, Math.max(0, Math.round(px))) / size
    setCuts({ ...cuts, [axis]: cuts[axis].map((l) => (l.id === id ? { ...l, pos } : l)) })
  }

  function removeCut(axis: CutAxis, id: string) {
    setCuts({ ...cuts, [axis]: cuts[axis].filter((l) => l.id !== id) })
    if (selectedCutId === id) setSelectedCutId(null)
  }

  function handleFile(file: File) {
    replaceSrc(URL.createObjectURL(file))
    clearResult()
    setOriginalSize(file.size)
    setFileName(file.name.replace(/\.[^.]+$/, '') || 'image')
    setNatural(null)
    setCrop(undefined)
    setCompletedCrop(null)
    setDisplayZoom('fit')
    resetCuts()
  }

  function onImageLoad(event: React.SyntheticEvent<HTMLImageElement>) {
    const { naturalHeight, naturalWidth } = event.currentTarget
    const size = { height: naturalHeight, width: naturalWidth }
    setNatural(size)
    // Start from a 90%-of-image centred selection at the current aspect.
    const initial = centeredCrop(aspect, size)
    setCrop(initial)
    setCompletedCrop(initial)
  }

  function setAspectAndRecenter(next: number | undefined) {
    setAspect(next)
    if (!natural) return
    const recentred = centeredCrop(next, natural)
    setCrop(recentred)
    setCompletedCrop(recentred)
  }

  function zoomOut() {
    setDisplayZoom((z) => (z === 'fit' ? 0.75 : Math.max(0.25, +(z - 0.25).toFixed(2))))
  }

  function zoomIn() {
    setDisplayZoom((z) => (z === 'fit' ? 1.25 : Math.min(4, +(z + 0.25).toFixed(2))))
  }

  /** Bakes a rotation/flip into the working image so the crop UI stays upright. */
  async function applyTransform(options: Parameters<typeof transformImage>[0]) {
    if (!src) return
    setBusy(true)
    try {
      const blob = await transformImage(options)
      replaceSrc(URL.createObjectURL(blob))
      clearResult()
      setNatural(null)
      setCrop(undefined)
      setCompletedCrop(null)
      // Cuts are fractions of the old orientation; they'd land in the wrong place.
      resetCuts()
    } catch (err) {
      console.error(err)
      toast.error(err instanceof Error ? err.message : 'Transform failed.')
    } finally {
      setBusy(false)
    }
  }

  const maxEdgeValue =
    typeof maxEdge === 'number' && maxEdge >= MIN_MAX_EDGE ? maxEdge : undefined

  /** Source region in natural pixels — the whole image, or the crop selection. */
  const sourceRegion = useMemo<PixelArea | null>(() => {
    if (!natural || region === 'slice') return null
    if (region === 'full') {
      return { height: natural.height, width: natural.width, x: 0, y: 0 }
    }
    if (!completedCrop || completedCrop.width <= 0 || completedCrop.height <= 0) {
      return null
    }
    // Percentages rather than displayed pixels, so the selection survives a
    // change of display zoom.
    return {
      height: (completedCrop.height / 100) * natural.height,
      width: (completedCrop.width / 100) * natural.width,
      x: (completedCrop.x / 100) * natural.width,
      y: (completedCrop.y / 100) * natural.height,
    }
  }, [completedCrop, natural, region])

  const outputSize = sourceRegion ? computeOutputSize(sourceRegion, maxEdgeValue) : null

  /**
   * Identity of the pending export. Stamped onto the result so "is the preview
   * stale?" is derived rather than tracked with a separate loading flag.
   */
  const exportKey =
    src && sourceRegion
      ? [
          src,
          format,
          quality,
          maxEdgeValue ?? 0,
          Math.round(sourceRegion.x),
          Math.round(sourceRegion.y),
          Math.round(sourceRegion.width),
          Math.round(sourceRegion.height),
        ].join('|')
      : null
  const exporting =
    exportKey !== null && result?.key !== exportKey && failedKey !== exportKey

  // Re-export whenever the region or the encoding settings change.
  useEffect(() => {
    if (!src || !sourceRegion || !exportKey) return
    if (result?.key === exportKey || failedKey === exportKey) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const blob = await exportImage({
            format,
            imageSrc: src,
            maxEdge: maxEdgeValue,
            pixelCrop: sourceRegion,
            quality,
          })
          if (cancelled) return
          const size = computeOutputSize(sourceRegion, maxEdgeValue)
          if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current)
          const url = URL.createObjectURL(blob)
          resultUrlRef.current = url
          setResult({
            blob,
            height: size.height,
            key: exportKey,
            url,
            width: size.width,
          })
        } catch (err) {
          if (cancelled) return
          console.error(err)
          // Remember the failure so the preview doesn't sit on "encoding…".
          setFailedKey(exportKey)
          toast.error(err instanceof Error ? err.message : 'Export failed.')
        }
      })()
    }, EXPORT_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    exportKey,
    failedKey,
    format,
    maxEdgeValue,
    quality,
    result?.key,
    sourceRegion,
    src,
  ])

  /** Tile grid the cut lines produce, in natural pixels. */
  const grid = useMemo(
    () => (natural && region === 'slice' ? sliceGrid(cuts, natural) : null),
    [cuts, natural, region],
  )

  const sliceKey =
    src && grid
      ? [
          src,
          format,
          quality,
          maxEdgeValue ?? 0,
          grid.colWidths.join(','),
          grid.rowHeights.join(','),
        ].join('|')
      : null
  const slicing =
    sliceKey !== null && slices?.key !== sliceKey && sliceFailedKey !== sliceKey

  // Re-encode every tile whenever the cuts or the encoding settings change.
  useEffect(() => {
    if (!src || !grid || !sliceKey) return
    if (slices?.key === sliceKey || sliceFailedKey === sliceKey) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const blobs = await exportRegions({
            format,
            imageSrc: src,
            maxEdge: maxEdgeValue,
            quality,
            regions: grid.tiles.map((t) => t.area),
          })
          if (cancelled) return
          sliceUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
          const tiles = grid.tiles.map((tile, i) => {
            const size = computeOutputSize(tile.area, maxEdgeValue)
            return {
              blob: blobs[i],
              height: size.height,
              label: tileLabel(tile, grid),
              url: URL.createObjectURL(blobs[i]),
              width: size.width,
            }
          })
          sliceUrlsRef.current = tiles.map((t) => t.url)
          setSlices({ key: sliceKey, tiles })
        } catch (err) {
          if (cancelled) return
          console.error(err)
          setSliceFailedKey(sliceKey)
          toast.error(err instanceof Error ? err.message : 'Slicing failed.')
        }
      })()
    }, EXPORT_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [format, grid, maxEdgeValue, quality, sliceFailedKey, sliceKey, slices?.key, src])

  /** Tiles matching the current cuts; null while they're being re-encoded. */
  const currentTiles = slices && slices.key === sliceKey ? slices.tiles : null
  const slicesBytes = currentTiles?.reduce((sum, t) => sum + t.blob.size, 0) ?? 0
  const sliceMeta = slicing
    ? 'encoding…'
    : currentTiles
      ? `${currentTiles.length} tile${currentTiles.length === 1 ? '' : 's'} · ${formatBytes(slicesBytes)}`
      : 'export failed'

  function saveBlob(href: string, name: string) {
    const a = document.createElement('a')
    a.href = href
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  function tileFileName(tile: SliceTileResult) {
    return `${fileName}-${tile.label}.${extensionFor(format)}`
  }

  async function downloadSlices() {
    if (!currentTiles) return
    if (currentTiles.length === 1) {
      saveBlob(currentTiles[0].url, tileFileName(currentTiles[0]))
      return
    }
    setBusy(true)
    try {
      const entries: Record<string, [Uint8Array, { level: 0 }]> = {}
      for (const tile of currentTiles) {
        // Already-compressed image data; deflating it again only costs time.
        entries[tileFileName(tile)] = [
          new Uint8Array(await tile.blob.arrayBuffer()),
          { level: 0 },
        ]
      }
      const zip = zipSync(entries)
      const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }))
      saveBlob(url, `${fileName}-slices.zip`)
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      console.error(err)
      toast.error(err instanceof Error ? err.message : 'Could not build the zip.')
    } finally {
      setBusy(false)
    }
  }

  function download() {
    if (region === 'slice') {
      void downloadSlices()
      return
    }
    if (!result) return
    saveBlob(
      result.url,
      `${fileName}${region === 'crop' ? '-cropped' : ''}.${extensionFor(format)}`,
    )
  }

  if (!src) {
    return (
      <ToolShell
        title="Image Studio"
        hint="Crop or take the whole frame, rotate, resize and re-encode — all locally."
      >
        <FilePicker
          accept={{ 'image/*': [] }}
          icon={ImageIcon}
          label="Drop an image, or click to choose"
          hint="JPEG, PNG, WebP, GIF, SVG, etc."
          onFile={handleFile}
        />
      </ToolShell>
    )
  }

  const isFit = displayZoom === 'fit'
  // react-image-crop's inner wrapper uses `max-height: inherit`, so in crop mode
  // the cap has to sit on the ReactCrop wrapper rather than the img.
  const cropWrapperStyle = isFit ? { maxHeight: '52vh' } : undefined
  const imgStyle =
    !isFit && natural
      ? {
          height: natural.height * displayZoom,
          maxHeight: 'none',
          maxWidth: 'none',
          width: natural.width * displayZoom,
        }
      : undefined

  const image = (
    <img
      ref={imgRef}
      src={src}
      alt=""
      onLoad={onImageLoad}
      style={imgStyle}
      className={cn(
        'block select-none',
        isFit && region !== 'crop' && 'max-h-[52vh] max-w-full',
      )}
    />
  )

  const sizeDeltaPct =
    result && originalSize > 0
      ? ((result.blob.size - originalSize) / originalSize) * 100
      : null

  const previews: GalleryItem[] = [
    {
      meta: natural ? `${natural.width} × ${natural.height}` : undefined,
      src,
      title: 'Source',
    },
    {
      meta: exporting
        ? 'encoding…'
        : result
          ? `${result.width} × ${result.height} · ${formatBytes(result.blob.size)}${
              sizeDeltaPct === null
                ? ''
                : ` (${sizeDeltaPct > 0 ? '+' : ''}${sizeDeltaPct.toFixed(1)}% vs original)`
            }`
          : sourceRegion
            ? 'export failed'
            : 'select a region to preview',
      src: result?.url ?? null,
      title: 'Result',
    },
  ]

  return (
    <ToolShell title="Image Studio">
      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div className="flex max-h-[56vh] items-center justify-center overflow-auto rounded-lg border bg-muted p-2">
          {region === 'crop' ? (
            <ReactCrop
              crop={crop}
              onChange={(_, percentCrop) => setCrop(percentCrop)}
              onComplete={(_, percentCrop) => setCompletedCrop(percentCrop)}
              aspect={aspect}
              ruleOfThirds
              keepSelection
              disabled={busy}
              style={cropWrapperStyle}
            >
              {image}
            </ReactCrop>
          ) : region === 'slice' && natural ? (
            <div className="relative inline-block">
              {image}
              <SliceOverlay
                cuts={cuts}
                natural={natural}
                disabled={busy}
                selectedId={selectedCutId}
                onSelect={setSelectedCutId}
                onChange={setCuts}
              />
            </div>
          ) : (
            image
          )}
        </div>

        <div className="flex flex-col gap-4">
          <FieldGroup label="Region">
            <div className="flex gap-1">
              <Button
                size="sm"
                variant={region === 'crop' ? 'default' : 'outline'}
                onClick={() => setRegion('crop')}
              >
                Crop selection
              </Button>
              <Button
                size="sm"
                variant={region === 'full' ? 'default' : 'outline'}
                onClick={() => setRegion('full')}
                title="Export the whole image — no cropping"
              >
                Entire image
              </Button>
              <Button
                size="sm"
                variant={region === 'slice' ? 'default' : 'outline'}
                onClick={() => setRegion('slice')}
                title="Cut the image into several tiles along cut lines"
              >
                Slice
              </Button>
            </div>
          </FieldGroup>

          {region === 'slice' && natural ? (
            <SliceControls
              cuts={cuts}
              natural={natural}
              gridCols={gridCols}
              gridRows={gridRows}
              selectedId={selectedCutId}
              onGridCols={setGridCols}
              onGridRows={setGridRows}
              onApplyGrid={applyEvenGrid}
              onAdd={addCut}
              onClear={resetCuts}
              onRemove={removeCut}
              onSelect={setSelectedCutId}
              onSetPx={setCutPx}
            />
          ) : null}

          {region === 'crop' ? (
            <FieldGroup label="Aspect">
              <div className="flex flex-wrap gap-1">
                {ASPECTS.map((a) => (
                  <Button
                    key={a.label}
                    size="sm"
                    variant={aspect === a.value ? 'default' : 'outline'}
                    onClick={() => setAspectAndRecenter(a.value)}
                  >
                    {a.label}
                  </Button>
                ))}
              </div>
            </FieldGroup>
          ) : null}

          <FieldGroup label="Rotate / Flip">
            <div className="flex gap-1">
              <Button
                size="sm"
                variant="outline"
                onClick={() => applyTransform({ imageSrc: src, rotation: 90 })}
                disabled={busy}
                title="Rotate 90° clockwise"
              >
                <RotateCw /> 90°
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  applyTransform({
                    flip: { horizontal: true, vertical: false },
                    imageSrc: src,
                  })
                }
                disabled={busy}
                title="Flip horizontally"
              >
                <FlipHorizontal /> H
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  applyTransform({
                    flip: { horizontal: false, vertical: true },
                    imageSrc: src,
                  })
                }
                disabled={busy}
                title="Flip vertically"
              >
                <FlipHorizontal className="rotate-90" /> V
              </Button>
            </div>
          </FieldGroup>

          <FieldGroup
            label={`View · ${isFit ? 'Fit' : `${Math.round(displayZoom * 100)}%`}`}
          >
            <div className="flex gap-1">
              <Button
                size="sm"
                variant={isFit ? 'default' : 'outline'}
                onClick={() => setDisplayZoom('fit')}
                title="Fit image in view"
              >
                <Maximize2 /> Fit
              </Button>
              <Button
                size="icon"
                variant="outline"
                onClick={zoomOut}
                disabled={!isFit && displayZoom <= 0.25}
                title="Zoom out"
              >
                <ZoomOut />
              </Button>
              <Button
                size="icon"
                variant="outline"
                onClick={zoomIn}
                disabled={!isFit && displayZoom >= 4}
                title="Zoom in"
              >
                <ZoomIn />
              </Button>
            </div>
          </FieldGroup>

          <Field label="Output format">
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as OutputFormat)}
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            >
              {FORMATS.map((f) => (
                <option key={f} value={f}>
                  {f.replace('image/', '').toUpperCase()}
                </option>
              ))}
            </select>
          </Field>

          {format !== 'image/png' ? (
            <Field label={`Quality · ${Math.round(quality * 100)}%`}>
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.01}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="w-full"
              />
            </Field>
          ) : null}

          <Field label="Resize (max edge, px)">
            <input
              type="number"
              min={MIN_MAX_EDGE}
              step={1}
              placeholder="Original size"
              value={maxEdge}
              onChange={(e) => {
                const v = e.target.value
                setMaxEdge(v === '' ? '' : Number(v))
              }}
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            />
          </Field>

          <p className="text-xs text-muted-foreground">
            {grid ? (
              <>
                Output:{' '}
                <span className="font-mono">
                  {grid.tiles.length} tile{grid.tiles.length === 1 ? '' : 's'} (
                  {grid.colWidths.length} × {grid.rowHeights.length})
                </span>
                {slicing ? ' · encoding…' : null}
              </>
            ) : outputSize ? (
              <>
                Output:{' '}
                <span className="font-mono">
                  {outputSize.width} × {outputSize.height} px
                </span>
                {exporting ? ' · encoding…' : null}
              </>
            ) : (
              'Drag a selection to enable export.'
            )}
          </p>

          <div className="mt-auto flex flex-col gap-2">
            {region === 'slice' ? (
              <Button onClick={download} disabled={!currentTiles || busy}>
                <Download />{' '}
                {currentTiles && currentTiles.length > 1
                  ? `Download ${currentTiles.length} tiles (.zip) · ${formatBytes(slicesBytes)}`
                  : `Download ${currentTiles ? formatBytes(slicesBytes) : ''}`}
              </Button>
            ) : (
              <Button onClick={download} disabled={!result || busy}>
                <Download /> Download {result ? formatBytes(result.blob.size) : ''}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                replaceSrc(null)
                clearResult()
                setNatural(null)
                setCompletedCrop(null)
                resetCuts()
              }}
            >
              Load another image
            </Button>
          </div>
        </div>
      </div>

      <div className="mt-6">
        <h2 className="mb-2 text-sm font-medium">Preview</h2>
        {grid && sliceExpanded ? (
          <>
            {/* Source stays a small thumbnail; the result gets the full width. */}
            <ImagePreviewStrip items={[previews[0]]} />
            <div className="mt-4 mb-2 flex items-center gap-2">
              <span className="text-xs font-medium">Result</span>
              <span className="truncate text-xs text-muted-foreground">{sliceMeta}</span>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => setSliceExpanded(false)}
                title="Back to the side-by-side preview"
              >
                <Minimize2 /> Collapse
              </Button>
            </div>
            <SliceResultGrid
              grid={grid}
              gap={SLICE_PREVIEW_GAP}
              tiles={currentTiles}
              onDownload={(i) => {
                const tile = currentTiles?.[i]
                if (tile) saveBlob(tile.url, tileFileName(tile))
              }}
            />
            <p className="mt-2 text-xs text-muted-foreground">
              Tiles sit where they were cut from. Click one to open the zoomable gallery;
              hover for its own download button.
            </p>
          </>
        ) : grid ? (
          <>
            <ImagePreviewStrip
              items={[previews[0]]}
              extra={
                <SliceResultThumb
                  grid={grid}
                  tiles={currentTiles}
                  meta={sliceMeta}
                  onExpand={() => setSliceExpanded(true)}
                />
              }
            />
            <p className="mt-2 text-xs text-muted-foreground">
              Click the result to expand the tiles into a large grid.
            </p>
          </>
        ) : (
          <>
            <ImagePreviewStrip items={previews} />
            <p className="mt-2 text-xs text-muted-foreground">
              Click a preview to open the zoomable gallery — drag to pan, pinch or
              ctrl/⌘-scroll to zoom.
            </p>
          </>
        )}
      </div>
    </ToolShell>
  )
}

interface SliceControlsProps {
  cuts: Cuts
  gridCols: number
  gridRows: number
  natural: Natural
  onAdd: (axis: CutAxis) => void
  onApplyGrid: () => void
  onClear: () => void
  onGridCols: (n: number) => void
  onGridRows: (n: number) => void
  onRemove: (axis: CutAxis, id: string) => void
  onSelect: (id: null | string) => void
  onSetPx: (axis: CutAxis, id: string, px: number) => void
  selectedId: null | string
}

/** Side-panel half of the slicer: even-grid preset plus per-line coordinates. */
function SliceControls({
  cuts,
  gridCols,
  gridRows,
  natural,
  onAdd,
  onApplyGrid,
  onClear,
  onGridCols,
  onGridRows,
  onRemove,
  onSelect,
  onSetPx,
  selectedId,
}: SliceControlsProps) {
  const clampCount = (v: string) => Math.min(50, Math.max(1, Math.floor(Number(v) || 1)))

  function renderAxis(axis: CutAxis) {
    const size = axis === 'x' ? natural.width : natural.height
    const lines = [...cuts[axis]].sort((a, b) => a.pos - b.pos)
    if (lines.length === 0) return null
    return (
      <div className="flex flex-col gap-1">
        {lines.map((line, i) => (
          <div
            key={line.id}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-1 py-0.5',
              line.id === selectedId && 'bg-sky-500/10 ring-1 ring-sky-500/40',
            )}
          >
            <span className="w-7 font-mono text-xs text-muted-foreground">
              {axis}
              {i + 1}
            </span>
            <input
              type="number"
              min={0}
              max={size}
              step={1}
              aria-label={`${axis === 'x' ? 'Vertical' : 'Horizontal'} cut ${i + 1}, px`}
              value={Math.round(line.pos * size)}
              onFocus={() => onSelect(line.id)}
              onChange={(e) => onSetPx(axis, line.id, Number(e.target.value))}
              className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
            />
            <span className="text-xs text-muted-foreground">/ {size}</span>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              onClick={() => onRemove(axis, line.id)}
              title="Remove this cut"
              aria-label={`Remove ${axis}${i + 1}`}
            >
              <X />
            </Button>
          </div>
        ))}
      </div>
    )
  }

  return (
    <>
      <FieldGroup label="Even grid">
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={1}
            max={50}
            value={gridCols}
            aria-label="Columns"
            title="Columns"
            onChange={(e) => onGridCols(clampCount(e.target.value))}
            className="h-8 w-14 rounded-md border bg-background px-2 text-sm"
          />
          <span className="text-muted-foreground">cols ×</span>
          <input
            type="number"
            min={1}
            max={50}
            value={gridRows}
            aria-label="Rows"
            title="Rows"
            onChange={(e) => onGridRows(clampCount(e.target.value))}
            className="h-8 w-14 rounded-md border bg-background px-2 text-sm"
          />
          <span className="text-muted-foreground">rows</span>
          <Button
            size="sm"
            variant="outline"
            onClick={onApplyGrid}
            title="Replace all cuts"
          >
            <Grid3x3 /> Apply
          </Button>
        </div>
      </FieldGroup>

      <FieldGroup label="Cut lines">
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={() => onAdd('x')}>
            <Plus /> Vertical
          </Button>
          <Button size="sm" variant="outline" onClick={() => onAdd('y')}>
            <Plus /> Horizontal
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onClear}
            disabled={cuts.x.length + cuts.y.length === 0}
            title="Remove every cut"
          >
            <Trash2 /> Clear
          </Button>
        </div>
        {renderAxis('x')}
        {renderAxis('y')}
        <p className="text-xs text-muted-foreground">
          Drag lines on the image. Double-click adds a vertical cut, Shift + double-click
          a horizontal one. Arrow keys nudge the selected line (Shift ×10); Delete removes
          it.
        </p>
      </FieldGroup>
    </>
  )
}

function centeredCrop(aspect: number | undefined, size: Natural): PercentCrop {
  return centerCrop(
    makeAspectCrop(
      { unit: '%', width: 90 },
      aspect ?? size.width / size.height,
      size.width,
      size.height,
    ),
    size.width,
    size.height,
  )
}

/** For a single form control — the `<label>` names it. */
function Field({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

/**
 * For a row of buttons. Deliberately not a `<label>`: wrapping several buttons
 * in one would make the group's text the accessible name of every button in it
 * ("Region Crop selection Entire image"), so each button's own name is lost.
 */
function FieldGroup({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

function ToolShell({
  children,
  hint,
  title,
}: {
  children: React.ReactNode
  hint?: string
  title: string
}) {
  return (
    <div className="mx-auto max-w-5xl px-4 py-6">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </div>
  )
}
