<script lang="ts">
  let { id, rowId, label, min, max, step, value, display, oninput, onchange }: {
    id: string; rowId?: string; label: string; min: number; max: number; step: number;
    value: number; display?: string; oninput?: (value: number) => void; onchange?: (value: number) => void;
  } = $props();
</script>

<label class="row" id={rowId}>
  <span>{label + ' '}<em id={id + 'v'}>{display ?? ''}</em></span>
  <input type="range" style:--p={Math.max(0, Math.min(100, 100 * (value - min) / (max - min))) + '%'} {id} {min} {max} {step} {value}
    oninput={event => oninput?.(event.currentTarget.valueAsNumber)}
    onchange={event => onchange?.(event.currentTarget.valueAsNumber)}>
</label>
