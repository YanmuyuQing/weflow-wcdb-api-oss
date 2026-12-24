// Count authors without materializing the XML, media and interactions of
// every post. The caller retains the existing account-scoped cache and fallback.
async function readMomentsCounts(service) {
  const columns = await service.execQuery('sns', '', 'PRAGMA table_info(SnsTimeLine)')
  if (!columns?.success || !Array.isArray(columns.rows)) return null
  const names = columns.rows.map((row) => String(row.name || '').toLowerCase())
  const field = ['user_name', 'username'].find((name) => names.includes(name))
  if (!field) return null
  const result = await service.execQuery(
    'sns',
    '',
    'SELECT ' + field + ' AS author, COUNT(*) AS posts FROM SnsTimeLine GROUP BY ' + field,
  )
  if (!result?.success || !Array.isArray(result.rows) || !result.rows.length) return null
  const counts = Object.create(null)
  for (const row of result.rows) {
    const author = String(row.author || '').trim()
    if (!author || !Number.isSafeInteger(row.posts) || row.posts < 0) return null
    counts[author] = (counts[author] || 0) + row.posts
  }
  return counts
}

// Export through the same fixed date filter as the feed. Never silently
// save a partial report after an IPC error or a non-advancing page.
async function readMomentsForExport(fetchPage, stopped, progress) {
  const posts = [],
    seen = new Set()
  for (let offset = 0; ; offset += 50) {
    const reason = stopped()
    if (reason) return { posts, reason }
    const page = await fetchPage(50, offset)
    if (!page?.success || !Array.isArray(page.timeline)) throw Error(page?.error || '获取朋友圈导出数据失败')
    const before = posts.length
    for (const post of page.timeline) {
      if (seen.has(post.id)) continue
      seen.add(post.id)
      posts.push(post)
    }
    if (posts.length > before) progress(posts.length)
    if (page.timeline.length < 50) return { posts }
    if (before === posts.length) throw Error('朋友圈导出分页没有更新')
  }
}
