import { saveAs } from 'file-saver'
import { getMedia } from '../storage/mediaStorage'
import {
  APPLICATION_NAME,
  DOCUMENT_PATH,
  FORMAT_ID,
  FORMAT_VERSION,
  MANIFEST_PATH,
  MIME_RE,
  assetId as makeAssetId,
  assetKind,
  assetPath,
  fail,
  presentFileName,
  renameKey,
  throttleProgress,
} from './presentFormat'

const defaultMedia = { get: getMedia }

/**
 * Package the current project into a single `.present` file (a ZIP archive).
 *
 *  - The WHOLE document is deep-copied verbatim (so every current and future
 *    property — locks, rotation, loop, graph data, connections… — is included).
 *  - The only rewrite is `content.mediaId` (a browser-specific IndexedDB key)
 *    -> `content.assetId` (a stable id inside the package); the actual bytes go
 *    into `assets/` as real binary files, never as Base64 in JSON.
 *  - A media file referenced by several boxes is stored once.
 *
 * @returns {{ blob: Blob, filename: string, warnings: string[], stats: object }}
 */
export async function exportProject({ doc, canvasZoom = 100, theme = 'light', onProgress, media = defaultMedia, now = () => new Date() }) {
  const report = throttleProgress(onProgress)

  if (!doc || !Array.isArray(doc.boxes)) {
    throw fail('invalid-document', 'The current project couldn’t be read, so it can’t be exported.')
  }

  report('collect', 3, 'Collecting project data…')
  const documentClone = JSON.parse(JSON.stringify(doc))

  // ---- find every media reference (any box whose content carries a mediaId) -----------------
  const refs = []
  for (const box of documentClone.boxes) {
    const content = box && box.content
    if (content && typeof content === 'object' && typeof content.mediaId === 'string' && content.mediaId) refs.push(content)
  }
  const uniqueIds = [...new Set(refs.map((c) => c.mediaId))]

  // ---- read the binary media out of IndexedDB ------------------------------------------------
  const byMediaId = new Map()
  const missing = new Set()
  let counter = 0
  for (let i = 0; i < uniqueIds.length; i++) {
    report('media', 5 + (40 * i) / Math.max(1, uniqueIds.length), `Reading media ${i + 1} of ${uniqueIds.length}…`)
    const mediaId = uniqueIds[i]
    let record = null
    try {
      record = await media.get(mediaId)
    } catch (err) {
      console.warn('Could not read media', mediaId, err)
    }
    if (!record || !record.blob) {
      missing.add(mediaId)
      continue
    }
    counter += 1
    const rawMime = String(record.mimeType || record.blob.type || '').toLowerCase()
    const mimeType = MIME_RE.test(rawMime) ? rawMime : 'application/octet-stream'
    byMediaId.set(mediaId, { id: makeAssetId(counter), blob: record.blob, mimeType, size: record.blob.size, name: null })
  }

  // ---- swap browser-specific ids for package asset ids ----------------------------------------
  let skipped = 0
  for (const content of refs) {
    const info = byMediaId.get(content.mediaId)
    if (info) {
      if (!info.name && typeof content.name === 'string' && content.name) info.name = content.name
      renameKey(content, 'mediaId', 'assetId', info.id)
    } else {
      content.mediaId = null // the file no longer exists locally; don't export a dangling reference
      skipped += 1
    }
  }
  const warnings = []
  if (skipped) warnings.push(`${skipped} media reference${skipped === 1 ? ' was' : 's were'} skipped because the file was no longer available in this browser.`)

  // ---- manifest + document ------------------------------------------------------------------------
  const assets = [...byMediaId.values()].map((a) => ({
    id: a.id,
    path: assetPath(a.id, a.mimeType),
    mimeType: a.mimeType,
    size: a.size,
    kind: assetKind(a.mimeType),
    ...(a.name ? { name: a.name.slice(0, 255) } : {}),
  }))
  const manifest = {
    format: FORMAT_ID,
    formatVersion: FORMAT_VERSION,
    application: APPLICATION_NAME,
    createdAt: now().toISOString(),
    documentId: documentClone.id,
    documentName: documentClone.name,
    contents: {
      boxes: documentClone.boxes.length,
      connections: Array.isArray(documentClone.connections) ? documentClone.connections.length : 0,
      assets: assets.length,
    },
    assets,
  }
  const documentJson = {
    document: documentClone,
    view: { canvasZoom },
    appearance: { theme },
  }

  // ---- ZIP (lazy-loaded so the library only downloads when it is needed) -----------------------------
  report('package', 50, 'Packaging…')
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  zip.file(MANIFEST_PATH, JSON.stringify(manifest, null, 2))
  zip.file(DOCUMENT_PATH, JSON.stringify(documentJson, null, 2))
  const byId = new Map([...byMediaId.values()].map((a) => [a.id, a]))
  for (const asset of assets) {
    // Images/videos are already compressed; STORE keeps their original bytes and avoids wasted CPU.
    zip.file(asset.path, byId.get(asset.id).blob, { binary: true, compression: 'STORE' })
  }

  let blob
  try {
    blob = await zip.generateAsync(
      { type: 'blob', mimeType: 'application/octet-stream', compression: 'DEFLATE', compressionOptions: { level: 6 }, streamFiles: true },
      (meta) => report('package', 50 + meta.percent * 0.48, 'Compressing…')
    )
  } catch (err) {
    throw fail('export-failed', 'The project couldn’t be packaged. The browser may be out of memory — try again, or export a smaller project.', err)
  }

  report('done', 100, 'Done')
  return {
    blob,
    filename: presentFileName(doc.name),
    warnings,
    stats: { boxes: manifest.contents.boxes, connections: manifest.contents.connections, assets: assets.length, bytes: blob.size },
  }
}

/** Export and trigger the browser download (a single file). */
export async function exportAndDownload(options) {
  const result = await exportProject(options)
  saveAs(result.blob, result.filename)
  return result
}
