import type { AgentEvent } from '../../../../packages/shared'
import { fuzzyScore } from '../canvas/palette'

export type CommandChoices = Extract<AgentEvent, { type: 'CommandChoices' }>
export type CommandState = Extract<AgentEvent, { type: 'AgentState' }>
type Command = CommandChoices['rows'][number]

export interface CommandMenu {
  query: string
  prefix: string
  rows: readonly Command[]
}

function rank(rows: readonly Command[], query: string, argumentsOnly = false) {
  if (!query) return rows
  const ranked: { row: Command; score: number }[] = []
  for (const row of rows) {
    let score = fuzzyScore(query, row.name)
    if (row.name.toLowerCase() === query) score = 2000
    else if (row.aliases) {
      for (const alias of row.aliases) {
        score = Math.max(score, alias.toLowerCase() === query ? 1900 : fuzzyScore(query, alias))
      }
    }
    if (score < 0 && !argumentsOnly && row.description.toLowerCase().includes(query)) score = 0
    if (score >= 0) ranked.push({ row, score })
  }
  return ranked.sort((a, b) => b.score - a.score).map(item => item.row)
}

export function commandMenu(draft: string, rows: readonly Command[], state: CommandState | null): CommandMenu | null {
  const match = /^\/([^\s/]*)(?:[ \t]+([^\r\n]*))?$/.exec(draft.trimStart())
  if (!match) return null
  const name = match[1].toLowerCase()
  const argument = match[2]?.toLowerCase()
  if (argument !== undefined) {
    const command = rows.find(row => row.name === name || row.aliases?.includes(name))
    if (!command?.subcommands || /\s$/.test(argument)) return null
    const levels = command.name === 'effort' && state?.thinkingLevels?.length ? state.thinkingLevels : null
    const options: Command[] = []
    for (const sub of command.subcommands) {
      if (levels && !levels.includes(sub.name) && sub.name !== 'auto' && sub.name !== 'persistent') continue
      options.push({ name: sub.name, description: sub.description ?? '', argumentHint: sub.usage })
    }
    return { query: argument, prefix: `/${command.name} `, rows: rank(options, argument, true) }
  }

  if (name.startsWith('skill:')) {
    const skills = rows.filter(row => row.name.startsWith('skill:'))
    return { query: name, prefix: '/', rows: rank(skills, name) }
  }
  if ('skill:'.startsWith(name)) {
    const options = rows.filter(row => !row.name.startsWith('skill:'))
    const count = rows.length - options.length
    if (count) options.unshift({ name: 'skill:', description: `${count} skill${count === 1 ? '' : 's'}`, source: 'skill' })
    return { query: name, prefix: '/', rows: rank(options, name) }
  }
  return { query: name, prefix: '/', rows: rank(rows, name) }
}

export function completeCommand(menu: CommandMenu, index: number, enter: boolean) {
  const row = menu.rows[index]
  const text = menu.prefix + row.name
  if (text === '/skill:') return { text, submit: false }
  const required = row.argumentHint?.replace(/\[[^\]]*\]/g, '').includes('<')
  const submit = enter && !required && (menu.prefix === '/' || row.name.toLowerCase() === menu.query)
  return { text: submit ? text : `${text} `, submit }
}
