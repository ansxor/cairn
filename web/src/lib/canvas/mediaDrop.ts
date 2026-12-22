import { get } from 'svelte/store'
import type { Asset } from '../../../../packages/shared'
import { buildLocalTile, errorMessage, getLiveViewport, notify, saveTile, state } from '../store'
import { uploadFiles, type DraftFile } from '../tiles/attachments'
import { MIN_TILE_H, MIN_TILE_W, screenToWorld, TILE_HEADER_H } from './math'

async function mediaSize(asset: Asset, file: File) {
  if (asset.mime.startsWith('audio/')) return { w: 400, h: MIN_TILE_H }
  if (asset.mime.startsWith('video/')) return { w: 640, h: 360 + TILE_HEADER_H }
  if (!asset.mime.startsWith('image/')) return { w: 360, h: 220 }

  let { width, height } = asset
  if (!width || !height) {
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      const { promise, resolve } = Promise.withResolvers<void>()
      image.onload = image.onerror = () => resolve()
      image.src = url
      await promise
      width = image.naturalWidth
      height = image.naturalHeight
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  if (!width || !height) return { w: 420, h: 320 }
  const scale = Math.min(1, 640 / width, 480 / height)
  return {
    w: Math.max(MIN_TILE_W, Math.round(width * scale)),
    h: Math.max(MIN_TILE_H, Math.round(height * scale) + TILE_HEADER_H),
  }
}

async function importFiles(files: File[], center: { x: number; y: number }) {
  const canvasId = get(state)?.canvas.id
  if (!canvasId) return
  let failures = 0
  let lastError = ''
  for (const file of files) {
    notify(`Copying ${file.name} to workspace…`, 'info')
    try {
      const item: DraftFile = { file }
      const ref = await uploadFiles([item])
      const size = await mediaSize(item.asset!, file)
      const current = get(state)
      if (current?.canvas.id !== canvasId) throw new Error('Workspace changed during import')
      await saveTile(buildLocalTile(current, 'artboard', ref, size, center))
    } catch (error) {
      failures++
      lastError = `${file.name}: ${errorMessage(error)}`
    }
  }
  if (failures) notify(`Could not import ${failures > 1 ? `${failures} files. Last error: ` : ''}${lastError}`)
  else notify(files.length === 1 ? `Copied ${files[0].name} to workspace` : `Copied ${files.length} files to workspace`, 'success')
}

export function mediaDrop(node: HTMLElement) {
  const controller = new AbortController()
  const { signal } = controller
  let pointerX: number | undefined
  let pointerY: number | undefined

  function accepts(event: DragEvent | ClipboardEvent) {
    if (event.defaultPrevented || node.closest('[hidden], [inert], .focus-mode')) return false
    const target = event.target
    if (!(target instanceof Element)) return false
    if (target !== document.body && target !== document.documentElement && !node.contains(target)) return false
    return !(target instanceof HTMLElement && target.isContentEditable) && !target.closest(
      'input, textarea, select, [contenteditable], [role="textbox"], [data-kind="terminal"], .artboard-tile, .agent-tile, .board-tile',
    )
  }

  function copy(files: FileList, clientX = pointerX, clientY = pointerY) {
    const bounds = node.getBoundingClientRect()
    const x = clientX === undefined ? bounds.width / 2 : clientX - bounds.left
    const y = clientY === undefined ? bounds.height / 2 : clientY - bounds.top
    void importFiles(Array.from(files), screenToWorld(getLiveViewport(), x, y))
  }

  function clear() {
    delete node.dataset.dropping
  }

  node.addEventListener('pointermove', event => {
    pointerX = event.clientX
    pointerY = event.clientY
  }, { signal })
  node.addEventListener('pointerleave', () => {
    pointerX = pointerY = undefined
  }, { signal })
  node.addEventListener('dragenter', clear, { capture: true, signal })
  node.addEventListener('dragleave', event => {
    if (!(event.relatedTarget instanceof Node && node.contains(event.relatedTarget))) clear()
  }, { signal })
  node.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files') || !accepts(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    node.dataset.dropping = 'true'
  }, { signal })
  node.addEventListener('drop', clear, { capture: true, signal })
  node.addEventListener('drop', event => {
    const files = event.dataTransfer?.files
    if (!files?.length || !accepts(event)) return
    event.preventDefault()
    copy(files, event.clientX, event.clientY)
  }, { signal })
  document.addEventListener('paste', event => {
    const files = event.clipboardData?.files
    if (!files?.length || !accepts(event)) return
    event.preventDefault()
    copy(files)
  }, { signal })
  return () => {
    controller.abort()
    clear()
  }
}
