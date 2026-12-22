import { SvelteMap } from 'svelte/reactivity'
import type { DiscussionLog } from '../../../packages/shared/log'

export const paneLogs = new SvelteMap<string, DiscussionLog>()
export const watchedPanes = new Map<string, number>()
