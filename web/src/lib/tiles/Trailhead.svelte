<script lang="ts">
  const id = $props.id()
</script>

<svg viewBox="0 0 300 110" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="{id}-edge">
      <stop stop-color="white" stop-opacity="0" />
      <stop offset=".24" stop-color="white" />
      <stop offset=".76" stop-color="white" />
      <stop offset="1" stop-color="white" stop-opacity="0" />
    </linearGradient>
    <mask id="{id}-fade"><path fill="url(#{id}-edge)" d="M0 0H300V110H0z" /></mask>
    <pattern id="{id}-hatch" width="4" height="4" patternUnits="userSpaceOnUse">
      <path d="M0 4 4 0" stroke="currentColor" opacity=".25" />
    </pattern>
  </defs>
  <g mask="url(#{id}-fade)" stroke-linejoin="round" stroke-linecap="round">
    <circle cx="185" cy="47" r="28" fill="var(--accent)" opacity=".10" />
    <circle cx="185" cy="47" r="21" fill="var(--accent)" />
    <path d="M139 23h23m-11-4h7m35 20h39m-27-4h10M92 42h32m-19-4h9m110 18h36" stroke="currentColor" opacity=".33" />
    <path d="M0 72 30 60 54 69 88 48l8 3 15-8 11 8 17 2 10 11 16-6 19 4 20-12 10 6 6-2 24 16 24-14 32 14v26H0Z" fill="var(--paper)" stroke="currentColor" stroke-opacity=".48" />
    <path d="m56 70 32-22-9 14 18-11-2 12 16-20-2 8-9 16 39-14-7 17-30 9zm121-2 27-18-8 17 18-11-1 9 7-11 14 10-44 9Z" fill="url(#{id}-hatch)" />
    <path d="m0 76 39-5 10-6 16 2 8-4 15 6 34 3 22-3 28 6 16-5 11 1 29-9 35 12 37-8v28H0Z" fill="var(--paper)" stroke="currentColor" stroke-opacity=".58" />
    <path d="m0 89 52-6 34 1 16-5 11 1 23-5 24 1 11 4 24 2 23 6 33-3 49 6" fill="var(--paper)" stroke="currentColor" />
    <g stroke="currentColor" stroke-width="1.6">
      <path d="M123 76q-7-1-3-6l7-5 14-2 10 2 8 9q0 4-6 4l-17-1Z" fill="var(--paper)" />
      <path d="M125 75q2-5 8-6l10-5 8 1 8 9q0 4-6 4Z" fill="currentColor" />
      <path d="M130 64q-4-3 1-6l11-5 10 1 7 5q2 3-3 4l-13 2Z" fill="var(--paper)" />
      <path d="m137 64 12-6 3-4 7 5q2 3-3 4l-13 2Z" fill="currentColor" />
      <path d="M128 52q-3-3 1-5l10-2 11 3q3 4-3 5l-13 1Z" fill="var(--paper)" />
      <path d="m136 53 9-6 5 1q3 4-3 5Z" fill="currentColor" />
      <path d="M136 44q-3-2 2-5l5-1 4 4q1 4-11 2Z" fill="currentColor" />
    </g>
    <path d="M80 90h45m-23 5h13m8-4h28m9 0h9m-32 6h9m14-11 12-1 10 3m1 5h30m-2 5h27M114 86l6-3 7 1m-36 3 3-1 6 1" stroke="currentColor" opacity=".55" />
    <path d="M91 25q5 0 7 4 2-5 8-6m4-5q3 0 5 3 1-3 5-4" stroke="currentColor" stroke-width="1.4" />
  </g>
</svg>

<style>
  svg { display: block; width: 100%; color: var(--text-2); }
</style>
