// Show a short explanation, never a URL, signed query string or raw IPC error.
function momentsPreviewError(result) {
  const status = Number(result?.status)
  if (status === 404 || status === 410) return '资源已不可用'
  if (status === 401 || status === 403) return '媒体访问受限'
  if (status === 429) return '请求频繁，请稍后'
  if (status >= 500 && status < 600) return '媒体服务暂不可用'
  if (result?.invalid) return '预览格式不受支持'
  const text = String(result?.error || '')
  if (/超时|timed?\s*out|ETIMEDOUT/i.test(text)) return '媒体加载超时'
  if (/ENOTFOUND|ECONN|EAI_AGAIN|网络/.test(text)) return '网络连接失败'
  if (/格式|无效图片|解码/.test(text)) return '媒体格式无法识别'
  return '预览加载失败'
}

function momentsRetryable(result) {
  const status = Number(result?.status)
  if (result?.invalid || /格式|无效图片|解码/.test(String(result?.error || ''))) return false
  return !(status >= 400 && status < 500 && status !== 408)
}
