// No Electron or WeChat profile needed. Exercise the actual helper sources
// embedded in the 6.3.1 dialog and main process.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const helpers = {}
for (const name of ['moments-ranking', 'moments-counts', 'moments-page', 'moments-projection', 'moments-preview']) {
  const url = new URL('../scripts/report/' + name + '.js', import.meta.url)
  vm.runInNewContext(readFileSync(url, 'utf8'), helpers)
}
const { loadMomentsRanks, momentLikeName, readMomentsCounts } = helpers

test('all same-second pages count exactly once, preserving identities and multiple comments', async () => {
  const pages = [],
    progress = []
  const posts = Array.from({ length: 121 }, (_, i) => ({
    id: String(i + 1),
    createTime: 1234,
    likes: ['A', 'A'],
    likeUsers: [
      { username: 'a', nickname: 'A' },
      { username: 'a', nickname: 'duplicate' },
      { username: 'b', nickname: 'A' },
    ],
    comments: [{ nickname: 'A' }, { nickname: 'A' }],
  }))
  posts.splice(50, 0, posts[49])
  const result = await loadMomentsRanks(
    async (size, offset) => {
      pages.push(offset)
      return { success: true, timeline: posts.slice(offset, offset + size) }
    },
    50,
    () => true,
    (n) => progress.push(n),
  )
  assert.deepEqual(pages, [0, 50, 100])
  assert.deepEqual(progress, [50, 99, 121])
  assert.equal(result.totalPosts, 121)
  assert.equal(result.likes.length, 2)
  assert.notEqual(result.likes[0].key, result.likes[1].key)
  assert.equal(result.likes[0].count, 121)
  assert.equal(result.likes[1].count, 121)
  assert.equal(result.comments[0].count, 242)
})

test('old object likes, string likes and renamed users display without object coercion', async () => {
  const rows = [
    { id: 'p', createTime: 2, likes: [{ username: 'a', nickname: 'new' }, 'friend'] },
    { id: 'q', createTime: 1, likes: [{ username: 'a', nickname: 'old' }] },
  ]
  const result = await loadMomentsRanks(
    async () => ({ success: true, timeline: rows }),
    5,
    () => true,
    () => {},
  )
  assert.equal(result.likes[0].name, 'new')
  assert.equal(result.likes[0].count, 2)
  assert.equal(result.likes[1].name, 'friend')
  assert.equal(momentLikeName(rows[0].likes[0]), 'new')
  assert.equal(momentLikeName('friend'), 'friend')
  assert.equal(momentLikeName({ username: 'user' }), 'user')
})

test('cancelled scans do not update a different contact, and stuck pages fail explicitly', async () => {
  const page = async () => ({ success: true, timeline: [{ id: 'a' }] })
  const result = await loadMomentsRanks(
    page,
    1,
    () => false,
    () => assert.fail(),
  )
  assert.equal(result, undefined)
  await assert.rejects(
    loadMomentsRanks(
      page,
      1,
      () => true,
      () => {},
    ),
    /分页/,
  )
  await assert.rejects(
    loadMomentsRanks(
      async () => ({ success: false }),
      1,
      () => true,
      () => {},
    ),
    /加载/,
  )
})

test('grouped count supports both author columns and falls back on unknown schemas', async () => {
  for (const column of ['user_name', 'userName', 'other']) {
    const counts = await readMomentsCounts({
      async execQuery(kind, path, query) {
        assert.equal(kind, 'sns')
        assert.equal(path, '')
        if (query.startsWith('PRAGMA')) return { success: true, rows: [{ name: column }] }
        assert.ok(query.endsWith('GROUP BY ' + column.toLowerCase()))
        return {
          success: true,
          rows: [
            { author: 'a', posts: 2 },
            { author: 'b', posts: 1 },
          ],
        }
      },
    })
    if (column === 'other') assert.equal(counts, null)
    else assert.deepEqual({ ...counts }, { a: 2, b: 1 })
  }
})

const { momentsPage, momentsCursor, readMomentsForExport } = helpers

