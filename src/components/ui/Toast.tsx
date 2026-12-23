import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { toUserMessage, USER_MESSAGE_DURATION } from '../../lib/userMessage'

export interface ToastItem {
  id: number
  message: string
  type: 'error' | 'success' | 'info'
}

let _addToast: ((msg: string, type?: ToastItem['type']) => void) | null = null

export function showToast(message: string, type: ToastItem['type'] = 'error') {
  _addToast?.(message, type)
}

export const ToastContainer = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([])

  useEffect(() => {
    _addToast = (message, type = 'error') => {
      const id = Date.now()
      setToasts((prev) => [{ id, message: toUserMessage(message, type), type }, ...prev])
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), USER_MESSAGE_DURATION[type])
    }
    return () => { _addToast = null }
  }, [])

  if (toasts.length === 0) return null

  return createPortal(
    <div className="fixed top-4 right-4 z-[9999] flex flex-col items-end gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`flex w-fit max-w-sm items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${
            t.type === 'error' ? 'border-red-200 bg-red-50 text-red-800' :
            t.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' :
            'border-slate-200 bg-slate-50 text-slate-700'
          }`}
        >
          {t.type === 'success' ? (
            <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20 6 9 17l-5-5" /></svg>
          ) : t.type === 'error' ? (
            <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-red-500" fill="none" stroke="currentColor" strokeWidth="2.5"><circle cx="12" cy="12" r="10" /><path d="M12 8v4m0 4h.01" /></svg>
          ) : null}
          <span className="min-w-0 flex-1 whitespace-pre-line break-words leading-snug">{t.message}</span>
          <button
            type="button"
            onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
            className="flex-shrink-0 opacity-70 transition hover:opacity-100"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  )
}
