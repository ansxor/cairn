import type { Asset } from '../../../../packages/shared'
import { api } from '../store'

export interface DraftFile {
  file: File
  asset?: Asset
}

export async function uploadFiles(files: DraftFile[], markdown = false): Promise<string> {
  const refs: string[] = []
  for (const item of files) {
    if (!item.asset) {
      const data = new FormData()
      data.set('file', item.file)
      item.asset = await api<Asset>('/api/assets', 'POST', data)
    }
    const asset = item.asset
    const ref = `art://${asset.id}`
    const name = item.file.name.replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')
    const image = asset.mime.startsWith('image/') ? '!' : ''
    refs.push(markdown ? `${image}[${name}](${ref})` : ref)
  }
  return refs.join('\n')
}

export function attachOnTransfer(add: (files: FileList) => void) {
  return (node: HTMLElement) => listenForFiles(node, add)
}

function listenForFiles(node: HTMLElement, add: (files: FileList) => void) {
  function over(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    event.stopPropagation()
    node.dataset.dropping = 'true'
  }
  function leave(event: DragEvent) {
    if (event.relatedTarget instanceof Node && node.contains(event.relatedTarget)) return
    delete node.dataset.dropping
  }
  function attach(event: DragEvent | ClipboardEvent) {
    delete node.dataset.dropping
    const files = ('dataTransfer' in event ? event.dataTransfer : event.clipboardData)?.files
    if (!files?.length) return
    event.preventDefault()
    event.stopPropagation()
    add(files)
  }
  node.addEventListener('paste', attach)
  node.addEventListener('dragover', over)
  node.addEventListener('dragleave', leave)
  node.addEventListener('drop', attach)
  return () => {
    node.removeEventListener('paste', attach)
    node.removeEventListener('dragover', over)
    node.removeEventListener('dragleave', leave)
    node.removeEventListener('drop', attach)
  }
}
