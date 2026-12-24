// React commits the scene asynchronously. Capture only after its layout and
// fonts have settled, with the animated counters in their final state.
async function waitForReportScene(root, index, paint) {
  const deadline = performance.now() + 5000
  let current
  do {
    await paint()
    current = root.querySelector('#scene-' + index + '.active')
    if (performance.now() >= deadline && !current) throw Error('切换报告页超时')
  } while (!current)
  await document.fonts.ready
  // Optional blurred background photos may be unavailable offline.
  const images = [...current.querySelectorAll('img')].filter((img) => img.src && !img.complete)
  if (images.length) {
    await Promise.race([
      Promise.allSettled(images.map((img) => img.decode())),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ])
  }
  await paint()
  if (!current.classList.contains('active')) throw Error('报告页面已变化，请重试')
}
