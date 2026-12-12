<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Scene } from './model';
  import Viewport from './Viewport.svelte';

  interface Props {
    panel: Snippet;
    scene?: Scene | null;
    divider?: Snippet;
    toolbar?: Snippet;
    overlay?: Snippet;
  }
  let { panel, scene = null, divider, toolbar, overlay }: Props = $props();
</script>

<div class="app">
  {@render panel()}
  {@render divider?.()}
  <main class="stage">
    {@render toolbar?.()}
    <div class="viewwrap">
      <Viewport {scene} overlay={!!overlay}>
        {@render overlay?.()}
      </Viewport>
    </div>
  </main>
</div>
