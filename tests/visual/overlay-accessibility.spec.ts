import { expect, test as base, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { overlayBundle } from "../helpers/overlay-bundle";
import { LEDGER_TABS } from "../../src/harbour/ui/ledger-state";
import type { mountOverlayHarness } from "../harness/overlay";
import { replayInitScript, type Scenario } from "../helpers/scenario";
import current from "../fixtures/scenarios/current.json";
import outage from "../fixtures/scenarios/unknown-stale-outage.json";

type HarnessWindow = typeof window & { __overlay: Awaited<ReturnType<typeof mountOverlayHarness>>; __scenario: { advanceTo(ms: number): void } };
const test = base.extend<{ scenario: Scenario }>({ scenario: [current, { option: true }] });
let bundle: Awaited<ReturnType<typeof overlayBundle>>;
test.beforeAll(async () => { bundle = await overlayBundle(); });
const scan = async (page: Page) => {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations).toEqual([]);
};
test.beforeEach(async ({ page, scenario }) => {
  await page.addInitScript({ content: replayInitScript(scenario) });
  await page.route("**/__qa__/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    await route.fulfill({ contentType: path.endsWith(".js") ? "application/javascript" : path.endsWith(".css") ? "text/css" : "text/html", body: path.endsWith(".js") ? bundle.script : path.endsWith(".css") ? bundle.css : bundle.html });
  });
});

