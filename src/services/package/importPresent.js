import { uuid } from '../../utils/ids'
import * as mediaStorage from '../storage/mediaStorage'
import * as documentStorage from '../storage/documentStorage'
import { migratePackage, assertReadableVersion } from './migrations'
import { assertManifestHeader, prepareDocument, validateManifestAssets } from './documentSchema'
import {
  DOCUMENT_PATH,
  LIMITS,
  MANIFEST_PATH,
  PresentFormatError,
  fail,
  hasPresentExtension,
  renameKey,
  throttleProgress,
  uniqueDocumentName,
} from './presentFormat'

const defaultMedia = { save: mediaStorage.saveMedia, delete: mediaStorage.deleteMedia }
const defaultDocs = {
  save: documentStorage.saveDocument,
  delete: documentStorage.deleteDocument,
  getIndex: documentStorage.getDocumentIndex,
}

// JSZip keeps the declared uncompressed size on its (semi-internal) entry data.
// It is used only as an early defence against zip bombs; real sizes are re-checked after extraction.
const declaredSize = (entry) => {
  const n = entry && entry._data && entry._data.uncompressedSize
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

async function loadZip(file) {
  const { default: JSZip } = await import('jszip')
  try {
    // checkCRC32 makes every extracted entry verify its checksum (detects corruption).
    return await JSZip.loadAsync(file, { checkCRC32: true })
  } catch (err) {
    // Without checkCRC32 a flipped byte would be accepted silently, so a mismatch is reported precisely.
    if (/crc32/i.test(String(err && err.message))) {
      throw fail(
        'corrupted-package',
        'This file is damaged — its contents don’t match their checksums (it may have been cut short or corrupted while being copied or downloaded). Please get a fresh copy of the file.',
        err
      )
    }
    throw fail('invalid-package', 'This file is damaged or isn’t a valid .present package — it couldn’t be opened as an archive.', err)
  }
}

async function readJsonEntry(zip, path, { missingCode, missingMessage, badCode, badMessage }) {
  const entry = zip.file(path)
  if (!entry) throw fail(missingCode, missingMessage)
  const size = declaredSize(entry)
  if (size !== null && size > LIMITS.maxJsonBytes) throw fail('too-large', `${path} is unreasonably large, so the file can’t be imported.`)
  let text
  try {
    text = await entry.async('string')
  } catch (err) {
    throw fail('invalid-package', `${path} is damaged (the archive checksum doesn’t match), so the file can’t be imported.`, err)
  }
  if (text.length > LIMITS.maxJsonBytes) throw fail('too-large', `${path} is unreasonably large, so the file can’t be imported.`)
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch (err) {
    throw fail(badCode, badMessage, err)
  }
}

/**
 * Open, validate and prepare a `.present` file WITHOUT touching any storage.
 * Throws a PresentFormatError with a user-friendly message on any problem.
 */
export async function readPresentPackage(file, { onProgress } = {}) {
  const report = (stage, percent, message) => onProgress?.({ stage, percent, message })

  if (!file || typeof file.name !== 'string' || typeof file.size !== 'number') {
    throw fail('not-present-file', 'No file was selected.')
  }
  if (!hasPresentExtension(file.name)) {
    throw fail('not-present-file', 'Please choose a Present.now project file — it should end in “.present”.')
  }
  if (file.size === 0) throw fail('empty-file', 'That file is empty.')
  if (file.size > LIMITS.maxPackageBytes) {
    throw fail('too-large', `That file is too large to import in the browser (limit ${Math.round(LIMITS.maxPackageBytes / 1048576)} MB).`)
  }

  report('read', 5, 'Reading file…')
  const zip = await loadZip(file)

  const entries = Object.values(zip.files).filter((e) => !e.dir)
  if (entries.length > LIMITS.maxAssets + 16) throw fail('invalid-package', 'This package contains too many files to be a valid project.')
  const declaredTotal = entries.reduce((sum, e) => sum + (declaredSize(e) || 0), 0)
  if (declaredTotal > LIMITS.maxTotalAssetBytes + 2 * LIMITS.maxJsonBytes) {
    throw fail('too-large', 'This package expands to an unreasonable size, so it can’t be imported.')
  }

  report('validate', 8, 'Checking the package…')
  const rawManifest = await readJsonEntry(zip, MANIFEST_PATH, {
    missingCode: 'missing-manifest',
    missingMessage: 'This isn’t a Present.now project: the package has no manifest.json.',
    badCode: 'invalid-manifest',
    badMessage: 'The package’s manifest.json is damaged and can’t be read.',
  })
  assertManifestHeader(rawManifest)
  assertReadableVersion(rawManifest.formatVersion) // reject incompatible versions before trusting anything else

  const rawDocument = await readJsonEntry(zip, DOCUMENT_PATH, {
    missingCode: 'missing-document',
    missingMessage: 'The package is missing its project data (document.json).',
    badCode: 'invalid-document',
    badMessage: 'The project data (document.json) is damaged and can’t be read.',
  })

  const migrated = migratePackage({ manifest: rawManifest, documentJson: rawDocument })
  const assets = validateManifestAssets(migrated.manifest)
  const assetIndex = new Map(assets.map((a) => [a.id, a]))
  const prepared = prepareDocument(migrated.documentJson, assetIndex)

  // Every media file the project actually uses must be present and the right size.
  const usedAssets = assets.filter((a) => prepared.usedAssetIds.has(a.id))
  const missing = []
  for (const asset of usedAssets) {
    const entry = zip.file(asset.path)
    if (!entry) {
      missing.push(asset.name || asset.path)
      continue
    }
    const size = declaredSize(entry)
    if (size !== null && size !== asset.size) {
      throw fail('corrupted-asset', `The media file “${asset.name || asset.path}” is damaged (its size doesn’t match), so the file can’t be imported.`)
    }
  }
  if (missing.length) {
    const shown = missing.slice(0, 3).join(', ')
    throw fail(
      'missing-assets',
      `The package is missing ${missing.length} media file${missing.length === 1 ? '' : 's'} the project needs (${shown}${missing.length > 3 ? ', …' : ''}), so it can’t be imported.`
    )
  }

  report('validate', 15, 'Package looks good.')
  return { manifest: migrated.manifest, prepared, usedAssets, zip }
}

/**
 * Import a `.present` file as a NEW, normal, editable document.
 *
 * Safety guarantees:
 *  - everything is validated before anything is written;
 *  - the project gets a fresh document id and a unique name, and every media
 *    file gets a fresh id, so an existing project/media can never be overwritten
 *    (and re-importing the same file creates an independent copy);
 *  - on ANY failure the media/document written so far are rolled back.
 *
 * @returns {{ docId, name, canvasZoom, theme, warnings, counts }}
 */
export async function importPresentFile(file, { onProgress, media = defaultMedia, docs = defaultDocs } = {}) {
  const report = throttleProgress(onProgress)
  const pkg = await readPresentPackage(file, { onProgress: (p) => report(p.stage, p.percent, p.message) })
  const { prepared, usedAssets, zip } = pkg

  const docId = uuid()
  const written = []
  try {
    const idMap = new Map()
    for (let i = 0; i < usedAssets.length; i++) {
      const asset = usedAssets[i]
      report('store', 15 + (75 * i) / Math.max(1, usedAssets.length), `Restoring media ${i + 1} of ${usedAssets.length}…`)

      let data
      try {
        data = await zip.file(asset.path).async('blob')
      } catch (err) {
        throw fail('corrupted-asset', `The media file “${asset.name || asset.path}” is damaged, so the file can’t be imported.`, err)
      }
      if (data.size !== asset.size) {
        throw fail('corrupted-asset', `The media file “${asset.name || asset.path}” is damaged (its size doesn’t match), so the file can’t be imported.`)
      }

      const mediaId = uuid()
      try {
        await media.save(mediaId, data.slice(0, data.size, asset.mimeType), asset.mimeType)
      } catch (err) {
        throw fail('storage-failed', 'Your browser couldn’t store the project’s media (it may be out of space). Nothing was imported.', err)
      }
      written.push(mediaId)
      idMap.set(asset.id, mediaId)
    }

    // Swap package asset ids for the freshly stored browser media ids.
    const doc = prepared.doc
    for (const box of doc.boxes) {
      const content = box.content
      if (content && typeof content === 'object' && typeof content.assetId === 'string') {
        renameKey(content, 'assetId', 'mediaId', idMap.get(content.assetId))
      }
    }

    report('save', 93, 'Saving the project…')
    doc.id = docId
    doc.name = uniqueDocumentName(doc.name, docs.getIndex().map((d) => d.name))
    doc.updatedAt = new Date().toISOString()
    try {
      docs.save(doc)
    } catch (err) {
      throw fail('storage-failed', 'Your browser couldn’t save the project (storage may be full). Nothing was imported.', err)
    }

    report('done', 100, 'Imported')
    return {
      docId,
      name: doc.name,
      canvasZoom: prepared.canvasZoom,
      theme: prepared.theme,
      warnings: prepared.warnings,
      counts: { boxes: doc.boxes.length, connections: doc.connections.length, assets: usedAssets.length },
    }
  } catch (err) {
    await Promise.allSettled(written.map((id) => media.delete(id)))
    try {
      docs.delete(docId)
    } catch {
      /* nothing was saved */
    }
    if (err instanceof PresentFormatError) throw err
    throw fail('import-failed', 'Importing failed unexpectedly. Nothing was changed.', err)
  }
}
