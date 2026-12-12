<script>
  import logo from '../logo.png?inline';
  import { cfg, picker, faces, FILAMENTS } from './panel.svelte.js';
  import ColourPicker from '../designer/controls/ColourPicker.svelte';
  import Section from '../designer/controls/Section.svelte';
  import Dimension from '../designer/controls/Dimension.svelte';
  import IconPicker from '../designer/controls/IconPicker.svelte';
  import FontPicker from '../designer/controls/FontPicker.svelte';
  let { actions } = $props();
  function dimension(id, decimals) {
    const value = id === 'sizeLine1' ? picker.size ?? cfg[id] : cfg[id];
    return {
      id, value,
      display: id === 'maxWidth' && !value ? 'off' : value.toFixed(decimals) + ' mm',
      oninput: next => actions.resize(id, next, true),
      onchange: next => actions.resize(id, next, false),
    };
  }
  const key = 'textplate.folds';
  let folds = $state({});
  try { folds = JSON.parse(localStorage.getItem(key)) || {}; } catch {}
  function remember(name, open) {
    folds[name] = open;
    try { localStorage.setItem(key, JSON.stringify(folds)); } catch {}
  }
</script>

<aside class="side">
  <div class="brand">
    <div class="wordmark" title="TextPlate — offline text plate maker">
      <img src={logo} alt="" width="24" height="24">
      <b>TextPlate</b>
    </div>
    <!-- The export and Share move in here when the layout stacks, because a
         phone has no room for the bar. Empty on a wide screen, where both
         stay in the bar. -->
    <button id="btnTheme" class="theme" title="Light / dark (T)" aria-label="Toggle theme"></button>
    <div class="acts" id="brandActs"></div>
  </div>

  <div class="scroll">
    <!-- One scroll of foldable sections, not two levels and three tabs.
         Every control is here; the only thing that hides is a section the
         reader folds shut, and that choice is remembered.

         Native <details> on purpose: the keyboard, the disclosure semantics
         and the announced expanded state are the browser's job, and a hand
         rolled accordion has to re-earn all three. -->
    <Section name="text" title="Text" open={folds.text ?? true} ontoggle={open => remember('text', open)}>
      {#snippet hint()}<em>↵ new line<span class="keyhint">{' · ⌘↵ apply'}</span></em>{/snippet}
      <!-- Seeded with a two-line example, emoji included. A single word
           default taught only that the box takes a word: two lines, an
           emoji in the text and the line-break key were all discoverable
           only by guessing. -->
      <div class="row block">
        <textarea id="text" spellcheck="false" rows="3" aria-label="Text"
                  autocomplete="off" autocorrect="off" autocapitalize="off"
                  enterkeyhint="enter"
                  placeholder="Happy&#10;Birthday 🎂"></textarea>
      </div>
      <!-- Says only what the header does not already say. The example itself
           (two lines, an emoji) is the real teacher, both as the seeded value
           and as the placeholder once the box is cleared. -->
      <p class="note" id="texthint">
        <span>Two lines and emoji both work.</span>
        <button type="button" class="linkbtn" id="textreset" hidden>use the example</button>
      </p>

      <div class="row"><span>Font</span>
        <FontPicker id="font" {faces} value={cfg.font} onchange={actions.setFont} />
      </div>
      <p class="note" id="fonterr" hidden></p>
      <Dimension label="Size" {...dimension('sizeLine1', 2)} min={3} max={26} step={0.25} />
    </Section>

    <Section name="spacing" title="Spacing" open={folds.spacing ?? false} ontoggle={open => remember('spacing', open)}>
      <Dimension rowId="size2row" label="Size, line 2+" {...dimension('sizeLine2', 2)} min={3} max={26} step={0.25} />
      <div class="row2">
        <Dimension label="Line gap" {...dimension('lineGap', 1)} min={0} max={4} step={0.1} />
        <Dimension label="Tracking" {...dimension('letterSpacing', 2)} min={-1.5} max={4} step={0.05} />
      </div>
      <label class="row"><span>Align</span>
        <div class="seg" id="align">
          <button data-v="left">Left</button>
          <button class="on" data-v="center">Center</button>
          <button data-v="right">Right</button>
        </div>
      </label>
      <label class="chk" id="uppercasewrap"><input type="checkbox" id="uppercase"> UPPERCASE</label>
    </Section>

    <Section name="icons" title="Icons" open={folds.icons ?? true} ontoggle={open => remember('icons', open)}>
      {#snippet hint()}<em id="iconname">{picker.label}</em>{/snippet}
      <div class="iconhead">
        <div class="iconslots" id="iconslots" role="group" aria-label="Icon sides"></div>
      <!-- One tap for 40 different shapes: the grid ships with a named,
           hand-picked set, and the answer to "something else" is the emoji
           font itself rather than a second list to keep. -->
        <button type="button" class="shuffle" id="btnShuffle"
                title="Show 40 different shapes"
                aria-label="Show a different set of shapes">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
               stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/>
            <polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/>
            <line x1="4" y1="4" x2="9" y2="9"/>
          </svg>
        </button>
      </div>
      <IconPicker id="iconpick" groups={picker.groups} value={picker.selected} used={picker.used} onchange={actions.setIconText} />
      <p class="note">
        Choose a side, then a shape. Any of the four can be left empty. Something else? Paste any emoji below — a family and a flag work too, or <a href="https://getemoji.com/" target="_blank" rel="noopener noreferrer">browse getemoji</a>.
      </p>
      <div id="iconopts">
        <div class="row2">
          <Dimension label="Icon size" {...dimension('iconSize', 1)} min={4} max={30} step={0.5} />
          <label class="row" id="icontextrow"><span id="icontextlabel">Custom emoji</span>
            <input type="text" id="icontext" placeholder="paste any emoji"
                   maxlength="24" spellcheck="false"
                   autocomplete="off" autocorrect="off" autocapitalize="off">
          </label>
        </div>
      </div>
    </Section>

    <Section name="build" title="Build" open={folds.build ?? true} ontoggle={open => remember('build', open)}>
      <div class="row block">
        <div class="seg" id="mode">
          <button data-v="raised" class="on">Raised</button>
          <button data-v="engraved">Engraved</button>
        </div>
      </div>
      <p class="note" id="modehint"></p>

      <Dimension label="Margin" {...dimension('outline', 1)} min={0.6} max={8} step={0.1} />
      <div class="row2">
        <Dimension label="Plate height" {...dimension('baseHeight', 1)} min={1} max={8} step={0.1} />
        <Dimension rowId="raiseRow" label={cfg.mode === 'engraved' ? 'Engrave depth' : 'Relief height'} {...dimension('raiseHeight', 1)} min={0.4} max={4} step={0.1} />
      </div>
      <label class="chk" id="inlaywrap"><input type="checkbox" id="inlay"> Inlay colour in the engraving</label>
      <Dimension label="Max width" {...dimension('maxWidth', 0)} min={0} max={160} step={2} />
    </Section>

    <Section name="colours" title="Colours" open={folds.colours ?? true} ontoggle={open => remember('colours', open)}>
      {#snippet hint()}<em>tap to set</em>{/snippet}
      <div class="swatches">
        {#each [['baseColor','plate'], ['textColor','text'], ['iconColor','icon']] as [role, label]}
          <div class="swrow" data-role={role}><span>{label}</span>
            <ColourPicker {label} value={cfg[role]} choices={FILAMENTS} onchange={hex => actions.setColor(role, hex)} />
          </div>
        {/each}
      </div>
    </Section>

    <Section name="ring" title="Hang tab" open={folds.ring ?? true} ontoggle={open => remember('ring', open)}>
      <label class="chk on" id="ringwrap"><input type="checkbox" id="ring" checked> Keyring tab</label>
      <!-- On by default: "make it bigger" should mean the whole thing. Turning
           it off pins the hole, which is what you want when the ring you own
           only just fits — the overlay labels the hole when it is pinned. -->
      <label class="chk sub off" id="scaleholerow"><input type="checkbox" id="scaleHole" checked> Scale the hole with the piece</label>
      <div class="row2">
        <label class="row"><span>Style</span>
          <select id="ringStyle">
            <option value="tab" selected>paddle</option>
            <option value="slot">slot</option>
            <option value="hole">round lug</option>
          </select>
        </label>
        <label class="row"><span>Side</span>
          <select id="ringSide">
            <option value="left" selected>left</option>
            <option value="right">right</option>
            <option value="top">top</option>
          </select>
        </label>
      </div>
      <div class="row2">
        <Dimension label="Hole Ø" {...dimension('ringHole', 2)} min={2} max={10} step={0.25} />
        <Dimension label="Wall" {...dimension('ringWall', 2)} min={1} max={6} step={0.25} />
      </div>
    </Section>

    <Section name="magnets" title="Magnets" open={folds.magnets ?? false} ontoggle={open => remember('magnets', open)}>
      <label class="chk" id="magnetwrap"><input type="checkbox" id="magnet"> Magnet pockets (underside)</label>
      <p class="note">Blind holes, so the part stays watertight — glue in Ø6×2 magnets.</p>
      <div class="row2">
        <Dimension label="Magnet Ø" {...dimension('magnetDiameter', 1)} min={3} max={12} step={0.5} />
        <Dimension label="Depth" {...dimension('magnetDepth', 1)} min={0.6} max={4} step={0.1} />
      </div>
      <div class="row2">
        <label class="row"><span>Count</span>
          <input type="number" id="magnetCount" min="1" max="6" step="1" value="1">
        </label>
        <Dimension label="Spacing" {...dimension('magnetSpacing', 0)} min={6} max={60} step={1} />
      </div>
    </Section>

    <!-- The other export formats and the config file live in the bar on a
         wide screen and land here when it stacks: a phone hides that bar, and
         a control nobody can reach is not a control. Hidden while empty. -->
    <Section name="files" title="Files" open={folds.files ?? false} ontoggle={open => remember('files', open)}>
      <div class="filerow" id="fileRow"></div>
    </Section>

    <!-- End of the panel, not a strip under the canvas: the canvas is the
         product and this is small print, so it sits after the last setting.
         The beer button lives in the top bar beside the export, and moves
         down here when the layout stacks, because a phone hides that bar. -->
    <div class="lic" id="licRow"><span>Free and MIT licensed.</span></div>
  </div>
</aside>
