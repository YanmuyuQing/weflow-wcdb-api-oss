// Only these labels may reach the UI. IPC errors can contain local paths.
function chatImageFailure(result) {
  const message = String(result?.error || '')
  if (/未配置图片|未配置.*密钥|缺少.*密钥/.test(message))
    return ['图片配置不完整', '请检查图片设置']
  if (/未找到账号|未配置账号|账号已切换|数据库路径/.test(message))
    return ['账号未就绪', '请检查数据目录']
  if (/缺少图片标识|图片缺少|未找到消息/.test(message))
    return ['图片信息不完整', '请在微信中打开后重试']
  if (/Rust原生|原生解密|解密失败/.test(message))
    return ['图片读取失败', '文件无法解码，请检查图片设置']
  if (/不是有效图片|格式|路径无效/.test(message) || result?.failureKind === 'invalid')
    return ['图片无法显示', '文件损坏或格式不支持']
  if (/未找到图片文件|未找到DAT文件/.test(message) || result?.failureKind === 'not_found')
    return ['本机未找到图片', '请在微信中打开后重试']
  if (/EACCES|EPERM/.test(message)) return ['图片读取失败', '无法访问图片目录']
  if (/ENOENT/.test(message)) return ['缓存已失效', '请在微信中打开后重试']
  return ['图片读取失败', '请稍后重试']
}

// If the first attempt located the attachment, asking the chat service to
// repeat the exact same read cannot improve a codec or configuration error.
function chatNeedsMessageLookup(failure) {
  return !failure || /未找到图片文件|未找到DAT文件|缺少图片标识/.test(failure.error || '') ||
    (!failure.error && failure.failureKind === 'not_found')
}

function chatDisplaySource(address) {
  if (!address || address.startsWith('data:')) return '图片'
  const path = address.split(/[?#]/)[0]
  if (/[._]b\.(?:jpe?g|png|gif|webp)$/i.test(path)) return '图片（气泡预览）'
  if (/[._](?:t|thumb)\.(?:jpe?g|png|gif|webp)$/i.test(path)) return '图片（缩略图）'
  if (/[._]h(?:d)?\.(?:jpe?g|png|gif|webp)$/i.test(path)) return '图片（高清）'
  return '图片'
}
