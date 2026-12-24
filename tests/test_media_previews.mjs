import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, realpath, rm, symlink } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import {PassThrough} from 'node:stream'
import {setTimeout as pause} from 'node:timers/promises'
import vm from 'node:vm'

function helpers(api = {}) {
  const context = { require: createRequire(import.meta.url), URL, AbortSignal, AbortController, setTimeout, clearTimeout, window: { electronAPI: api } }
  for (const name of ['chat-files', 'chat-preview', 'moments-check', 'moments-preview', 'moments-cache', 'moments-transport', 'moments-sample', 'moments-references']) {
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

test('signed addresses preserve path, unrelated parameters and cover-specific credentials', () => {
  const { momentsAddress } = helpers()
  const base = 'https://mmsns.qpic.cn/f/150'
  assert.equal(momentsAddress('  <![CDATA[ http://mmsns.qpic.cn/f/150?a=3&amp;token=cover&amp;idx=2 ]]> ', 'original'),
    base + '?a=3&token=cover&idx=2')
  assert.equal(momentsAddress(base + '?a=?b&idx=2#hashtag', 'id'), base + '?a=?b&idx=2&token=id#hashtag')
  assert.equal(momentsAddress(base + '?foo=a%2Bb', 'cover', true), base + '?token=cover&idx=1&foo=a%2Bb')
  assert.equal(momentsAddress('', 'id'), '')
})

test('a transport retry requires TLS, an approved hostname and the same HTTPS address', async () => {
  const { momentsOpenResponse, momentsConnectionCode, momentsCDN } = helpers()
  const address = 'https://mmsns.qpic.cn/f/150?a=b'
  const calls = []
  const options = {
    primary: async () => { throw Error('ERR_TLS_CERT_ALTNAME_INVALID') },
    secondary: async (url, headers) => { calls.push([url, Object.keys(headers)]); return 'ok' },
  }
  assert.equal(await momentsOpenResponse(address, {Cookie: 'a', Range: 'bytes=0-31'}, options), 'ok')
  assert.deepEqual(calls, [[address, ['Accept', 'Range']]])
  for (const invalid of ['http://mmsns.qpic.cn/a', 'https://example.test/?q=qpic.cn', 'https://evilqpic.cn/',
    'https://mmsns.qpic.cn.bad.example', 'https://user@mmsns.qpic.cn/', 'https://mmsns.qpic.cn:7777/x']) {
    assert.equal(momentsCDN(invalid), '')
    await assert.rejects(momentsOpenResponse(invalid, {}, options))
  }
  await assert.rejects(momentsOpenResponse(address, {}, {...options, primary: async () => { throw Error('ETIMEDOUT') }}))
  assert.equal(calls.length, 1)
  assert.equal(momentsConnectionCode(Error('certificate has expired')), 'TLS_DATE')
  assert.equal(momentsConnectionCode(Error('unable to verify the first certificate')), 'TLS_CHAIN')
})

test('preview checks read only status, destroy streams and skip non-media origins', async () => {
  const { momentsCheckCover } = helpers()
  const address = 'https://mmsns.qpic.cn/f/150'
  const controller = new AbortController()
  for (const [statusCode, expected] of [[206, 'reachable'], [200, 'reachable'], [401, 'denied'], [404, 'gone'], [429, 'limited'], [500, 'other']]) {
    let destroyed = false
    const result = await momentsCheckCover(address, controller.signal, async (url, headers) => {
      assert.equal(headers.Range, 'bytes=0-31')
      assert.equal(url, address)
      return {statusCode, on() {}, destroy() {destroyed = true}}
    })
    assert.equal(result, expected)
    assert.equal(destroyed, true)
  }
  assert.equal(await momentsCheckCover('https://example.test/a', controller.signal, () => assert.fail()), 'skipped')
  controller.abort()
  assert.equal(await momentsCheckCover(address, controller.signal, () => assert.fail()), 'skipped')
})

test('sample excludes originals and videos, caps concurrency and stops on rate limits', async () => {
  const { momentsQueueCover, momentsCheckBatch, momentsProbeCounts } = helpers()
  const state = {
    pending: [], failures: 0, otherItems: 0, controller: new AbortController(),
    personal: {...momentsProbeCounts(), queued: 0}, others: {...momentsProbeCounts(), queued: 0},
  }
  const cover = 'https://mmsns.qpic.cn/cover'
  const queue = item => momentsQueueCover(state, true, item, url => url.endsWith('.mp4'))
  queue({url: cover, thumb: cover})
  queue({thumb: cover + '.mp4'})
  queue({thumb: 'https://example.test/cover'})
  for (let i = 0; i < 2000; i++) queue({thumb: cover + i})
  assert.equal(state.personal.skipped, 3)
  assert.equal(state.pending.length, 1497)
  let calls = 0
  await momentsCheckBatch(state, async () => ++calls === 1 ? 'limited' : 'gone')
  assert.equal(calls, 2)
  assert.equal(state.stopReason, 'limited')
  assert.equal(state.personal.gone, 1)
})

test('account cache index checks exact names and avoids symlinks or unrelated files', async t => {
  const { momentsLocalIndex, momentsCacheMatch } = helpers()
  const {context, create} = await fixture(t)
  const account = context.accountDir
  const cache = join(account, 'cache', '2024-05', 'Sns', 'Img', base.slice(0, 2))
  const path = await create(join(cache, base.slice(2)))
  await create(join(cache, base.slice(2) + '.tmp'))
  await symlink(path, join(cache, other.slice(2)))
  const index = await momentsLocalIndex({
    configService: {getMyWxidCleaned: () => 'me', get: () => 'root', getAccountDir: () => account},
  })
  assert.equal(index.size, 1)
  assert.equal(index.get(base).length, 1)
  assert.equal(momentsCacheMatch(index, {md5: base}), true)
  assert.equal(momentsCacheMatch(index, {md5: other}), false)
})

test('backup covers stay with their own media item and never receive original credentials', async () => {
  const calls = []
  const context = helpers({sns: {proxyImage: async request => {
    calls.push(request)
    return request.url.endsWith('backup') ? {success: true, dataUrl: 'data:image/jpeg;base64,test'} :
      {success: false, status: 404}
  }}})
  const source = 'https://mmsns.qpic.cn/image'
  const mirror = 'https://mmsns.qpic.cn/backup'
  const xml = '<mediaList><media><id>74</id><url md5="' + base + '">' + source + '</url>' +
    '<LivePhoto><media><url>https://example.test/wrong</url></media></LivePhoto>' +
    '<coverUrl><![CDATA[' + mirror + ']]></coverUrl></media>' +
    '<media><url>' + source + '2</url><coverUrl>https://example.test/leak</coverUrl></media></mediaList>'
  const media = [{url: source}, {url: source + '2'}]
  const refs = context.momentsReferences(xml, media)
  assert.deepEqual([...refs[0].ids], ['74', base])
  assert.deepEqual([...refs[0].alternatives], [mirror])
  assert.equal(refs[1].alternatives.length, 0)
  assert.equal(context.momentsReferences(xml, media.slice(1)).length, 0)
  assert.equal(context.momentsReferences(xml, [media[1], media[0]])[0], null)
  const result = await context.snsRequestMedia('cover', source, 'private', 'previous', () => false, [mirror])
  assert.equal(result.success, true)
  assert.deepEqual({...calls[2]}, {url: mirror})
})

test('alternate covers are not requested after cancellation or throttling', async () => {
  let total = 0
  const {snsRequestMedia} = helpers({sns: {proxyImage: async () => {
    total++
    return {success: false, status: total === 2 ? 429 : 404}
  }}})
  const failure = await snsRequestMedia('thumb', 'source', null, null, () => false, ['alt'])
  assert.equal(failure.status, 429)
  assert.equal(total, 2)
  await snsRequestMedia('thumb', 'source', null, null, () => true, ['alt'])
  assert.equal(total, 3)
})

test('timeouts apply to header delay and stalled reads, not the total length of a healthy transfer', async () => {
  const { momentsOpenResponse, momentsReadResponse } = helpers()
  const url = 'https://mmsns.qpic.cn/fixture'
  let controller
  const primary = async (address, headers, signal) => {
    controller = signal
    return new PassThrough()
  }
  const response = await momentsOpenResponse(url, {}, {primary, timeout: 15})
  const chunks = []
  momentsReadResponse(response, stream => stream.on('data', chunk => chunks.push(chunk)), assert.fail, 150)
  for (let i = 0; i < 6; i++) {
    await pause(35)
    response.write('x')
  }
  assert.equal(controller.aborted, false)
  response.end()
  assert.equal(chunks.length, 6)

  const stalled = new PassThrough()
  const error = await new Promise(resolve => momentsReadResponse(stalled, () => {}, resolve, 20))
  assert.match(error.message, /ETIMEDOUT/)
  assert.equal(stalled.destroyed, true)
  const delayed = (address, headers, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')))
  })
  await assert.rejects(momentsOpenResponse(url, {}, {primary: delayed, timeout: 20}), /aborted/)
})

test('source descriptions distinguish recovered previews without exposing addresses or paths', () => {
  const { chatDisplaySource, momentsDisplaySource } = helpers()
  assert.equal(chatDisplaySource('file:///dir/name_b.jpg?cache'), '图片（气泡预览）')
  assert.equal(chatDisplaySource('/dir/name_t.png'), '图片（缩略图）')
  assert.equal(chatDisplaySource('data:image/jpg;base64,test'), '图片')
  assert.equal(momentsDisplaySource({usedAlternative: true}, true), '朋友圈备用封面')
  assert.equal(momentsDisplaySource({videoPath: '/private'}, true), '朋友圈视频帧预览')
  assert.equal(momentsDisplaySource({usedOriginal: true}, false), '朋友圈原图预览')
})
