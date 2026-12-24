// On demand only. Compare a declared file checksum with local, already
// readable media. Never try candidate credentials or guess from a timestamp.
function momentsCopyPlan() {
  return {
    files: new Set(), claims: new Map(), observed: new Set(), budget: 512 * 1024 ** 2,
    photos: momentsImagePlan(), savedBytes: 0, result: {
      photosChecked: 0, photosMatched: 0, photosSkipped: 0,
      declared: 0, checked: 0, skipped: 0, matched: 0, added: 0, failed: 0, limited: false,
    },
  }
}

function momentsCopyClaims(plan, resolve, names, item, ref) {
  const path = require('node:path')
  let declared = false
  for (const field of ['thumb', 'url']) {
    if (!momentsWebAddress(item?.[field])) continue
    const file = resolve(item[field])
    const name = path.basename(file)
    if (!/^[a-f0-9]{32}\.(?:jpg|mp4)$/.test(name)) continue
    // WeFlow's shared directory can also hold media from other accounts.
    // Only consider entries referenced by this account's current timeline.
    if (names.has(name)) plan.files.add(file)
    const hash = ref?.checksums?.[field]
    if (!hash || !/^[a-f0-9]{32}$/.test(hash) || /^0+$/.test(hash)) continue
    declared = true
    if (names.has(name)) continue
    const before = plan.claims.get(name)
    // Reject conflicting declarations instead of picking the last one.
    plan.claims.set(name, before === undefined || before === hash ? hash : null)
  }
  if (declared) plan.result.declared++
}

function momentsBeginCopies(plan, index) {
  for (const group of index.values()) {
    for (const file of group) {
      if (/\.(?:jpg|mp4)$/.test(file)) plan.files.add(file)
      else if (/[\\/]Img[\\/]/.test(file)) plan.photos.files.push(file)
    }
  }
  plan.pending = plan.files.values()
  plan.wanted = new Map()
  for (const [name, hash] of plan.claims) {
    if (!hash) continue
    if (!plan.wanted.has(hash)) plan.wanted.set(hash, [])
    plan.wanted.get(hash).push(name)
  }
  plan.claims.clear()
}

// The checksum comes from the media's own <url> or <thumb> tag. Re-check
// the bytes being published, and link a new cache entry exclusively. No
// link to the WeChat file itself and no overwrite of a concurrent download.
async function momentsSaveCopy(target, handle, size, hash, active) {
  const fs = require('node:fs/promises')
  const crypto = require('node:crypto')
  const bytes = Buffer.allocUnsafe(size)
  let offset = 0
  while (offset < size) {
    if (!active()) return false
    const {bytesRead} = await handle.read(bytes, offset, Math.min(size - offset, 1024 ** 2), offset)
    if (!bytesRead) return false
    offset += bytesRead
  }
  if (crypto.createHash('md5').update(bytes).digest('hex') !== hash || !active()) return false
  const pending = target + '.' + crypto.randomUUID() + '.tmp'
  const out = await fs.open(pending, 'wx', 0o600)
  try {
    await out.writeFile(bytes)
    await out.close()
    if (!active()) return false
    await fs.link(pending, target)
    return true
  } finally {
    await out.close().catch(() => {})
    await fs.unlink(pending).catch(() => {})
  }
}

async function momentsCompareCopy(plan, file, service, active) {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const {constants} = require('node:fs')
  const crypto = require('node:crypto')
  const allowed = stat => stat?.isFile() && stat.blocks > 0 && stat.size >= 12 && stat.size <= 128 * 1024 ** 2
  const first = await fs.lstat(file)
  // On APFS, cloud placeholders have a logical size but no resident blocks.
  if (!allowed(first) || await fs.realpath(file) !== file) return false
  if (first.size > plan.budget) { plan.result.limited = true; return false }
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!active() || !allowed(stat) || stat.ino !== first.ino || stat.dev !== first.dev || stat.size !== first.size) return false
    const header = Buffer.alloc(64)
    const {bytesRead} = await handle.read(header, 0, 64, 0)
    const video = file.endsWith('.mp4')
    if (video ? header.toString('ascii', 4, 8) !== 'ftyp' : !service.isValidImageBuffer(header.subarray(0, bytesRead))) return false
    plan.budget -= stat.size
    const digest = crypto.createHash('md5')
    const input = handle.createReadStream({autoClose: false, start: 0, end: stat.size - 1, highWaterMark: 512 * 1024})
    let length = 0
    for await (const chunk of input) {
      if (!active()) return false
      length += chunk.length
      digest.update(chunk)
    }
    if (length !== stat.size || !active()) return false
    const hash = digest.digest('hex')
    const targets = plan.wanted.get(hash)
    if (!targets?.length) return true
    const directory = service.getSnsCacheDir()
    if (!(await fs.lstat(directory)).isDirectory()) return false
    const cache = await fs.realpath(directory)
    for (const name of targets) {
      if (!active() || video !== name.endsWith('.mp4') || plan.observed.has(name)) continue
      plan.observed.add(name)
      plan.result.matched++
      if (plan.result.added >= 64 || plan.savedBytes + stat.size > 512 * 1024 ** 2) {
        plan.result.limited = true
        continue
      }
      try {
        if (await momentsSaveCopy(path.join(cache, name), handle, stat.size, hash, active)) {
          plan.result.added++
          plan.savedBytes += stat.size
        } else if (active()) plan.result.failed++
      } catch (error) {
        if (error.code !== 'EEXIST') plan.result.failed++
      }
    }
    return true
  } finally {
    await handle.close()
  }
}

async function momentsCopyFiles(plan, service, active) {
  for (let i = 0; i < 24 && active(); i++) {
    const next = plan.pending.next()
    if (next.done) return true
    const ok = await momentsCompareCopy(plan, next.value, service, active).catch(() => false)
    if (ok) plan.result.checked++
    else plan.result.skipped++
    if (plan.result.checked >= 1500) {
      plan.result.limited = true
      return true
    }
  }
  return false
}

async function momentsCopyBatch(plan, service, active) {
  if (!plan.filesDone) {
    plan.filesDone = await momentsCopyFiles(plan, service, active)
    if (!plan.filesDone || !active()) return false
  }
  return momentsComparePhotos(plan, service, active)
}
