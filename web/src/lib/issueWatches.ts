import { readonly, writable } from 'svelte/store'
import { api, notify } from './store'

let storageKey: string | undefined
let loading: Promise<void> | undefined

function readIds(value: string | null): Set<number> {
  if (!value) return new Set()
  try {
    const ids: unknown = JSON.parse(value)
    if (Array.isArray(ids)) return new Set(ids.filter(Number.isSafeInteger))
  } catch {
    notify('Could not read saved issue subscriptions.')
  }
  return new Set()
}

async function load(): Promise<void> {
  try {
    const { root } = await api<{ root: string }>('/api/health')
    storageKey = `cairn:issue-watches:${root}`
    watches.set(readIds(localStorage.getItem(storageKey)))
  } catch {
    storageKey = undefined
    notify('Issue subscriptions are only available for this session.')
  }
}

const watches = writable<ReadonlySet<number>>(new Set(), () => {
  loading ??= load()
  function sync(event: StorageEvent) {
    if (event.key === storageKey || event.key === null) watches.set(readIds(event.newValue))
  }
  window.addEventListener('storage', sync)
  return () => window.removeEventListener('storage', sync)
})

export const issueWatches = readonly(watches)

export function toggleWatch(id: number): void {
  loading ??= load()
  void loading.then(() => {
    watches.update(ids => {
      const next = new Set(ids)
      if (!next.delete(id)) next.add(id)
      if (storageKey) {
        try {
          localStorage.setItem(storageKey, JSON.stringify([...next]))
        } catch {
          notify('Could not save issue subscriptions on this device.')
        }
      }
      return next
    })
  })
}
