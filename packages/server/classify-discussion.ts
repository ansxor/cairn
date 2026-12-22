import { unsafe, type Candidate, type JudgeStats } from '../shared/discussion'
import type { JudgeContext } from './reply-judge'
import type { HandoffClassifier, ReviewHistory } from './handoff'

export async function classifyDiscussion(
  classifier: HandoffClassifier,
  notes: Candidate[], target: string, context: string[], history: ReviewHistory, signal: AbortSignal,
  record: (action: string, message: string) => void, chat: JudgeContext, stats: JudgeStats,
) {
  const drafts: Candidate[] = []
  const previous = context.slice()
  let start = 0
  while (start < notes.length) {
    let end = start
    let size = 0
    while (end < notes.length && end - start < 20 && size + notes[end].text.length <= 6200) {
      size += notes[end++].text.length
    }
    const batch = notes.slice(start, end)
    const began = performance.now()
    const { settings } = classifier
    const endpoint = settings.mode === 'local' ? 'on this device' : `via ${settings.mode === 'pi' ? settings.provider : new URL(settings.baseUrl).host}`
    record('Pi', `Classifying ${batch.length} ${batch.length === 1 ? 'note' : 'notes'} ${endpoint}`)
    if (history.rejected.length) record('Feedback', `Considering ${history.rejected.length} prior rejection${history.rejected.length === 1 ? '' : 's'}`)
    const { groups, model, waiting } = await classifier.classify(target.slice(0, 256), previous, batch, signal, history, chat, stats, record)
    signal.throwIfAborted()
    record('Pi', `${model} · ${((performance.now() - began) / 1000).toFixed(1)} s`)
    const used = new Set<number>()
    for (const group of groups) {
      if (unsafe(group.draft) || unsafe(group.reason) || /art:\/\/|\$\$(?:SEC|ATT|IMG)\d+\$\$/i.test(group.draft)) {
        throw new Error('The proposed handoff contained unsafe content. Nothing sent.')
      }
      const sources = group.notes.map(index => batch[index - 1])
      const ids = sources.map(item => item.id).join(', ')
      const reason = `${sources.length === 1 ? 'Note' : 'Notes'} ${ids} · ${group.reason}`
      record('Matched', reason)
      for (const id of group.notes) used.add(id)
      drafts.push({ id: crypto.randomUUID(), reason, text: group.draft, sources: sources.map(n => n.text), files: sources.flatMap(n => n.files) })
      history.pending.push(group.draft.slice(0, 240))
      if (history.pending.length > 6) history.pending.shift()
    }
    for (const [i, note] of batch.entries()) {
      if (!waiting && !used.has(i + 1)) record('Skipped', `Note ${note.id} · Not selected by Pi`)
      previous.push(note.text.slice(0, 600))
      if (previous.length > 40) previous.shift()
    }
    start = end
  }
  return { drafts, context: previous }
}
