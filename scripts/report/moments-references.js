// Read only explicitly recorded identifiers and alternate image addresses.
// Reject ambiguous alignment, including malformed sibling/LivePhoto markup.
function momentsReferences(xml, media) {
  if (!Array.isArray(media) || !media.length || !xml || typeof xml !== 'string') return []
  const list = /<mediaList\b[^>]*>([\s\S]*?)<\/mediaList\s*>/i.exec(xml)?.[1]
  if (!list) return []
  const flat = list.replace(/<LivePhoto\b[^>]*>[\s\S]*?<\/LivePhoto\s*>/gi, '')
  const rows = Array.from(flat.matchAll(/<media\b[^>]*>([\s\S]*?)<\/media\s*>/gi))
  if (rows.length !== media.length) return []
  const decode = text => text.trim().replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1').trim()
    .replace(/&(?:amp|#38|#x26);/gi, '&')
  return rows.map((row, index) => {
    const data = row[1]
    if (/<media\b/i.test(data)) return null
    const raw = []
    const checksums = {}
    const ids = new Set()
    const candidates = new Set()
    const mediaId = decode(/<id\b[^>]*>([^<]*|<!\[CDATA\[[\s\S]*?\]\]>)<\/id>/i.exec(data)?.[1] || '')
    if (/^[\w.-]{1,128}$/.test(mediaId)) ids.add(mediaId)
    const known = new Set()
    for (const address of [media[index]?.url, media[index]?.thumb]) {
      if (typeof address === 'string' && address) known.add(momentsAddress(address).split(/[?#]/)[0])
    }
    let matches = false
    for (const tag of data.matchAll(/<(thumb|url|thumbUrl|coverUrl|previewUrl|lowBandThumb|lowBandUrl)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
      const value = decode(tag[3])
      const address = momentsAddress(value)
      if (!momentsWebAddress(address)) continue
      if (/^(thumb|url)$/i.test(tag[1])) {
        const md5 = /\bmd5\s*=\s*["']([a-f0-9]{32})["']/i.exec(tag[2])?.[1]
        if (md5) {
          const field = tag[1].toLowerCase()
          ids.add(md5.toLowerCase())
          const item = media[index]
          const token = field === 'thumb' ? item?.thumbToken || item?.token : item?.token
          const recorded = momentsAddress(item?.[field])
          if (recorded === address || recorded === momentsAddress(value, token) ||
              (field === 'url' && recorded === momentsAddress(value, token, true))) {
            checksums[field] = Object.hasOwn(checksums, field) ? null : md5.toLowerCase()
          }
        }
        raw.push(value)
        if (known.has(address.split(/[?#]/)[0])) matches = true
      } else if (['图片', '视频封面'].includes(momentsCDN(address)) && !known.has(address.split(/[?#]/)[0]) &&
                 !/snsvideodownload|\.mp4\b/i.test(address)) {
        candidates.add(address)
      }
    }
    return matches ? {ids: [...ids], raw, checksums, alternatives: [...candidates].slice(0, 2)} : null
  })
}
