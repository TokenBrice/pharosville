import type * as THREE from "three";

/** A caller-owned range object: `addUpdateRange` would allocate a new one per attribute per frame. */
export interface UploadRange { start: number; count: number }

/** Upload the first `count` array elements of `attr`, and only those, reusing the caller's `range`. */
export function uploadRange(attr: THREE.BufferAttribute, range: UploadRange, count: number): void {
  range.start = 0;
  range.count = count;
  attr.updateRanges.length = 1;
  attr.updateRanges[0] = range;
  attr.needsUpdate = true;
}
