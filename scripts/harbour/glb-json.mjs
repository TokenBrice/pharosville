/** Minimal glTF 2.0 binary (GLB) header/JSON reader and baked-geometry capacity counter. */
const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_JSON_CHUNK_TYPE = 0x4e4f534a; // "JSON"

export function isCompleteGlb(bytes) {
  return bytes.length >= 20
    && bytes.readUInt32LE(0) === GLB_MAGIC
    && bytes.readUInt32LE(4) === 2
    && bytes.readUInt32LE(8) === bytes.length;
}

export function readGlbJson(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== GLB_MAGIC) throw new Error("Not a GLB");
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== GLB_JSON_CHUNK_TYPE || 20 + jsonLength > bytes.length) {
    throw new Error("Invalid GLB JSON chunk");
  }
  return JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8"));
}

/** Exact baked-geometry vertex/index footprint of one GLB (matching GLTFLoader). */
export function glbCapacity(bytesOrJson, { skipNode } = {}) {
  const json = Buffer.isBuffer(bytesOrJson) ? readGlbJson(bytesOrJson) : bytesOrJson;
  let vertices = 0;
  let indices = 0;
  const addMesh = (meshIndex) => {
    for (const primitive of json.meshes?.[meshIndex]?.primitives ?? []) {
      const position = primitive.attributes?.POSITION;
      if (position === undefined) continue;
      vertices += json.accessors[position].count;
      indices += json.accessors[primitive.indices ?? position].count;
    }
  };
  const walk = (nodeIndex) => {
    const node = json.nodes?.[nodeIndex];
    if (!node || skipNode?.(node)) return;
    if (node.mesh !== undefined) addMesh(node.mesh);
    for (const child of node.children ?? []) walk(child);
  };
  for (const nodeIndex of json.scenes?.[json.scene ?? 0]?.nodes ?? []) walk(nodeIndex);
  return { vertices, indices };
}