test('date navigation and export retain same-second posts across all pages', async () => {
  const rows = Array.from({ length: 121 }, (_, id) => ({ id: String(id), createTime: 1000 }))
  const fetchPage = async (size, offset) => ({ success: true, timeline: rows.slice(offset, offset + size) })
  const loaded = []
  while (loaded.length < rows.length) {
    const { offset, end } = momentsCursor(null, loaded)
    const result = await momentsPage(fetchPage, 20, offset, undefined, '', false, undefined, end, () => false)
    assert(result.timeline.length)
    loaded.push(...result.timeline)
  }
  assert.deepEqual(loaded, rows)
  const counts = []
  const exported = await readMomentsForExport(
    fetchPage,
    () => null,
    (n) => counts.push(n),
  )
  assert.deepEqual([...exported.posts], rows)
  assert.deepEqual(counts, [50, 100, 121])
  const day = new Date(2024, 2, 10)
  const midnight = new Date(2024, 2, 11).getTime() / 1000
  const cursor = momentsCursor(day, [{ createTime: midnight }, { createTime: midnight - 1 }])
  assert.equal(cursor.end, midnight - 1)
  assert.equal(cursor.offset, 1)
  assert.equal(day.getDate(), 10)
})

test('comment search distinguishes matched posts from scanned rows and respects cancellation', async () => {
  const rows = Array.from({ length: 411 }, (_, id) => ({
    id: String(id),
    createTime: 1,
    contentDesc: id === 10 ? 'KEY' : '',
    comments: [{ content: id % 200 === 1 ? 'key' : '' }],
  }))
  const calls = []
  const read = async (size, offset, users, keyword, start, end) => {
    calls.push(offset)
    assert.equal(keyword, '')
    assert.equal(end, 100)
    return { success: true, timeline: rows.slice(offset, offset + size) }
  }
  const result = await momentsPage(read, 2, 2, [], 'Key', true, 0, 100, () => false)
  assert.deepEqual(
    Array.from(result.timeline, (p) => p.id),
    ['201', '401'],
  )
  assert.deepEqual(calls, [0, 200, 400])
  const cancelled = await momentsPage(read, 1, 0, [], 'Key', true, 0, 100, () => true)
  assert.equal(cancelled.success, false)
})

test('export supports pause and rejects an incomplete scan', async () => {
  let calls = 0
  const page = async () => ({ success: true, timeline: Array.from({ length: 50 }, (_, id) => ({ id })) })
  const paused = await readMomentsForExport(
    page,
    () => (calls++ ? 'paused' : null),
    () => {},
  )
  assert.equal(paused.reason, 'paused')
  assert.equal(paused.posts.length, 50)
  await assert.rejects(
    readMomentsForExport(
      page,
      () => null,
      () => {},
    ),
    /分页/,
  )
  await assert.rejects(
    readMomentsForExport(
      async () => ({ success: false, error: 'read failed' }),
      () => null,
      () => {},
    ),
    /read failed/,
  )
})

test('legacy likes deduplicate by name without dropping repeated comments', async () => {
  const row = {
    id: 'first',
    likes: ['A', { nickname: ' A ' }, null, 'A', { username: 'distinct', nickname: 'A' }],
    comments: [{ nickname: 'A' }, { nickname: 'A' }],
  }
  const ranks = await loadMomentsRanks(
    async () => ({ success: true, timeline: [row] }),
    50,
    () => true,
    () => {},
  )
  assert.deepEqual(Array.from(ranks.likes, (p) => p.count), [1, 1])
  assert.equal(ranks.comments[0].count, 2)
})

const { syncMomentsCounts } = helpers

function countFixture(n = 2) {
  const cached = { other: 17 }
  const rows = Array.from({ length: n }, (_, i) => {
    const username = 'contact' + i
    cached[username] = 5
    return { username, postCountStatus: 'ready', postCount: 5 }
  })
  const log = { updates: 0, sorts: 0, queries: 0, progress: [], initial: rows, rows }
  const api = {
    query: async () => {
      log.queries++
      return { success: true, counts: { contact1: 6 } }
    },
    current: () => true,
    cancelled: () => false,
    progress: (value) => log.progress.push(value),
    update: (fn) => {
      log.updates++
      log.rows = fn(log.rows)
    },
    sort: (next) => {
      log.sorts++
      return next.sort((a, b) => b.postCount - a.postCount)
    },
    persist: async (counts) => {
      log.saved = counts
    },
  }
  return { cached, log, api, run: () => syncMomentsCounts(rows, cached, api) }
}

test('all warm contact totals refresh in one read, sort and state change', async () => {
  const { log, run } = countFixture(600)
  assert.equal((await run()).state, 'completed')
  assert.equal(log.queries, 1)
  assert.equal(log.sorts, 1)
  assert.equal(log.updates, 1)
  assert.equal(log.rows[0].username, 'contact1')
  assert.equal(log.rows[0].postCount, 6)
  assert.equal(log.rows[1].postCount, 0)
  assert.equal(log.saved.contact1, 6)
  assert.equal(log.saved.other, 17)
  assert.equal(log.progress.at(-1).resolved, 600)
  assert.equal(log.progress.at(-1).running, false)
})

