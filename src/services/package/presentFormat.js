// Shared definitions for the `.present` project file format.
//
// A `.present` file is a ZIP archive with a custom extension:
//
//   manifest.json                       format id + version, app info, asset table
//   document.json                       { document, view, appearance }  (the whole project)
//   assets/images|videos|other/<id>.<ext>   the real binary media (never Base64-in-JSON)
//
// Documents refer to media through stable package asset ids (`content.assetId`);
// the browser-specific IndexedDB ids (`content.mediaId`) never leave the browser.

export const FORMAT_ID = 'present-now'
export const APPLICATION_NAME = 'Present.now'
export const FILE_EXTENSION = '.present'

/** Version written by this build. Bump when the package layout changes, and add a migration. */
export const FORMAT_VERSION = 1
/** Oldest version this build can still read (older ones are upgraded by migrations.js). */
export const MIN_SUPPORTED_VERSION = 1

export const MANIFEST_PATH = 'manifest.json'
export const DOCUMENT_PATH = 'document.json'

// Defensive limits for untrusted files (also protects the browser from zip bombs).
export const LIMITS = {
  maxPackageBytes: 1024 * 1024 * 1024, // 1 GB
  maxJsonBytes: 50 * 1024 * 1024, // manifest.json / document.json
  maxAssetBytes: 250 * 1024 * 1024, // one media file
  maxTotalAssetBytes: 1024 * 1024 * 1024,
  maxAssets: 2000,
  maxBoxes: 5000,
  maxConnections: 20000,
  maxDepth: 40,
  maxArrayLength: 200000,
  maxNameLength: 200,
}

export class PresentFormatError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'PresentFormatError'
    this.code = code
    this.details = details
    // Every message in this module is written for end users.
    this.userMessage = message
  }
}

export const fail = (code, message, details) => new PresentFormatError(code, message, details)

// ---- media types -------------------------------------------------------------
const MIME_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
}

export const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i
export const ASSET_ID_RE = /^asset-\d{4,6}$/
export const ASSET_PATH_RE = /^assets\/(images|videos|other)\/[A-Za-z0-9._-]{1,128}$/

export function assetFolder(mimeType) {
  const m = String(mimeType || '').toLowerCase()
  if (m.startsWith('image/')) return 'images'
  if (m.startsWith('video/')) return 'videos'
  return 'other'
}

export function assetKind(mimeType) {
  const f = assetFolder(mimeType)
  return f === 'images' ? 'image' : f === 'videos' ? 'video' : 'other'
}

export function assetId(n) {
  return `asset-${String(n).padStart(4, '0')}`
}

export function assetPath(id, mimeType) {
  const ext = MIME_EXTENSIONS[String(mimeType || '').toLowerCase()] || 'bin'
  return `assets/${assetFolder(mimeType)}/${id}.${ext}`
}

// ---- names -------------------------------------------------------------------
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * Turn a document name into a safe download filename (without extension).
 * Only affects the file name — the document's own name is never modified.
 * Unicode letters (e.g. Bangla, Arabic, CJK) are kept; characters that are
 * illegal on Windows/macOS/Linux, control and bidi-override characters are removed.
 */
export function sanitizeFileName(name, fallback = 'Untitled') {
  let s = String(name ?? '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^[.\-_]+|[.\-_]+$/g, '')
  s = Array.from(s).slice(0, 100).join('')
  s = s.replace(/^[.\-_]+|[.\-_]+$/g, '')
  if (!s) return fallback
  if (RESERVED_NAMES.test(s.split('.')[0])) s = `_${s}`
  return s
}

export function presentFileName(documentName) {
  return `${sanitizeFileName(documentName)}${FILE_EXTENSION}`
}

/** "Report" -> "Report (2)" -> "Report (3)" … so an import never collides with an existing project. */
export function uniqueDocumentName(name, existingNames) {
  const base = String(name ?? '').trim().slice(0, LIMITS.maxNameLength) || 'Untitled'
  const taken = new Set((existingNames || []).map((n) => String(n ?? '').trim().toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let i = 2; i < 10000; i++) {
    const candidate = `${base} (${i})`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return `${base} (${Date.now()})`
}

export function hasPresentExtension(fileName) {
  return String(fileName || '').toLowerCase().endsWith(FILE_EXTENSION)
}

/** Replace key `from` with `to` (and `value`) in place, preserving property order. */
export function renameKey(obj, from, to, value) {
  const entries = Object.entries(obj).map(([k, v]) => (k === from ? [to, value] : [k, v]))
  for (const k of Object.keys(obj)) delete obj[k]
  for (const [k, v] of entries) obj[k] = v
}

/**
 * Wraps a progress callback so it fires only when the stage/message changes or at most
 * every `minIntervalMs` (and always for 100%). Archive libraries report once per data
 * chunk (thousands of times for a large video); forwarding every report to React would
 * re-render the UI between chunks and slow the operation itself down dramatically.
 */
export function throttleProgress(onProgress, minIntervalMs = 250) {
  let lastAt = 0
  let lastKey = ''
  let lastPercent = -1
  return (stage, percent, message) => {
    if (!onProgress) return
    const now = Date.now()
    const key = `${stage}|${message}`
    const changed = key !== lastKey
    if (!changed && percent < 100 && now - lastAt < minIntervalMs) return
    lastAt = now
    lastKey = key
    lastPercent = Math.max(lastPercent, percent) // never go backwards
    onProgress({ stage, percent: lastPercent, message })
  }
}
