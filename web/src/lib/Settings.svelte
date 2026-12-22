<script lang="ts">
  import { onMount } from 'svelte'
  import type { JudgeOptions, WatcherSettings } from '../../../packages/shared/discussion'
  import Icon from './canvas/Icon.svelte'
  import Modal from './design/Modal.svelte'
  import ProviderMark from './design/ProviderMark.svelte'
  import Button from './design/Button.svelte'
  import { setThemePreference, themePreference } from './design/theme'
  import { api, errorMessage, notify } from './store'

  let { onclose }: { onclose: () => void } = $props()
  const themes = [['system', 'System', 'monitor'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']] as const
  let appearance = $state(false)
  let saved = $state.raw<WatcherSettings>()
  let judge = $state<JudgeOptions>()
  let remote = $state(false)
  let query = $state('')
  let provider = $state('')
  let choice = $state('')
  let remoteModel = $state('')
  let baseUrl = $state('')
  let key = $state('')
  let consent = $state(false)
  let saving = $state(false)
  let error = $state('')
  const sameServer = $derived(!!saved?.hasKey && saved.baseUrl === baseUrl.trim())
  const mode = $derived(remote ? 'remote' : provider ? 'pi' : 'local')
  const model = $derived((remote ? remoteModel : choice).trim())
  const dirty = $derived(saved && (JSON.stringify(saved.judge) !== JSON.stringify(judge) || saved.model !== model || mode !== saved.mode ||
    (mode === 'pi' && saved.provider !== provider) || (remote && (baseUrl.trim() !== saved.baseUrl || !!key))))
  const results = $derived.by(() => {
    if (!saved) return []
    const terms = query.trim().toLowerCase().split(/\s+/)
    const cached = new Set(saved.cached)
    if (saved.mode === 'local') cached.add(saved.model)
    const entries = [...cached].map(id => ({ id, provider: '', context: '' }))
    entries.push(...saved.models)
    return entries.filter(row => {
      const name = `${row.provider || 'local'}/${row.id}`.toLowerCase()
      return terms.every(term => name.includes(term))
    })
  })

  onMount(() => {
    void api<WatcherSettings>('/api/settings/watcher').then(data => {
      saved = data
      judge = { ...data.judge }
      remote = data.mode === 'remote'
      choice = remote ? data.defaultLocal : data.model
      provider = data.provider
      remoteModel = remote ? data.model : ''
      baseUrl = data.baseUrl
    }).catch(err => error = errorMessage(err))
  })

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!model || saving || !dirty || (mode !== 'local' && !consent)) return
    saving = true
    error = ''
    try {
      await api('/api/settings/watcher', 'PUT', remote
        ? { mode: 'remote', model, baseUrl, apiKey: key, keepKey: sameServer && !key, consent, judge }
        : { mode, model, provider, consent, judge })
      notify('Watcher updated', 'success')
      onclose()
    } catch (err) {
      error = errorMessage(err)
    } finally { saving = false }
  }
</script>

