/// <reference types="bun" />
import { expect, test } from 'bun:test'
import { chatHeader, chatLine } from '../../../../packages/shared/chat'
import { readChat } from './chatHistory'

const date = '2026-01-01T00:00:00.000Z'

test('literal headings stay inside replies and subagent tool ids cannot consume parent results', () => {
  const history = readChat(chatHeader('Fix', date, ['main']) + [
    chatLine({ type: 'UserPrompt', id: 'u', text: 'Look', attachments: '![cat](art://00abcdef)' }),
    chatLine({ type: 'AssistantDelta', text: '## You\n\n' }),
    chatLine({ type: 'AssistantDelta', text: 'is not a new turn' }),
    chatLine({ type: 'ToolCall', id: 'call', name: 'bash', input: '{"command":"ls"}' }),
    chatLine({ type: 'SubagentEntry', id: 'Reader', entry: { type: 'ToolCall', id: 'call', name: 'read', done: true, output: 'child' } }),
    chatLine({ type: 'ToolCall', id: 'call', name: 'bash', done: true, output: 'parent' }),
    chatLine({ type: 'PromptRejected', id: 'u', error: 'offline' }),
  ].join(''))
  expect(history?.images).toEqual(['00abcdef'])
  expect(history?.rows).toMatchObject([
    { kind: 'user', error: 'offline' }, { kind: 'assistant', text: '## You\n\nis not a new turn' },
    { kind: 'tools', calls: [{ input: '{"command":"ls"}', output: 'parent' }] },
    { kind: 'thread', id: 'Reader', rows: [{ kind: 'tools', calls: [{ output: 'child' }] }] },
  ])
})

test('older Markdown tools keep nested fences and apparent speakers in one result', () => {
  const output = '```\n## You\n\nnot a prompt\n```'
  const source = `# Title\n\n${date} · main\n\nSession: \`abc\`\n\n## You\n\nHi\n\n![a](art://abcdef)\n\n## read\n\n\n\n\`\`\`\n{"path":"guide.md"}\n\`\`\`\n\n## read · Result\n\n\n\n\`\`\`\`\n${output}\n\`\`\`\`\n\n## Assistant\n\nFound.\n\n## Notes\n\nHere.`
  expect(readChat(source)?.rows).toMatchObject([
    { kind: 'user', text: 'Hi', attachments: '![a](art://abcdef)' },
    { kind: 'tools', calls: [{ name: 'read', input: '{"path":"guide.md"}', output }] },
    { kind: 'assistant', text: 'Found.\n\n## Notes\n\nHere.' },
  ])
})
