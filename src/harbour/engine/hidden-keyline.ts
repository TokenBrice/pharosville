import * as THREE from "three";

/**
 * Render the tracked signal proxies alone into a depth mask. Comparing the
 * nearest surface at each pixel avoids drawing back faces through visible hulls.
 * The caller supplies a scene containing only the tracked objects, with white
 * for selected signals and black for hover, distress and lamp silhouettes.
 */
export class HiddenKeylinePass {
  private readonly mask = new THREE.WebGLRenderTarget(1, 1, {
    depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  readonly material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: true, depthFunc: THREE.GreaterDepth, depthWrite: false, transparent: true,
    toneMapped: false,
    uniforms: {
      uDepth: { value: this.mask.depthTexture }, uSignal: { value: this.mask.texture },
      uInk: { value: new THREE.Color("#092032") }, uGold: { value: new THREE.Color("#ffe7ab") },
    },
    vertexShader: `
      void main() { gl_Position = vec4(position.xy, 0., 1.); }
    `,
    fragmentShader: `
      precision highp float;
      uniform sampler2D uDepth, uSignal;
      uniform vec3 uInk, uGold;
      out vec4 fragColor;
      float depthAt(ivec2 p) {
        return texelFetch(uDepth, clamp(p, ivec2(0), textureSize(uDepth, 0)-1), 0).r;
      }
      vec3 linearToSrgb(vec3 c) {
        vec3 lo = c * 12.92;
        vec3 hi = pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) * 1.055 - 0.055;
        return mix(lo, hi, step(vec3(0.0031308), c));
      }
      void main() {
        ivec2 p = ivec2(gl_FragCoord.xy);
        float z = depthAt(p);
        if (z >= 1.) discard;
        vec4 neighbours = vec4(depthAt(p+ivec2(2,0)), depthAt(p-ivec2(2,0)),
                               depthAt(p+ivec2(0,2)), depthAt(p-ivec2(0,2)));
        if (all(lessThan(neighbours, vec4(1.)))) discard;
        // Unequal slopes avoid a continuous stripe on either diagonal.
        float phase = mod(gl_FragCoord.x + 0.65 * gl_FragCoord.y, 10.);
        if (phase > 6.) discard;
        gl_FragDepth = z - 0.000001;
        vec3 col = mix(uInk, uGold, step(0.5, texelFetch(uSignal,p,0).r));
        fragColor = vec4(linearToSrgb(col), 1.);
      }
    `,
  });
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
  private readonly size = new THREE.Vector2();

  constructor() {
    this.quad.frustumCulled = false;
    this.quad.raycast = () => {};
  }

  /** Call with the opaque scene depth still bound, before transparent overlays. */
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, signals: THREE.Scene): void {
    if (!signals.children.length) return;
    const destination = renderer.getRenderTarget(), auto = renderer.autoClear;
    if (destination) this.size.set(destination.width, destination.height);
    else renderer.getDrawingBufferSize(this.size);
    this.mask.setSize(this.size.x, this.size.y);
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(this.mask);
      renderer.clear();
      renderer.render(signals, camera);
      renderer.setRenderTarget(destination);
      renderer.render(this.quad, camera);
    } finally {
      renderer.autoClear = auto;
      if (renderer.getRenderTarget() !== destination) renderer.setRenderTarget(destination);
    }
  }

  dispose(): void {
    this.quad.geometry.dispose();
    this.material.dispose();
    this.mask.dispose();
  }
}
