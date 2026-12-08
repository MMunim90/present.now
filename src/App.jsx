import React, { useState } from 'react'
import { DocumentProvider, useDocumentStore } from './store/DocumentContext'
import { useTheme } from './hooks/useTheme'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import Header from './components/layout/Header'
import Footer from './components/layout/Footer'
import Canvas from './components/canvas/Canvas'
import ConfirmDialog from './components/dialogs/ConfirmDialog'
import ExportDialog from './components/dialogs/ExportDialog'
import DocumentDialog from './components/dialogs/DocumentDialog'
import * as documentStorage from './services/storage/documentStorage'
import { importPresentFile } from './services/package/importPresent'

function AppShell() {
  const { theme, setTheme, toggleTheme } = useTheme()
  const {
    doc,
    selectedId,
    setSelectedId,
    expandedId,
    setExpandedId,
    selectedConnectionId,
    setSelectedConnectionId,
    deleteConnection,
    deleteBox,
    copyBox,
    deleteAllBoxes,
    undo,
    redo,
    newDocument,
    openDocument,
    setCanvasZoom,
  } = useDocumentStore()

  const [exportOpen, setExportOpen] = useState(false)
  const [documentsOpen, setDocumentsOpen] = useState(false)
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false)
  const [confirmNewDoc, setConfirmNewDoc] = useState(false)

  // Import a `.present` project as a NEW document, then open it like any other document.
  const handleImportProject = async (file, onProgress) => {
    // Validation and storage writes happen inside importPresentFile; a rejected file changes nothing.
    const result = await importPresentFile(file, { onProgress })
    // The editor autosaves ~500ms after the last change. Persist the current document as-is right
    // before switching away so its most recent edits can never be lost (same as pressing Ctrl+S).
    try {
      documentStorage.saveDocument(doc)
    } catch (err) {
      console.error(err)
    }
    openDocument(result.docId)
    setCanvasZoom(result.canvasZoom)
    if (result.theme) setTheme(result.theme)
    return result
  }

  useKeyboardShortcuts({
    onUndo: undo,
    onRedo: redo,
    onSave: () => {
      try {
        documentStorage.saveDocument({ ...doc, updatedAt: new Date().toISOString() })
      } catch (err) {
        console.error(err)
      }
    },
    onDeleteSelected: () => {
      if (selectedId) deleteBox(selectedId)
      else if (selectedConnectionId) deleteConnection(selectedConnectionId)
    },
    onCopySelected: () => selectedId && copyBox(selectedId),
    onDuplicateSelected: () => selectedId && copyBox(selectedId),
    onEscape: () => {
      if (expandedId) setExpandedId(null)
      else if (selectedId) setSelectedId(null)
      else if (selectedConnectionId) setSelectedConnectionId(null)
    },
    hasSelection: !!selectedId || !!selectedConnectionId,
  })

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
      <Header
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenExport={() => setExportOpen(true)}
        onOpenDocuments={() => setDocumentsOpen(true)}
        onRequestDeleteAll={() => setConfirmDeleteAll(true)}
        onRequestNewDocument={() => setConfirmNewDoc(true)}
      />

      <Canvas />

      <Footer />

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} doc={doc} />

      <DocumentDialog
        open={documentsOpen}
        onClose={() => setDocumentsOpen(false)}
        activeDocId={doc.id}
        onOpenDocument={(id) => {
          openDocument(id)
          setDocumentsOpen(false)
        }}
        onRenameDocument={(id, name) => documentStorage.renameDocument(id, name)}
        onNewDocument={() => {
          newDocument()
          setDocumentsOpen(false)
        }}
        onImportProject={handleImportProject}
      />

      <ConfirmDialog
        open={confirmDeleteAll}
        title="Delete all boxes?"
        description="This will remove all content from the current page. This action cannot be undone."
        confirmLabel="Delete All"
        onConfirm={() => {
          deleteAllBoxes()
          setConfirmDeleteAll(false)
        }}
        onCancel={() => setConfirmDeleteAll(false)}
      />

      <ConfirmDialog
        open={confirmNewDoc}
        title="Start a new document?"
        description="Your current document is already saved locally, so you can always come back to it from Recent Documents."
        confirmLabel="New Document"
        danger={false}
        onConfirm={() => {
          newDocument()
          setConfirmNewDoc(false)
        }}
        onCancel={() => setConfirmNewDoc(false)}
      />
    </div>
  )
}

export default function App() {
  return (
    <DocumentProvider>
      <AppShell />
    </DocumentProvider>
  )
}
