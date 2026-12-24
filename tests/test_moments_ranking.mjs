// No Electron or WeChat profile needed. Exercise the actual helper sources
// embedded in the 6.3.1 dialog and main process.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const helpers = {}
for (const name of ['moments-ranking', 'moments-counts', 'moments-page']) {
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
