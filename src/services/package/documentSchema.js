// Validation + sanitisation of UNTRUSTED package contents. Pure (no DOM / IO).
//
// Nothing here ever executes imported data: JSON is parsed, deep-cloned through
// an allow-list of JSON value types, stripped of prototype-pollution keys, and
// checked structurally. Graph expressions stay inert strings until rendered by
// the app's own safe parser.

import { createBox } from '../../utils/factories'
import { ZOOM_LEVELS } from '../../utils/formatting'
import {
  ASSET_ID_RE,
  ASSET_PATH_RE,
  FORMAT_ID,
  LIMITS,
  MIME_RE,
  assetKind,
  fail,
} from './presentFormat'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** JSON-safe deep clone: only plain data survives; depth/length capped; pollution keys dropped. */
export function deepSanitize(value, depth = 0) {
  if (depth > LIMITS.maxDepth) throw fail('invalid-document', 'The project data is nested too deeply to be valid.')
  if (value === null) return null
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      return Number.isFinite(value) ? value : null
    case 'object': {
      if (Array.isArray(value)) {
        if (value.length > LIMITS.maxArrayLength) throw fail('invalid-document', 'The project contains an unreasonably large list, so it can’t be imported.')
        return value.map((v) => {
          const s = deepSanitize(v, depth + 1)
          return s === undefined ? null : s
        })
      }
      const out = {}
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEYS.has(key)) continue
        const s = deepSanitize(value[key], depth + 1)
        if (s !== undefined) out[key] = s
      }
      return out
    }
    default:
      return undefined
  }
}

// ---- manifest ------------------------------------------------------------------
/** First, cheap checks — run before anything else is trusted. */
export function assertManifestHeader(raw) {
  if (!isObject(raw)) throw fail('invalid-manifest', 'The package’s manifest.json is not valid.')
  if (raw.format !== FORMAT_ID) {
    throw fail('wrong-format', 'This file is a ZIP package, but it isn’t a Present.now project (its manifest has a different format identifier).')
  }
}

/** Validates + normalises the asset table once the format version is known to be readable. */
export function validateManifestAssets(raw) {
  const assets = raw.assets === undefined ? [] : raw.assets
  if (!Array.isArray(assets)) throw fail('invalid-manifest', 'The package’s asset list is not valid.')
  if (assets.length > LIMITS.maxAssets) throw fail('invalid-manifest', 'The package lists too many media files to be valid.')

  const ids = new Set()
  const paths = new Set()
  let total = 0
  const clean = assets.map((a, i) => {
    const where = `media file #${i + 1}`
    if (!isObject(a)) throw fail('invalid-manifest', `The package’s ${where} entry is not valid.`)
    if (typeof a.id !== 'string' || !ASSET_ID_RE.test(a.id)) throw fail('invalid-manifest', `The package’s ${where} has an invalid id.`)
    if (typeof a.path !== 'string' || !ASSET_PATH_RE.test(a.path) || a.path.includes('..')) {
      throw fail('invalid-asset', `The package’s ${where} has an unsafe or invalid file path.`)
    }
    if (typeof a.mimeType !== 'string' || !MIME_RE.test(a.mimeType)) throw fail('invalid-manifest', `The package’s ${where} has an invalid media type.`)
    if (!Number.isInteger(a.size) || a.size < 0) throw fail('invalid-manifest', `The package’s ${where} has an invalid size.`)
    if (a.size > LIMITS.maxAssetBytes) throw fail('invalid-asset', `A media file in this package is too large to import (limit ${Math.round(LIMITS.maxAssetBytes / 1048576)} MB).`)
    if (ids.has(a.id) || paths.has(a.path)) throw fail('invalid-manifest', 'The package lists the same media file twice.')
    ids.add(a.id)
    paths.add(a.path)
    total += a.size
    if (total > LIMITS.maxTotalAssetBytes) throw fail('invalid-asset', 'The media in this package is too large to import into the browser.')
    return {
      id: a.id,
      path: a.path,
      mimeType: a.mimeType.toLowerCase(),
      size: a.size,
      kind: assetKind(a.mimeType),
      ...(typeof a.name === 'string' && a.name ? { name: a.name.slice(0, 255) } : {}),
    }
  })
  return clean
}

// ---- document ------------------------------------------------------------------
const POINTS = new Set(['top', 'right', 'bottom', 'left'])

// Fields the canvas dereferences without guards. If a (slightly damaged) file lacks
// them we restore the app's own defaults rather than let one box crash the page.
const TYPE_RULES = {
  text: { content: 'string', style: 'object' },
  image: { content: 'object' },
  video: { content: 'object' },
  code: { content: 'string', language: 'string' },
  output: { content: 'string' },
  graph: { graphData: 'object' },
}

const hasType = (value, expected) => (expected === 'object' ? isObject(value) : typeof value === expected)
const isoOr = (v, fallback) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : fallback)

/**
 * Validate + sanitise `document.json`. Returns the document (still carrying
 * `content.assetId` markers; the importer swaps those for fresh media ids),
 * the set of asset ids it uses, view/appearance settings and any warnings.
 */
