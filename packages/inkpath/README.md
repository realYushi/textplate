# @textplate/inkpath

Inkpath estimates which parts of a design need review before printing. It supports only the fixed `0.4A` profile. The candidate missed its lab accuracy target and can miss defects. **A result of `review: false` is not print approval.** Check the sliced design before printing.

## Use the browser module

From the workspace root, run `pnpm install --frozen-lockfile`. A workspace consumer declares `"@textplate/inkpath": "workspace:*"`. The package exports a dependency-free ES module. For direct browser imports, `pnpm --filter @textplate/inkpath build` writes `index.js`, `engine.js`, and `worker.js` to `packages/inkpath/dist/`. Keep the three files together.

Pass trusted engine bytes as an `ArrayBuffer` or `Uint8Array`. The adapter never fetches a model. For example, given a locally selected WASM `File`:

```js
import { createInkpath } from '@textplate/inkpath';

const inkpath = await createInkpath(await file.arrayBuffer());
const shell = [[0, 0], [6, 0], [6, 4], [0, 4]];
const hole = [[1, 1], [1, 2], [2, 2], [2, 1]];
const result = inkpath.assess([[shell, hole]], '0.4A');
```

Reuse the instance for synchronous calls. The engine requires WebAssembly SIMD.

## Keep assessments off the main thread

Pass a trusted local File or Blob to avoid copying a large byte buffer on the main thread. The worker also accepts an ArrayBuffer or Uint8Array without detaching it. Use `gzip: true` only for gzip bytes. Omit the option for raw WASM.

```js
import { createInkpathWorker } from '@textplate/inkpath';

const worker = await createInkpathWorker(gzipFile, { gzip: true });
try {
  const results = await Promise.all(designs.map(polygons => worker.assess(polygons)));
  console.log(results);
} finally {
  worker.terminate();
}
```

Reuse one worker across designs. It decompresses with `DecompressionStream('gzip')`, instantiates once, and processes overlapping calls serially. Each promise resolves to the same result shape as the synchronous API. An invalid design rejects its own call. Startup failure rejects the factory. Worker failure or `terminate()` rejects pending and future calls. Create a new worker to restart.

## Input and result

`assess(polygons, profile = '0.4A')` takes a nonempty array of disjoint polygons. Each polygon contains an outer ring followed by its holes. Each ring contains at least three finite `[x, y]` pairs in millimetres. Closure is implicit. Supply simple rings and normalize overlaps first. The adapter checks structure, coordinates and nonzero area, not full polygon topology.

The adapter rejects other profiles, coordinates of magnitude 100000 mm or greater, and oversized inputs. The engine can also reject work that exceeds its raster or computation limits. Invalid inputs throw `TypeError` or `RangeError` rather than returning advice.

| Field | Meaning |
| --- | --- |
| `profile`, `advisory` | Always `'0.4A'` and `true`. |
| `review` | The engine flags the design for inspection. |
| `coverage` | Estimated fraction of the intended solid area covered, from 0 to 1. |
| `missing`, `blocked` | Counts of missing solids and blocked holes. |
| `fractions` | One estimated deposited fraction per ring in input order. For holes, higher means more blockage. |

## Local engine and regression check

The repository license covers the JS adapter. It does not grant distribution rights to the model, WASM or fixtures. The package is private to prevent publication. Do not serve the local assets publicly, commit them, or include them in a deployment.

From the workspace root:

```sh
pnpm --filter @textplate/inkpath test
# Only with an authorized local lab checkout:
pnpm --filter @textplate/inkpath import:lab
pnpm --filter @textplate/inkpath test:lab
```

The portable tests use synthetic inputs and a test double. Neither the tests nor the build need private files.

The optional commands expect `../inkpath-lab` beside the workspace. Set `INKPATH_LAB` to an absolute lab root to override it. The import checks the pinned SHA-256 of `autotrial/facing/candidate.wasm` and instantiates it before writing `.local/inkpath.wasm`, `.local/inkpath.wasm.gz`, and `.local/provenance.json` inside this package. All three files are ignored. The import verifies byte equality after decompression. The import does not rebuild or train the engine.

The regression check verifies the local binary and the lab fixture checksums. It compares every result against the frozen candidate predictions in place. A match shows that the adapter reproduces the candidate, not that the predictions match physical prints.

## Repeat the browser benchmark

After the import, run `pnpm --filter @textplate/inkpath bench:lab`. Open the printed loopback URL in Chromium. Wait for the JSON report or the first failure, then stop the server with Ctrl+C. Keep the URL private. The temporary server exposes the checked inputs, expected outputs, and engine only on loopback. Neither the build nor the package includes those assets.

The benchmark alternates five fresh instances per mode. It checks every 24th case starting at zero, 24 predictions per run. Startup starts with a local Blob and ends at engine readiness. It excludes staging the blobs and loading the page. Worker startup includes loading the worker modules and decompressing gzip. Prediction times include the first call and worker messaging. A separate pass checks all 576 results, overlapping requests, errors, and termination.

Measured on an Apple M1 in Ego Lite, Chromium 158. Times are medians of five runs in ms, with minimum and maximum. These are desktop measurements, not cold network loads.

| Metric | Raw synchronous | Gzip worker |
| --- | ---: | ---: |
| Startup | 69.6 [54.6, 80.0] | 134.7 [119.2, 153.1] |
| Startup plus first result | 115.4 [103.6, 153.4] | 197.5 [166.9, 229.4] |
| Prediction p50 | 28.1 [27.5, 29.2] | 81.8 [79.2, 93.4] |
| Prediction p95 | 102.4 [100.4, 104.9] | 382.2 [329.6, 403.9] |

The worker frees the main thread but took longer here. All 576 predictions matched. The full pass had a 182.7 ms median and a 912.3 ms p95. Only 30 took less than 50 ms. The smaller sample understates full-set latency. In a separate instrumented pass, 2,890 of 2,912 ms went to assessment inside the worker. Messaging does not explain the gap. A Chromium CPU profile of the synchronous sample showed WASM convolution and support calculations as the largest costs.

The raw WASM is 33,441,562 bytes. Its data section alone is 33,308,105 bytes, or 13,700,401 bytes with gzip level 9. The entire gzip file is 13,752,429 bytes, 58.9% smaller but above 2 MB. A lossless Brotli trial produced 11,260,462 bytes. This browser lacked a native Brotli decompression stream for local files.
