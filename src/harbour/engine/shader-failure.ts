import type * as THREE from "three";

/** The renderer's one shader-error owner (GraphicsValidity): it alone decides what a failed link invalidates. */
interface ShaderErrorOwner { assertValid(): void }
const owners = new WeakMap<THREE.WebGLRenderer, ShaderErrorOwner>();

export function claimShaderErrors(renderer: THREE.WebGLRenderer, owner: ShaderErrorOwner): () => void {
  owners.set(renderer, owner);
  return () => { if (owners.get(renderer) === owner) owners.delete(renderer); };
}

/** Throws once an active draw or bake failed to link; a rejected preparation candidate never trips it. */
export function assertShaderReady(renderer: THREE.WebGLRenderer): void {
  owners.get(renderer)?.assertValid();
}
