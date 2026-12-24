// Expose only allow-listed error labels and numeric HTTP status codes.
// Neither a signed URL nor a filesystem path belongs in a tooltip.
function momentsPreviewError(result) {
  const status = Number(result?.status)
  if (status === 404 || status === 410) return '资源已不可用'
  if (status === 401 || status === 403) return '媒体访问受限'
  if (status === 429) return '请求频繁，请稍后'
  if (status === 408) return '媒体加载超时'
  if (status >= 500 && status < 600) return '媒体服务暂不可用'
  if (status >= 300 && status < 400) return '媒体地址已重定向'
  if (Number.isInteger(status) && status >= 400 && status < 500) return '媒体请求失败 ' + status
  if (result?.invalid) return '预览格式不受支持'
  if (result?.missing) return '缺少媒体地址'
  if (result?.ipc) return '媒体服务未响应'
  const text = String(result?.error || '')
  if (/超时|timed?\s*out|ETIMEDOUT/i.test(text)) return '媒体加载超时'
  if (/ENOTFOUND|ECONN|EAI_AGAIN|ENETUNREACH|网络|socket hang up/i.test(text)) return '网络连接失败'
  if (/格式|无效图片|解码/.test(text)) return '媒体格式无法识别'
  if (/invalid url|ERR_INVALID_URL|不能为空|unescaped|protocol/i.test(text)) return '媒体地址无效'
  if (text === 'TLS_DATE') return '媒体证书已过期或未生效'
  if (text === 'TLS_NAME') return '媒体证书域名不符'
  if (text === 'TLS_CHAIN') return '媒体证书无法验证'
  if (/TLS|SSL|CERT_|certificate/i.test(text)) return '安全连接失败'
  if (/ENOENT|ENOSPC|EACCES|EPERM|EIO|EBUSY|EISDIR/i.test(text)) return '无法读写本地缓存'
  if (/decompress|incorrect header|unexpected end|aborted/i.test(text)) return '媒体数据不完整'
  return '预览加载失败'
}

function momentsRetryable(result) {
  const status = Number(result?.status)
  if (result?.invalid || result?.missing || /格式|无效图片|解码|ERR_INVALID_URL|Invalid URL|CERT_|TLS_|ENOSPC/.test(String(result?.error || ''))) return false
  return !(status >= 300 && status < 500 && status !== 408)
}

function momentsStage(result) {
  const status = Number(result?.status)
  const label = Number.isInteger(status) && status >= 300 && status < 600 ? 'HTTP ' + status : momentsPreviewError(result)
  return ['视频封面', '视频', '图片', '头像', '其他'].includes(result?.channel) ? result.channel + ' ' + label : label
}

async function snsRequestMedia(url, alternate, key, previousKey, cancelled = () => false, alternatives = []) {
  const request = async (address, mirror = false) => {
    if (!address) return {success: false, missing: true}
    try {
      const result = await window.electronAPI.sns.proxyImage(mirror ? {url: address} : {url: address, key, previousKey})
      if (result?.success && (result.dataUrl || result.videoPath)) return result
      return {success: false, status: result?.status, error: result?.error, channel: result?.channel}
    } catch {
      return {success: false, ipc: true}
    }
  }
  const primary = await request(url)
  if (primary.success || cancelled() || Number(primary.status) === 429) return primary
  // A recorded cover is generally much smaller than the original video.
  const attempts = []
  for (const address of alternatives.slice(0, 2)) {
    if (cancelled()) return primary
    if (!address || address === url || address === alternate) continue
    const result = await request(address, true)
    if (result.success) return {...result, usedAlternative: true}
    if (Number(result.status) === 429) return result
    attempts.push('备用封面 ' + momentsStage(result))
  }
  if (cancelled()) return primary
  const original = !alternate || alternate === url ? primary : await request(alternate)
  if (original.success) return {...original, usedOriginal: true}
  if (Number(original.status) === 429) return original
  if (primary === original && !attempts.length) return primary
  const best = momentsRetryable(primary) && !momentsRetryable(original) ? primary : original
  const detail = ['封面 ' + momentsStage(primary), ...attempts]
  if (primary !== original) detail.push('原文件 ' + momentsStage(original))
  return {...best, detail: detail.join(' · ')}
}

function momentsDisplaySource(result, video, primaryIsOriginal) {
  if (result.usedAlternative) return '朋友圈备用封面'
  if (video) return result.videoPath ? '朋友圈视频帧预览' : '朋友圈视频封面'
  return result.usedOriginal || primaryIsOriginal ? '朋友圈原图预览' : '朋友圈图片预览'
}
