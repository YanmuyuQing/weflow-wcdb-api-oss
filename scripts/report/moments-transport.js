// Only WeChat media destinations can use the optional in-memory transport
// or the toolbar's small preview checks. Never trust a redirect target.
function momentsCDN(address) {
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return ''
    const host = url.hostname
    if (host === 'vweixinthumb.tc.qq.com') return '视频封面'
    if (host === 'vweixin.tc.qq.com') return '视频'
    if (/^(?:[a-z0-9-]+\.)+qpic\.cn$/.test(host)) return '图片'
    if (/^(?:[a-z0-9-]+\.)+qlogo\.cn$/.test(host)) return '头像'
  } catch {}
  return ''
}

// Preserve an already signed path byte for byte. A URL can contain embedded
// question marks. Do not substitute the original's parameters on a cover
// that already carries its own, or append credentials after a fragment.
function momentsAddress(value, token, video = false) {
  if (!value || typeof value !== 'string') return ''
  const clean = value.trim().replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1').trim()
    .replace(/&(?:amp|#38|#x26);/gi, '&').replace(/^http:\/\//i, 'https://')
  if (!clean || !token) return clean
  const hash = clean.indexOf('#')
  const base = hash < 0 ? clean : clean.slice(0, hash)
  const suffix = hash < 0 ? '' : clean.slice(hash)
  const q = base.indexOf('?')
  const path = q < 0 ? base : base.slice(0, q)
  const query = q < 0 ? '' : base.slice(q + 1)
  if (/(?:^|&)token=[^&]+/i.test(query)) return clean
  const extra = query.split('&').filter(part => part && !/^token=/i.test(part))
  const signing = ['token=' + token]
  if (!extra.some(part => /^idx=/i.test(part))) signing.push('idx=1')
  return path + '?' + (video ? signing.concat(extra) : extra.concat(signing)).join('&') + suffix
}

function momentsConnectionCode(cause) {
  const text = String(cause?.code || '') + ' ' + String(cause?.message || '')
  if (/CERT_HAS_EXPIRED|CERT_DATE_INVALID|certificate has expired/i.test(text)) return 'TLS_DATE'
  if (/ERR_TLS_CERT_ALTNAME_INVALID|CERT_COMMON_NAME_INVALID|altnames/i.test(text)) return 'TLS_NAME'
  if (/ISSUER|CERT_AUTHORITY|SELF_SIGNED|CERT_UNTRUSTED|LEAF_SIGNATURE|verify the first certificate/i.test(text)) return 'TLS_CHAIN'
  if (/SSL|TLS|CERT_/i.test(text)) return 'TLS_HANDSHAKE'
  if (/TIMED?[_ ]?OUT|ETIMEDOUT|timeout/i.test(text)) return 'ETIMEDOUT'
  if (/ECONN|socket hang up|NETWORK|ENOTFOUND|EAI_AGAIN|EHOST|ENETUNREACH/i.test(text)) return 'ECONN'
  if (/EACCES|EPERM|ENOENT|ENOSPC|EIO/.test(text)) return 'EIO'
  if (/ERR_INVALID_URL|invalid url/i.test(text)) return 'ERR_INVALID_URL'
  return 'REQUEST_FAILED'
}

// A dedicated, non-persistent Electron session uses Chromium's normal
// trust checks. It does not use the main window's webRequest hooks, send
// cookies, change trust settings or replay a URL on a different host.
async function momentsChromiumResponse(address, headers, signal) {
  const { session } = require('electron')
  const isolated = session.fromPartition('weflow-moments-media', {cache: false})
  const response = await isolated.fetch(address, {
    method: 'GET', signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
    referrerPolicy: 'no-referrer', headers,
  })
  const { Readable } = require('node:stream')
  const stream = response.body ? Readable.fromWeb(response.body) : Readable.from([])
  stream.statusCode = response.status
  stream.headers = {
    'x-enc': response.headers.get('x-enc'),
    'content-type': response.headers.get('content-type'),
  }
  return stream
}

function momentsNodeResponse(address, headers, signal) {
  const https = require('node:https')
  return new Promise((resolve, reject) => {
    const request = https.get(address, {headers, signal}, resolve)
    request.on('error', reject)
  })
}

async function momentsOpenResponse(address, headers, {
  primary = momentsNodeResponse, secondary = momentsChromiumResponse, cancel, timeout = 15000,
} = {}) {
  const url = new URL(address)
  if (url.protocol !== 'https:' || url.username || url.password || url.port)
    throw Error('ERR_INVALID_URL')
  // Time to response headers and inactivity during a transfer are
  // separate limits. A healthy video can take longer than either.
  const connect = async (send, options) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const signal = cancel ? AbortSignal.any([cancel, controller.signal]) : controller.signal
      return await send(url.href, options, signal)
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    return await connect(primary, headers)
  } catch (cause) {
    if (cancel?.aborted || !momentsCDN(address) || !momentsConnectionCode(cause).startsWith('TLS_')) throw cause
    const safe = {Accept: headers.Accept || '*/*'}
    if (headers.Range) safe.Range = headers.Range
    try {
      return await connect(secondary, safe)
    } catch (next) {
      // Keep the diagnostic from the original request when Chromium gives
      // only a generic fetch exception.
      throw momentsConnectionCode(next) === 'REQUEST_FAILED' ? cause : next
    }
  }
}

function momentsResponseError(cause) {
  return {success: false, error: cause?.name === 'AbortError' ? 'ETIMEDOUT' : momentsConnectionCode(cause)}
}

function momentsReadResponse(stream, response, fail, timeout = 15000) {
  const timer = setTimeout(() => stream.destroy(new Error('ETIMEDOUT')), timeout)
  const stop = () => clearTimeout(timer)
  stream.once('end', stop)
  stream.once('close', stop)
  stream.on('error', cause => { stop(); fail(cause) })
  try {
    // Let the consumer attach its pipe first. Adding a data listener
    // before that would put a readable into flowing mode prematurely.
    response(stream)
    if (stream.destroyed || stream.readableEnded) stop()
    else stream.on('data', () => timer.refresh())
  } catch (cause) {
    stop()
    stream.destroy()
    fail(cause)
  }
}

function momentsReceive(address, headers, response, fail) {
  momentsOpenResponse(address, headers).then(
    stream => momentsReadResponse(stream, response, fail),
    fail,
  )
}
