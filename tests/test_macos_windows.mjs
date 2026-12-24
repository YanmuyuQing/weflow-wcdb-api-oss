import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const sandbox = {}
const script = new URL('../scripts/report/macos-windows.js', import.meta.url)
vm.runInNewContext(readFileSync(script, 'utf8'), sandbox)
const { weflowWindowChrome } = sandbox

test('macOS uses AppKit controls centered on each toolbar and keeps the fixed welcome size', () => {
  for (const [kind, height] of Object.entries({
    main: 48, welcome: 48, chat: 48, history: 48, image: 48, video: 40, error: 58, agreement: 40,
  })) {
    const options = weflowWindowChrome(kind, { frame: false, transparent: true }, 'darwin')
    assert.equal(options.titleBarStyle, 'hidden')
    assert.equal(options.titleBarOverlay, true)
    assert.equal(options.trafficLightPosition.x, 16)
    assert.equal(options.trafficLightPosition.y + 7, height / 2)
    assert.notEqual(options.frame, false)
    assert.notEqual(options.transparent, true)
    assert.equal(options.fullscreenable, kind === 'welcome' ? false : undefined)
  }
})

test('Windows and Linux retain each window’s original options', () => {
  for (const platform of ['win32', 'linux']) {
    for (const fallback of [
      { frame: false },
      { frame: false, transparent: true, hasShadow: false },
      { titleBarStyle: 'hidden', titleBarOverlay: { height: 40 } },
    ]) {
      assert.equal(weflowWindowChrome('main', fallback, platform), fallback)
    }
  }
})
