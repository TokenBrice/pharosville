// @vitest-environment jsdom
import { fireEvent, render } from "@testing-library/react";
import { expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { CHAIN_LOGOS, chainLogo, Crest, Logo, stamped } from "./bits";

it("only returns chain logo URLs for shipped assets and renders initials for missing ones", () => {
  const shipped = readdirSync(resolve("public/chains")).filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4)).sort();
  expect([...CHAIN_LOGOS].sort()).toEqual(shipped);
  expect(chainLogo("Ethereum")).toBe("/chains/ethereum.svg");
  expect(chainLogo("Hyperliquid L1")).toBe("/chains/hyperliquid-l1.svg");
  for (const chain of ["Pharos", "Pharos Network"]) {
    expect(chainLogo(chain)).toBeNull();
    const { container, unmount } = render(<><Logo src={chainLogo(chain)} label={chain} color="blue" /><Crest chain={chain} color="blue" /></>);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("PhPh");
    unmount();
  }
});

it("keeps a reading's UTC stamp unbreakable without changing the sentence (UI AD N2)", () => {
  const sentence = "Supply (USD): current. Updated 2026-11-09 04:15:46 UTC.";
  const { container } = render(<p>{stamped(sentence)}</p>);
  expect(container.textContent).toBe(sentence);
  const stamps = container.querySelectorAll(".hb-stamp");
  expect([...stamps].map((s) => s.textContent)).toEqual(["2026-11-09 04:15:46 UTC"]);
  expect(stamped("Chain comparisons: unavailable. Source freshness is unverified.")).toBe("Chain comparisons: unavailable. Source freshness is unverified.");
});

it("tries a new logo and crest after an image error", () => {
  const icons = (chain: string) => <><Logo src={chainLogo(chain)} label={chain} color="blue" /><Crest chain={chain} color="blue" /></>;
  const ui = render(icons("Ethereum"));
  ui.container.querySelectorAll("img").forEach((img) => fireEvent.error(img));
  expect(ui.container.querySelectorAll("img")).toHaveLength(0);
  ui.rerender(icons("Tron"));
  expect(ui.container.querySelectorAll("img")).toHaveLength(2);
  ui.unmount();
});
