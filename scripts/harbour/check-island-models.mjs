// Exercise the same Three.js meshopt decoder used by the asset registry check.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const counts = {};
for (const name of ["island", "flora/vegetation"]) {
  const file = resolve(process.argv[2], "public/harbour", name + ".glb");
  const data = readFileSync(file);
  assert.ok(gunzipSync(readFileSync(file + ".gz")).equals(data), "Stale gzip sibling of " + name);
  const { scene, parser } = await loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
  assert.ok(parser.json.extensionsRequired.includes("EXT_meshopt_compression"), name);
  const materials = new Set();
  const meshes = new Set();
  let triangles = 0;
  scene.traverse((mesh) => {
    if (!mesh.isMesh) return;
    meshes.add(mesh.name);
    materials.add(mesh.material.name);
    const { attributes, index } = mesh.geometry;
    assert.ok(index?.count > 0 && index.count % 3 === 0, mesh.name);
    triangles += index.count / 3;
    for (const key of ["position", "normal", "color"]) {
      assert.ok(attributes[key]?.count > 0 && attributes[key].count === attributes.position.count, mesh.name + " " + key);
    }
    if (name !== "island" || mesh.name.endsWith("_opaque")) {
      assert.equal(attributes._sway?.count, attributes.position.count, mesh.name + " sway");
    }
  });
  if (name === "island") {
    for (const role of ["hb_terrain", "hb_opaque", "hb_emissive", "hb_window"]) assert.ok(materials.has(role), role);
    for (const node of ["storm_mast", "tide_gauge"]) assert.ok(scene.getObjectByName(node), node);
  } else {
    assert.equal(meshes.size, 36);
    for (const node of meshes) if (!node.endsWith("_lod")) assert.ok(meshes.has(node + "_lod"), node);
  }
  counts[name] = { meshes: meshes.size, triangles };
}
console.log(JSON.stringify(counts));
