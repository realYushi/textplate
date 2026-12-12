<script lang="ts">
  import type { Snippet } from 'svelte';
  let { name, title, open = false, hint, children, ontoggle }: {
    name: string; title: string; open?: boolean; hint?: Snippet; children: Snippet;
    ontoggle?: (open: boolean) => void;
  } = $props();
</script>

<details class="sec" data-sec={name} {open} ontoggle={event => ontoggle?.(event.currentTarget.open)}>
  <summary>{title} {@render hint?.()}</summary>
  {@render children()}
</details>
