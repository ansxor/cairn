<script lang="ts">
  import AgentReply from './AgentReply.svelte'
  import LinkText from './LinkText.svelte'
  import CopyAction from './CopyAction.svelte'

  let { role, text, attachments, error, images, markdown = false }: {
    role: 'user' | 'assistant'; text: string; attachments?: string; error?: string; images?: string[]; markdown?: boolean
  } = $props()
</script>

<article class="msg {role}-msg" aria-label={role === 'user' ? 'You' : 'Assistant'}>
  <div class="msg-body">
    {#if role === 'user' && !markdown}<LinkText {text} />{:else}<AgentReply {text} {images} />{/if}
  </div>
  {#if attachments}<AgentReply text={attachments} />{/if}
  {#if error}<div role="alert" class="send-error">Not delivered · {error}</div>{/if}
  {#if role === 'assistant'}<div class="reply-actions"><CopyAction {text} label="Copy reply" /></div>{/if}
</article>

<style>
  .msg { min-width: 0; overflow-wrap: anywhere; line-height: 1.58; }
  .send-error { margin-top: 5px; color: var(--danger); font-size: var(--fs-sm); overflow-wrap: anywhere; }
  .user-msg {
    align-self: flex-end; max-width: 86%; padding: 9px 14px; border-radius: 15px 15px 4px 15px;
    background: color-mix(in oklab, var(--accent) 6%, var(--surface-2));
  }
  .reply-actions { display: flex; margin: 3px 0 -12px; }
  .assistant-msg:has(+ :global(.activity)) .reply-actions { float: right; margin: 3px 0 -28px; position: relative; z-index: 1; }
  .assistant-msg + :global(.activity) { margin-top: -12px; }
  @media (hover: hover) {
    .assistant-msg:not(:hover, :focus-within) .reply-actions:not(:has([role=status])) { opacity: 0; }
  }
</style>
