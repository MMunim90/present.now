import React, { useEffect, useRef, useState } from 'react'
import { X, FileStack, Pencil, Trash2, Check, FilePlus2, Upload, Loader2, AlertCircle } from 'lucide-react'
import { getDocumentIndex, deleteDocument as deleteDocFromStorage } from '../../services/storage/documentStorage'
import { formatRelativeTime } from '../../utils/formatting'
import ConfirmDialog from './ConfirmDialog'

export default function DocumentDialog({ open, onClose, activeDocId, onOpenDocument, onRenameDocument, onNewDocument, onImportProject }) {
  const [items, setItems] = useState([])
  const [renamingId, setRenamingId] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [pendingDeleteId, setPendingDeleteId] = useState(null)
  // Import of a `.present` project file
  const fileInputRef = useRef(null)
  const [importState, setImportState] = useState(null) // { message, percent } while importing
  const [importError, setImportError] = useState(null)
  const [importNotes, setImportNotes] = useState(null) // { name, warnings } after an import that had notes

  useEffect(() => {
    if (open) setItems(getDocumentIndex())
  }, [open])

  useEffect(() => {
    if (open) {
      setImportError(null)
      setImportNotes(null)
    }
  }, [open])

  if (!open) return null

  const refresh = () => setItems(getDocumentIndex())

  const importing = !!importState

  const handleImportFile = async (e) => {
    const file = e.target.files && e.target.files[0]
    e.target.value = '' // allow choosing the same file again
    if (!file) return
    setImportError(null)
    setImportNotes(null)
    setImportState({ message: 'Reading file…', percent: 0 })
    try {
      const result = await onImportProject(file, (p) => setImportState({ message: p.message, percent: Math.round(p.percent) }))
      setImportState(null)
      if (result.warnings && result.warnings.length) {
        setImportNotes({ name: result.name, warnings: result.warnings })
        refresh()
      } else {
        onClose()
      }
    } catch (err) {
      console.error('Import failed', err)
      setImportState(null)
      setImportError(err?.userMessage || 'The project couldn’t be imported. Nothing was changed.')
    }
  }

  const startRename = (item) => {
    setRenamingId(item.id)
    setRenameValue(item.name)
  }

  const commitRename = (id) => {
    const name = renameValue.trim() || 'Untitled'
    onRenameDocument(id, name)
    setRenamingId(null)
    refresh()
  }

  const confirmDelete = () => {
    if (!pendingDeleteId) return
    deleteDocFromStorage(pendingDeleteId)
    setPendingDeleteId(null)
    refresh()
    if (pendingDeleteId === activeDocId) {
      onNewDocument()
    }
  }

  return (
    <>
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center bg-gray-900/40 p-4 animate-fade-in backdrop-blur-[2px]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="documents-dialog-title"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !importing) onClose()
        }}
      >
        <div className="flex max-h-[80vh] w-full max-w-md flex-col rounded-2xl border border-gray-200 bg-white shadow-pop animate-scale-in dark:border-gray-700 dark:bg-gray-800">
          <div className="flex items-center justify-between border-b border-gray-100 p-4 dark:border-gray-700">
            <div className="flex items-center gap-2">
              <FileStack size={16} className="text-gray-400" />
              <h2 id="documents-dialog-title" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                Recent documents
              </h2>
            </div>
            <button
              aria-label="Close"
              onClick={onClose}
              disabled={importing}
              className="rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-gray-700"
            >
              <X size={16} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {items.length === 0 ? (
              <p className="p-4 text-center text-sm text-gray-400">No saved documents yet.</p>
            ) : (
              <ul className="space-y-1">
                {items.map((item) => (
                  <li
                    key={item.id}
                    className={`group flex items-center gap-2 rounded-xl p-2.5 transition-colors ${
                      item.id === activeDocId ? 'bg-accent-50 dark:bg-accent-900/20' : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'
                    }`}
                  >
                    {renamingId === item.id ? (
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && commitRename(item.id)}
                        onBlur={() => commitRename(item.id)}
                        aria-label="Document name"
                        className="min-w-0 flex-1 rounded-md border border-accent-300 bg-white px-2 py-1 text-sm outline-none dark:bg-gray-900 dark:text-gray-100"
                      />
                    ) : (
                      <button className="min-w-0 flex-1 text-left" onClick={() => onOpenDocument(item.id)}>
                        <p className="truncate text-sm font-medium text-gray-800 dark:text-gray-100">{item.name || 'Untitled'}</p>
                        <p className="text-xs text-gray-400">{formatRelativeTime(item.updatedAt)}</p>
                      </button>
                    )}

                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      {renamingId === item.id ? (
                        <button
                          onClick={() => commitRename(item.id)}
                          aria-label="Save name"
                          className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-accent-600 dark:hover:bg-gray-600"
                        >
                          <Check size={14} />
                        </button>
                      ) : (
                        <button
                          onClick={() => startRename(item)}
                          aria-label={`Rename ${item.name}`}
                          className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-600"
                        >
                          <Pencil size={14} />
                        </button>
                      )}
                      <button
                        onClick={() => setPendingDeleteId(item.id)}
                        aria-label={`Delete ${item.name}`}
                        className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/30"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2 border-t border-gray-100 p-3 dark:border-gray-700">
            {importing && (
              <div role="status" aria-live="polite" className="rounded-lg bg-gray-50 p-2.5 dark:bg-gray-900/40">
                <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                  <Loader2 size={14} className="shrink-0 animate-spin text-accent-500" />
                  <span className="min-w-0 truncate">{importState.message}</span>
                  <span className="ml-auto shrink-0 tabular-nums text-gray-400">{importState.percent}%</span>
                </div>
                <div
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={importState.percent}
                >
                  <div className="h-full rounded-full bg-accent-500 transition-all" style={{ width: `${importState.percent}%` }} />
                </div>
              </div>
            )}

            {importError && (
              <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 p-2.5 text-xs text-red-600 dark:bg-red-900/30 dark:text-red-300">
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span>{importError}</span>
              </div>
            )}

            {importNotes && (
              <div role="status" className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
                <p className="font-medium">“{importNotes.name}” was imported and opened.</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {importNotes.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept=".present"
              aria-label="Choose a .present project file to import"
              className="hidden"
              onChange={handleImportFile}
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={onNewDocument}
                disabled={importing}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 py-2.5 text-sm font-medium text-gray-500 hover:border-accent-400 hover:text-accent-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-gray-400"
              >
                <FilePlus2 size={15} /> New document
              </button>
              <button
                onClick={() => fileInputRef.current && fileInputRef.current.click()}
                disabled={importing}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 py-2.5 text-sm font-medium text-gray-500 hover:border-accent-400 hover:text-accent-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-gray-400"
              >
                <Upload size={15} /> Import project
              </button>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={!!pendingDeleteId}
        title="Delete this document?"
        description="This will permanently remove the document from local storage. This action cannot be undone."
        confirmLabel="Delete"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDeleteId(null)}
      />
    </>
  )
}
