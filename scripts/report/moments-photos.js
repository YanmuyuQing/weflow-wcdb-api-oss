
// Compare the current account's own Moments pictures with checksums the
// timeline already supplied. Only paths/identifiers are held in memory.
// There is no IPC for reading an arbitrary file or exporting this table.
const momentsPhotoMatches = new WeakMap()

function momentsImagePlan() {
  return {files: [], cursor: 0, budget: 256 * 1024 ** 2, matched: new Map()}
}

async function momentsReadAccountPhoto(service, file, active) {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  if (!active() || !service?.readSnsPhoto) return null
  const stat = await fs.lstat(file)
  if (!stat.isFile() || !stat.blocks || stat.size < 12 || stat.size > 32 * 1024 ** 2 ||
      (await fs.realpath(file)) !== file || !active()) return null
  const parts = file.split(path.sep).slice(-6)
  if (!/^cache\/\d{4}-(?:0[1-9]|1[0-2])\/Sns\/Img\/[a-f0-9]{2}\/[a-f0-9]{30}$/.test(parts.join('/'))) return null
  const account = path.resolve(file, '../../../../../..')
  const config = service.configService
  const current = config.getAccountDir(service.runtimeConfig?.dbPath || config.get('dbPath'),
    service.runtimeConfig?.myWxid || config.getMyWxidCleaned())
  if (account !== await fs.realpath(current) || !active()) return null
  const result = await service.readSnsPhoto(file, account)
  if (!active() || !Buffer.isBuffer(result) || !service.isValidImageBuffer(result)) return null
  return result
}

async function momentsComparePhotos(plan, service, active) {
  const fs = require('node:fs/promises')
  const crypto = require('node:crypto')
  const photos = plan.photos
  for (let i = 0; i < 16 && active(); i++) {
    if (photos.cursor >= photos.files.length) return true
    if (photos.cursor >= 2500 || photos.budget <= 0) {
      plan.result.limited = true
      return true
    }
    const file = photos.files[photos.cursor++]
    const size = (await fs.lstat(file).catch(() => null))?.size
    if (!size || size > photos.budget) {
      if (size) plan.result.limited = true
      plan.result.photosSkipped++
      continue
    }
    photos.budget -= size
    const data = await momentsReadAccountPhoto(service, file, active).catch(() => null)
    if (!data) { plan.result.photosSkipped++; continue }
    plan.result.photosChecked++
    const digest = crypto.createHash('md5').update(data).digest('hex')
    for (const name of plan.wanted.get(digest) || []) {
      if (!name.endsWith('.jpg') || plan.observed.has(name) || photos.matched.has(name)) continue
      photos.matched.set(name, {file, digest})
      plan.result.photosMatched++
    }
  }
  return photos.cursor >= photos.files.length
}

function momentsPublishPhotos(service, scope, plan) {
  if (service.getContactCacheScope() === scope) {
    momentsPhotoMatches.set(service, {scope, files: plan.photos.matched})
  }
}

// Re-check the association at display time. Return a preview through the
// normal proxy and memory cache, without creating a library of unrequested
// plaintext images. Never turn this into an export or original-file source.
async function momentsMatchedPhoto(service, address, detect) {
  const state = momentsPhotoMatches.get(service)
  if (!state?.files.size) return null
  const active = () => state === momentsPhotoMatches.get(service) && service.getContactCacheScope() === state.scope
  if (!active()) { momentsPhotoMatches.delete(service); return null }
  const name = require('node:path').basename(service.getCacheFilePath(address))
  const match = state.files.get(name)
  if (!match) return null
  const data = await momentsReadAccountPhoto(service, match.file, active)
  if (!data || !active() || require('node:crypto').createHash('md5').update(data).digest('hex') !== match.digest) return null
  const contentType = detect(data, '')
  return contentType.startsWith('image/') ? {success: true, data, contentType} : null
}