test('no-op revalidation avoids a write, sort and list replacement', async () => {
  const { log, api, cached, run } = countFixture()
  api.query = async () => ({ success: true, counts: cached })
  assert.equal((await run()).state, 'completed')
  assert.equal(log.sorts, 0)
  assert.equal(log.rows, log.initial)
  assert.equal(log.saved, undefined)
})

test('failed and cancelled queries preserve known totals and end progress', async () => {
  for (const mode of ['throws', 'error', 'negative', 'malformed', 'cancel']) {
    const { api, log, run } = countFixture()
    api.query = async () => {
      if (mode === 'throws') throw Error('no database')
      if (mode === 'malformed') return { success: true, counts: [] }
      return { success: mode !== 'error', counts: { contact1: -1 } }
    }
    api.cancelled = () => mode === 'cancel'
    assert.equal((await run()).state, mode === 'cancel' ? 'canceled' : 'failed')
    assert.equal(log.rows[0].postCount, 5)
    assert.equal(log.updates, 0)
    assert.equal(log.saved, undefined)
    assert.equal(log.progress.at(-1).running, false)
    assert.ok(log.progress.at(-1).message)
  }
})

test('an account switch discards a late query and a failed cache write keeps fresh values', async () => {
  const old = countFixture()
  const inflight = old.run()
  old.api.current = () => false
  assert.equal(await inflight, undefined)
  assert.equal(old.log.updates, 0)
  assert.equal(old.log.saved, undefined)
  const fresh = countFixture()
  fresh.api.persist = async () => {
    throw Error('disk full')
  }
  assert.equal((await fresh.run()).state, 'completed')
  assert.equal(fresh.log.rows[0].postCount, 6)
})

test('compact rank responses preserve identities, comment counts and legacy names', async () => {
  const { momentsRankPage } = helpers
  const extra = { content: 'private-text', media: [{ url: 'private-url' }], rawXml: 'private-xml' }
  const original = {
    success: true,
    timeline: [
      { tid: '1', createTime: 1, likes: ['old'], ...extra },
      { id: '2', createTime: 2, ...extra, likeUsers: [{ username: 'id', nickname: 'old', ...extra }],
        comments: [1, 2].map(() => ({ username: 'id', nickname: 'old', ...extra })) },
    ],
  }
  const compact = momentsRankPage(original)
  assert.doesNotMatch(JSON.stringify(compact), /private/)
  const ranks = (data) => loadMomentsRanks(async () => data, 100, () => true, () => {})
  assert.deepEqual(await ranks(compact), await ranks(original))
  assert.equal((await ranks(compact)).comments[0].count, 2)
  const failure = { success: false, error: 'read failed' }
  assert.equal(momentsRankPage(failure), failure)
})

test('media errors distinguish transient failures without exposing addresses or looping on unavailable assets', () => {
  const { momentsRetryable, momentsPreviewError } = helpers
  for (const status of [401, 403, 404, 410, 429]) assert.equal(momentsRetryable({ status }), false)
  for (const status of [408, 500, 502]) assert.equal(momentsRetryable({ status }), true)
  assert.equal(momentsRetryable({ invalid: true }), false)
  assert.equal(momentsRetryable({ error: '无法识别图片格式' }), false)
  assert.match(momentsPreviewError({ status: 404 }), /不可用/)
  assert.match(momentsPreviewError({ status: 403 }), /受限/)
  assert.match(momentsPreviewError({ error: 'ETIMEDOUT' }), /超时/)
  assert.doesNotMatch(momentsPreviewError({ error: 'https://example.test/private' }), /private|https/)
})

test('contact pages count rows separately from distinct posts and allow retry after a duplicate page', () => {
  const {mergeMomentsPage} = helpers
  const rows = ids => ids.map(id => ({id, createTime: 1234}))
  const first = mergeMomentsPage({posts: [], offset: 0}, rows([1, 2, 3]), 3)
  const repeat = mergeMomentsPage(first, rows([1, 2, 3]), 3)
  assert.equal(repeat.retry, true)
  assert.equal(repeat.more, true)
  assert.equal(repeat.offset, 3)
  const next = mergeMomentsPage(repeat, rows([3, 4, 5]), 3)
  assert.equal(next.offset, 6)
  assert.equal(next.posts.length, 5)
  assert.equal(next.retry, false)
  const last = mergeMomentsPage(next, rows([6, 6]), 3)
  assert.equal(last.more, false)
  assert.equal(last.offset, 8)
  assert.deepEqual([...last.posts.map(item => item.id)], [1, 2, 3, 4, 5, 6])
})
