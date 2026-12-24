// Only the ranking needs this projection. Do it in the DB worker before
// the two process boundaries, and omit post text, XML, comment bodies,
// URLs and media descriptors entirely. The normal feed stays unchanged.
function momentsRankPage(page) {
  if (!page?.success || !Array.isArray(page.timeline)) return page
  const person = (value) =>
    typeof value === 'string' ? value : { username: value?.username, nickname: value?.nickname }
  return {
    success: true,
    timeline: page.timeline.map((post) => ({
      id: post.id ?? post.tid,
      createTime: post.createTime,
      likeUsers: (post.likeUsers?.length ? post.likeUsers : post.likes || []).map(person),
      comments: (post.comments || []).map(person),
    })),
  }
}
