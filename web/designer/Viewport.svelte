<!--
  Viewport.svelte — the stage, as a Svelte 5 component.

  It renders the model canvas and, when `overlay` is on, a transparent canvas
  above it for dimension guides. Everything else on the stage (warning box,
  legend, hint, inline dimension editor) is the host's, and goes in as children.

  Simple designer:

    let scene = $state(null);
    <Viewport bind:controller {scene} />

  Editor, keeping its overlay:

    <Viewport bind:controller {scene}>
      <div class="warnbox" id="warnbox"></div>
      ...
    </Viewport>

  The controller is the same object `createViewport` returns, and the canvas is
  registered under `viewportFor(canvas)` for hosts that boot after mount.
-->
<script>
  import { createViewport } from "./viewport.js";

  let {
    scene = null,
    controller = $bindable(null),
    overlay = true,
    canvasId = "cv",
    overlayId = "ov",
    label = "3D preview",
    class: className = "",
    oncamera = null,
    children = null,
  } = $props();

  let canvas = $state(null);
  let overlayCanvas = $state(null);

  $effect(() => {
    if (!canvas) return;
    const view = createViewport({
      canvas,
      overlay: overlayCanvas,
      hooks: {
        // Read the prop at call time, not while this effect is tracking, so a
        // new callback does not rebuild the controller.
        onCameraChange: (camera) => oncamera?.(camera),
      },
    });
    controller = view;
    return () => {
      view.destroy();
      if (controller === view) controller = null;
    };
  });

  $effect(() => {
    const view = controller;
    if (view) view.setScene(scene);
  });
</script>

<div class="viewport {className}">
  <canvas bind:this={canvas} id={canvasId || undefined} aria-label={label}></canvas>
  {#if overlay}
    <canvas bind:this={overlayCanvas} id={overlayId || undefined} class="overlay" aria-hidden="true"></canvas>
  {/if}
  {#if children}{@render children()}{/if}
</div>

<style>
  .viewport {
    position: absolute;
    inset: 0;
  }
  .viewport > canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }
  /* The overlay canvas is transparent to pointer events: hit testing happens on
     the model canvas, which owns the gesture state. */
  .viewport > .overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
</style>
