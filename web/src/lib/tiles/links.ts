export type ChipKind = 'ticket' | 'page' | 'workstream' | 'asset' | 'commit'

export interface TextToken {
  kind: 'text'
  text: string
}

export interface ChipToken {
  kind: 'chip'
  ref: string
  label: string
  type: ChipKind
}

export type LinkToken = TextToken | ChipToken

const LINK_PATTERN =
  /(?<![\w/#])\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]|(?<![\w/])art:\/\/([A-Za-z0-9_-]+)|(?<![\w/:-])commit:([0-9a-fA-F]{4,40})\b|(?<![\w/.@])#(\d+)\b|(?<![\w.@/])@([A-Za-z0-9][\w.-]*)/g

export function linkify(text: string): LinkToken[] {
  const tokens: LinkToken[] = []
  let last = 0
  LINK_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LINK_PATTERN.exec(text)) !== null) {
    if (match.index > last) {
      tokens.push({ kind: 'text', text: text.slice(last, match.index) })
    }
    let chip: ChipToken | null = null
    if (match[1] !== undefined) {
      const slug = match[1].trim()
      if (slug) {
        const alias = match[2]?.trim()
        chip = { kind: 'chip', ref: `[[${slug}]]`, label: alias || `[[${slug}]]`, type: 'page' }
      }
    } else if (match[3] !== undefined) {
      chip = { kind: 'chip', ref: `art://${match[3]}`, label: `art://${match[3]}`, type: 'asset' }
    } else if (match[4] !== undefined) {
      chip = {
        kind: 'chip',
        ref: `commit:${match[4]}`,
        label: `commit:${match[4].slice(0, 10)}`,
        type: 'commit',
      }
    } else if (match[5] !== undefined) {
      chip = { kind: 'chip', ref: `#${match[5]}`, label: `#${match[5]}`, type: 'ticket' }
    } else if (match[6] !== undefined) {
      chip = { kind: 'chip', ref: `@${match[6]}`, label: `@${match[6]}`, type: 'workstream' }
    }
    if (chip) tokens.push(chip)
    else tokens.push({ kind: 'text', text: match[0] })
    last = match.index + match[0].length
  }
  if (last < text.length) tokens.push({ kind: 'text', text: text.slice(last) })
  return tokens
}