test("real search, ledger tabs, coin/landmark details and sound support keyboard and axe @visual-dom @visual-accessibility", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/__qa__/overlay.html?intro=0");
  const search = page.getByRole("button", { name: "Search", exact: true });
  await search.focus(); await page.keyboard.press("/");
  const input = page.getByRole("combobox"); await expect(input).toBeFocused(); await input.fill("USDC");
  await expect(page.getByRole("option").first()).toContainText("USDC"); await scan(page);
  await page.keyboard.press("Escape"); await expect(search).toBeFocused();
  await page.keyboard.press("/"); await input.fill("USDC"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  await expect(page.locator("#hb-panel-title")).toBeFocused(); await scan(page);
  await page.keyboard.press("Escape"); await expect(search).toBeFocused();
  await page.keyboard.press("l");
  const list = page.getByRole("tablist", { name: "Ledger sections" });
  await expect(list).toBeVisible();
  const tabs = list.getByRole("tab");
  await expect(tabs).toHaveCount(LEDGER_TABS.length);
  for (let i = 0; i < LEDGER_TABS.length; i++) {
    await tabs.nth(i).focus(); await page.keyboard.press("Enter");
    await expect(tabs.nth(i)).toHaveAttribute("aria-selected", "true"); await scan(page);
    if (i + 1 < LEDGER_TABS.length) { await page.keyboard.press("ArrowRight"); await expect(tabs.nth(i + 1)).toBeFocused(); }
  }
  await page.keyboard.press("Escape"); await expect(search).toBeFocused();
  for (const id of ["pharos", "storm-mast", "keeperslog"]) {
    await page.evaluate((id) => (window as HarnessWindow).__overlay.store.select({ kind: "landmark", id }), id);
    await expect(page.locator("#hb-panel-title")).toBeFocused(); await scan(page);
    await page.keyboard.press("Escape"); await expect(search).toBeFocused();
  }
  const options = page.getByRole("button", { name: "Sound options" }); await options.focus(); await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: "Off", exact: true })).toBeFocused(); await scan(page);
  await page.keyboard.press("ArrowDown"); await expect(page.getByRole("radio", { name: "Harbour & Music", exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(options).toBeFocused();
  expect(errors).toEqual([]);
});

test("comparison, ship chooser and archive dialogs support keyboard and axe @visual-dom @visual-accessibility", async ({ page }) => {
  await page.goto("/__qa__/overlay.html?intro=0&cmp=usdc-circle,chain.ethereum");
  const folio = page.getByRole("region", { name: "Comparison folio" });
  await expect(folio.getByRole("heading")).toBeFocused();
  await scan(page);
  await page.keyboard.press("Escape");
  await expect(folio).toHaveCount(0);

  await page.evaluate(() => (window as HarnessWindow).__overlay.store.set({ shipChoices: [{ kind: "boat", id: "usdc-circle" }] }));
  const chooser = page.getByRole("dialog", { name: "Choose a ship" });
  await expect(chooser.getByRole("button", { name: /USDC/ })).toBeFocused();
  await scan(page);
  await page.keyboard.press("Escape");
  await expect(chooser).toHaveCount(0);

  await page.evaluate(() => (window as HarnessWindow).__overlay.store.select({ kind: "landmark", id: "pharos" }));
  for (const name of ["30-Day Emakimono Sounding Roll", "One Revolution of the Middle Sea"]) {
    const open = page.getByRole("button", { name });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await scan(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
  }
});

test("expanded dispatch and instrument popovers support keyboard and axe @visual-dom @visual-accessibility", async ({ page }) => {
  await page.goto("/__qa__/overlay.html?intro=0");
  const dispatch = page.getByRole("button", { name: /^Harbour dispatch:/ });
  await dispatch.press("Enter");
  await expect(page.getByRole("region", { name: "Harbour dispatch" })).toBeVisible();
  await scan(page);
  await page.keyboard.press("Escape");
  await expect(dispatch).toBeFocused();
  await expect(dispatch).toHaveAttribute("aria-expanded", "false");
  for (const name of ["Lenses and press", "Light preview"]) {
    const button = page.getByRole("button", { name, exact: true });
    await button.press("Enter");
    const popover = page.getByRole("group", { name, exact: true });
    await expect(popover).toBeVisible();
    if (name === "Lenses and press") {
      const proof = popover.getByRole("button", { name: "Sumi-zuri" });
      await proof.press("Enter");
      await expect(proof).toHaveAttribute("aria-pressed", "true");
    }
    await scan(page);
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await expect(popover).toHaveCount(0);
  }
});

test.describe("outage replay", () => {
  test.use({ scenario: outage });
  test("real stale/outage details and recovery content remain accessible @visual-dom @visual-accessibility", async ({ page }) => {
    await page.goto("/__qa__/overlay.html?intro=0");
    await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
    for (const atMs of [300000, 600000, 900000]) {
      await page.evaluate(async (atMs) => { const w = window as HarnessWindow; w.__scenario.advanceTo(atMs); await w.__overlay.refresh(); w.__overlay.store.select({ kind: "landmark", id: "keeperslog" }); }, atMs);
      await expect(page.locator("#hb-panel-title")).toBeVisible(); await scan(page);
    }
    await page.evaluate(() => (window as HarnessWindow).__overlay.recovery(true));
    await expect(page.getByRole("status")).toContainText("could not load");
    await expect(page.getByRole("link", { name: "Open Pharos analytics" })).toBeVisible(); await scan(page);
    await page.evaluate(() => (window as HarnessWindow).__overlay.recovery(false));
    await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
    await page.evaluate(() => (window as HarnessWindow).__overlay.fail());
    await expect(page.getByRole("button", { name: "Reload harbour" })).toBeVisible(); await scan(page);
  });
});

test("help preferences and native postcard success/failure retain focus and keyboard ownership @visual-dom @visual-accessibility", async ({ page }) => {
  await page.goto("/__qa__/overlay.html?intro=0");
  const opener = page.getByRole("button", { name: /Help and controls/ });
  await opener.focus(); await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Help and controls" });
  await expect(sheet.getByRole("heading")).toBeFocused();
  await scan(page);
  await sheet.getByText("Explore further", { exact: true }).click();
  await sheet.getByText("View controls", { exact: true }).click(); await scan(page);
  const still = sheet.getByRole("checkbox", { name: "Still world" });
  await expect(still).not.toBeChecked();
  await still.press("Space"); await expect(still).toBeChecked();
  await page.keyboard.press("Space"); await expect(still).not.toBeChecked(); await expect(still).toBeFocused();
  await sheet.getByRole("checkbox", { name: "Character shortcuts" }).uncheck();
  await page.keyboard.press("Escape"); await expect(opener).toBeFocused();
  await page.keyboard.press("?"); await expect(sheet).toHaveCount(0);
  await page.locator(".hb-mark").hover(); await opener.click();
  await sheet.getByText("Explore further", { exact: true }).click();
  await page.evaluate(() => (window as HarnessWindow).__overlay.postcardFailure(true));
  const take = sheet.getByRole("button", { name: "Postcard", exact: true });
  await take.click();
  const postcard = page.getByRole("dialog", { name: "Postcard", exact: true });
  await expect(postcard.getByRole("alert")).toHaveText("The postcard could not be created."); await scan(page);
  await page.evaluate(() => (window as HarnessWindow).__overlay.postcardFailure(false));
  await postcard.getByRole("button", { name: "Try again" }).click();
  await expect(postcard.getByRole("link", { name: "Save" })).toBeFocused(); await scan(page);
  // Native modality keeps the inert page out of the Tab order; past the last control, focus leaves for the browser's
  // own UI (Chromium) or stays put (headless Firefox), and comes back into the dialog. The cycle's length follows the
  // number of controls (v1.8.0 added Copy caption beside Save and Close), so keep tabbing until focus is back.
  for (let i = 0; i < 6 || (i < 10 && !(await postcard.evaluate((dialog) => dialog.contains(document.activeElement)))); i++) {
    await page.keyboard.press("Tab");
    expect(await postcard.evaluate((dialog) => dialog.contains(document.activeElement) || !document.hasFocus())).toBe(true);
  }
  await expect(postcard.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape"); await expect(postcard).toHaveCount(0); await expect(take).toBeFocused();
  await page.keyboard.press("Escape"); await expect(opener).toBeFocused();
});

for (const [width, height] of [[600, 720], [720, 600], [1100, 640]] as const) {
  test(`search and controls fit ${width}×${height} in normal/reduced motion @visual-dom @visual-accessibility`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion, forcedColors: "active" });
      await page.goto("/__qa__/overlay.html?intro=0");
      const ui = page.locator(".hb-ui");
      await expect(ui).toBeVisible();
      if (reducedMotion === "reduce") await expect(ui).toHaveClass(/\bhb-reduced\b/);
      else await expect(ui).not.toHaveClass(/\bhb-reduced\b/);
      await page.locator(".hb-mark-btn").focus();
      await page.getByRole("button", { name: "Search", exact: true }).click();
      const input = page.getByRole("combobox"); await expect(input).toBeFocused(); await input.fill("USDC");
      const search = await page.locator(".hb-search").boundingBox();
      expect(search).not.toBeNull(); expect(search!.x).toBeGreaterThanOrEqual(12);
      expect(search!.x + search!.width).toBeLessThanOrEqual(width - 12);
      expect(search!.y + search!.height).toBeLessThanOrEqual(height - 12);
      expect(await input.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
      await page.getByRole("button", { name: "Close search", exact: true }).click();
      await page.locator(".hb-mark").hover(); await page.getByRole("button", { name: /Help and controls/ }).click();
      const sheet = await page.locator(".hb-help").boundingBox();
      expect(sheet).not.toBeNull(); expect(sheet!.x).toBeGreaterThanOrEqual(12);
      expect(sheet!.x + sheet!.width).toBeLessThanOrEqual(width - 12);
      expect(sheet!.y + sheet!.height).toBeLessThanOrEqual(height - 12);
      if (reducedMotion === "reduce") await scan(page);
    }
  });
}
