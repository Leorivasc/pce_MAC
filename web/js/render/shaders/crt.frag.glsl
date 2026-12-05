#version 300 es
precision mediump float;
// A monochrome CRT, like the Mac Plus's built-in 9-inch tube: a slightly curved screen,
// soft glow around white pixels, scan lines and darker corners. There is no color
// bleeding and no RGB shadow mask (a black-and-white tube has neither).
// Based on the CRT shader by Timothy Lottes, adapted.
uniform sampler2D u_sceneTex;
uniform vec2 u_sourceSize;
uniform vec2 u_scanlineSize;
uniform vec2 u_outputSize;
in vec2 v_uv;
out vec4 outColor;

#define gaus(pos, scale) exp2(scale * pos * pos)
#define toLinear(c) pow(c, vec3(2.2))
#define toSrgb(c) pow(c, vec3(0.45454545))

const float TWO_PI = 6.2831853;
// The white of the Mac's phosphor: very slightly cool.
const vec3 PHOSPHOR = vec3(0.94, 0.97, 1.0);

vec2 warp(vec2 uv){
  vec2 c = uv * 2.0 - 1.0;
  c *= vec2(1.0 + (c.y * c.y) * 0.020, 1.0 + (c.x * c.x) * 0.026);
  return c * 0.5 + 0.5;
}
float fetchLinear(vec2 pixelPos){
  return toLinear(texture(u_sceneTex, pixelPos / u_sourceSize).rgb).g;
}
// Horizontal filter: the beam spreads a little to the sides.
float horz3(vec2 pos, float py){
  float fx = fract(pos.x) - 0.5;
  float px = floor(pos.x) + 0.5;
  float a = fetchLinear(vec2(px - 1.0, py));
  float b = fetchLinear(vec2(px, py));
  float c = fetchLinear(vec2(px + 1.0, py));
  float wa = gaus(fx + 1.0, -1.15);
  float wb = gaus(fx, -1.15);
  float wc = gaus(fx - 1.0, -1.15);
  return (a * wa + b * wb + c * wc) / (wa + wb + wc);
}
// Vertical filter between scan lines.
float tri(vec2 samplePos, vec2 scanPos, float vScale, float yStep){
  float fy = fract(scanPos.y) - 0.5;
  float center = (floor(scanPos.y) + 0.5) * yStep;
  float a = horz3(samplePos, center - yStep);
  float b = horz3(samplePos, center);
  float c = horz3(samplePos, center + yStep);
  float wa = gaus(fy + 1.0, vScale);
  float wb = gaus(fy, vScale);
  float wc = gaus(fy - 1.0, vScale);
  return (a * wa + b * wb + c * wc) / (wa + wb + wc);
}
// Glow: a wider, weaker blur that lights the black around white pixels.
float glow(vec2 samplePos, float yStep){
  float sum = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      sum += fetchLinear(floor(samplePos) + 0.5 + vec2(float(dx) * 2.0, float(dy) * yStep));
    }
  }
  return sum / 15.0;
}
float tubeCornerMask(vec2 uv, vec2 outPx){
  float radiusPx = clamp(min(outPx.x, outPx.y) * 0.07, 16.0, 90.0);
  float featherPx = clamp(radiusPx * 0.35, 3.0, 12.0);
  vec2 halfOut = outPx * 0.5;
  vec2 p = uv * outPx - halfOut;
  vec2 halfRect = max(halfOut - radiusPx - 0.5, 1.0);
  vec2 q = abs(p) - halfRect;
  float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radiusPx;
  return 1.0 - smoothstep(-featherPx, featherPx, dist);
}
float scanlinePass(float phase, float luminance, float strength){
  float lumClamped = clamp(luminance, 0.0, 1.0);
  float beam = mix(1.20, 0.80, sqrt(lumClamped));
  float wave = max(0.0, 0.5 - 0.5 * cos(phase * TWO_PI));
  float floorLevel = mix(0.82, 0.95, lumClamped);
  float shaped = floorLevel + (1.0 - floorLevel) * pow(wave, beam);
  return mix(1.0, shaped, strength);
}
void main(){
  vec2 uv = warp(v_uv);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    outColor = vec4(0.0);
    return;
  }

  float scanlineY = max(1.0, u_scanlineSize.y);
  float scaleY = u_outputSize.y / scanlineY;
  float yStep = max(1.0, u_sourceSize.y / scanlineY);
  vec2 samplePos = uv * u_sourceSize;
  vec2 scanPos = uv * u_scanlineSize;
  float vScale = mix(-1.6, -4.0, smoothstep(1.0, 3.0, scaleY));

  float lum = tri(samplePos, scanPos, vScale, yStep);
  lum = lum + 0.10 * glow(samplePos, yStep) * (1.0 - lum);

  float scanlineStrength = smoothstep(1.5, 3.5, scaleY);
  lum *= scanlinePass(fract(scanPos.y), lum, scanlineStrength);
  lum *= mix(1.0, 1.015, scanlineStrength);

  vec2 d = uv * 2.0 - 1.0;
  lum *= clamp(1.0 - 0.07 * dot(d, d), 0.0, 1.0);

  vec3 col = clamp(vec3(lum) * PHOSPHOR, 0.0, 1.0);
  outColor = vec4(toSrgb(col), tubeCornerMask(uv, max(u_outputSize, 1.0)));
}
