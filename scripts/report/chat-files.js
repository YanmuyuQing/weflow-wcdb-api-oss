// Keep the content id in the message distinct from the attachment's file name.
// Never interpret a directory supplied by a message as a filesystem path.
function chatDatName(value, packed = false) {
  const text = String(value || '').trim()
  const match = /(?:^|[^a-f0-9])([a-f0-9]{32})(?:[_.](?:t|thumb|hd|h|b|w|c))?\.dat(?:$|[^a-z0-9])/i.exec(text)
  if (match) return match[1].toLowerCase()
  const bare = packed
    ? /(?:^|[^a-f0-9])([a-f0-9]{32})(?![a-f0-9])/i.exec(text)
    : /^([a-f0-9]{32})$/i.exec(text)
  return bare?.[1]?.toLowerCase()
}

// Only try exact siblings for this account, conversation and calendar month.
// A timestamp, the order of messages or the size of a file is never an id.
async function chatLocalVariants(service, message, context, chosen) {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const id = String(message.sessionId || '').trim()
  const month = service.resolveYearMonthFromCreateTime(message.createTime)
  if (!id || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
      message.allowFilesystemScan === false || !service.isOperationCurrent(context)) return []
  const bases = new Set([chatDatName(message.imageDatName), chatDatName(message.imageMd5)])
  if (chosen) bases.add(chatDatName(path.basename(chosen)))
  bases.delete(undefined)
  if (!bases.size) return []
  const folder = require('node:crypto').createHash('md5').update(id).digest('hex')
  const folders = new Set([folder, service.resolveSessionDirForStorage(id)])
  const root = await fs.realpath(context.accountDir).catch(() => null)
  if (!root) return []
  const found = new Set()
  // Verify the parent once, even if there are many variants. A symlink in
  // the attachment tree must not let a lookup escape its conversation.
  async function check(directory, suffixes) {
    if (await fs.realpath(directory).catch(() => null) !== directory) return
    for (const base of bases) {
      for (const suffix of suffixes) {
        const file = path.join(directory, base + suffix + '.dat')
        if (file === chosen || found.has(file)) continue
        const stat = await fs.lstat(file).catch(() => null)
        if (stat?.isFile() && stat.size > 0) found.add(file)
      }
    }
  }
  for (const dir of folders) {
    if (!/^[a-f0-9]{32}$/.test(dir) || !service.isOperationCurrent(context)) continue
    const images = path.join(root, 'msg', 'attach', dir, month, 'Img')
    const bubble = path.join(root, 'cache', month, 'Message', dir, 'Bubble')
    await check(images, ['_h', '_hd', '', '_b'])
    await check(bubble, ['_b', ''])
    await check(images, ['_t', '.t', '_thumb'])
  }
  return Array.from(found)
}

// Fast path stays unchanged. Do not repeat the same failed read or switch
// accounts during an asynchronous fallback. Use the existing image service.
async function chatReadVariants(service, message, context, first, read) {
  const current = () => service.isOperationCurrent(context)
  const stale = () => service.getStaleOperationResult()
  if (!current()) return stale()
  let best
  async function attempt(file, fallback) {
    try {
      const result = await read(file, fallback)
      if (!current()) return stale()
      if (result?.success || /未配置|账号已切换/.test(result?.error || '')) return result
      if (!best || (best.failureKind === 'not_found' && result?.failureKind === 'decrypt_failed')) best = result
    } catch {
      best ||= {success: false, error: '无法读取图片文件', failureKind: 'read_failed'}
    }
  }
  if (first) {
    const result = await attempt(first, false)
    if (result) return result
  }
  const variants = await chatLocalVariants(service, message, context, first)
  for (const file of variants) {
    if (!current()) return stale()
    const result = await attempt(file, true)
    if (result) return result
  }
  if (!current()) return stale()
  return best || read(null, false)
}