<Modal label="Settings" {onclose}>
  <div class="settings">
    <nav aria-label="Settings sections">
      <strong>Settings</strong>
      <button type="button" aria-pressed={!appearance} onclick={() => appearance = false}><Icon name="agent" size={16}/>Watcher</button>
      <button type="button" aria-pressed={appearance} onclick={() => appearance = true}><Icon name="sun" size={16}/>Appearance</button>
    </nav>
    <section>
      <header>
        <h2>{appearance ? 'Appearance' : 'Watcher model'}</h2>
        <Button variant="ghost" size="compact" aria-label="Close settings" onclick={onclose}><Icon name="close" size={16}/></Button>
      </header>
      {#if appearance}
        <p>Theme for this browser. System follows your device.</p>
        <div class="themes">
          {#each themes as [mode, label, icon]}
            <button type="button" aria-pressed={$themePreference === mode} onclick={() => setThemePreference(mode)}>
              <span class={mode}><i></i><i></i><i></i></span>
              <Icon name={icon} size={15}/>{label}
            </button>
          {/each}
        </div>
      {:else if saved && judge}
        <p>Pi reads connected Boards and QCS rooms. You approve every message to a coding agent.</p>
        <form onsubmit={save}>
          <div class="modes">
            <button type="button" aria-pressed={!remote} onclick={() => { remote = false; error = ''; consent = false }}>Pi models</button>
            <button type="button" aria-pressed={remote} onclick={() => { if (!remote && !provider && judge) judge.includeSession = false; remote = true; error = ''; consent = false }}>Custom API</button>
          </div>
          {#if remote}
            <label>OpenAI-compatible base URL
              <input type="url" required placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false" bind:value={baseUrl} oninput={() => { key = ''; consent = false }} />
            </label>
            <label>Model ID<input required placeholder="Provider’s model ID" spellcheck="false" bind:value={remoteModel} /></label>
            <label>API key<input type="password" placeholder={sameServer ? 'Leave blank to keep saved key' : 'Optional for an unauthenticated server'} autocomplete="new-password" bind:value={key} /></label>
            <p class="hint">Saved outside the project in a private file on the machine running Cairn. Switching to local removes the saved key.</p>
          {:else}
            <div class="catalog">
              <label class="search"><Icon name="search" size={15}/>
                <input type="search" aria-label="Search Pi models" placeholder="Search models or providers…" spellcheck="false" autocomplete="off" bind:value={query} />
                <span>{results.length}</span>
              </label>
              <div class="models" role="group" aria-label="Available models">
                {#each results as row (`${row.provider}/${row.id}`)}
                  <button type="button" aria-pressed={choice === row.id && provider === row.provider}
                    onclick={() => {
                      if (judge && row.provider !== provider) {
                        if (row.provider) judge.includeSession = false
                        else judge.maxInputTokens = Math.min(judge.maxInputTokens, 6000)
                      }
                      choice = row.id; provider = row.provider; consent = false; error = ''
                    }}>
                    {#if row.provider}<ProviderMark provider={row.provider} />{:else}<Icon name="monitor" size={14}/>{/if}
                    <span title={row.id}>{row.id}<small>{row.provider || 'Local · llama.cpp'}</small></span>
                    {#if choice === row.id && provider === row.provider}<Icon name="check" size={15}/>{:else}<small>{row.context}</small>{/if}
                  </button>
                {:else}
                  <p>{query ? 'No matching models.' : 'No models available. Check pi --list-models and llama-cli --cache-list.'}</p>
                {/each}
              </div>
            </div>
            <p class="selection">{provider || 'Local'} / <b>{choice}</b></p>
            {#if !saved.models.length}<p class="hint">No configured Pi providers found. Check <code>pi --list-models</code>.</p>{/if}
          {/if}
          <details class="judge">
            <summary>Reply judge <span>{judge.enabled ? judge.debounceMs ? `Batch · ${judge.debounceMs / 1000}s` : 'Immediate' : 'Off'}</span></summary>
            <div class="options">
              <label class="consent"><input type="checkbox" bind:checked={judge.enabled} />Decide whether a draft is needed before writing one</label>
              {#if judge.enabled}
                <label>When should the agent hear about this?
                  <textarea rows="3" maxlength="4000" bind:value={judge.instructions} placeholder="Flag decisions and blockers. Ignore casual conversation."></textarea>
                </label>
                <label class="consent"><input type="checkbox" bind:checked={judge.includeSession} onchange={() => consent = false} />Consider recent agent conversation and tool names</label>
                <div class="limits">
                  <label>Quiet period (ms)<input type="number" min="0" max="3600000" required bind:value={judge.debounceMs} /></label>
                  <label>Maximum wait (ms)<input type="number" min="1" max="3600000" required bind:value={judge.maxWaitMs} /></label>
                  <label>Input tokens (est.)<input type="number" min="4000" max={mode === 'local' ? 6000 : 90000} required bind:value={judge.maxInputTokens} /></label>
                  <label>On judge error<select bind:value={judge.onError}><option value="draft">Try drafting</option><option value="wait">Wait</option></select></label>
                  {#if mode === 'pi'}
                    <label>Effort<select bind:value={judge.effort}><option value="off">Off</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
                  {/if}
                  {#if mode !== 'local'}
                    <label>Provider cache<select bind:value={judge.cache}><option value="short">Short</option><option value="long">Extended</option></select></label>
                  {/if}
                </div>
                <p>Zero quiet time checks immediately. Waiting keeps messages with the watcher, not the coding agent.</p>
              {/if}
            </div>
          </details>
          {#if mode !== 'local' && dirty}
            <label class="consent"><input type="checkbox" bind:checked={consent} required />
              <span>Allow {remote ? 'this endpoint' : provider} to receive discussion text, participants, room and workstream details, draft history, rules and feedback{judge.enabled && judge.includeSession ? ', including recent coding-agent messages and tool names' : ''}. Files stay here. Provider retention and caching rules apply.</span>
            </label>
          {/if}
          {#if error}<p role="alert">{error}</p>{/if}
          <footer>
            <Button variant="ghost" onclick={onclose}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={!dirty || !model || saving || mode !== 'local' && !consent}>{saving ? 'Saving…' : 'Save changes'}</Button>
          </footer>
        </form>
      {:else if error}<p role="alert">{error}</p>
      {:else}<p role="status">Loading watcher settings…</p>{/if}
    </section>
  </div>
</Modal>

<style>
  .settings { display: grid; grid-template-columns: 158px minmax(0, 1fr); width: min(646px, 100vw - 36px); max-height: calc(100dvh - 40px); font-size: 13px; }
  nav { padding: 23px 10px; background: var(--surface-sunken); border-right: 1px solid var(--border-faint); }
  nav strong { display: block; font-size: 14px; margin: 0 10px 20px; }
  button, header, footer { display: flex; align-items: center; gap: 8px; }
  button { background: none; padding: 8px 10px; font: inherit; color: var(--text-2); border: 0; border-radius: 8px; }
  nav button, .models button { width: 100%; margin-block: 2px; }
  button:hover, nav button[aria-pressed=true] { background: var(--hover); color: var(--text); }
  button[aria-pressed=true] { color: var(--accent); font-weight: 550; }
  section { padding: 20px 24px; min-height: min(396px, 74dvh); overflow: auto; overscroll-behavior: contain; }
  header { justify-content: space-between; margin: -2px -7px 7px 0; }
  h2 { margin: 0; font-size: 17px; letter-spacing: -.025em; }
  p { margin: 0; line-height: 1.5; color: var(--muted); }
  form { display: flex; flex-direction: column; margin-top: 18px; gap: 15px; }
  .modes { display: flex; padding: 3px; background: var(--surface-sunken); border-radius: 10px; border: 1px solid var(--border-faint); }
  .modes button { flex: 1; justify-content: center; font-weight: 500; padding-block: 6px; }
  .modes [aria-pressed=true] { background: var(--surface-raised); box-shadow: 0 1px 4px #0002; color: var(--text); }
  label { display: grid; gap: 6px; font-weight: 550; }
  input:not([type=checkbox]), textarea, select { font: inherit; font-weight: 400; width: 100%; min-width: 0; padding: 9px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--text); }
  .judge { border-top: 1px solid var(--border-faint); padding-top: 12px; }
  summary { font-weight: 550; cursor: pointer; }
  summary span { float: right; font-weight: 400; color: var(--muted); }
  .options, .limits { display: grid; gap: 12px; font-size: 12px; }
  .options { margin-top: 14px; }
  .limits { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  textarea { resize: vertical; }
  input { accent-color: var(--accent); }
  .hint, .consent { font-size: 12px; font-weight: 400; color: var(--muted); line-height: 1.5; }
  .hint { margin-top: -9px; }
  .consent { display: flex; align-items: flex-start; gap: 9px; color: var(--text-2); }
  .consent input { margin: 3px 0 0; }
  .catalog { border: 1px solid var(--border); border-radius: 11px; overflow: hidden; }
  .search { display: flex; align-items: center; padding: 1px 11px; color: var(--muted); border-bottom: 1px solid var(--border-faint); font-weight: 400; }
  .search input[type=search] { flex: 1; border: 0; outline: 0; padding-inline: 3px; }
  .catalog:focus-within { border-color: var(--accent-line); }
  .models { max-height: min(256px, 36dvh); overflow: auto; overscroll-behavior: contain; padding: 3px 5px; scrollbar-width: thin; }
  .models p { padding: 12px; }
  .models button { text-align: left; gap: 10px; font-size: 12.5px; padding-block: 6px; }
  .models button span { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .models small { display: block; margin-top: 2px; font-weight: 400; font-size: 11px; color: var(--muted); }
  .models button[aria-pressed=true] { background: var(--accent-soft); }
  .selection { font-size: 12px; overflow-wrap: anywhere; }
  .selection b { color: var(--text); font-weight: 550; }
  footer { justify-content: flex-end; border-top: 1px solid var(--border-faint); padding-top: 14px; }
  [role=alert] { color: var(--danger); }
  .themes { display: flex; gap: 10px; margin-top: 20px; }
  .themes button { flex: 1; flex-wrap: wrap; padding: 7px; border: 1px solid var(--border); }
  .themes button[aria-pressed=true] { border-color: var(--accent); }
  .themes span { flex: 0 0 100%; display: grid; gap: 5px; border-radius: 5px; padding: 14px 12px; background: #f2f2f2; }
  .themes .dark { background: #212129; }
  .themes .system { background: linear-gradient(115deg, #f2f2f2 50%, #212129 50%); }
  i { background: #91919866; height: 4px; border-radius: 3px; }
  i:first-child { width: 50%; background: var(--accent); }
  i:last-child { width: 78%; }
  @media(max-width: 590px) {
    .settings { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    nav { display: flex; padding: 6px; }
    nav strong { display: none; }
    nav button { width: auto; }
    section { padding: 14px; min-height: 0; }
    .themes { gap: 4px; }
  }
</style>
