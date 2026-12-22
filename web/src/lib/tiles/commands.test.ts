import { describe, expect, test } from 'bun:test'
import { commandMenu, completeCommand, type CommandChoices } from './commands'

const rows: CommandChoices['rows'] = [
  { name: 'modelpreset', description: 'Switch model presets' },
  { name: 'model', aliases: ['models'], description: 'Switch model', argumentHint: '[model]' },
  { name: 'move', description: 'Move session' },
  { name: 'memory', description: 'Manage memory', argumentHint: '<subcommand>', subcommands: [{ name: 'mm list' }, { name: 'mm show', usage: 'mm show <id>' }] },
  { name: 'skill:notes', source: 'skill', description: 'Write notes' },
  { name: 'skill:review', source: 'skill', description: 'Review changes' },
]

const menu = (draft: string) => commandMenu(draft, rows, null)!

describe('OMP slash completion', () => {
  test('matches exact names and aliases before longer prefixes and descriptions', () => {
    expect(menu('/model').rows[0].name).toBe('model')
    expect(completeCommand(menu('/models'), 0, true)).toEqual({ text: '/model', submit: true })
    expect(completeCommand(menu('/MOD'), 0, false)).toEqual({ text: '/modelpreset ', submit: false })
    expect(menu('/session').rows[0].name).toBe('move')
  })

  test('expands the skills namespace instead of submitting it', () => {
    const root = menu('/')
    expect(root.rows.map(row => row.name)).toEqual(['skill:', 'modelpreset', 'model', 'move', 'memory'])
    expect(completeCommand(root, 0, true)).toEqual({ text: '/skill:', submit: false })
    expect(menu('/skill:re').rows.map(row => row.name)).toEqual(['skill:review'])
    expect(menu('/notes').rows[0].name).toBe('skill:notes')
  })

  test('chains required arguments and completes multi-word subcommands before dispatch', () => {
    expect(completeCommand(menu('/mem'), 0, true)).toEqual({ text: '/memory ', submit: false })
    expect(completeCommand(menu('/memory mm l'), 0, true)).toEqual({ text: '/memory mm list ', submit: false })
    expect(completeCommand(menu('/memory mm list'), 0, true)).toEqual({ text: '/memory mm list', submit: true })
    expect(completeCommand(menu('/memory mm show'), 0, true)).toEqual({ text: '/memory mm show ', submit: false })
    expect(menu('/memory mm list ')).toBeNull()
  })

  test('leaves paths, ordinary prompts, multiline drafts and free-form arguments alone', () => {
    for (const draft of ['/tmp/notes', 'Check /model', '/model\nnotes', '/model provider/model-id']) {
      expect(menu(draft)).toBeNull()
    }
  })
})
