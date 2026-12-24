// Keep the selected calendar day fixed while the user scrolls. Newly prepended
// posts from after that day do not contribute to the offset of older pages.
function momentsCursor(day, loaded) {
  if (!day) return { end: undefined, offset: loaded.length }
  const end = Math.floor(new Date(day).setHours(24, 0, 0, 0) / 1000) - 1
  let offset = 0
  for (const post of loaded) if (post.createTime <= end) ++offset
  return { end, offset }
}

async function momentsPage(fetchPage, limit, offset, users, query, comments, start, end, cancelled) {
  if (!comments || !query) return fetchPage(limit, offset, users, query, start, end)
  // Comment search matches the rendered text. Its offset is measured in
  // matches, while the database offset is measured in unfiltered rows.
  const needle = query.toLowerCase(),
    timeline = []
  const match = (text) =>
    String(text || '')
      .toLowerCase()
      .includes(needle)
  let previousLast
  for (let raw = 0; timeline.length < limit; raw += 200) {
    const page = await fetchPage(200, raw, users, '', start, end)
    if (cancelled()) return { success: false }
    if (!page?.success || !Array.isArray(page.timeline)) return { success: false, error: page?.error }
    for (const post of page.timeline) {
      if (!match(post.contentDesc) && !post.comments?.some((c) => match(c.content))) continue
      if (offset > 0) --offset
      else timeline.push(post)
      if (timeline.length === limit) break
    }
    if (page.timeline.length < 200) break
    const last = page.timeline[page.timeline.length - 1]?.id
    if (last != null && last === previousLast) throw Error('朋友圈搜索分页没有更新')
    previousLast = last
  }
  return { success: true, timeline }
}

// The persisted snapshot is for first paint only. Even when every name has
// a cached value, recheck against the account-scoped main process cache.
// One query already contains every author, so publish and sort at most once.
async function syncMomentsCounts(contacts, cached, api) {
  const total = contacts.length
  const resolved = contacts.filter((c) => c.postCountStatus === 'ready').length
  api.progress({ resolved, total, running: true })
  let result
  try {
    result = await api.query()
  } catch {
    result = null
  }
  if (!api.current()) return
  const cancelled = api.cancelled()
  const valid = result?.success && result.counts && typeof result.counts === 'object' && !Array.isArray(result.counts)
  if (cancelled || !valid) {
    const message = cancelled ? '已停止统计' : '统计失败，请从头刷新'
    api.progress({ resolved, total, running: false, message })
    return { state: cancelled ? 'canceled' : 'failed', detail: message }
  }

  const counts = Object.create(null)
  let changed = false
  for (const { username } of contacts) {
    const value = Object.hasOwn(result.counts, username) ? result.counts[username] : 0
    if (!Number.isSafeInteger(value) || value < 0) {
      const message = '条数异常，请从头刷新'
      api.progress({ resolved, total, running: false, message })
      return { state: 'failed', detail: message }
    }
    counts[username] = value
    if (cached[username] !== value) changed = true
  }

  api.update((previous) => {
    let dirty = false
    const next = previous.map((contact) => {
      const postCount = counts[contact.username]
      if (postCount === undefined) return contact
      if (contact.postCountStatus === 'ready' && contact.postCount === postCount) return contact
      dirty = true
      return { ...contact, postCount, postCountStatus: 'ready' }
    })
    return dirty ? api.sort(next) : previous
  })
  api.progress({ resolved: total, total, running: false })
  if (changed) {
    // A failed cache write must not hide the live result. The next mount
    // revalidates independently of whether this write succeeded.
    try {
      await api.persist({ ...cached, ...counts })
    } catch {
      if (api.current()) return { state: 'completed', detail: '已更新条数，未能写入缓存' }
    }
  }
  if (api.current()) return { state: 'completed', detail: '朋友圈条数已更新' }
}
