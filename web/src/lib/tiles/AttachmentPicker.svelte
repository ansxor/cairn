<script lang="ts">
  let { add, disabled }: { add: (files: FileList) => void; disabled: boolean } = $props()
  let input: HTMLInputElement
</script>

<input hidden type="file" multiple bind:this={input} onchange={() => {
  if (input.files) add(input.files)
  input.value = ''
}} />
<button type="button" aria-label="Attach files" title="Attach files or paste an image" {disabled} onclick={() => input.click()}>
  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" stroke="currentColor" fill="none" stroke-linecap="round" stroke-width="1.7"><path d="m19.5 11.5-8.4 8.4a5.5 5.5 0 1 1-7.8-7.8l9.2-9.2a4 4 0 1 1 5.7 5.7l-9.3 9.3a2.3 2.3 0 0 1-3.2-3.2l8.5-8.5"/></svg>
</button>

<style>
  button { display: grid; place-items: center; flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--muted); }
  button:hover:enabled { background: var(--hover); color: var(--text); }
</style>
