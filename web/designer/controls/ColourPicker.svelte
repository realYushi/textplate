<script lang="ts" generics="Key extends string">
  type Choice = { value: Key; name: string; hex: string; foreground?: string; dark?: boolean };
  let { label, choices, value, onchange, showNames = false }: {
    label: string; choices: Choice[]; value: Key; onchange: (value: Key) => void; showNames?: boolean;
  } = $props();
</script>

<div class="sw" role="group" aria-label={label}>
  {#each choices as choice (choice.value)}
    <button type="button" class="swbtn" class:on={choice.value === value}
      data-hex={choice.hex} data-dark={choice.dark ? '1' : '0'}
      aria-label={choice.name} title={choice.name} aria-pressed={choice.value === value}
      style:background={choice.hex} style:color={choice.foreground}
      onclick={() => onchange(choice.value)}>{showNames ? choice.name : ''}</button>
  {/each}
</div>
