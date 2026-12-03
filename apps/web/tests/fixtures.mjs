import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, statSync, writeSync } from 'node:fs'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const dataRoot = process.env.MEDIAFLOW_DATA_ROOT ?? fileURLToPath(new URL('../../../.mediaflow-data/', import.meta.url))
const directory = join(dataRoot, 'studio-fixtures')
const ffmpeg = process.env.FFMPEG_BINARY ?? 'ffmpeg'
const source = join(directory, 'preview.mp4')

mkdirSync(directory, { recursive: true })
for (const [file, pattern] of [[source, 'testsrc2'], [join(directory, 'feed-bars.mp4'), 'smptebars'],
  [join(directory, 'feed-motion.mp4'), 'testsrc']]) {
  if (existsSync(file)) continue
  const result = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `${pattern}=size=360x640:rate=12`,
    '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', file,
  ], { stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Could not generate ${file}.`)
}

const transcodeSource = join(directory, 'transcode.mp4')
if (!existsSync(transcodeSource)) {
  const result = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '10', '-c:v', 'libx264',
    '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
    transcodeSource,
  ], { stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Could not generate ${transcodeSource}.`)
}

for (const [filename, color] of [['photo-blue.png', 'blue'], ['photo-orange.jpg', 'orange']]) {
  const destination = join(directory, filename)
  if (existsSync(destination)) continue
  const result = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=360x640`,
    '-frames:v', '1', '-threads', '1', '-update', '1', destination,
  ], { stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Could not generate ${destination}.`)
}

for (const size of [8, 32, 48, 49, 512]) {
  const bytes = size * 1024 * 1024
  const destination = join(directory, `studio-${size}MiB.mp4`)
  if (existsSync(destination) && statSync(destination).size === bytes) continue
  copyFileSync(source, destination)
  const offset = statSync(destination).size
  const atom = Buffer.alloc(8)
  atom.writeUInt32BE(bytes - offset)
  atom.write('free', 4, 'ascii')
  const handle = openSync(destination, 'r+')
  try {
    writeSync(handle, atom, 0, atom.length, offset)
    ftruncateSync(handle, bytes)
  } finally {
    closeSync(handle)
  }
}
console.log(`Generated media fixtures under ${directory}`)
