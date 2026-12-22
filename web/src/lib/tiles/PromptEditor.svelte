<script lang="ts">
  import type { DraftFile } from './attachments'
  import CommandMenu from './CommandMenu.svelte'
  import { commandMenu, completeCommand, type CommandChoices, type CommandState } from './commands'

  type Attachment = DraftFile & { id: string; number: number; image: boolean }
  let { value = $bindable(''), files = $bindable([]), placeholder, disabled, onsend, commands, agentState, loadingCommands }: {
    commands: CommandChoices | null
    agentState: CommandState | null
    loadingCommands: boolean
    value: string
    files: DraftFile[]
    placeholder: string
    disabled: boolean
    onsend: () => void
  } = $props()
  let editor = $state<HTMLDivElement>()!
  let attached = $state<Attachment[]>([])
  let saved: Range | undefined
  const token = (item: Attachment) => item.image ? `Image #${item.number}` : item.file.name
  const uid = $props.id()
  const menuId = `agent-commands-${uid}`
  let focused = $state(false)
  let dismissed = $state(false)
  let atEnd = $state(true)
  let active = $state(0)
  let pending = $state<'Enter' | 'Tab' | null>(null)
  const canSuggest = $derived(focused && atEnd && !dismissed && !disabled && !attached.length)
  const menu = $derived(canSuggest && commands ? commandMenu(value, commands.rows, agentState) : null)
  const open = $derived(!!menu?.rows.length)

  function accept(index: number, enter = false) {
    if (!menu?.rows[index]) return
    const completion = completeCommand(menu, index, enter)
    reset(completion.text)
    if (completion.submit) onsend()
  }

  $effect(() => {
    if (!pending || loadingCommands) return
    const key = pending
    pending = null
    if (!canSuggest || !commands) return
    if (open) accept(0, key === 'Enter')
    else if (key === 'Enter') onsend()
  })

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented) return
    const key = event.key
    const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
    if (canSuggest && (open || loadingCommands) && plain && key === 'Escape') {
      dismissed = true
      pending = null
    } else if (canSuggest && loadingCommands && plain && (key === 'Enter' || key === 'Tab')) {
      pending = key
    } else if (menu && open && plain && (key === 'Tab' || key === 'ArrowRight' || key === 'Enter')) {
      accept(active, key === 'Enter')
    } else if (menu && open && plain && (key === 'ArrowDown' || key === 'ArrowUp')) {
      const count = menu.rows.length
      active = (active + (key === 'ArrowDown' ? 1 : -1) + count) % count
    } else if (menu && open && plain && (key === 'PageUp' || key === 'PageDown')) {
      active = Math.max(0, Math.min(menu.rows.length - 1, active + (key === 'PageUp' ? -7 : 7)))
    } else if (key === 'Enter' && !event.shiftKey) {
      onsend()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  function remember() {
    const selection = window.getSelection()
    if (selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      saved = selection.getRangeAt(0).cloneRange()
      const { endContainer, endOffset } = saved
      atEnd = saved.collapsed && (endContainer === editor ? endOffset === editor.childNodes.length
        : endContainer === editor.lastChild && endOffset === endContainer.textContent?.length)
    }
  }

  function place(range: Range) {
    editor.focus({ preventScroll: true })
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    saved = range.cloneRange()
  }

  function sync() {
    const ordered: Attachment[] = []
    let text = ''
    function visit(node: Node) {
      if (node instanceof HTMLElement) {
        const id = node.dataset.attachment
        if (id) {
          const item = attached.find(a => a.id === id)
          if (item) {
            ordered.push(item)
            text += `[${token(item)}]`
          }
          return
        }
        if (node.tagName === 'BR' && node.nextSibling) text += '\n'
        if (node.tagName === 'DIV' && node.previousSibling) text += '\n'
        node.childNodes.forEach(visit)
      } else text += node.textContent ?? ''
    }
    editor.childNodes.forEach(visit)
    if (ordered.length !== attached.length || ordered.some((a, i) => a !== attached[i])) {
      attached = ordered
      files = ordered
    }
    dismissed = false
    active = 0
    pending = null
    value = text.replaceAll('\u00a0', ' ')
    remember()
  }

  export function insert(list: FileList) {
    if (!list.length || disabled) return
    const range = saved && editor.contains(saved.commonAncestorContainer) ? saved : document.createRange()
    if (range !== saved) { range.selectNodeContents(editor); range.collapse(false) }
    range.deleteContents()
    for (const file of list) {
      const image = file.type.startsWith('image/')
      const item = { id: crypto.randomUUID(), number: 1 + attached.reduce((max, a) => a.image ? Math.max(max, a.number) : max, 0), file, image }
      attached.push(item)
      const chip = document.createElement('span')
      chip.contentEditable = 'false'
      chip.dataset.attachment = item.id
      chip.title = file.name
      chip.textContent = image ? `#${item.number}` : file.name
      chip.setAttribute('aria-label', token(item))
      if (image) chip.classList.add('image')
      const space = document.createTextNode(' ')
      range.insertNode(chip)
      chip.after(space)
      range.setStart(space, 1)
      range.collapse(true)
    }
    files = attached
    place(range)
    sync()
  }

  function remove(item: Attachment) {
    const chip = editor.querySelector(`[data-attachment="${item.id}"]`)
    if (!chip) return
    const range = document.createRange()
    range.setStartBefore(chip)
    range.collapse(true)
    chip.remove()
    place(range)
    sync()
  }

  export function caption() {
    let text = ''
    for (const node of editor.childNodes) {
      if (node instanceof HTMLElement && node.dataset.attachment) continue
      text += node.textContent
    }
    return text.replaceAll('\u00a0', ' ').trim()
  }
  export function focus() { editor.focus({ preventScroll: true }) }
  export function reset(text = '') {
    dismissed = false
    atEnd = true
    active = 0
    pending = null
    editor.textContent = text
    saved = undefined
    files = []
    attached = []
    value = text
    if (text) {
      const range = document.createRange()
      range.setStart(editor.firstChild!, text.length)
      place(range)
    }
  }

  function thumbnail(item: Attachment) {
    return (el: HTMLImageElement) => {
      const url = URL.createObjectURL(item.file)
      el.src = url
      return () => URL.revokeObjectURL(url)
    }
  }
</script>

{#if attached.length}
  <div class="draft-files">
    {#each attached as item (item.id)}
      <div class="attachment" title={item.file.name}>
        {#if item.image}
          <img {@attach thumbnail(item)} alt={item.file.name} onload={e => {
            const img = e.currentTarget
            if (!(img instanceof HTMLImageElement)) return
            const size = img.nextElementSibling?.querySelector('small')
            if (size) size.textContent = `${img.naturalWidth}×${img.naturalHeight}`
          }} />
          <span>#{item.number}<small></small></span>
        {:else}
          <span>{item.file.name}<small>{(item.file.size / 1024).toFixed(1)} KB</small></span>
        {/if}
        <button type="button" aria-label="Remove {item.file.name}" {disabled} onclick={() => remove(item)}>×</button>
      </div>
    {/each}
  </div>
{/if}
<div class="prompt-anchor">
  <div class="editor" bind:this={editor} contenteditable={disabled ? 'false' : 'plaintext-only'}
    role="textbox" aria-multiline="true" tabindex={disabled ? -1 : 0} aria-disabled={disabled}
    aria-label="Agent prompt (Enter to send, Shift+Enter for newline)" data-placeholder={placeholder}
    aria-autocomplete="list" aria-controls={open ? menuId : undefined}
    aria-activedescendant={open ? `${menuId}-${active}` : undefined}
    oninput={sync} onfocus={() => { focused = true }}
    onblur={() => { remember(); focused = false; pending = null }}
    onkeyup={remember} onpointerup={remember} onkeydown={keydown}></div>
  {#if menu && open}
    <CommandMenu id={menuId} {editor} {menu} {agentState} bind:active onpick={accept} />
  {/if}
</div>

<style>
  .prompt-anchor { position: relative; }
  .editor { min-height: min(3.6em, 18cqh); max-height: min(180px, 32cqh); padding: 2px 6px; overflow: auto; line-height: 1.5; outline: 0; white-space: pre-wrap; overflow-wrap: anywhere; caret-color: var(--accent); }
  .editor:empty::before { content: attr(data-placeholder); color: var(--muted); pointer-events: none; }
  .editor :global([data-attachment]) { color: light-dark(#226967, #83d6ca); font-weight: 580; padding-inline: 2px; }
  .editor :global([data-attachment].image)::before { content: ''; display: inline-block; margin-right: 4px; width: 1em; height: 1em; vertical-align: -.14em; background: currentColor; mask: url('data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"%3E%3Crect x="1" y="2" width="14" height="12" rx="2" fill="none" stroke="black" stroke-width="1.5"/%3E%3Ccircle cx="5" cy="6" r="1.5"/%3E%3Cpath d="M1 13l4-4 2 2 4-5 4 5v3H1z"/%3E%3C/svg%3E') center/contain; }
  .draft-files { display: flex; overflow: auto; padding: 0 6px 3px; gap: 6px; }
  .attachment { position: relative; display: flex; align-items: center; gap: 8px; padding: 4px 13px 4px 4px; border-radius: 10px; background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--border); flex: none; min-width: 112px; color: var(--info); font: 550 12px/1.35 var(--sans); }
  .attachment img { height: 36px; width: 36px; border-radius: 6px; object-fit: cover; }
  .attachment span { white-space: nowrap; max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
  .attachment small { display: block; font-size: 11px; font-weight: 400; color: var(--muted); }
  button { position: absolute; right: 2px; top: 2px; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: var(--surface-raised); color: var(--text); font-size: 14px; line-height: 1; }
  @media (hover: hover) { .attachment:not(:hover, :focus-within) button { opacity: 0; } }
  @container agent (max-height: 370px) { .editor { min-height: 2em; } }
</style>
