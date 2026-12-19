<script lang="ts">
  import { ICONS, type IconName } from './icons'

  interface Props {
    name: IconName
    size?: number
    class?: string
  }

  let { name, size = 16, class: className = '' }: Props = $props()
  const paths = $derived(ICONS[name] ?? [])
</script>

<svg
  class="icon {className}"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  {#each paths as d}
    <path {d} />
  {/each}
</svg>

<style>
  .icon {
    display: block;
    flex: none;
  }
</style>
