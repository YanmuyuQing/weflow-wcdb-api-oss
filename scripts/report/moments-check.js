// Triggered from the feed toolbar only. Walk the existing timeline API one
// page at a time. No raw timeline rows, account identifiers, paths or URLs
// cross this IPC boundary. No downloads, image decoder or file reads.
function momentsMediaCounts() {
  return { posts: 0, items: 0, cached: 0, remote: 0, invalid: 0, noPoster: 0, noSource: 0, video: 0 }
}

function momentsWebAddress(address) {
  if (typeof address !== 'string' || !address.trim()) return false
  try {
    const url = new URL(address)
    return /^https?:$/.test(url.protocol) && !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

function momentsMediaSummary(post, cached, isVideo) {
  const result = momentsMediaCounts()
  result.posts++
  for (const item of post.media || []) {
    result.items++
    const cover = momentsWebAddress(item?.thumb)
    const source = momentsWebAddress(item?.url)
    if (!cover && !source) {
      result.invalid++
      continue
    }
    if (!cover || item.thumb === item.url) result.noPoster++
    if (!source) result.noSource++
    if (source && isVideo(item.url)) result.video++
    if ((cover && cached(item.thumb)) || (source && cached(item.url))) result.cached++
    else result.remote++
  }
  return result
}

function makeMomentsChecker(service, isVideo) {
  const path = require('node:path')
  const fs = require('node:fs/promises')
  const scans = new WeakMap()
  const limit = 160
  const stop = (sender, state) => {
    if (scans.get(sender) !== state) return
    scans.delete(sender)
    clearTimeout(state.timer)
  }
  return async (sender, action) => {
    let state = scans.get(sender)
    if (action === 'stop') {
      if (state) stop(sender, state)
      return {done: true}
    }
    try {
      const account = service.getContactCacheScope()
      if (action === 'start' && account) {
        if (state) stop(sender, state)
        state = {
          account, offset: 0, seen: new Set(), all: momentsMediaCounts(), mine: momentsMediaCounts(),
          self: String(service.runtimeConfig?.myWxid || service.configService.getMyWxidCleaned() || '').trim(),
        }
        scans.set(sender, state)
      } else if (action !== 'next' || !state || state.busy || !account || account !== state.account) {
        return {failed: true}
      }
      state.busy = true
      clearTimeout(state.timer)
      const active = () => scans.get(sender) === state && !sender.isDestroyed() &&
        service.getContactCacheScope() === state.account
      if (!state.names) {
        const files = await fs.readdir(service.getSnsCacheDir(), {withFileTypes: true})
        state.names = new Set(files.filter(file => file.isFile() && /^[a-f0-9]{32}\.(?:jpg|mp4)$/i.test(file.name))
          .map(file => file.name))
      }
      if (!active()) throw Error()
      const page = await service.getTimeline(limit, state.offset)
      if (!active() || !page?.success || !Array.isArray(page.timeline)) throw Error()
      const cached = url => state.names.has(path.basename(service.getCacheFilePath(url)))
      const previous = state.all.posts
      for (const post of page.timeline) {
        const id = String(post.id ?? post.tid ?? '')
        if (id && state.seen.has(id)) continue
        if (id) state.seen.add(id)
        const row = momentsMediaSummary(post, cached, isVideo)
        for (const key of Object.keys(row)) {
          state.all[key] += row[key]
          if (state.self && post.username === state.self) state.mine[key] += row[key]
        }
      }
      state.offset += page.timeline.length
      const done = page.timeline.length < limit
      if (!done && (state.all.posts === previous || state.offset >= 2000000)) throw Error()
      state.busy = false
      if (done) stop(sender, state)
      else state.timer = setTimeout(() => stop(sender, state), 60000)
      return {done, all: {...state.all}, mine: {...state.mine}}
    } catch {
      if (state) stop(sender, state)
      return {failed: true}
    }
  }
}
