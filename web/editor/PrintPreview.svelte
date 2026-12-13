<script>
  import { hexRgb } from '../engine/color.js';
  import { printModel } from './preview.js';
  import { assembledPlate, comparisonView, createAssessment, loadInkpath, loadNozzle, regions } from './print.js';

  let open = $state(false);
  let toggle;
  let estimated = $state(true);
  let highlight = $state(-1);
  let source = $state.raw({ file: null });
  let advice = $state.raw({ status: 'waiting' });
  let estimate = $state.raw({ status: 'waiting' });
  let plate = $derived(open && $printModel.parts ? assembledPlate($printModel.parts) : null);
  let outlines = $derived(plate ? regions(plate, advice.result) : []);
  let ring = $derived(outlines[highlight]?.ring);
  let viewBox = $derived(plate && comparisonView(plate.box, ring));
  let shapes = $derived(estimated ? estimate.result : plate?.layers.map(layer => layer.polys));
  let review = $derived(Object.values(advice.result ?? {}).some(result => result?.review));
  const percent = value => (value * 100).toFixed(1) + '%';
  const path = ring => 'M' + ring.join('L') + 'Z';
  function brightness(color) {
    const [r, g, b] = hexRgb(color);
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }
  let baseLight = $derived(plate && brightness(plate.top.color));

  $effect.pre(() => {
    if (!open) return;
    const session = createAssessment(loadNozzle, next => estimate = next);
    $effect.pre(() => {
      highlight = -1;
      session.edit(plate ? { layers: plate.layers.map(layer => layer.polys) } : null);
    });
    return () => session.destroy();
  });

  $effect.pre(() => {
    if (!open) return;
    const { file } = source;
    const session = createAssessment(signal => loadInkpath(file, signal), next => advice = next);
    $effect.pre(() => session.edit(plate?.details.length ? plate.details : null));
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
  onclick={() => { estimated = true; open = !open; }}>
  {#if open}Back to 3D{:else}Print Preview{/if}
</button>
{#if open}
  <section aria-label="Print Preview">
    <header>
      <strong>Print Preview</strong>
      <div class="switch" role="group" aria-label="Plate view">
        <button aria-pressed={!estimated} onclick={() => estimated = false}>Original</button>
        <button aria-pressed={estimated} onclick={() => estimated = true}>Estimated print</button>
      </div>
    </header>
    <div class="content">
      <div class="sheet" class:dark={baseLight > 145}>
        {#if plate && shapes?.some(polys => polys.length)}
          <svg role="img" aria-label="{estimated ? 'Estimated print, 0.4 mm nozzle approximation' : 'Original'} · assembled plate" {viewBox}>
            <g transform="scale(1,-1)" fill-rule="evenodd">
              {#each plate.layers as layer, i}
                {@const floor = layer.name === 'base' && plate.top.name === 'plate_top'}
                {@const lowContrast = layer.name !== 'base' && layer.name !== 'plate_top' && Math.abs(brightness(layer.color) - baseLight) < 35}
                <g fill={layer.color} style:color={layer.color} class:floor class:lowContrast>
                  {#each shapes[i] as polygon}
                    <path vector-effect="non-scaling-stroke" d={polygon.map(path).join('')} />
                  {/each}
                </g>
              {/each}
              {#if ring}
                <path vector-effect="non-scaling-stroke" fill="none" stroke="black" stroke-width="3" d={path(ring)} />
                <path vector-effect="non-scaling-stroke" fill="none" stroke="white" stroke-width="1.5" stroke-dasharray="5 3" d={path(ring)} />
              {/if}
            </g>
          </svg>
        {:else}
          <p role="status">
            {#if $printModel.status === 'empty'}Enter text to preview your plate.
            {:else if $printModel.status === 'building'}Updating geometry…
            {:else if !plate}Could not build this design. Check the text and dimensions.
            {:else if estimate.status === 'ready'}No features remain at this width.
            {:else if estimate.status === 'waiting' || estimate.status === 'assessing'}Estimating print…
            {:else}Estimate unavailable. Switch to Original to see the plate.{/if}
          </p>
        {/if}
      </div>
      {#if plate}
        <div class="tools">
          <span class="size">{plate.box.w.toFixed(1)} × {plate.box.h.toFixed(1)} mm</span>
          {#if outlines.length}
            <label>Inspect
              <select bind:value={highlight}>
                <option value={-1}>Whole plate</option>
                {#each outlines as outline, index}
                  <option value={index}>
                    {outline.label} {outline.hole ? 'hole' : 'solid'} {index + 1}
                    {outline.fraction != null ? ' · ' + percent(outline.fraction) + (outline.hole ? ' blocked' : ' covered') : ''}
                  </option>
                {/each}
              </select>
            </label>
            {#if ring}<button class="btn" onclick={() => highlight = -1}>Reset</button>{/if}
          {/if}
        </div>
        <footer>
          <p>0.4 mm nozzle approximation. Check sliced toolpaths.</p>
          {#if plate.details.length}
            <details>
              <summary class:review>Inkpath {review ? '· Review details' : advice.result ? 'advice' : '· Optional'}</summary>
              <div class="advice" role="status">
                {#if advice.result}
                  {#each Object.entries(advice.result) as [role, result]}
                    <div>
                      <strong>{role === 'icon' ? 'Icons' : 'Text'} · {result ? result.review ? 'Review' : 'No review flag' : 'Unsupported geometry'}</strong>
                      {#if result}
                        <p>{percent(result.coverage)} coverage · {result.missing} missing solids · {result.blocked} blocked holes</p>
                      {/if}
                    </div>
                  {/each}
                  <p>Inkpath 0.4A can miss defects. Inspect an outline for its estimate.</p>
                {:else if advice.status === 'model' || advice.status === 'failed'}
                  {#if source.file || advice.status === 'failed'}<p>Inkpath could not run. Retry or choose a compatible model.</p>{/if}
                  <label>Choose a trusted .wasm or .wasm.gz for detail advice. It stays in this tab.
                    <input type="file" accept=".wasm,.gz" onchange={event => {
                      if (event.currentTarget.files.length) source = { file: event.currentTarget.files[0] };
                      event.currentTarget.value = '';
                    }} />
                  </label>
                  {#if source.file || import.meta.env.DEV && import.meta.env.INKPATH_ENDPOINT}
                    <button class="btn" onclick={() => source = { ...source }}>Retry</button>
                  {/if}
                {:else}Assessing details…{/if}
              </div>
            </details>
          {/if}
        </footer>
      {/if}
    </div>
  </section>
{/if}

<style>
  .toggle { position: absolute; z-index: 6; bottom: 12px; left: 14px; }
  :global(.viewport):has(.toggle.open) > :global(:is(canvas, .hint, .legend, .dims, .warnbox)) { visibility: hidden; }
  .toggle.open { left: auto; right: 16px; top: 12px; bottom: auto; }
  section {
    position: absolute; inset: 0; z-index: 5; background: var(--panel); container-type: inline-size;
    display: flex; flex-direction: column;
  }
  header, .tools, .switch, .tools label, footer { display: flex; align-items: center; gap: 10px; }
  header { flex: none; padding: 10px 120px 10px 18px; min-height: 60px; }
  header strong { font-size: 16px; flex: 1; }
  .switch { padding: 3px; gap: 2px; border-radius: 10px; background: var(--panel3); }
  .switch button {
    border: none; border-radius: 7px; background: transparent; color: var(--dim);
    font: inherit; font-weight: 600; padding: 8px 15px; cursor: pointer;
  }
  .switch button:hover { color: var(--fg); }
  .switch button[aria-pressed=true] { background: var(--accent); color: var(--accentfg); box-shadow: 0 1px 4px #0002; }
  :is(button, summary, select, input):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .content { flex: 1; overflow: auto; display: flex; flex-direction: column; padding: 0 16px 10px; }
  .sheet {
    flex: 1; min-height: 150px; display: grid; place-items: center; grid-template: 1fr / minmax(0, 1fr);
    border: 1px solid var(--line); border-radius: 14px; padding: clamp(14px, 5cqw, 68px);
    background: radial-gradient(#cfd5e0 0.8px, transparent 1px) center / 18px 18px #f5f7fb;
    color: #222834; --edge: #ffffffad; --shade: white;
  }
  .sheet.dark {
    background: radial-gradient(#394152 0.8px, transparent 1px) center / 18px 18px #1a1e27;
    color: #f7f8fb; --edge: #0009; --shade: black;
  }
  svg { width: 100%; height: 100%; min-height: 0; overflow: hidden; }
  .floor { fill: color-mix(in srgb, currentColor 55%, var(--shade)); }
  .lowContrast { stroke: var(--edge); stroke-width: 1; }
  .tools { padding: 12px 2px; color: var(--dim); }
  .size { margin-right: auto; color: var(--fg); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .tools label { min-width: 0; }
  select { width: auto; min-width: 0; max-width: 270px; }
  footer { flex-wrap: wrap; justify-content: space-between; color: var(--dim); border-top: 1px solid var(--line); font-size: 12px; padding: 8px 2px 0; }
  p { margin: 0; }
  details[open] { width: 100%; }
  summary { cursor: pointer; font-weight: 600; color: var(--fg); padding: 6px 0; }
  .review { color: var(--warnfg); background: var(--warnbg); border-radius: 6px; padding-inline: 8px; }
  .advice { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 24px; padding: 10px; border-radius: 8px; background: var(--panel2); }
  .advice strong { color: var(--fg); }
  input { display: block; margin-top: 6px; max-width: 100%; }
  input::file-selector-button { padding: 7px 10px; cursor: pointer; }
  @media (max-width: 560px) and (min-height: 421px) and (hover: none) and (pointer: coarse) {
    .toggle:not(.open):has(~ :global(.hint:not(.gone))) { bottom: 42px; }
  }
  @media (max-width: 880px), (pointer: coarse) {
    button.toggle, .tools button, select, summary { min-height: 44px; }
    .toggle.open { top: 4px; right: 10px; }
    .switch button { min-height: 44px; }
    header { padding-block: 4px; }
    summary { align-content: center; }
  }
  @media (max-width: 880px) {
    .sheet { min-height: min(114px, 100%); padding: 8px; }
    .tools { flex-wrap: wrap; }
    .advice label { min-width: 0; }
  }
  @media (min-width: 541px) and (max-width: 880px) and (max-height: 520px) {
    .content { display: grid; grid-template-columns: 1fr 220px; gap: 8px 14px; container-type: size; }
    .sheet { grid-row: span 2; position: sticky; top: 0; height: 100cqh; min-height: 0; }
    .tools, footer { padding: 0; gap: 4px; }
    .tools label { flex: 1 1 100%; }
  }
  @container (max-width: 540px) {
    header { display: block; padding: 0 10px 6px; }
    header strong { display: block; line-height: 52px; }
    .switch button { flex: 1; padding-inline: 4px; }
    .content { padding: 0 10px 4px; }
    .tools, footer { gap: 6px; font-size: 12px; padding: 4px 0; }
    .tools label { gap: 4px; }
    select { max-width: 42cqw; padding-inline: 4px; }
    footer { gap: 0 10px; }
  }
  @media (max-width: 540px) and (max-height: 520px) {
    header { padding: 4px 108px 4px 4px; }
    header strong { display: none; }
    .switch button { padding-inline: 2px; font-size: 12px; }
  }
</style>
