import { useRef } from 'react'

import { type CutAxis, cutId, type CutLine, type Cuts } from '@/lib/slices'
import { cn } from '@/lib/utils'

interface SliceOverlayProps {
  cuts: Cuts
  disabled?: boolean
  natural: { height: number; width: number }
  onChange: (cuts: Cuts) => void
  onSelect: (id: null | string) => void
  selectedId: null | string
}

/**
 * Draggable cut lines laid over the image. Positions are fractions of the
 * image, snapped to whole natural pixels, so they survive display zoom.
 * Double-click adds a vertical line (Shift: horizontal); a focused line
 * moves with the arrow keys and is removed with Delete/Backspace.
 */
export function SliceOverlay({
  cuts,
  disabled,
  natural,
  onChange,
  onSelect,
  selectedId,
}: SliceOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ axis: CutAxis; id: string } | null>(null)

  function sizeOf(axis: CutAxis) {
    return axis === 'x' ? natural.width : natural.height
  }

  /** Pointer position as a whole-pixel-snapped fraction along `axis`. */
  function fractionAt(axis: CutAxis, clientX: number, clientY: number) {
    const rect = surfaceRef.current?.getBoundingClientRect()
    if (!rect) return null
    const raw =
      axis === 'x'
        ? (clientX - rect.left) / rect.width
        : (clientY - rect.top) / rect.height
    const size = sizeOf(axis)
    return Math.round(Math.min(1, Math.max(0, raw)) * size) / size
  }

  function moveLine(axis: CutAxis, id: string, pos: number) {
    onChange({
      ...cuts,
      [axis]: cuts[axis].map((l) => (l.id === id ? { ...l, pos } : l)),
    })
  }

  function removeLine(axis: CutAxis, id: string) {
    onChange({ ...cuts, [axis]: cuts[axis].filter((l) => l.id !== id) })
    onSelect(null)
  }

  function onDoubleClick(event: React.MouseEvent) {
    if (disabled || event.target !== surfaceRef.current) return
    const axis: CutAxis = event.shiftKey ? 'y' : 'x'
    const pos = fractionAt(axis, event.clientX, event.clientY)
    if (pos === null || pos <= 0 || pos >= 1) return
    const line = { id: cutId(), pos }
    onChange({ ...cuts, [axis]: [...cuts[axis], line] })
    onSelect(line.id)
  }

  function renderLine(axis: CutAxis, line: CutLine) {
    const selected = line.id === selectedId
    const size = sizeOf(axis)
    const px = Math.round(line.pos * size)
    const vertical = axis === 'x'
    return (
      <div
        key={line.id}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={vertical ? 'Vertical cut line' : 'Horizontal cut line'}
        aria-orientation={vertical ? 'horizontal' : 'vertical'}
        aria-valuemin={0}
        aria-valuemax={size}
        aria-valuenow={px}
        aria-valuetext={`${px} px`}
        title={`${vertical ? 'x' : 'y'} = ${px}px — drag to move, Delete to remove`}
        onFocus={() => onSelect(line.id)}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          event.currentTarget.focus()
          dragRef.current = { axis, id: line.id }
          onSelect(line.id)
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current
          if (!drag || drag.id !== line.id) return
          const pos = fractionAt(axis, event.clientX, event.clientY)
          if (pos !== null) moveLine(axis, line.id, pos)
        }}
        onPointerUp={() => {
          dragRef.current = null
        }}
        onPointerCancel={() => {
          dragRef.current = null
        }}
        onKeyDown={(event) => {
          if (disabled) return
          if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault()
            removeLine(axis, line.id)
            return
          }
          const back = vertical ? 'ArrowLeft' : 'ArrowUp'
          const forward = vertical ? 'ArrowRight' : 'ArrowDown'
          if (event.key !== back && event.key !== forward) return
          event.preventDefault()
          const step = (event.shiftKey ? 10 : 1) * (event.key === back ? -1 : 1)
          const next = Math.min(size, Math.max(0, px + step))
          moveLine(axis, line.id, next / size)
        }}
        style={vertical ? { left: `${line.pos * 100}%` } : { top: `${line.pos * 100}%` }}
        className={cn(
          'group absolute flex touch-none items-center justify-center outline-none',
          vertical
            ? 'top-0 bottom-0 w-4 -translate-x-1/2 cursor-col-resize'
            : 'right-0 left-0 h-4 -translate-y-1/2 cursor-row-resize',
        )}
      >
        <span
          className={cn(
            'pointer-events-none shadow-[0_0_0_1px_rgba(255,255,255,0.9),0_0_0_2px_rgba(0,0,0,0.3)] transition-colors',
            vertical ? 'h-full' : 'w-full',
            selected
              ? cn('bg-sky-500', vertical ? 'w-0.5' : 'h-0.5')
              : cn('bg-sky-500 group-hover:bg-sky-400', vertical ? 'w-px' : 'h-px'),
          )}
        />
        <span
          className={cn(
            'pointer-events-none absolute rounded bg-sky-600 px-1 py-0.5 font-mono text-[10px] leading-none whitespace-nowrap text-white',
            vertical ? 'top-1' : 'left-1',
            selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        >
          {vertical ? 'x' : 'y'} {px}
        </span>
      </div>
    )
  }

  return (
    <div
      ref={surfaceRef}
      onDoubleClick={onDoubleClick}
      onPointerDown={(event) => {
        if (event.target === surfaceRef.current) onSelect(null)
      }}
      className="absolute inset-0 select-none"
    >
      {cuts.x.map((line) => renderLine('x', line))}
      {cuts.y.map((line) => renderLine('y', line))}
    </div>
  )
}
