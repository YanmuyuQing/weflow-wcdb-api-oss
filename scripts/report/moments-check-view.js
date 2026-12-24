// A small on-demand inspector. Closing, navigating, or switching accounts
// cancels the next page and discards any in-flight response.
function MomentsCheckButton() {
  const [scan, setScan] = b.useState(null)
  const generation = b.useRef(0)
  const root = b.useRef(null)
  const cancel = () => {
    ++generation.current
    void window.electronAPI.sns.checkMedia('stop').catch(() => {})
  }
  const close = () => {
    cancel()
    setScan(null)
  }
  b.useEffect(() => {
    if (!scan) return
    const outside = event => {
      if (event.key === 'Escape' || (event.type === 'pointerdown' && !root.current?.contains(event.target))) close()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', outside)
      cancel()
    }
  }, [!!scan])
  const run = async (mode = 'start') => {
    const online = mode === 'sample'
    const token = ++generation.current
    setScan({running: true})
    let action = mode
    try {
      while (generation.current === token) {
        const result = await window.electronAPI.sns.checkMedia(action)
        if (generation.current !== token) return
        if (result?.failed || !result?.all) throw Error()
        setScan({...result, running: !result.done})
        if (result.done) return
        action = 'next'
        await new Promise(resolve => setTimeout(resolve, online && (result.sample?.personal.queued || result.sample?.others.queued) ? 420 : 12))
      }
    } catch {
      if (generation.current === token) setScan({failed: true})
    }
  }
  const line = (label, value) => x.jsxs('div', {
    className: 'moments-check-line', children: [label, x.jsx('strong', {children: value.toLocaleString('zh-CN')})],
  }, label)
  const section = (label, counts) => x.jsxs('section', {
    children: [
      x.jsx('h4', {children: label}),
      line('动态', counts.posts), line('媒体', counts.items), line('已有缓存记录', counts.cached),
      line('微信缓存候选', counts.local || 0), line('备用地址', counts.mirrors || 0), line('需联网确认', counts.remote), line('无有效地址', counts.invalid),
      line('无单独封面', counts.noPoster), line('只有封面', counts.noSource), line('视频', counts.video),
    ],
  }, label)
  const network = (label, counts) => x.jsxs('section', {
    children: [
      x.jsx('h4', {children: label}),
      line('已检查', counts.checked), line('服务有响应', counts.reachable), line('返回 404 / 410', counts.gone),
      line('访问受限', counts.denied), line('安全连接失败', counts.security), line('其他异常', counts.other),
      line('已跳过', counts.skipped),
    ],
  }, label)
  const sample = scan?.sample
  const copies = scan?.copies
  const summary = sample ? (sample.reason === 'limited' ? '请求受限，已停止' :
    sample.reason === 'offline' ? '连续异常，已停止' :
    scan.running ? '正在核验封面 · ' + scan.all.posts.toLocaleString('zh-CN') + ' 条动态' : '封面核验完成') :
    copies?.comparing ? (scan.running ? '正在比对已下载文件' : '本地副本核对完成') :
    scan?.failed ? '检查中断，请重试' : scan?.running ?
    '正在检查 ' + (scan.all?.posts || 0).toLocaleString('zh-CN') + ' 条动态' : '本地媒体检查完成'
  if (!window.electronAPI?.sns?.checkMedia) return null
  return x.jsxs('div', {ref: root, className: 'moments-check', children: [
    x.jsx('button', {type: 'button', className: 'icon-btn', title: '检查媒体',
      'aria-label': '检查媒体', 'aria-expanded': !!scan, onClick: scan ? close : () => run(), children: x.jsx(u, {size: 20})}),
    scan && x.jsxs('div', {role: 'region', 'aria-label': '本地媒体检查', className: 'moments-check-panel', children: [
      x.jsxs('div', {className: 'moments-check-title', children: [
        x.jsx('strong', {role: 'status', children: summary}),
        x.jsx('button', {type: 'button', onClick: close, children: scan.running ? '停止' : '关闭'}),
      ]}),
      copies?.comparing ? x.jsxs('div', {className: 'moments-copy-counts', children: [
        line('有文件校验值的媒体', copies.declared), line('已比对本机文件', copies.checked),
        line('已跳过文件', copies.skipped), line('匹配缺失的缓存', copies.matched),
        line('已补全缓存', copies.added), line('写入失败', copies.failed),
        line('已核对微信图片', copies.photosChecked || 0), line('已跳过微信图片', copies.photosSkipped || 0),
        line('可按需预览', copies.photosMatched || 0),
        copies.limited && x.jsx('p',{children:'已达到本次文件数或大小上限，部分文件已跳过。'}),
      ]}) : scan.all && x.jsxs('div', {className: 'moments-check-results',
        children: sample ? [network('我的封面', sample.personal), network('其他抽样', sample.others)] : [section('全部朋友圈', scan.all), section('我的朋友圈', scan.mine)]}),
      x.jsx('p', {children: copies?.comparing ? '仅比对本机文件，跳过云端占位和不可读取的文件。微信图片只在本次运行中按需预览。请在原预览处点击重试。' : sample ? '只检查微信封面请求的响应。响应成功仍需打开图片确认。未检查的视频和原文件不计入失败。' : '只核对地址和缓存记录，不下载媒体。已核对 ' + (scan.indexed || 0).toLocaleString('zh-CN') + ' 个微信缓存标识。没有缓存仍可能正常显示。'}),
      !scan.running && !scan.failed && !sample && x.jsxs('div', {className:'moments-check-action', children:[
        x.jsx('button', {type: 'button', onClick: () => run('sample'), children: '联网核验封面'}),
        x.jsx('p', {children:'仅访问微信媒体服务，最多检查自己的 1,500 个封面，另抽查 200 个。随时可以停止。'}),
      ]}),
      !scan.running && !scan.failed && !sample && !copies && x.jsxs('div', {className:'moments-check-action', children:[
        x.jsx('button', {type: 'button', onClick: () => run('copies'), children: '核对并补全本地缓存'}),
        x.jsx('p', {children:'核对当前账号的微信图片和视频。按需预览图片，只补全缺失的缓存，不改微信文件。'}),
      ]}),
      scan.failed && x.jsx('button', {type: 'button', onClick: () => run(), children: '重新检查'}),
    ]}),
  ]})
}
