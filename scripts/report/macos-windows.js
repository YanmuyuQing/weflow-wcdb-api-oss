// The OS owns the window buttons. Keeping the frame also preserves the
// native resize, full-screen, accessibility and close-confirmation behavior.
function weflowWindowChrome(kind, fallback, platform = process.platform) {
  if (platform !== 'darwin') return fallback
  const heights = { agreement: 40, video: 40, error: 58, chat: 48 }
  const height = heights[kind] || 48
  const options = {
    titleBarStyle: 'hidden',
    titleBarOverlay: true,
    trafficLightPosition: { x: 16, y: Math.round((height - 14) / 2) },
  }
  if (kind === 'welcome') options.fullscreenable = false
  return options
}
