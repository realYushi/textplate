<script>
  import { detailNotice } from './preview.js';

  const dimensions = ({ plateW, plateH }) => `${plateW} × ${plateH} mm`;
  const labels = { sizeLine1: 'Text', sizeLine2: 'Line 2+', iconSize: 'Icon' };
  const sizes = changes => Object.entries(changes).map(([key, value]) => `${labels[key]} to ${value} mm`).join(' · ');
  let notice = $derived($detailNotice);
</script>

<div class="details" role="status" aria-atomic="true">
  {#if notice}
    <div class="strip" class:resized={notice.restore}>
      {#if notice.restore}
        <span>Resized to {dimensions(notice)}. Check your slicer before printing.</span>
      {:else}
        <div>
          <strong>A 0.4 mm nozzle may miss fine {notice.affected.join(' and ')} details.</strong>
          {#if notice.searching}
            Checking larger sizes…
          {:else if notice.locked}
            Size is fixed. Try a bolder design.
          {:else if notice.proposal}
            <span>{sizes(notice.proposal.changes)}</span>
            <span>Plate {dimensions(notice)} → {dimensions(notice.proposal)}</span>
          {:else if notice.unavailable}
            Couldn’t verify a larger size. Try a bolder design.
          {:else}
            No suitable size found within limits. Try a bolder design.
          {/if}
        </div>
      {/if}
      {#if notice.restore || notice.apply}
        <button class="btn" onclick={notice.restore ?? notice.apply}>
          {notice.restore ? 'Undo resize' : 'Auto-resize'}
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .details { max-height: 42%; overflow: auto; }
  .strip {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 8px 14px; font-size: 13px; line-height: 1.45;
    background: var(--warnbg); color: var(--warnfg); border-bottom: 1px solid var(--warnline);
  }
  .resized { background: var(--panel); color: var(--fg); border-color: var(--line); }
  .strip div span { display: inline-block; margin-right: 6px; }
  strong { display: block; font-weight: 600; }
  button.btn { flex: none; min-height: 36px; }
  @media (max-width: 880px) {
    .strip { padding: 6px 10px; font-size: 12px; }
    button.btn { min-height: 44px; }
  }
</style>
