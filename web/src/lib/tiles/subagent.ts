import type { AgentEvent } from '../../../../packages/shared'
export type Call = Extract<AgentEvent, { type: 'ToolCall' }> & { started?: number }

type Progress = Extract<AgentEvent, { type: 'Subagent' }>
type Step = { name: string; label: string; started: number; ended?: number; failed?: boolean; output?: string }
export type Child = Progress & {
  started: number
  ended?: number
  steps: Step[]
  entries: ({ kind: 'assistant' | 'user'; text: string } | { kind: 'tools'; calls: Call[] })[]
}

export function isRunning(child: Child) {
  return child.status === 'pending' || child.status === 'running'
}

export function updateChild(children: Child[], event: Progress): Child {
  let child = children.find(c => c.id === event.id)
  const now = event.time ?? Date.now()
  if (!child || !isRunning(child) && event.status === 'running') {
    if (child) children.splice(children.indexOf(child), 1)
    children.push({ ...event, started: now - (event.durationMs ?? 0), steps: [], entries: [] })
    child = children[children.length - 1]
  } else {
    Object.assign(child, event)
  }
  if (!isRunning(child) && !child.ended) {
    child.ended = now
    for (const step of child.steps) step.ended ??= now
    child.steps.push({ name: 'result', label: child.output || child.status, started: child.steps.at(-1)?.ended ?? child.started, ended: now, failed: child.status === 'failed' })
  }
  return child
}

export function addChildEvent(child: Child, event: Extract<AgentEvent, { type: 'SubagentEntry' }>) {
  const { entry } = event
  if (entry.type === 'message') {
    child.entries.push({ kind: entry.role, text: entry.text })
    if (entry.role === 'assistant') child.output = entry.text
    return
  }
  const time = entry.time ?? Date.now()
  if (!entry.done) {
    if (child.entries.at(-1)?.kind !== 'tools') child.entries.push({ kind: 'tools', calls: [] })
    const group = child.entries.at(-1)
    if (group?.kind !== 'tools') return
    group.calls.push({ ...entry, started: time })
    let label = entry.name
    if (entry.input?.startsWith('{')) {
      try {
        const args = JSON.parse(entry.input)
        label = String(args.i ?? args.path ?? args.command ?? args.query ?? entry.name)
      } catch {
        label = entry.input.slice(0, 150)
      }
    }
    child.steps.push({ name: entry.name, label, started: time })
  } else {
    let index = 0
    for (const group of child.entries) {
      if (group.kind !== 'tools') continue
      for (const call of group.calls) {
        if (call.id === entry.id) {
          Object.assign(call, entry)
          Object.assign(child.steps[index], { ended: time, output: entry.output, failed: entry.failed })
          return
        }
        index++
      }
    }
  }
}
