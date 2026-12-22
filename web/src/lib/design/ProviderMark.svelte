<script module lang="ts">
  const icons = import.meta.glob<string>('./providers/*.svg', {
    eager: true,
    query: '?inline',
    import: 'default',
  })

  const aliases = new Map(Object.entries({
    anthropic: 'claude',
    'amazon-bedrock': 'bedrock',
    'azure-openai': 'azure',
    'azure-openai-responses': 'azure',
    'github-copilot': 'githubcopilot',
    'google-antigravity': 'antigravity',
    'google-gemini-cli': 'gemini',
    'google-vertex': 'googlecloud',
    'google-vertex-anthropic': 'googlecloud',
    'kimi-code': 'kimi',
    'kimi-coding': 'kimi',
    'minimax-cn': 'minimax',
    'moonshot-ai': 'moonshot',
    'openai-codex': 'openai',
    'opencode-go': 'opencode',
    'opencode-zen': 'opencode',
    'qwen-portal': 'qwen',
    siliconflow: 'siliconcloud',
    'vercel-ai-gateway': 'vercel',
    'z.ai': 'zai',
    'zhipu-ai': 'zai',
  }))
</script>

<script lang="ts">
  let { provider }: { provider: string } = $props()
  const key = $derived(provider.toLowerCase())
  const brand = $derived(aliases.get(key) ?? key)
  const url = $derived(icons[`./providers/${brand}.svg`])
</script>

<span class="provider-mark" data-provider={provider} data-brand={brand} aria-hidden="true">
  {#if url}
    <span class="glyph" style:mask-image={'url("' + url + '")'}></span>
  {:else}
    <span class="initial">{provider.slice(0, 1).toUpperCase()}</span>
  {/if}
</span>

<style>
  .provider-mark {
    display: grid;
    flex: none;
    width: 12px;
    aspect-ratio: 1;
    color: var(--text);
  }
  .glyph {
    mask-size: contain;
    mask-repeat: no-repeat;
    mask-position: center;
    background: currentColor;
  }
  .initial {
    display: grid;
    place-items: center;
    color: var(--text-2);
    background: var(--surface-3);
    border-radius: 4px;
    font: 600 9px var(--mono);
  }
  [data-brand='claude'], [data-brand='groq'], [data-brand='mistral'], [data-brand='cloudflare'] { color: light-dark(#c45430, #f59774); }
  [data-brand='openai'], [data-brand='google'], [data-brand='deepseek'], [data-brand='azure'], [data-brand='gemini'] { color: light-dark(#4562be, #90abf2); }
  [data-brand='fireworks'], [data-brand='qwen'], [data-brand='lmstudio'] { color: light-dark(#6b42cb, #b899ff); }
  [data-brand='minimax'], [data-brand='together'] { color: var(--accent); }
  [data-brand='nvidia'], [data-brand='perplexity'] { color: var(--ok); }
</style>
