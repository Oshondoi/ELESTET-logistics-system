import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const TIP_Z = 20000
const TIP_GAP = 6
const TIP_PAD = 8
const TIP_MAX_W = 288

interface InfoMarkProps {
  active?: boolean
  children?: ReactNode
  before?: ReactNode
  beside?: ReactNode
  markClassName?: string
  tipClassName?: string
}

function placeTip(anchor: DOMRect, tip: DOMRect | null) {
  const width = Math.min(tip?.width || TIP_MAX_W, window.innerWidth - TIP_PAD * 2)
  const height = tip?.height || 40
  let left = anchor.left
  let top = anchor.bottom + TIP_GAP
  if (left + width > window.innerWidth - TIP_PAD) left = Math.max(TIP_PAD, window.innerWidth - width - TIP_PAD)
  if (top + height > window.innerHeight - TIP_PAD) top = Math.max(TIP_PAD, anchor.top - height - TIP_GAP)
  return { left, top, width }
}

export const InfoMark = ({ active = false, children, before, beside, markClassName, tipClassName }: InfoMarkProps) => {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [box, setBox] = useState<{ left: number; top: number; width: number } | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect()
      if (!anchor) return
      const next = placeTip(anchor, tipRef.current?.getBoundingClientRect() ?? null)
      setBox((prev) => prev && prev.left === next.left && prev.top === next.top && prev.width === next.width ? prev : next)
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, children])

  if (!active) {
    return <span className="elestet-info is-off">i</span>
  }

  return (
    <span
      ref={anchorRef}
      className="inline-flex shrink-0 items-center gap-1"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { setOpen(false); setBox(null) }}
    >
      {before}
      <span className={markClassName ?? 'elestet-info'}>i</span>
      {beside}
      {open && children ? createPortal(
        <span
          ref={tipRef}
          className={tipClassName ?? 'pointer-events-none fixed rounded border border-slate-200 bg-white px-2 py-1 text-left text-sm font-bold leading-5 text-slate-600 shadow-sm'}
          style={{
            left: box?.left ?? 0,
            top: box?.top ?? 0,
            maxWidth: box?.width ?? TIP_MAX_W,
            zIndex: TIP_Z,
            visibility: box ? 'visible' : 'hidden',
          }}
        >
          {children}
        </span>,
        document.body,
      ) : null}
    </span>
  )
}
