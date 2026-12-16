import { describe, expect, it } from "vitest";
import { assertImmutableHtml, rewriteImmutableHtml } from "../../vite.config";

const hash = "0123456789abcdef01234567";
const dayAvif = `/harbour/_immutable/${hash}/harbour/poster-960.avif`;
const dayAvifLarge = `/harbour/_immutable/${hash}/harbour/poster-1600.avif`;
const dayWebp = `/harbour/_immutable/${hash}/harbour/poster-960.webp`;
const dayWebpLarge = `/harbour/_immutable/${hash}/harbour/poster-1600.webp`;
const nightAvif = `/harbour/_immutable/${hash}/harbour/poster-night-960.avif`;
const nightAvifLarge = `/harbour/_immutable/${hash}/harbour/poster-night-1600.avif`;
const nightWebp = `/harbour/_immutable/${hash}/harbour/poster-night-960.webp`;
const nightWebpLarge = `/harbour/_immutable/${hash}/harbour/poster-night-1600.webp`;
const manifestUrl = `/harbour/_immutable/${hash}/harbour/civic/manifest.json`;

const urls = {
  "/harbour/poster-960.avif": dayAvif,
  "/harbour/poster-1600.avif": dayAvifLarge,
  "/harbour/poster-960.webp": dayWebp,
  "/harbour/poster-1600.webp": dayWebpLarge,
  "/harbour/poster-night-960.avif": nightAvif,
  "/harbour/poster-night-1600.avif": nightAvifLarge,
  "/harbour/poster-night-960.webp": nightWebp,
  "/harbour/poster-night-1600.webp": nightWebpLarge,
  "/harbour/civic/manifest.json": manifestUrl,
};

describe("immutable HTML asset rewrite", () => {
  it("maps daytime and nighttime poster candidates once across preload, source, img and data-pv-night", () => {
    const html = [
      `<link rel="preload" as="image" type="image/avif" imagesrcset="/harbour/poster-960.avif 960w, /harbour/poster-1600.avif 1600w" data-pv-night="/harbour/poster-night-960.avif 960w, /harbour/poster-night-1600.avif 1600w" imagesizes="100vw">`,
      `<source type="image/avif" srcset="/harbour/poster-960.avif 960w, /harbour/poster-1600.avif 1600w" data-pv-night="/harbour/poster-night-960.avif 960w, /harbour/poster-night-1600.avif 1600w">`,
      `<source type="image/webp" srcset="/harbour/poster-960.webp 960w, /harbour/poster-1600.webp 1600w" data-pv-night="/harbour/poster-night-960.webp 960w, /harbour/poster-night-1600.webp 1600w">`,
      `<img src="/harbour/poster-1600.webp" data-pv-night="/harbour/poster-night-1600.webp">`,
    ].join("\n");
    const out = rewriteImmutableHtml(html, urls);
    expect(out).toContain(`imagesrcset="${dayAvif} 960w, ${dayAvifLarge} 1600w"`);
    expect(out).toContain(`data-pv-night="${nightAvif} 960w, ${nightAvifLarge} 1600w"`);
    expect(out).toContain(`srcset="${dayWebp} 960w, ${dayWebpLarge} 1600w"`);
    expect(out).toContain(`data-pv-night="${nightWebp} 960w, ${nightWebpLarge} 1600w"`);
    expect(out).toContain(`src="${dayWebpLarge}"`);
    expect(out).toContain(`data-pv-night="${nightWebpLarge}"`);
    expect(() => assertImmutableHtml(out)).not.toThrow();
  });

  it("does not re-prefix an immutable URL whose tail matches a registry key", () => {
    const html = `<link data-pv-preload="preload" href="${manifestUrl}"><img src="/harbour/poster-1600.webp">`;
    const out = rewriteImmutableHtml(html, urls);
    expect(out).toContain(`href="${manifestUrl}"`);
    expect(out).toContain(`src="${dayWebpLarge}"`);
    expect(out.split("_immutable/").length - 1).toBe(2);
    expect(() => assertImmutableHtml(out)).not.toThrow();
  });

  it("rejects unhashed poster candidates and double-prefixed immutable paths", () => {
    expect(() => assertImmutableHtml(`<img src="/harbour/poster-960.avif">`)).toThrow(/Unhashed poster/);
    expect(() => assertImmutableHtml(`<link href="/harbour/_immutable/${hash}/harbour/_immutable/${hash}/harbour/poster-960.avif">`)).toThrow(/Double-prefixed immutable/);
  });

  it("treats comma-separated srcset candidates as separate immutable URLs", () => {
    const html = `<source srcset="${dayAvif},${dayAvifLarge}">`;
    const out = rewriteImmutableHtml(html, urls);
    expect(out).toBe(html);
    expect(() => assertImmutableHtml(out)).not.toThrow();
  });

  it("rejects unhashed /harbour/ font, CSS and manifest links", () => {
    for (const html of [
      `<link rel="stylesheet" href="/harbour/arrival-shell.css">`,
      `<link rel="preload" href="/harbour/fonts/eb-garamond-400-latin.woff2" as="font">`,
      `<link rel="preload" href="/harbour/kit/manifest.json" as="fetch">`,
      `<link rel="manifest" href="/harbour/manifest.webmanifest">`,
    ]) expect(() => assertImmutableHtml(html)).toThrow(/Unhashed harbour asset/);
  });
});
