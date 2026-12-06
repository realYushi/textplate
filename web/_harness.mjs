// Browser harness for manual/visual checks of the built app.
//
//   ego-browser nodejs < some-scenario.mjs
//
// Why this exists: ad-hoc test scripts written during development called
// taskSpace("<random name>") on every run. Each call created a NEW task space
// with its own tabs, and nothing ever closed them, so a few dozen test runs
// left the shared browser holding several gigabytes of renderer processes
// (measured: 3.5 GB across 21 processes). Reusing one pinned space costs
// nothing: six consecutive runs moved total RSS by 1 MB.
//
// The space id is pinned in /tmp/kg-space-id. Do not create a second space for
// this project; if a scenario needs a clean page, call goto() again or close and
// reopen p1 within this space.
import fs from "node:fs";

export const BUILD = "file:///Users/yushi.cui/keychain-gen/web/dist/textplate.html";
const ID_FILE = "/tmp/kg-space-id";

/**
 * Resolve the pinned space, creating it only if there is no id yet or the space
 * is gone. A FINISHED space cannot be re-entered with taskSpace() — it has to be
 * claimed — which is why the ownership switch below is not optional: skipping it
 * makes every run silently create a fresh space.
 */
async function resolveSpace() {
  let id = null;
  try { id = parseInt(fs.readFileSync(ID_FILE, "utf8").trim(), 10) || null; } catch { /* first run */ }
  if (id) {
    const entry = (await listTaskSpaces()).find((s) => s.id === id);
    if (entry) {
      if (entry.ownership === "agent") return await taskSpace(id);
      if (entry.ownership === "user") return await claimTaskSpace(id);
      return await takeOverTaskSpace(id);
    }
  }
  const task = await taskSpace("textplate-dev");
  fs.writeFileSync(ID_FILE, String(task.spaceId));
  return task;
}

/** The shared page, at a 1512×950 @2x viewport (matches the design target). */
export async function getPage() {
  const task = await resolveSpace();
  const pages = await task.pages();
  const page = pages[0] ?? (await task.adopt((await task.tabs())[0].page));
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 1512, height: 950, deviceScaleFactor: 2, mobile: false,
  });
  return { task, page };
}

/** Navigate to the built app and wait for the first build to finish. */
export async function goto(page) {
  await page.goto(BUILD, { timeout: 30000 });
  await page
    .waitForFunction(
      () => {
        const s = document.getElementById("stat");
        return s && s.textContent.includes("mm");
      },
      undefined,
      { timeout: 20000 },
    )
    .catch(() => page.waitForTimeout(4000));
  await page.waitForTimeout(600);
}

/** Drag on the canvas in CSS pixels, one pointermove per animation frame. */
export async function drag(page, dx, dy = 0, from = { x: 600, y: 400 }) {
  await page.evaluate(async ([dX, dY, x0, y0]) => {
    const cv = document.getElementById("cv");
    cv.dispatchEvent(new PointerEvent("pointerdown", { clientX: x0, clientY: y0, pointerId: 1, bubbles: true }));
    for (let i = 1; i <= 12; i++) {
      cv.dispatchEvent(new PointerEvent("pointermove", {
        clientX: x0 + (dX * i) / 12, clientY: y0 + (dY * i) / 12, pointerId: 1, bubbles: true,
      }));
      await new Promise((r) => requestAnimationFrame(r));
    }
    cv.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true }));
  }, [dx, dy, from.x, from.y]);
  await page.waitForTimeout(800);   // let the settle-sharpen finish
}

/** Reset the camera to the iso pose. */
export async function resetCamera(page) {
  await page.evaluate(() => document.getElementById("cv").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  await page.waitForTimeout(700);
}
