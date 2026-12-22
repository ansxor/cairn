<script module lang="ts">
  import { loadQcsMarkup } from './qcsMarkup'

  let render = $state.raw<Awaited<ReturnType<typeof loadQcsMarkup>> | null>()
  let started = false

  function showMessage(node: HTMLElement, text: string, lang: string, origin: string) {
    if (!started) {
      started = true
      loadQcsMarkup().then(
        (loaded) => { render = loaded },
        (error) => {
          render = null
          console.warn('Could not load markup2. Check CAIRN_MARKUP2_DIR.', error)
        },
      )
    }
    if (render) {
      try {
        render(node, text, lang, origin)
        return
      } catch (error) {
        console.warn('Could not render QCS message', error)
      }
    }
    node.textContent = text
  }
</script>

<script lang="ts">
  let { text, lang, origin }: { text: string; lang: string; origin: string } = $props()
</script>

<div
  class=qcs-markup
  title={render === null ? 'Showing plain text. Set CAIRN_MARKUP2_DIR to the markup2 directory.' : undefined}
  {@attach (node) => showMessage(node, text, lang, origin)}
></div>

<style>
  .qcs-markup {
    min-width: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    tab-size: 2;
    user-select: text;
  }

  .qcs-markup :global(a[href]) {
    color: var(--info);
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .qcs-markup :global(a[href]:hover) { color: var(--accent); }
  .qcs-markup :global(.M-small-caps) { font-variant: small-caps; }
  .qcs-markup :global(.M-overline) { text-decoration: overline; }
  .qcs-markup :global(.M-invalid) { text-decoration: underline wavy var(--danger); }
  .qcs-markup :global(time) { text-decoration: dotted underline; cursor: help; }
  .qcs-markup :global(:is(ul, ol)) { padding-inline-start: 1.4em; margin: .2em 0; }
  .qcs-markup :global(:is(h2, h3, h4, h5)) { margin: .2em 0; line-height: 1.25; }
  .qcs-markup :global(h2) { font-size: 1.35em; }
  .qcs-markup :global(h3) { font-size: 1.2em; }
  .qcs-markup :global(h4) { font-size: 1.1em; }
  .qcs-markup :global(h5) { font-size: 1em; }
  .qcs-markup :global(hr) { border: none; border-top: 1px solid var(--border); }

  .qcs-markup :global(:is(img, video, audio)) {
    display: block;
    max-width: 100%;
    max-height: 18em;
    margin: .25em 0;
    object-fit: contain;
    border-radius: 6px;
  }

  .qcs-markup :global(:is(code, pre, kbd)) {
    background: var(--surface-2);
    padding: .1em .3em;
    font: .92em var(--mono);
    border-radius: 4px;
  }

  .qcs-markup :global(kbd) { border: 1px solid var(--border-strong); }
  .qcs-markup :global(pre) {
    margin: .3em 0;
    padding: .6em .75em;
    white-space: pre;
    line-height: 1.4;
    overflow-x: auto;
  }

  .qcs-markup :global(:is(blockquote, details)) {
    margin: .25em 0;
    padding: .35em .7em;
    background: var(--surface-2);
    border-radius: 4px;
  }

  .qcs-markup :global(blockquote) { border-inline-start: 3px solid var(--border-strong); }
  .qcs-markup :global(cite) { color: var(--muted); font-style: normal; font-weight: 600; }
  .qcs-markup :global(summary) { cursor: pointer; font-weight: 600; }
  .qcs-markup :global(summary:empty::after) { content: 'Spoiler'; }
  .qcs-markup :global(.M-content-warning > summary) { color: var(--danger); }
  .qcs-markup :global(.M-spoiler-inner) { margin-top: .4em; }
  .qcs-markup :global(.M-table-outer) { overflow-x: auto; }
  .qcs-markup :global(table) { border-collapse: collapse; }
  .qcs-markup :global(:is(th, td)) { padding: .2em .45em; border: 1px solid var(--border-strong); }
  .qcs-markup :global(th) { background: var(--surface-2); }
  .qcs-markup :global(.M-wall-right) { border-right-width: 3px; }
  .qcs-markup :global(.M-wall-top) { border-top-width: 3px; }
  .qcs-markup :global([data-bgcolor=red]) { background: #e8383850; }
  .qcs-markup :global([data-bgcolor=orange]) { background: #f8983050; }
  .qcs-markup :global([data-bgcolor=yellow]) { background: #f8d03050; }
  .qcs-markup :global([data-bgcolor=green]) { background: #30c05850; }
  .qcs-markup :global([data-bgcolor=blue]) { background: #3088f850; }
  .qcs-markup :global([data-bgcolor=purple]) { background: #b058f850; }
  .qcs-markup :global([data-bgcolor=gray]) { background: #88888850; }
</style>
