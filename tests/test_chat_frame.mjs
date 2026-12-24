import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {mkdtemp, mkdir, copyFile, chmod, rm, realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

const file = new URL('../scripts/report/chat-frame.js', import.meta.url)
const context = {require: createRequire(import.meta.url), Buffer, process: {platform: 'darwin'}}
vm.runInNewContext(readFileSync(file, 'utf8'), context)
const {chatFrameJpeg, chatIsWxgf} = context

// One 320x240 synthetic RGB gradient encoded by VideoToolbox, no audio.
const frame = Buffer.from(`
AAAAAUABDAH//wFgAAADALAAAAMAAAMAPBcCQAAAAAFCAQEBYAAAAwCwAAADAAADADygCggPFiBe5FkU
v/Ln8T+iAAAAAUQBwHLwUyQAAAABTgEFMkdWStxcTEM/lO/FETzRQ6gBAAADAAEDAAADAAECAAP0gAsA
AAMAAAMAAAMAqgwDkUcBDf////+AAAAAASgBrzCBEKxMK8vLi5DqaxEpT3bThFuzNlFXEVQg7NdIilsI
mxzgW61Ore/W3wlaCAVfJezpjhOZVRIgTu+oHLqrdrzlSN65Og+WzrdLuPKrIxwHSRFzG7KDQb8d91sB
CMlIAoE83a8kH9sdKX8HGc5+g/jvu5vJdCxbya8/1k+VJBIquI9d12mJ1/XKHWegH4Q1+pcNTjx5S9H5
CpbyiT3uxBvIOLVGeIuJotqFy1nHVMzBtjpO7IWwszI0tug+xi1l0GX8XJPiSWS6KdjMvIxm0KRU8htd
X1EBmFCiw/DGbelIbnVUs2pSh7PiUjIAdIQFbLQUoA6XWPntdIdYXnmD/aCMHTuwBuAMz0xSULIsArC4
eOYzZ3oIuBCv+UT9BP5q/laBmdWJUUWRltExNHxoFPWJtmmXZ+4cGMTXpTM+S8PbitASJ+rvv47A0+qz
pFabAWBoxJiAFFAIvqW5DhLni00aOSkT2wzxGyRXE6O3gTAc3aWwVUVvnH4ctybf+NxZoi6YHxznDLHR
qltmVy9GyVy17PZcc3HGAZKe1SG/cF5M/DeaotxBTX3l1DdF/7vWmQaI14AhEAa7Io+iedSYgN5U39xQ
Ehzk87mIkkyNbyWTL/W0G4OBIZCTHUAeU99zV0+zAMpAngzTrVS6O9/NAVeZRLXJOrF/bPWzHMTxXvAS
uW1SotoSHYhtRLMdNtaGnxeN0DDLVWQpC1b0bgcZtPnC8Etm7Ce69egPklxEU1TA0QzFrGMit75Z5sO4
FaoOpK4me97SvuCS3R2/YuobcAUbP0M0uwDuevhqs01eJoY4yDplwZTU71rAVcsUnY1gNCIjLBr/H1GC
+kE8GWSSbNCZlzuvYUgRemT8eZm1hwO/Npucn/9rvQHT2w1r0qtvnBfH8F4cT7fu/9wqcmoo7R8abuBK
j5xl/wvsTTRFMuZm0RkwHsywA1nAQMIgREiuvYn78x9HRbqZTeoeg0KVGE56sywl5IPAWMflUdeUDn2P
D7QlJQmEadgWRNrJPNI4p3AqSmUTpLkbbQ8EhQ6g7PVbR64h9hHYUe9dR251fUTQ
`, 'base64')

test('only complete WXGF headers enter the existing media unwrapping pipeline', async () => {
  assert.equal(chatIsWxgf(Buffer.from('wxgf')), false)
  assert.equal(chatIsWxgf(Buffer.alloc(20)), false)
  assert.equal(chatIsWxgf(Buffer.concat([Buffer.from('wxgf'), frame])), true)
  assert.equal(await chatFrameJpeg(frame, () => true), null)
})

const executable = process.env.WEFLOW_FRAME_TEST_BIN
test('macOS frame helper handles concurrency, truncation and stale accounts',
  {skip: !executable || process.platform !== 'darwin'}, async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'weflow-frame-')))
    t.after(() => rm(root, {recursive: true, force: true}))
    const path = join(root, 'resources', 'image', 'macos')
    await mkdir(path, {recursive: true})
    await copyFile(executable, join(path, 'weflow-image-frame'))
    await chmod(join(path, 'weflow-image-frame'), 0o755)
    context.process.resourcesPath = root
    const check = input => chatFrameJpeg(input, () => true)
    const [one, two] = await Promise.all([check(frame), check(frame)])
    for (const jpeg of [one, two]) {
      assert.ok(jpeg?.length > 200)
      assert.equal(jpeg.readUInt16BE(0), 0xffd8)
      assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9)
    }
    for (const input of [Buffer.alloc(200), frame.subarray(0, 75), Buffer.alloc(32 * 1024 * 1024 + 1)]) {
      assert.equal(await check(input), null)
    }
    let current = true
    const pending = chatFrameJpeg(frame, () => current)
    current = false
    assert.equal(await pending, null)
  })

test('a busy chat uses at most two frame helpers and drops stale queued work', async () => {
  let active = 0
  let highest = 0
  let count = 0
  const controlled = {
    Buffer, process: {platform: 'darwin', resourcesPath: '/fixture'},
    require: name => name === 'node:fs' ? {lstatSync: () => ({isFile: () => true}), realpathSync: path => path} :
      name === 'node:child_process' ? {
        execFile(tool, args, options, done) {
          highest = Math.max(highest, ++active)
          count++
          setImmediate(() => {
            active--
            done(null, Buffer.from([255, 216, 1, 255, 217]))
          })
          return {}
        },
      } : createRequire(import.meta.url)(name),
  }
  vm.runInNewContext(readFileSync(file, 'utf8'), controlled)
  let current = true
  const pending = Array.from({length: 12}, (_, index) =>
    controlled.chatFrameJpeg(frame, () => index !== 4 || current))
  current = false
  const results = await Promise.all(pending)
  assert.equal(results[4], null)
  assert.equal(highest, 2)
  assert.equal(count, 11)
  assert.equal(results.filter(Boolean).length, 11)
})
