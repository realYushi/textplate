<script lang="ts">
  import { onMount } from 'svelte';
  import ColourPicker from '@textplate/designer/controls/ColourPicker.svelte';
  import Designer from '@textplate/designer/Designer.svelte';
  import { createSession, type PreviewState } from '@textplate/designer/session';
  import { palettes, restore, toModel, type Sample } from './product';
  import PreviewWorker from './preview.worker?worker';

  const key = 'textplate.sample';
  const colours = (Object.keys(palettes) as Array<keyof typeof palettes>).map(value => ({
    value, name: palettes[value].name, hex: palettes[value].baseColor, foreground: palettes[value].textColor,
  }));
  let design = $state<Sample>({ version: 1, product: 'tag',
    options: { text: 'Olivia', palette: 'plum', icon: 'heart' } });
  let result = $state.raw<PreviewState>({ status: 'building' });
  let preview = $derived(result.status === 'ready' ? result.preview : undefined);
  const startSession = createSession<ReturnType<typeof toModel>>;
  let session = $state.raw<ReturnType<typeof startSession>>();
  let notice = $state('');

  onMount(() => {
    const client = startSession(new PreviewWorker(), next => result = next, file => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = design.product + '.3mf';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    });
    session = client;
    return client.destroy;
  });
  $effect(() => session?.edit(toModel(design)));

  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(design));
      notice = 'Saved on this device.';
    } catch { notice = 'Could not save on this device.'; }
  }
  function load() {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) { notice = 'No saved design on this device.'; return; }
      design = restore(raw);
      notice = 'Restored saved design.';
    } catch { notice = 'Could not open this saved design.'; }
  }
</script>

<Designer scene={preview?.scene}>
  {#snippet panel()}
    <aside>
      <small>TextPlate / Studio sample</small>
      <h1>Make it yours</h1>
      <label>Product<select bind:value={design.product}>
        <option value="tag">Bag tag</option><option value="plate">Door plate</option>
      </select></label>
      <label>Name<input bind:value={design.options.text} maxlength="24" /></label>
      <fieldset><legend>Colour</legend>
        <ColourPicker label="Colour pairs" choices={colours} value={design.options.palette}
          showNames onchange={id => design.options.palette = id} />
      </fieldset>
      <label>Icon<select bind:value={design.options.icon}>
        <option value="heart">Heart</option><option value="star">Star</option><option value="">None</option>
      </select></label>
      <output>{result.status === 'error' ? result.message : (preview ? preview.width.toFixed(1) + ' × ' + preview.height.toFixed(1) + ' mm' : 'Building preview…')}</output>
      {#each preview?.warnings ?? [] as warning}<p>{warning}</p>{/each}
      <button disabled={!preview} onclick={() => session?.export3MF()}>Download 3MF</button>
      <div class="storage">
        <button disabled={!preview} onclick={save}>Save on device</button>
        <button onclick={load}>Restore</button>
      </div>
      <p role="status">{notice}</p>
    </aside>
  {/snippet}
  {#snippet toolbar()}<p>Drag to rotate · Scroll to zoom · Double-click to reset</p>{/snippet}
</Designer>
