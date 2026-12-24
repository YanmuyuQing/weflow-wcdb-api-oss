// Explicit, cancellable check. Read at most a tiny range on the normal
// thumbnail host. Never request an original, a video or an arbitrary URL.
function momentsProbeCounts() {
  return {checked: 0, reachable: 0, gone: 0, denied: 0, security: 0, other: 0, skipped: 0}
}

function momentsQueueCover(state, mine, item, isVideo) {
  if (!mine && state.otherItems++ % 140 !== 0) return
  const stats = mine ? state.personal : state.others
  if (stats.checked + stats.skipped + stats.queued >= (mine ? 1500 : 200)) return
  if (!momentsCDN(item?.thumb) || item.thumb === item.url || isVideo(item.thumb)) {
    stats.skipped++
    return
  }
  stats.queued++
  state.pending.push({address: item.thumb, mine})
}

async function momentsCheckCover(address, cancel, open = momentsOpenResponse) {
  if (!momentsCDN(address) || cancel.aborted) return 'skipped'
  let response
  try {
    response = await open(address, {
      'User-Agent': 'MicroMessenger Client', Accept: 'image/*,*/*;q=0.8', Range: 'bytes=0-31',
    }, {cancel, timeout: 8000})
    const status = response.statusCode
    if (status === 429) return 'limited'
    if (status === 404 || status === 410) return 'gone'
    if (status === 401 || status === 403) return 'denied'
    if (status === 200 || status === 206) {
      const type = response.headers?.['content-type'] || ''
      if (/^(?:text\/|application\/(?:json|xml))/i.test(type) || response.headers?.['content-length'] === '0') return 'other'
      return 'reachable'
    }
    return 'other'
  } catch (cause) {
    return momentsConnectionCode(cause).startsWith('TLS_') ? 'security' : 'other'
  } finally {
    response?.on('error', () => {})
    response?.destroy()
  }
}

async function momentsCheckBatch(state, check = momentsCheckCover) {
  const rows = state.pending.splice(0, 2)
  const answers = await Promise.all(rows.map(row => check(row.address, state.controller.signal)))
  for (let index = 0; index < rows.length; ++index) {
    const stats = rows[index].mine ? state.personal : state.others
    const result = answers[index]
    stats.queued--
    if (result === 'limited') state.stopReason = 'limited'
    if (result === 'skipped') { stats.skipped++; continue }
    stats.checked++
    stats[result === 'limited' ? 'other' : result]++
    state.failures = ['other', 'security', 'denied'].includes(result) ? state.failures + 1 : 0
    if (state.failures >= 6) state.stopReason ||= 'offline'
  }
}
