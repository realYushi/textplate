<script>
  import { bounds } from '../engine/geometry.js';
  import { hexRgb } from '../engine/color.js';
  import { printModel } from './preview.js';
  import { comparisonView, createAssessment, footprints, loadInkpath, loadNozzle, regions } from './print.js';

  let open = $state(false);
  let toggle;
  let selected = $state('');
  let source = $state.raw({ file: null });
  let advice = $state.raw({ status: 'waiting' });
  let estimate = $state.raw({ status: 'waiting' });
  let parts = $derived(open && $printModel.parts ? footprints($printModel.parts) : []);
  let part = $derived(parts.find(p => p.id === selected) ??
    parts.find(p => ['text', 'text_inlay', 'inlay'].includes(p.name)) ??
    parts.find(p => p.name === 'plate_top') ?? parts[0]);
  let box = $derived(part && bounds(part.polys));
  let valid = $derived(box && box.w > 0 && box.h > 0 && Number.isFinite(box.w + box.h));
  let result = $derived(advice.status === 'ready' ? advice.result : null);
  let outlines = $derived(result && valid ? regions(part.polys, result.fractions) : []);
  let highlight = $state(-1);
  let ring = $derived(outlines[highlight]?.ring);
  let viewBox = $derived(valid && comparisonView(box, ring));
  let darkBackdrop = $derived.by(() => {
    if (!part) return false;
    const [r, g, b] = hexRgb(part.color);
    return 0.299 * r + 0.587 * g + 0.114 * b > 125;
  });
  const percent = value => (value * 100).toFixed(1) + '%';

  $effect.pre(() => {
    if (!open) return;
    const session = createAssessment(loadNozzle, next => estimate = next);
    $effect.pre(() => session.edit(valid ? part.polys : null));
    return () => session.destroy();
  });

  $effect.pre(() => {
    if (!open) return;
    const { file } = source;
    const session = createAssessment(signal => loadInkpath(file, signal), next => advice = next);
    $effect.pre(() => {
      highlight = -1;
      session.edit(valid ? part.polys : null);
    });
    return () => session.destroy();
  });

  function escape(event) {
    if (open && event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      open = false;
      toggle.focus();
    }
  }
</script>