export function prepareDocument(rawJson, assetIndex) {
  if (!isObject(rawJson) || !isObject(rawJson.document)) {
    throw fail('invalid-document', 'The project data (document.json) is missing or not valid.')
  }
  const raw = deepSanitize(rawJson.document)
  const warnings = []

  if (!Array.isArray(raw.boxes)) throw fail('invalid-document', 'The project data doesn’t contain a valid list of boxes.')
  if (raw.boxes.length > LIMITS.maxBoxes) throw fail('invalid-document', 'The project contains too many boxes to import.')

  const used = new Set()
  const seenIds = new Set()
  let repaired = 0
  let unknownTypes = 0
  let strippedMediaIds = 0
  let blockedUrls = 0

  const boxes = raw.boxes.map((rawBox, index) => {
    const label = isObject(rawBox) && typeof rawBox.label === 'string' ? rawBox.label : `#${index + 1}`
    if (!isObject(rawBox)) throw fail('invalid-document', `Box ${label} is damaged and can’t be read.`)
    if (typeof rawBox.id !== 'string' || !rawBox.id || rawBox.id.length > 200) throw fail('invalid-document', `Box ${label} has no valid id.`)
    if (seenIds.has(rawBox.id)) throw fail('invalid-document', `The project contains two boxes with the same id (${label}).`)
    seenIds.add(rawBox.id)
    if (typeof rawBox.type !== 'string' || !rawBox.type) throw fail('invalid-document', `Box ${label} has no type.`)
    for (const k of ['x', 'y', 'width', 'height']) {
      if (!Number.isFinite(rawBox[k])) throw fail('invalid-document', `Box ${label} has an invalid position or size.`)
    }
    if (rawBox.width <= 0 || rawBox.height <= 0) throw fail('invalid-document', `Box ${label} has an invalid size.`)

    const box = { ...rawBox }
    if (typeof box.label !== 'string') box.label = `${box.type}-${index + 1}`
    if (!Number.isFinite(box.zoom) || box.zoom <= 0) {
      box.zoom = 100
      repaired++
    }

    const rules = TYPE_RULES[box.type]
    if (rules) {
      const defaults = createBox(box.type)
      for (const [key, expected] of Object.entries(rules)) {
        if (!hasType(box[key], expected)) {
          box[key] = defaults[key]
          repaired++
        }
      }
      if (box.type === 'text') box.style = { ...defaults.style, ...box.style }
    } else {
      unknownTypes++
    }

    // ---- media references: package asset ids only ------------------------------
    if (isObject(box.content)) {
      const content = box.content
      if (content.mediaId) {
        // A browser-specific id can't be valid on another machine.
        content.mediaId = null
        strippedMediaIds++
      }
      if ('assetId' in content) {
        if (typeof content.assetId !== 'string' || !ASSET_ID_RE.test(content.assetId)) {
          throw fail('invalid-document', `Box ${label} refers to an invalid media file.`)
        }
        if (!assetIndex.has(content.assetId)) {
          throw fail('missing-assets', `Box ${label} refers to a media file (${content.assetId}) that isn’t included in the package.`)
        }
        used.add(content.assetId)
      }
      if (box.type === 'video' && typeof content.url === 'string' && content.url.trim() && !/^https?:\/\//i.test(content.url.trim())) {
        content.url = '' // only http(s) links are ever allowed to reach <video>/<iframe>
        blockedUrls++
      }
    }
    return box
  })

  // ---- connections ---------------------------------------------------------------
  const rawConnections = raw.connections === undefined ? [] : raw.connections
  if (!Array.isArray(rawConnections)) throw fail('invalid-document', 'The project’s connection list is not valid.')
  if (rawConnections.length > LIMITS.maxConnections) throw fail('invalid-document', 'The project contains too many connections to import.')
  const connIds = new Set()
  let droppedConnections = 0
  const connections = []
  for (const c of rawConnections) {
    const ok =
      isObject(c) &&
      typeof c.id === 'string' &&
      c.id &&
      !connIds.has(c.id) &&
      seenIds.has(c.sourceBoxId) &&
      seenIds.has(c.targetBoxId) &&
      c.sourceBoxId !== c.targetBoxId &&
      POINTS.has(c.sourcePoint) &&
      POINTS.has(c.targetPoint)
    if (!ok) {
      droppedConnections++
      continue
    }
    connIds.add(c.id)
    connections.push(c)
  }

  // ---- document-level fields -------------------------------------------------------
  const now = new Date().toISOString()
  const counters = isObject(raw.counters) ? Object.fromEntries(Object.entries(raw.counters).filter(([, v]) => Number.isFinite(v))) : {}
  const name = (typeof raw.name === 'string' ? raw.name.trim() : '').slice(0, LIMITS.maxNameLength) || 'Untitled'
  const createdAt = isoOr(raw.createdAt, now)
  const doc = {
    ...raw,
    name,
    createdAt,
    updatedAt: isoOr(raw.updatedAt, createdAt),
    counters,
    boxes,
    connections,
  }

  // ---- view / appearance (UI state that travels with the project) -------------------
  const view = isObject(rawJson.view) ? deepSanitize(rawJson.view) : {}
  const canvasZoom = ZOOM_LEVELS.includes(view.canvasZoom) ? view.canvasZoom : 100
  const appearance = isObject(rawJson.appearance) ? deepSanitize(rawJson.appearance) : {}
  const theme = appearance.theme === 'dark' || appearance.theme === 'light' ? appearance.theme : null

  if (repaired) warnings.push(`${repaired} missing setting${repaired === 1 ? ' was' : 's were'} restored to default values.`)
  if (unknownTypes) warnings.push(`${unknownTypes} box${unknownTypes === 1 ? '' : 'es'} of a type this version doesn’t know ${unknownTypes === 1 ? 'was' : 'were'} kept but can’t be displayed.`)
  if (droppedConnections) warnings.push(`${droppedConnections} damaged connection${droppedConnections === 1 ? ' was' : 's were'} skipped.`)
  if (strippedMediaIds) warnings.push(`${strippedMediaIds} browser-specific media reference${strippedMediaIds === 1 ? ' was' : 's were'} ignored.`)
  if (blockedUrls) warnings.push(`${blockedUrls} video link${blockedUrls === 1 ? ' was' : 's were'} removed because only http(s) links are allowed.`)

  return { doc, usedAssetIds: used, canvasZoom, theme, warnings }
}
