/**
 * Generate committed exact sim seeds: node scripts/harbour/build-sim-seeds.mjs
 * Run whenever layout/coast or sim geometry/timing/outing algorithms change.
 * Bump SIM_SEED_VERSION (v1/v2) or SIM_SEED_VERSION_V3 (archipelago) for semantic algorithm changes.
 * No npm/build hook is required.
 * --data-root <stage>: a staged checkout (<stage>/src/harbour/data/layout.json, SDF under <stage>/public)
 * or a flat archipelago stage (<stage>/layout.json, SDF at <stage>/public<sdf> or <stage><sdf>); the
 * seeds are written beside the staged layout. --layout/--out override either path.
 * The source digest records the transitive generator inputs; the runtime key covers
 * the version, authored layout/hull dimensions and decoded, bottom-up coast bytes.
 * The worker imports the emitted JSON with ?url: Vite publishes a hashed data asset,
 * fetched alongside layout preparation, rather than compiling the seed into JavaScript.
 */
import { access, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import sharp from 'sharp';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../', import.meta.url);
// Keep transitive algorithm hashes relative to the source checkout even when the layout is staged.
const { values } = parseArgs({ options: { 'data-root': { type: 'string' }, layout: { type: 'string' }, out: { type: 'string' }, check: { type: 'boolean' } } });
const dataRoot = values['data-root'] ? pathToFileURL(resolve(values['data-root']) + '/') : root;
const exists = (url) => access(url).then(() => true, () => false);
const firstExisting = async (...urls) => { for (const u of urls) if (await exists(u)) return u; return urls[0]; };
const layoutUrl = values.layout ? pathToFileURL(resolve(values.layout))
  : await firstExisting(new URL('src/harbour/data/layout.json', dataRoot), new URL('layout.json', dataRoot));
const source = `
export {buildSimLayout} from './src/harbour/sim/layout-graph.ts';
export {legTimes} from './src/harbour/sim/plan.ts';
export {outingSeed} from './src/harbour/sim/outings.ts';
export {simSeedVersion,simSeedKey} from './src/harbour/sim/seeds.ts';`;
const result = await build({ stdin: { contents: source, resolveDir: fileURLToPath(root), sourcefile: 'sim-seed-generator.ts', loader: 'ts' }, absWorkingDir: fileURLToPath(root), bundle: true, write: false, platform: 'node', format: 'esm', define: { 'import.meta.env': '{"PROD":true,"DEV":false}' }, metafile: true });
const api = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
const layout = JSON.parse(await readFile(layoutUrl, 'utf8'));
const sdfUrl = await firstExisting(new URL('public' + layout.sea.sdf, dataRoot), new URL('.' + layout.sea.sdf, dataRoot), new URL('public' + layout.sea.sdf, root));
const { data, info } = await sharp(fileURLToPath(sdfUrl)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
if (info.width !== info.height) throw new Error('Sim coast must be square');
const coast = { data: new Uint8Array(info.width * info.height), size: info.width, bounds: layout.sea.bounds };
for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) coast.data[y * info.width + x] = data[((info.height - 1 - y) * info.width + x) * 4];
const hash = createHash('sha256');
const sources = Object.keys(result.metafile.inputs).filter((p) => p !== 'sim-seed-generator.ts' && !p.startsWith('<')).sort();
for (const path of sources) hash.update(path).update(await readFile(new URL(path, root)));
const L = api.buildSimLayout(layout, coast);
const legs = api.legTimes(L), outings = api.outingSeed(L);
outings.lanes = null; // generation-only distance grid; exact loop/metre answers suffice at runtime
const seed = { version: api.simSeedVersion(layout), key: await api.simSeedKey(layout, coast), algorithms: hash.digest('hex'), sources, legs, outings };
const output = values.out ? pathToFileURL(resolve(values.out)) : new URL('sim-seeds.json', layoutUrl);
const payload = JSON.stringify(seed) + '\n';
if (values.check) {
  if (await readFile(output, 'utf8') !== payload) throw new Error('Stale simulation seeds for this layout, coast or algorithm');
} else {
  await writeFile(output, payload);
  console.info(`Wrote exact sim seeds (${legs.length} leg answers, ${outings.gates.length} gates)`);
}