<svelte:window onkeydown={escape} />
<button class="btn toggle" class:open bind:this={toggle} aria-expanded={open}
  onclick={() => open = !open}>
  {#if open}Back to 3D{:else}Print Preview{/if}
</button>
{#if open}
  <section aria-label="Print Preview">
    <header><strong>Print Preview</strong><span>Same scale</span></header>
    <div class="content">
      {#if part}
        <label class="choice">Part
          <select value={part.id} onchange={event => selected = event.currentTarget.value}>
            {#each parts as option}
              <option value={option.id}>{option.label}</option>
            {/each}
          </select>
        </label>
      {/if}
      {#if valid}
        {#snippet drawing(label, polys, selection)}
          <svg role="img" aria-label="{label} · {part.label}" {viewBox}>
            <g transform="scale(1,-1)" fill={part.color} fill-rule="evenodd">
              {#each polys as polygon}
                <path d={polygon.map(r => 'M' + r.join('L') + 'Z').join('')} />
              {/each}
              {#if selection}
                <path vector-effect="non-scaling-stroke" fill="none" stroke="var(--accent)" stroke-width="3"
                  d={'M' + selection.join('L') + 'Z'} />
              {/if}
            </g>
          </svg>
        {/snippet}
        <div class="comparison" class:darkBackdrop>
          <figure>
            <figcaption><strong>Original</strong>
              {ring ? 'Selected outline' : `${box.w.toFixed(1)} × ${box.h.toFixed(1)} mm`}
            </figcaption>
            {@render drawing('Original footprint', part.polys, ring)}
          </figure>
          <figure>
            <figcaption><strong>Estimated print</strong>0.4 mm nozzle approximation</figcaption>
            {#if estimate.result?.length}
              {@render drawing('Estimated print, 0.4 mm nozzle approximation', estimate.result, null)}
            {:else}
              <p role="status">
                {#if estimate.status === 'ready'}No features remain at this width.
                {:else if estimate.status === 'waiting' || estimate.status === 'assessing'}Estimating shape…
                {:else}Shape estimate unavailable.{/if}
              </p>
            {/if}
          </figure>
        </div>
      {/if}
      <div class="summary" role="status" aria-atomic="true">
        {#if $printModel.status === 'empty'}
          Enter text to preview a part.
        {:else if $printModel.status === 'error'}
          Could not build this design. Check the text and dimensions.
        {:else if $printModel.status === 'building'}
          Updating geometry…
        {:else if !valid || advice.status === 'unsupported'}
          Inkpath cannot assess this geometry. Try a smaller or simpler part.
        {:else if result}
          <span class="profile">Inkpath advice · 0.4A</span>
          <strong class:review={result.review}>{result.review ? 'Review this part' : 'No review flag'}</strong>
          <dl>
            <div><dt>Est. coverage</dt><dd>{percent(result.coverage)}</dd></div>
            <div><dt>Missing solids</dt><dd>{result.missing}</dd></div>
            <div><dt>Blocked holes</dt><dd>{result.blocked}</dd></div>
          </dl>
        {:else if advice.status === 'model' || advice.status === 'failed'}
          {source.file || advice.status === 'failed' ? 'Inkpath could not run. Retry or choose a compatible model.' : 'Choose a trusted Inkpath model for coverage and review advice.'}
        {:else}
          {advice.status === 'assessing' ? 'Assessing part…' : 'Preparing estimate…'}
        {/if}
      </div>
      {#if outlines.length}
        <label class="choice">Inspect
          <select bind:value={highlight}>
            <option value={-1}>All outlines</option>
            {#each outlines as outline, index}
              <option value={index}>
                {outline.hole ? 'Hole' : 'Solid'} {index + 1} · {percent(outline.fraction)} {outline.hole ? 'blocked' : 'covered'}
              </option>
            {/each}
          </select>
        </label>
      {/if}
      {#if valid && (advice.status === 'model' || advice.status === 'failed')}
        <div class="source">
          <label>Local .wasm or .wasm.gz file. Stays in this tab.
            <input type="file" accept=".wasm,.gz" onchange={event => {
              if (event.currentTarget.files.length) source = { file: event.currentTarget.files[0] };
              event.currentTarget.value = '';
            }} />
          </label>
          {#if source.file || import.meta.env.DEV && import.meta.env.INKPATH_ENDPOINT}
            <button class="btn" onclick={() => source = { ...source }}>Retry</button>
          {/if}
        </div>
      {/if}
      <p>Both estimates can miss defects. Check sliced toolpaths.</p>
    </div>
  </section>
{/if}

<style>
  .toggle { position: absolute; z-index: 6; bottom: 12px; left: 14px; }
  :global(.viewport):has(.toggle.open) > :global(:is(canvas, .hint, .legend, .dims, .warnbox)) { visibility: hidden; }
  .toggle.open { left: auto; right: 12px; top: 8px; bottom: auto; }
  section {
    position: absolute; inset: 0; z-index: 5; background: var(--stage);
    display: flex; flex-direction: column;
  }
  header { display: flex; align-items: center; flex-wrap: wrap; gap: 0 12px; padding: 6px 110px 6px 16px; min-height: 52px; }
  header strong { font-size: 15px; }
  header span, p, figcaption, dt, .choice, .source { color: var(--dim); font-size: 12px; }
  .content {
    flex: 1; overflow: auto; display: flex; flex-direction: column; align-items: center;
    gap: 12px; padding: 0 14px 18px; text-align: center;
  }
  .choice { display: flex; align-items: center; gap: 8px; max-width: 100%; }
  select { width: auto; min-width: 0; }
  .comparison {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: auto minmax(0, 1fr);
    gap: 14px; flex: 1; min-height: 160px; width: 100%;
  }
  figure {
    display: grid; grid-row: span 2; grid-template-rows: subgrid; margin: 0; padding: 16px;
    border: 1px solid var(--line); border-radius: 12px; background: #f7f8fb;
    --fg: #151b25; --dim: #4e5666;
  }
  .darkBackdrop figure { background: #1a1e27; --fg: #f7f8fb; --dim: #abb7cb; }
  figcaption strong { display: block; color: var(--fg); font-size: 15px; margin-bottom: 2px; }
  svg { width: 100%; height: 100%; min-height: 0; overflow: hidden; }
  figure p { place-self: center; }
  .profile { color: var(--dim); margin-right: 10px; font-size: 12px; }
  .summary { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px; width: min(100%, 460px); }
  .review { color: var(--warnfg); background: var(--warnbg); border-radius: 6px; padding: 2px 6px; }
  dl { margin: 9px 0 0; display: grid; grid-template-columns: repeat(3, 1fr); font-variant-numeric: tabular-nums; }
  dl div + div { border-left: 1px solid var(--line); }
  dd { margin: 0; font-size: 18px; font-weight: 600; }
  p { margin: 0; max-width: 560px; }
  .source { display: flex; align-items: end; gap: 8px; text-align: left; max-width: 100%; }
  .source label { min-width: 0; }
  input::file-selector-button { padding: 7px 10px; cursor: pointer; }
  input { display: block; margin-top: 4px; max-width: 100%; }
  @media (max-width: 560px) and (min-height: 421px) and (hover: none) and (pointer: coarse) {
    .toggle:not(.open):has(~ :global(.hint:not(.gone))) { bottom: 42px; }
  }
  @media (max-width: 880px) {
    button.toggle, select { min-height: 44px; }
    .toggle.open { top: 4px; }
    .content { gap: 5px; padding: 0 8px 6px; }
    .summary { padding: 7px; }
    .comparison { min-height: 108px; gap: 6px; }
    figure { padding: 6px; }
    figcaption strong { font-size: 13px; }
    figcaption, dt, p { font-size: 11px; }
    dl { margin-top: 4px; }
    dd { font-size: 15px; }
  }
</style>
