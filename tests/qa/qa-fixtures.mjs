export const provenance = () => ({ buildHash: "build-a", fixtureHash: "fixture-a", gpu: "ANGLE (NVIDIA GeForce RTX 5070 Ti, Vulkan)",
  browser: "Chrome/142", backend: "Vulkan", driver: "test", device: { platform: "Linux x86_64" },
  viewport: { width: 1600, height: 1000 }, dpr: 1, effectiveState: {},
  deliveryIdentity: { documentHash: "document", assetRegistryHash: "registry" } });

export function linksEvidence() {
  const canonical = "https://pharosville.pharos.watch/?sel=ship.usdc-circle";
  return { status: "PASS", provenance: provenance(), consoleErrors: [], observation: { canonical,
    ...Object.fromEntries(["initial", "back", "reopened"].map((key) => [key, { pass: true, subject: "ship.usdc-circle", title: "USDC", url: "http://127.0.0.1:4180/?sel=ship.usdc-circle" }])),
    second: { pass: true, subject: "place.pharos", title: "The Pharos", url: "http://127.0.0.1:4180/?sel=place.pharos", historyBefore: 2, historyAfter: 3 },
    forward: { pass: true, subject: "place.pharos", title: "The Pharos", url: "http://127.0.0.1:4180/?sel=place.pharos" },
    closed: { pass: true, url: "http://127.0.0.1:4180/" }, copied: { pass: true, url: canonical } } };
}
