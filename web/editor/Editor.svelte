<script>
  import Designer from '../designer/Designer.svelte';
  import PrintPreview from './PrintPreview.svelte';
  import DetailNotice from './DetailNotice.svelte';
  import AdvancedPanel from './AdvancedPanel.svelte';
  let { actions } = $props();
</script>

<Designer>
  {#snippet panel()}<AdvancedPanel {actions} />{/snippet}
  {#snippet divider()}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (the splitter supports arrow keys) -->
    <div class="gutter" id="gutter" role="separator" tabindex="0"
       aria-orientation="vertical" aria-label="Resize panel and canvas"><i></i></div>
  {/snippet}
  {#snippet toolbar()}
    <div class="bar">
      <button class="btn" id="btnStl" title="All parts merged, for slicers without multi-material 3MF">STL</button>
      <button class="btn" id="btnObj" title="Colour groups, for Blender and PrusaSlicer">OBJ</button>
      <!-- The config file, not the mesh. Loading one restores every control, so
           a design made with the CLI (or saved here last week) reopens
           exactly; the CLI reads this file back with `textplate make --config`. -->
      <button class="btn" id="btnCfgSave" title="Save this design as JSON the CLI can read">Save config</button>
      <button class="btn" id="btnCfgLoad" title="Open a config written here or by the CLI">Load config</button>
      <input type="file" id="cfgFile" accept=".json,application/json" hidden>
      <!-- Their button, drawn here instead of loaded from their CDN: their
           snippet pulls a stylesheet, a font and an image from
           cdnjs.buymeacoffee.com on every visit, and this page opens with no
           network at all. Placed before the primary so the export keeps the
           corner and this reads as the thing after it in the row. -->
      <a class="bmc" id="bmcLink" href="https://buymeacoffee.com/yushi.cui" target="_blank" rel="noopener"
         aria-label="Buy me a beer" title="Free and MIT licensed. Buy me a beer if it saved you a minute.">
        <span aria-hidden="true">🍺</span>Buy me a beer
      </a>
      <!-- The way out of a browser that will not save the file: the design as a
           link, drawn as a QR because a screenshot of one survives a chat app.
           Second thing a stuck visitor needs, so it sits in the bar and moves
           to the brand row when the bar goes. -->
      <button class="btn" id="btnShare" title="Show this design as a QR code, to screenshot and send">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1 1h5v5H1zM10 1h5v5h-5zM1 10h5v5H1z"/><path d="M9 9h2v2H9zM13 9h2v2h-2zM9 13h2v2H9zM13 13h2v2h-2z"/></svg>
        Share
      </button>
      <button class="btn primary" id="btn3mf" title="Generate a 3MF with filament colors">Generate 3MF</button>
    </div>
    <DetailNotice />
  {/snippet}
  {#snippet overlay()}
      <PrintPreview />
      <!-- Inline editor for a dimension chip. Positioned over the canvas, so it
           appears exactly where the number being changed is. -->
      <!-- A div, not a <form>. Password managers key on a lone text-ish input
           inside a form element and offer to fill a username, which puts the
           password strip where the number belongs. The keyboard is still the
           decimal pad, and Enter is wired below. -->
      <div class="dims" id="dimedit" hidden>
        <input type="number" id="diminput" min="1" max="300" step="0.1" inputmode="decimal"
               autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
        <span class="unit">mm</span>
      </div>
      <div class="warnbox" id="warnbox" role="alert"></div>
      <div class="legend" id="legend"></div>
      <!-- Two wordings, one visible at a time: a phone has no right button and no
           scroll wheel, so telling a thumb to right-drag is worse than saying
           nothing. CSS picks by input capability, not width — a small laptop
           window still has both. -->
      <div class="hint" id="hint">
        <span class="for-mouse">drag to rotate · right-drag to pan · scroll to zoom · double-click to reset</span>
        <span class="for-touch">one finger to rotate · two to pan and zoom</span>
      </div>
  {/snippet}
</Designer>
