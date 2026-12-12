<script lang="ts">
  import { onDestroy } from 'svelte';
  type Face = { name: string; label: string; family: string };
  const uid = $props.id();
  let { faces, value, onchange, id = uid }: {
    faces: Face[]; value: string; onchange: (name: string) => void; id?: string;
  } = $props();
  let root: HTMLDivElement;
  let button: HTMLButtonElement;
  let list: HTMLDivElement;
  let active = $state(-1);
  let selected = $derived(faces.findIndex(face => face.name === value));
  let search = '';
  let timer: ReturnType<typeof setTimeout>;
  onDestroy(() => clearTimeout(timer));

  function choose(index: number) {
    onchange(faces[index].name);
    active = -1;
    button.focus();
  }
  function navigate(event: KeyboardEvent) {
    const { key } = event;
    const count = faces.length;
    if (!count || event.ctrlKey || event.metaKey || event.altKey) return;
    const from = Math.max(0, active < 0 ? selected : active);
    if (key === 'Tab') { active = -1; return; }
    if (key === 'Escape') active = -1;
    else if (key === 'ArrowDown') active = (from + 1) % count;
    else if (key === 'ArrowUp') active = (from + count - 1) % count;
    else if (key === 'Home') active = 0;
    else if (key === 'End') active = count - 1;
    else if (key === 'Enter' || key === ' ') {
      if (active < 0) return;
      choose(active);
    } else if (/^[a-z0-9]$/i.test(key)) {
      clearTimeout(timer);
      search += key.toLowerCase();
      timer = setTimeout(() => search = '', 700);
      const match = faces.findIndex(face => face.label.toLowerCase().startsWith(search));
      active = match < 0 ? from : match;
    } else return;
    event.preventDefault();
  }
  $effect(() => {
    if (active < 0) return;
    list.children[active]?.scrollIntoView({ block: 'nearest' });
    function outside(event: PointerEvent) {
      if (!root.contains(event.target as Node)) active = -1;
    }
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  });
</script>

<div class="fontpick" bind:this={root}>
  <button type="button" class="fontbtn" id={id + 'btn'} bind:this={button}
    aria-label="Choose font" aria-haspopup="listbox" aria-expanded={active >= 0}
    aria-controls={id + 'list'} style:font-family={faces[selected]?.family}
    onclick={() => active = active < 0 ? Math.max(0, selected) : -1} onkeydown={navigate}>
    <span id={id + 'btnlabel'}>{faces[selected]?.label ?? value}</span>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
  </button>
  <div class="fontlist" id={id + 'list'} bind:this={list} role="listbox" aria-label="Font" hidden={active < 0}>
    {#each faces as face, index (face.name)}
      <button type="button" role="option" tabindex="-1" data-v={face.name} class:focus={index === active}
        aria-selected={index === selected} style:font-family={face.family}
        onclick={() => choose(index)}>{face.label}</button>
    {/each}
  </div>
</div>
