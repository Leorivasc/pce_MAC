#version 300 es
precision mediump float;
// A monochrome CRT, like the Mac Plus's built-in 9-inch tube. The Mac's picture is made
// of single-pixel dither patterns, so the filter keeps the pixels sharp: each pixel is a
// flat square with only a narrow soft edge ("sharp bilinear"), not a blur. On top of it:
// light scan lines (only when the screen is large enough for them), a slightly cool
// white, a weak vignette, a gently curved glass and rounded corners. No color bleeding
// and no RGB shadow mask (a black-and-white tube has neither).
// Based on the CRT shader by Timothy Lottes, adapted.
uniform sampler2D u_sceneTex;
uniform vec2 u_sourceSize;
uniform vec2 u_scanlineSize;
uniform vec2 u_outputSize;
in vec2 v_uv;
out vec4 outColor;

#define toLinear(c) pow(c, vec3(2.2))
#define toSrgb(c) pow(c, vec3(0.45454545))

const float TWO_PI = 6.2831853;
// The white of the Mac's phosphor: very slightly cool.
const vec3 PHOSPHOR = vec3(0.95, 0.975, 1.0);

vec2 warp(vec2 uv){
  vec2 c = uv * 2.0 - 1.0;
  c *= vec2(1.0 + (c.y * c.y) * 0.010, 1.0 + (c.x * c.x) * 0.014);
  return c * 0.5 + 0.5;
}

float texel(vec2 p){
  return toLinear(texture(u_sceneTex, (p + 0.5) / u_sourceSize).rgb).g;
}

// Sharp bilinear: inside a pixel the value is flat; only the last part of the pixel
// (one output pixel wide) blends into the next one.
float sharpSample(vec2 pos, vec2 scale){
  vec2 p = pos - 0.5;
  vec2 i = floor(p);
  vec2 f = clamp((fract(p) - 0.5) * scale + 0.5, 0.0, 1.0);
  float a = texel(i);
  float b = texel(i + vec2(1.0, 0.0));
  float c = texel(i + vec2(0.0, 1.0));
  float d = texel(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float tubeCornerMask(vec2 uv, vec2 outPx){
  float radiusPx = clamp(min(outPx.x, outPx.y) * 0.05, 12.0, 60.0);
  float featherPx = clamp(radiusPx * 0.25, 2.0, 8.0);
  vec2 halfOut = outPx * 0.5;
  vec2 p = uv * outPx - halfOut;
  vec2 halfRect = max(halfOut - radiusPx - 0.5, 1.0);
  vec2 q = abs(p) - halfRect;
  float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radiusPx;
  return 1.0 - smoothstep(-featherPx, featherPx, dist);
}

void main(){
  vec2 uv = warp(v_uv);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    outColor = vec4(0.0);
    return;
  }

  vec2 scale = max(u_outputSize / u_sourceSize, vec2(1.0));
  float lum = sharpSample(uv * u_sourceSize, scale);

  // Scan lines: a thin dark line between the Mac's rows, only when each row has at
  // least ~3 output pixels (smaller, they only make moire).
  float scaleY = u_outputSize.y / max(1.0, u_scanlineSize.y);
  float strength = 0.18 * smoothstep(2.5, 4.0, scaleY);
  float phase = fract(uv.y * u_scanlineSize.y);
  float line = 0.5 + 0.5 * cos(phase * TWO_PI);      // 1 at the row's edges, 0 in its middle
  lum *= 1.0 - strength * line * line;

  vec2 d = uv * 2.0 - 1.0;
  lum *= clamp(1.0 - 0.05 * dot(d, d), 0.0, 1.0);

  vec3 col = clamp(vec3(lum) * PHOSPHOR, 0.0, 1.0);
  outColor = vec4(toSrgb(col), tubeCornerMask(uv, max(u_outputSize, 1.0)));
}
