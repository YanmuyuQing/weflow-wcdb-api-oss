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
