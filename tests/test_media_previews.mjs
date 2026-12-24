import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, realpath, rm, symlink } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

function helpers(api = {}) {
  const context = { require: createRequire(import.meta.url), URL, setTimeout, clearTimeout, window: { electronAPI: api } }
  for (const name of ['chat-files', 'chat-preview', 'moments-check', 'moments-preview']) {
    const file = new URL('../scripts/report/' + name + '.js', import.meta.url)
    vm.runInNewContext(readFileSync(file, 'utf8'), context)
  }
  return context
}

const base = 'a1'.repeat(16)
const other = 'b2'.repeat(16)
const sessionId = 'Example_ID'
const folder = createHash('md5').update(sessionId).digest('hex')

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'weflow-fixture-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const context = { accountDir: dir }
  const service = {
    resolveSessionDirForStorage: () => folder,
    resolveYearMonthFromCreateTime: () => '2024-01',
    isOperationCurrent: ctx => ctx === context && !ctx.stale,
    getStaleOperationResult: () => ({ success: false, stale: true }),
  }
  const message = { sessionId, imageDatName: base, createTime: 1704067200 }
  const images = join(dir, 'msg', 'attach', folder, '2024-01', 'Img')
  const bubble = join(dir, 'cache', '2024-01', 'Message', folder, 'Bubble')
  const create = async (file, content = 'fixture') => {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
    return file
  }
  return { service, context, message, images, bubble, create }
}

test('chat parsing prioritizes exact DAT names over unrelated or oversized hex tokens', () => {
  const { chatDatName } = helpers()
  for (const suffix of ['', '_b', '_hd', '_h', '_t', '.t', '_thumb']) {
    assert.equal(chatDatName('C:\\Img\\' + base.toUpperCase() + suffix + '.DAT'), base)
    assert.equal(chatDatName(other + ' ' + base + suffix + '.dat more', true), base)
  }
  for (const invalid of ['', base + '1.dat', base.slice(0, 31) + '.dat', base + 'x.dat', '../abc', base.repeat(2)]) {
    assert.equal(chatDatName(invalid), undefined)
  }
})

test('failed full-size image falls back to its bubble then its thumbnail, each once', async t => {
  const { chatReadVariants } = helpers()
  const { service, context, message, images, bubble, create } = await fixture(t)
  const first = await create(join(images, base + '.dat'))
  const preview = await create(join(bubble, base + '_b.dat'))
  const thumb = await create(join(images, base + '_t.dat'))
  const read = []
  const result = await chatReadVariants(service, message, context, first, async file => {
    read.push(file)
    if (file === first) throw Error('unreadable')
    return { success: file === thumb }
  })
  assert.equal(result.success, true)
  assert.deepEqual(read, [first, preview, thumb])
})

test('only exact siblings are eligible, including on a miss, and scanning can be disabled', async t => {
  const { chatLocalVariants } = helpers()
  const { service, context, message, images, bubble, create } = await fixture(t)
  const ok = await create(join(bubble, base + '_b.dat'))
  await create(join(images, base + '.dat'), '')
  await create(join(images, other + '_t.dat'))
  await create(join(images.replace(folder, other), base + '.dat'))
  await create(join(images.replace('2024-01', '2024-02'), base + '.dat'))
  await symlink(ok, join(images, base + '_h.dat'))
  assert.deepEqual([...await chatLocalVariants(service, message, context)], [ok])
  assert.equal((await chatLocalVariants(service, {...message, allowFilesystemScan: false}, context)).length, 0)
  assert.equal((await chatLocalVariants(service, {...message, imageDatName: 'unsafe'}, context)).length, 0)
})

test('account changes invalidate results and success needs no additional file operations', async t => {
  const { chatReadVariants } = helpers()
  const { service, context, message } = await fixture(t)
  service.resolveYearMonthFromCreateTime = () => assert.fail('unnecessary file scan')
  const run = read => chatReadVariants(service, message, context, 'already-located', read)
  assert.equal((await run(() => ({ success: true }))).success, true)
  assert.equal((await run(() => ({ success: false, error: '未配置图片解密密钥' }))).success, false)
  assert.equal((await run(() => { context.stale = true; return { success: true } })).stale, true)
})

