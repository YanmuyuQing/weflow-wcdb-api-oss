// Embedded in the WeFlow 6.3.1 contact dialog by patch_weflow_reports.py.
// Accumulate only ranks and IDs. A full timeline also contains XML and media.
async function loadMomentsRanks(fetchPage, pageSize, current, progress) {
  const posts = new Set()
  const likes = new Map(),
    comments = new Map()
  const clean = (text) => (typeof text === 'string' ? text.trim() : '')
  function add(map, person, time, seen) {
    const id = clean(person?.username)
    const name = clean(person?.nickname) || clean(person) || id
    if (!name) return
    const key = id ? 'id:' + id : 'name:' + name
    if (id && seen?.has(id)) return
    if (id) seen?.add(id)
    let row = map.get(key)
    if (!row) {
      row = { key, name, count: 0, latestTime: time }
      map.set(key, row)
    }
    ++row.count
    if (time > row.latestTime || row.name === id) row.name = name
    row.latestTime = Math.max(row.latestTime, time)
  }
  let offset = 0
  for (;;) {
    const result = await fetchPage(pageSize, offset)
    if (!current()) return
    if (!result?.success || !Array.isArray(result.timeline))
      throw Error(result?.error || '加载朋友圈排行失败')
    const before = posts.size
    for (const post of result.timeline) {
      const id = String(post.id ?? post.tid ?? '')
      if (!id || posts.has(id)) continue
      posts.add(id)
      const time = Number(post.createTime) || 0
      const seen = new Set()
      const users = post.likeUsers?.length ? post.likeUsers : post.likes
      for (const user of users || []) add(likes, user, time, seen)
      for (const user of post.comments || []) add(comments, user, time)
    }
    progress(posts.size)
    if (result.timeline.length < pageSize) break
    if (before === posts.size) throw Error('朋友圈分页没有更新，请重新打开排行')
    offset += result.timeline.length
  }
  const sorted = (map) =>
    [...map.values()].sort(
      (a, b) =>
        b.count - a.count ||
        b.latestTime - a.latestTime ||
        a.name.localeCompare(b.name, 'zh-CN') ||
        a.key.localeCompare(b.key),
    )
  return { likes: sorted(likes), comments: sorted(comments), totalPosts: posts.size }
}

function momentLikeName(person) {
  if (typeof person === 'string') return person
  return person?.nickname || person?.username || '未知用户'
}
