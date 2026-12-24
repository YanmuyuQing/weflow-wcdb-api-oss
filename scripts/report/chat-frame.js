// The 6.3.1 package may include the ffmpeg-static JS module without the
// Mac executable. Decode a *single already unwrapped* HEVC frame locally.
// The helper only receives the elementary stream. No paths or keys on argv.
function chatIsWxgf(bytes) {
  return bytes?.length >= 20 && bytes[0] === 119 && bytes[1] === 120 && bytes[2] === 103 && bytes[3] === 102
}

function chatFrameTool() {
  if (process.platform !== 'darwin' || !process.resourcesPath) return null
  const path = require('node:path')
  const fs = require('node:fs')
  const tool = path.join(process.resourcesPath, 'resources', 'image', 'macos', 'weflow-image-frame')
  try {
    if (fs.lstatSync(tool).isFile() && fs.realpathSync(tool) === path.join(fs.realpathSync(process.resourcesPath),
      'resources', 'image', 'macos', 'weflow-image-frame')) return tool
  } catch {}
  return null
}

// Bound CPU and GPU pressure when a conversation contains many photos.
// A queued operation owns a slot only after the preceding child has exited.
let chatFrameSlots = 2
const chatFrameQueue = []

async function chatFrameJpeg(data, current) {
  if (!current() || !Buffer.isBuffer(data) || data.length < 20 || data.length > 32 * 1024 * 1024) return null
  const tool = chatFrameTool()
  if (!tool) return null
  if (chatFrameSlots > 0) chatFrameSlots--
  else await new Promise(resolve => chatFrameQueue.push(resolve))
  try {
    if (!current()) return null
    return await chatRunFrameTool(tool, data, current)
  } finally {
    const next = chatFrameQueue.shift()
    if (next) next()
    else chatFrameSlots++
  }
}

function chatRunFrameTool(tool, data, current) {
  const {execFile} = require('node:child_process')
  return new Promise(resolve => {
    const child = execFile(tool, [], {
      timeout: 6500, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer', env: {}, shell: false,
    }, (error, image) => {
      if (error || !current() || !image || image.length < 4 ||
          image[0] !== 255 || image[1] !== 216 || image[image.length - 2] !== 255 || image[image.length - 1] !== 217) {
        resolve(null)
      } else resolve(image)
    })
    // execFile's completion callback releases the slot, including EPIPE.
    child.stdin?.on('error', () => child.kill())
    child.stdin?.end(data)
  })
}
