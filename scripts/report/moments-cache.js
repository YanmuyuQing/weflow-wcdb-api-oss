// Check only exact metadata matches under the active account's own cache.
// A matching name is evidence of a candidate, not proof it will decode.
async function momentsLocalIndex(service) {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const config = service.configService
  const user = service.runtimeConfig?.myWxid || config.getMyWxidCleaned()
  const db = service.runtimeConfig?.dbPath || config.get?.('dbPath')
  const account = user && db && config.getAccountDir(db, user)
  const names = new Map()
  if (!account) return names
  const directory = async p => (await fs.readdir(p, {withFileTypes: true}).catch(() => []))
    .filter(file => file.isDirectory())
  const cache = path.join(account, 'cache')
  if (!(await fs.lstat(cache).catch(() => null))?.isDirectory()) return names
  for (const month of await directory(cache)) {
    if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month.name)) continue
    const sns = path.join(cache, month.name, 'Sns')
    if (!(await fs.lstat(sns).catch(() => null))?.isDirectory()) continue
    for (const category of await directory(sns)) {
      if (!['Img', 'Video'].includes(category.name)) continue
      const top = path.join(sns, category.name)
      for (const shard of await directory(top)) {
        if (!/^[a-f0-9]{2}$/.test(shard.name)) continue
        const dir = path.join(top, shard.name)
        const entries = await fs.readdir(dir, {withFileTypes: true}).catch(() => [])
        for (const file of entries) {
          if (!file.isFile() || !/^[a-f0-9]{30}(?:\.mp4|\.jpg)?$/.test(file.name)) continue
          const id = shard.name + file.name.slice(0, 30)
          if (!names.has(id)) names.set(id, [])
          names.get(id).push(path.join(dir, file.name))
        }
      }
    }
  }
  return names
}

function momentsCacheMatch(index, media, refs) {
  if (!index?.size || !media) return false
  if (/^[a-f0-9]{32}$/i.test(media.md5) && index.has(media.md5.toLowerCase())) return true
  const hash = text => require('node:crypto').createHash('md5').update(text).digest('hex')
  for (const id of refs?.ids || []) if (index.has(id) || index.has(hash(id))) return true
  for (const value of new Set([media.thumb, media.url, ...(refs?.raw || [])])) {
    if (!value || typeof value !== 'string') continue
    try {
      const url = new URL(value)
      if (index.has(hash(value)) || index.has(hash(url.origin + url.pathname)) ||
          index.has(hash(url.pathname)) || index.has(hash(url.host + url.pathname))) return true
    } catch {}
  }
  return false
}
