import * as THREE from "three";

export type P = [number, number, number];
const palette = new Map<number, THREE.Color>();

// Local x runs along the frontage, local +z points out from it, and heights start at the parcel datum.
export class Kit {
  wind: number[] = [];
  pos: number[] = [];
  rgb: number[] = [];
  ix: number[] = [];
  x = 0;
  y = 0;
  z = 0;
  u = 1;
  v = 0;

  place(x: number, y: number, z: number, angle = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.u = Math.cos(angle);
    this.v = Math.sin(angle);
  }

  point([x, y, z]: P): P {
    return [this.x + this.u * x + this.v * z, this.y + y, this.z - this.v * x + this.u * z];
  }

  face(c: number, points: P[], pattern = 0, tone = 1, sway = 0) {
    if (!palette.has(c)) palette.set(c, new THREE.Color(c));
    const col = palette.get(c)!, i = this.pos.length / 3;
    for (const p of points) {
      this.pos.push(...this.point(p));
      this.wind.push(sway);
      this.rgb.push(col.r * tone, col.g * tone, col.b * tone, pattern / 16);
    }
    for (let j = 2; j < points.length; j++) this.ix.push(i, i + j - 1, i + j);
  }

  box(x: number, y: number, z: number, w: number, h: number, d: number, c: number, id = 0) {
    const a = x - w / 2, b = x + w / 2, f = z + d / 2, g = z - d / 2, t = y + h;
    this.face(c, [[a, y, f], [b, y, f], [b, t, f], [a, t, f]], id);
    this.face(c, [[b, y, g], [a, y, g], [a, t, g], [b, t, g]], id);
    this.face(c, [[b, y, f], [b, y, g], [b, t, g], [b, t, f]], id, .93);
    this.face(c, [[a, y, g], [a, y, f], [a, t, f], [a, t, g]], id, .93);
    this.face(c, [[a, t, f], [b, t, f], [b, t, g], [a, t, g]], id);
    this.face(c, [[a, y, g], [b, y, g], [b, y, f], [a, y, f]], id, .55);
  }

  column(x: number, y: number, z: number, r: number, h: number, c: number, top = r, n = 8) {
    function p(i: number, radius: number, height: number): P {
      const angle = i * Math.PI * 2 / n;
      return [x + Math.cos(angle) * radius, height, z + Math.sin(angle) * radius];
    }
    for (let i = 0; i < n; i++) this.face(c, [p(i + 1, r, y), p(i, r, y), p(i, top, y + h), p(i + 1, top, y + h)]);
    this.face(c, Array.from({ length: n }, (_, j) => p(n - j, top, y + h)));
  }

  geometry(window = false) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.rgb, 4));
    if (!window) g.setAttribute("_sway", new THREE.Float32BufferAttribute(this.wind, 1));
    g.setIndex(this.ix);
    g.computeVertexNormals();
    return g;
  }

  mesh(name: string, glass: boolean | "lamp" = false) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9 });
    m.name = glass === "lamp" ? "hb_emissive" : glass ? "hb_window" : "hb_opaque";
    if (glass === "lamp") m.color.setHex(0x4b4334);
    const mesh = new THREE.Mesh(this.geometry(!!glass), m);
    mesh.name = name;
    mesh.castShadow = !glass;
    mesh.receiveShadow = true;
    return mesh;
  }
}
