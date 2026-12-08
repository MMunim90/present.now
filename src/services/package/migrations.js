import { FORMAT_VERSION, MIN_SUPPORTED_VERSION, fail } from './presentFormat'

// Each entry upgrades a parsed package by exactly one version:
//   MIGRATIONS[1] upgrades v1 -> v2, MIGRATIONS[2] upgrades v2 -> v3, …
// When FORMAT_VERSION is bumped, add the matching step here. Each step receives
// and returns `{ manifest, documentJson }`; the loop below stamps the new version.
//
// Example for a future v2:
//   1: ({ manifest, documentJson }) => ({ manifest, documentJson: addNewField(documentJson) }),
const MIGRATIONS = {}

/** Throws a user-friendly error unless `version` can be read (directly or via migrations). */
export function assertReadableVersion(version) {
  if (!Number.isInteger(version) || version < 1) {
    throw fail('invalid-manifest', 'This file has an invalid format version, so it can’t be imported.')
  }
  if (version > FORMAT_VERSION) {
    throw fail(
      'newer-version',
      `This project was saved by a newer version of Present.now (file format v${version}). This version only understands up to v${FORMAT_VERSION} — please update the app and try again.`
    )
  }
  if (version < MIN_SUPPORTED_VERSION) {
    throw fail('unsupported-version', `This project uses an old file format (v${version}) that is no longer supported.`)
  }
}

/**
 * Upgrades a parsed package (`{ manifest, documentJson }`) to the current
 * version. Incompatible versions are never imported silently.
 */
export function migratePackage(pkg) {
  const version = pkg.manifest.formatVersion
  assertReadableVersion(version)

  let current = pkg
  for (let v = version; v < FORMAT_VERSION; v++) {
    const step = MIGRATIONS[v]
    if (!step) throw fail('unsupported-version', `This project’s file format (v${version}) can’t be upgraded by this version of Present.now.`)
    current = step(current)
    current.manifest.formatVersion = v + 1
  }
  return current
}
