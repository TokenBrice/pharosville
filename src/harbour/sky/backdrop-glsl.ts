export const BACKDROP_VERT = /* glsl */ `
uniform vec3 uCam; uniform float uFwdAzV, uR, uSpan, uYBot, uYTop;
varying float vTh; varying float vY;
void main() {
  float u = (position.x - 0.5) * 2.0 * tan(uSpan);
  vec2 f = vec2(sin(uFwdAzV), -cos(uFwdAzV)), r = vec2(cos(uFwdAzV), sin(uFwdAzV));
  vec2 h = uCam.xz + (f + r * u) * uR;
  vec3 wp = vec3(h.x, mix(uYBot, uYTop, position.y), h.y);
  vTh = degrees(atan(u));
  vY = wp.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;
