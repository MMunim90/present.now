import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, X } from 'lucide-react'
import { exportAndDownload } from '../../services/package/exportPresent'
import { getTheme } from '../../services/storage/settingsStorage'
import { useDocumentStore } from '../../store/DocumentContext'

/**
 * Export = save the whole project as ONE `.present` file.
 * Opening this dialog starts the export immediately (there is nothing to choose),
 * shows progress while it works, and closes itself once the browser download has
 * been triggered. Problems and warnings are shown instead of closing silently.
 */
export default function ExportDialog({ open, onClose, doc }) {
  const { canvasZoom } = useDocumentStore()
  const [phase, setPhase] = useState('working') // 'working' | 'done' | 'error'
  const [progress, setProgress] = useState({ percent: 0, message: 'Preparing your project…' })
  const [error, setError] = useState(null)
  const [warnings, setWarnings] = useState([])
  // Guards against starting twice (React StrictMode runs effects twice in development).
  const startedRef = useRef(false)

  const run = async () => {
    setPhase('working')
    setError(null)
    setWarnings([])
    setProgress({ percent: 0, message: 'Preparing your project…' })
    try {
      const result = await exportAndDownload({
        doc,
        canvasZoom,
        theme: getTheme(),
        onProgress: (p) => setProgress({ percent: Math.round(p.percent), message: p.message }),
      })
      if (result.warnings.length) {
        setWarnings(result.warnings)
        setPhase('done')
      } else {
        onClose()
      }
    } catch (err) {
      console.error('Export failed', err)
      setError(err?.userMessage || 'Export failed. Please try again.')
      setPhase('error')
    }
  }

  useEffect(() => {
    if (!open) {
      startedRef.current = false
      return
    }
    if (startedRef.current) return
    startedRef.current = true
    run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) return null

  const busy = phase === 'working'

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-gray-900/40 p-4 animate-fade-in backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-dialog-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div className="w-full max-w-sm rounded-2xl border border-gray-200 bg-white p-4 shadow-pop animate-scale-in dark:border-gray-700 dark:bg-gray-800">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="export-dialog-title" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
            Export project
          </h2>
          <button
            aria-label="Close export dialog"
            disabled={busy}
            onClick={onClose}
            className="rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-gray-700"
          >
            <X size={16} />
          </button>
        </div>

        {busy && (
          <div role="status" aria-live="polite">
            <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
              <Loader2 size={16} className="shrink-0 animate-spin text-accent-500" />
              <span className="min-w-0 truncate">{progress.message}</span>
              <span className="ml-auto shrink-0 text-xs tabular-nums text-gray-400">{progress.percent}%</span>
            </div>
            <div
              className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-700"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.percent}
            >
              <div className="h-full rounded-full bg-accent-500 transition-all" style={{ width: `${progress.percent}%` }} />
            </div>
            <p className="mt-3 text-xs text-gray-400">Saving everything — content, images, video and settings — into a single .present file.</p>
          </div>
        )}

        {phase === 'error' && (
          <div>
            <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 p-2.5 text-xs text-red-600 dark:bg-red-900/30 dark:text-red-300">
              <AlertCircle size={14} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={onClose}
                className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
              >
                Close
              </button>
              <button onClick={run} className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600">
                Try again
              </button>
            </div>
          </div>
        )}

        {phase === 'done' && (
          <div>
            <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
              <CheckCircle2 size={16} className="shrink-0 text-emerald-500" />
              Your project was downloaded.
            </div>
            <ul className="mt-3 list-disc space-y-1 rounded-lg bg-amber-50 p-2.5 pl-6 text-xs text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
            <div className="mt-4 flex justify-end">
              <button onClick={onClose} className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600">
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
