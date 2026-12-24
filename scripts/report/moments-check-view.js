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
  const run = async () => {
    const token = ++generation.current
    setScan({running: true})
    let action = 'start'
    try {
      while (generation.current === token) {
        const result = await window.electronAPI.sns.checkMedia(action)
        if (generation.current !== token) return
        if (result?.failed || !result?.all) throw Error()
        setScan({...result, running: !result.done})
        if (result.done) return
        action = 'next'
        await new Promise(resolve => setTimeout(resolve, 12))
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
      line('需联网确认', counts.remote), line('无有效地址', counts.invalid),
      line('无单独封面', counts.noPoster), line('只有封面', counts.noSource), line('视频', counts.video),
    ],
  }, label)
  if (!window.electronAPI?.sns?.checkMedia) return null
  return x.jsxs('div', {ref: root, className: 'moments-check', children: [
    x.jsx('button', {type: 'button', className: 'icon-btn', title: '检查媒体',
      'aria-label': '检查媒体', 'aria-expanded': !!scan, onClick: scan ? close : run, children: x.jsx(u, {size: 20})}),
    scan && x.jsxs('div', {role: 'region', 'aria-label': '本地媒体检查', className: 'moments-check-panel', children: [
      x.jsxs('div', {className: 'moments-check-title', children: [
        x.jsx('strong', {role: 'status', children: scan.failed ? '检查中断，请重试'
          : scan.running ? '正在检查 ' + (scan.all?.posts || 0).toLocaleString('zh-CN') + ' 条动态' : '本地媒体检查完成'}),
        x.jsx('button', {type: 'button', onClick: close, children: scan.running ? '停止' : '关闭'}),
      ]}),
      scan.all && x.jsxs('div', {className: 'moments-check-results',
        children: [section('全部朋友圈', scan.all), section('我的朋友圈', scan.mine)]}),
      x.jsx('p', {children: '只核对地址和缓存记录，不下载媒体。没有缓存或单独封面的项目仍可能正常显示。'}),
      scan.failed && x.jsx('button', {type: 'button', onClick: run, children: '重新检查'}),
    ]}),
  ]})
}
