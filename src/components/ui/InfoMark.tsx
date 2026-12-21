import type { ReactNode } from 'react'

interface InfoMarkProps {
  active?: boolean
  children?: ReactNode
}

export const InfoMark = ({ active = false, children }: InfoMarkProps) => {
  if (!active) {
    return <span className="elestet-info is-off">i</span>
  }

  return (
    <span className="group/info relative inline-flex shrink-0">
      <span className="elestet-info">i</span>
      {children ? (
        <span className="pointer-events-none absolute right-0 top-full z-50 mt-1 hidden whitespace-nowrap rounded border border-slate-200 bg-white px-2 py-1 text-left text-sm font-bold leading-5 text-slate-600 shadow-sm group-hover/info:block">
          {children}
        </span>
      ) : null}
    </span>
  )
}