test('chat errors distinguish absent files and codec failures without showing paths', () => {
  const { chatImageFailure, chatNeedsMessageLookup } = helpers()
  const failure = { error: 'Rust原生解密不可用或解密失败 /private/id.dat', failureKind: 'not_found' }
  assert.equal(chatNeedsMessageLookup(failure), false)
  assert.match(chatImageFailure(failure)[1], /解码/)
  assert.doesNotMatch(chatImageFailure(failure).join(' '), /private|Rust|id.dat/)
  assert.equal(chatNeedsMessageLookup({ error: '未找到图片文件' }), true)
  assert.match(chatImageFailure({ error: '未找到图片文件' })[0], /本机未找到/)
  assert.match(chatImageFailure({ error: '未配置图片解密密钥' })[0], /配置/)
})

test('cover and original have separate safe diagnostics, no retry storm on a rate limit', async () => {
  let count = 0
  const { snsRequestMedia, momentsRetryable, momentsPreviewError } = helpers({ sns: {
    proxyImage: async ({url}) => {
      count++
      if (url === 'throw') throw Error('private')
      return { success: false, status: Number(url), error: 'https://private/' }
    },
  } })
  const result = await snsRequestMedia('302', '410')
  assert.match(result.detail, /302.*410/)
  assert.doesNotMatch(result.detail, /private/)
  assert.equal(momentsRetryable(result), false)
  assert.equal((await snsRequestMedia('429', '200')).status, 429)
  assert.equal(count, 3)
  assert.match(momentsPreviewError(await snsRequestMedia('throw')), /未响应/)
  assert.match(momentsPreviewError(await snsRequestMedia('')), /地址/)
  await snsRequestMedia('404', '200', null, null, () => true)
  assert.equal(count, 5)
})

test('no cache is distinct from invalid media and a cover is usable without an original', () => {
  const { momentsMediaSummary } = helpers()
  const post = { media: [
    {url: 'https://example.test/a.mp4', thumb: 'https://example.test/poster'},
    {url: 'https://example.test/only.jpg'}, {url: 'not a URL'}, {thumb: 'https://example.test/t'},
    {url: 'file:///private/id.png'}, {url: 'https://user:pass@example.test/a'},
  ] }
  const result = momentsMediaSummary(post, url => url.endsWith('/poster'), url => url.endsWith('.mp4'))
  assert.deepEqual({...result}, { posts: 1, items: 6, cached: 1, remote: 2, invalid: 3, noPoster: 1, noSource: 1, video: 1 })
})

test('checker pages, deduplicates, returns only counts and is scoped to each window', async t => {
  const { makeMomentsChecker } = helpers()
  const { context } = await fixture(t)
  await writeFile(join(context.accountDir, base + '.jpg'), 'cache')
  const offsets = []
  const rows = Array.from({length: 165}, (_, index) => ({
    id: String(index), username: index < 40 ? 'me' : 'person', content: 'text-private',
    media: [{url: 'https://private/source', thumb: 'https://private/preview'}],
  }))
  rows.splice(160, 0, rows[159])
  const service = {
    configService: {getMyWxidCleaned: () => 'me'},
    getContactCacheScope: () => 'current',
    getSnsCacheDir: () => context.accountDir,
    getCacheFilePath: () => join(context.accountDir, base + '.jpg'),
    getTimeline: async (limit, offset) => {
      offsets.push(offset)
      return {success: true, timeline: rows.slice(offset, offset + limit)}
    },
  }
  const sender = {isDestroyed: () => false}
  const scan = makeMomentsChecker(service, () => false)
  const first = await scan(sender, 'start')
  assert.equal(first.all.posts, 160)
  assert.equal((await scan({}, 'next')).failed, true)
  const result = await scan(sender, 'next')
  assert.equal(result.done, true)
  assert.equal(result.all.cached, 165)
  assert.equal(result.mine.posts, 40)
  assert.doesNotMatch(JSON.stringify(result), /private|person|source/)
  assert.deepEqual(offsets, [0, 160])
  await scan(sender, 'start')
  await scan(sender, 'stop')
  assert.equal((await scan(sender, 'next')).failed, true)
  service.getTimeline = async () => {
    service.getContactCacheScope = () => 'changed'
    return {success: true, timeline: rows.slice(0, 10)}
  }
  assert.equal((await scan(sender, 'start')).failed, true)
})
