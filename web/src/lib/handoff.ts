import type { ProjectState, Tile } from '../../../packages/shared'
import { prepare, type Candidate } from '../../../packages/shared/discussion'
import { pageSlug, ticketNumber } from './canvas/refs'
import { assetRef, parseArtboard } from './tiles/artboard'

export function collectCard(source: Tile, project: ProjectState, after: number) {
  const ref = source.target_ref.trim()
  const result: Candidate[] = []
  function include(id: string, raw: string, reason: string) {
    const content = prepare(raw)
    if (content && (content.text || content.files.length)) result.push({ id, reason, ...content })
  }
  if (source.kind === 'ticket') {
    const ticket = project.tickets.find(t => t.id === Number(ticketNumber(ref)))
    if (ticket && ticket.updated_at > after) {
      const acceptance = ticket.acceptance.trim() ? `Acceptance: ${ticket.acceptance}` : ''
      include(`ticket:${ticket.id}`, `#${ticket.id} ${ticket.title} (${ticket.status})\n\n${acceptance}\n\n${ticket.body}`, 'Ticket details and requirements')
    }
  } else if (source.kind === 'artboard' && ref.startsWith('art://')) {
    if (after === 0 && /^art:\/\/[a-f0-9]{16,64}$/.test(ref)) include(ref, ref, 'Connected media')
  } else if (source.kind === 'page' || source.kind === 'artboard') {
    const page = project.pages.find(p => p.slug === pageSlug(ref))
    if (!page || page.rev <= after) return []
    if (page.kind === 'markdown' && source.kind === 'page') {
      include(page.slug, page.body, 'Connected document')
    } else if (page.kind === 'artboard') {
      const { doc } = parseArtboard(page.body)
      for (const item of doc.items) {
        const asset = assetRef(item)
        const image = asset && /^art:\/\/[a-f0-9]{16,64}$/.test(asset) ? `![](${asset})` : ''
        include(item.id, [item.caption, item.note, image].filter(Boolean).join('\n\n'), 'Artboard reference')
      }
    }
  }
  return result
}
