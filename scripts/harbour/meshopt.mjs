// Local, locked equivalent of gltf-transform meshopt for the Blender builders.
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { meshopt } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";

const [src, dst, level] = process.argv.slice(2);
if (!["medium", "high"].includes(level)) throw new Error("Specify meshopt level");
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
const document = await io.read(src);
await document.transform(meshopt({ encoder: MeshoptEncoder, level }));
await io.write(dst, document);
