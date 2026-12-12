<script lang="ts">
  type Group = { name: string; items: { icon: string; label: string; d: string }[] };
  let { groups, value, used = [], onchange, id }: {
    groups: Group[]; value: string; used?: string[]; onchange: (icon: string) => void; id?: string;
  } = $props();
  let stop = $derived(value || groups[0]?.items[0]?.icon);
  function navigate(event: KeyboardEvent, row: number, column: number) {
    const { key } = event;
    if (key === 'ArrowUp') row--;
    else if (key === 'ArrowDown') row++;
    else if (key === 'ArrowLeft') column--;
    else if (key === 'ArrowRight') column++;
    else if (key === 'Home') column = 0;
    else if (key === 'End') column = groups[row].items.length - 1;
    else return;
    event.preventDefault();
    const items = groups[row]?.items;
    if (!items) return;
    if (key === 'ArrowUp' || key === 'ArrowDown') column = Math.min(column, items.length - 1);
    const next = items[column];
    if (!next) return;
    stop = next.icon;
    const grid = (event.currentTarget as HTMLElement).closest('.iconpick');
    (grid?.children[row]?.children[column] as HTMLElement)?.focus();
  }
</script>

<div class="iconpick" {id} role="group" aria-label="Icon presets">
  {#each groups as group, row}
    <div class="iconrow" role="group" aria-label={group.name}>
      {#each group.items as item, col (item.icon)}
        <button type="button" data-icon={item.icon} title={item.label} aria-label={item.label}
          class:on={value === item.icon} class:used={value !== item.icon && used.includes(item.icon)}
          aria-pressed={value === item.icon} tabindex={stop === item.icon ? 0 : -1}
          onkeydown={event => navigate(event, row, col)}
          onclick={() => onchange(value === item.icon ? '' : item.icon)}>
          <svg viewBox="0 0 100 100" aria-hidden="true"><path d={item.d}/></svg>
        </button>
      {/each}
    </div>
  {/each}
</div>
