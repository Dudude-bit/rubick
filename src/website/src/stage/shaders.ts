const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DShadow;
`;

export const FOCUS = 2800;
const REACH = 1500;
export const MOST_BALLS = 72;
export const ACROSS = 8;
export const DOWN = 4;
export const PADDED = 0.8;
const PRINTED = 0.52;
const SPOT = `vec2(vTile.x, -vTile.y) * ${((0.5 * PADDED) / PRINTED).toFixed(4)} + .5`;

const SPACE = `
const float FOCUS = ${FOCUS.toFixed(1)};
const float REACH = ${REACH.toFixed(1)};
uniform vec2 uSize;
uniform vec2 uCorner;
uniform vec3 uUp;
uniform vec3 uAhead;
vec3 spin(vec4 q, vec3 v) {
  vec3 t = 2. * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
vec4 seen(vec3 at, vec2 origin) {
  float depth = FOCUS + dot(at, uAhead);
  float size = FOCUS / depth;
  vec2 pixel = vec2(origin.x + at.x * size, origin.y - dot(at, uUp) * size) - uCorner;
  float n = FOCUS - REACH;
  float f = FOCUS + REACH;
  float w = depth / FOCUS;
  float z = (f + n) / (f - n) - 2. * f * n / ((f - n) * depth);
  return vec4(vec3(pixel.x / uSize.x * 2. - 1., 1. - pixel.y / uSize.y * 2., z) * w, w);
}
vec3 inWorld(vec3 at, vec2 origin) {
  return at + vec3(origin.x, 0., 0.) - uUp * origin.y;
}
`;

const BOX = `
layout(location = 0) in vec3 aCorner;
layout(location = 1) in vec3 aOut;
layout(location = 2) in float aFace;
layout(location = 3) in vec3 iAt;
layout(location = 4) in vec4 iTurn;
layout(location = 5) in vec4 iHalf;
layout(location = 6) in vec4 iColour;
layout(location = 7) in vec4 iMore;
layout(location = 8) in float iInk;
vec3 bodyPoint() {
  return aCorner * (iHalf.xyz - iHalf.w) + aOut * iHalf.w;
}
`;

const LIT = `
uniform vec3 uSunX;
uniform vec3 uSunY;
uniform vec3 uSun;
uniform vec4 uPatch;
uniform vec2 uDeep;
vec3 inShade(vec3 world) {
  return vec3(
    (dot(world, uSunX) - uPatch.x) / uPatch.z,
    (dot(world, uSunY) - uPatch.y) / uPatch.w,
    (uDeep.x - dot(world, uSun)) / uDeep.y
  );
}
`;

export const SHADE_VERTEX = `${HEAD}${SPACE}${BOX}${LIT}
void main() {
  vec3 world = inWorld(iAt + spin(iTurn, bodyPoint()), iMore.xy);
  gl_Position = vec4(inShade(world), 1.);
}
`;

export const SHADE_FRAGMENT = `${HEAD}
void main() {}
`;

export const BODY_VERTEX = `${HEAD}${SPACE}${BOX}${LIT}
uniform int uCount;
uniform vec4 uBalls[${MOST_BALLS}];
out vec3 vNormal;
out vec3 vShade;
out vec3 vLook;
out vec3 vLocal;
out vec2 vTile;
out float vOpen;
flat out vec4 vColour;
flat out vec3 vMark;
flat out vec3 vHalf;
void main() {
  vec3 body = bodyPoint();
  vec3 normal = spin(iTurn, aOut);
  vec3 at = iAt + spin(iTurn, body);
  vec3 world = inWorld(at, iMore.xy);
  float open = 1.;
  if (iMore.w < 3.) {
    for (int i = 0; i < uCount; i++) {
      vec3 to = uBalls[i].xyz - world;
      float far = dot(to, to);
      float size = uBalls[i].w;
      float gap = max(far, size * size * .55);
      open *= 1. - clamp(dot(normal, to) / sqrt(gap), 0., 1.) * min(size * size / gap, 1.) * .92;
    }
  }
  int face = int(aFace);
  vec2 flat2 = face == 0 ? body.xy : face == 1 ? vec2(-body.x, body.y)
    : face == 2 ? vec2(-body.z, body.y) : face == 3 ? vec2(body.z, body.y)
    : face == 4 ? vec2(body.x, -body.z) : vec2(body.x, body.z);
  vec2 room = face < 2 ? iHalf.xy : face < 4 ? iHalf.zy : iHalf.xz;
  vTile = flat2 / min(room.x, room.y);
  vHalf = vec3(room / min(room.x, room.y), min(room.x, room.y));
  vLocal = body / iHalf.xyz;
  vNormal = normal;
  vOpen = open;
  vColour = iColour;
  vMark = vec3(iMore.zw, iInk);
  vShade = inShade(world + normal * 1.6) * .5 + .5;
  vLook = -uAhead * FOCUS - at;
  gl_Position = seen(at, iMore.xy);
}
`;

export const BODY_FRAGMENT = `${HEAD}
uniform sampler2D uGlyphs;
uniform sampler2DShadow uShade;
uniform vec3 uSun;
uniform vec3 uKey;
uniform vec3 uSky;
uniform vec3 uFloor;
uniform float uGloss;
uniform float uTexel;
in vec3 vNormal;
in vec3 vShade;
in vec3 vLook;
in vec3 vLocal;
in vec2 vTile;
in float vOpen;
flat in vec4 vColour;
flat in vec3 vMark;
flat in vec3 vHalf;
out vec4 oColour;

float sunlight() {
  float sum = 0.;
  for (int i = 0; i < 12; i++) {
    float r = sqrt((float(i) + .5) / 12.) * 3.2 * uTexel;
    float a = float(i) * 2.39996;
    sum += texture(uShade, vec3(vShade.xy + r * vec2(cos(a), sin(a)), vShade.z));
  }
  return sum / 12.;
}

float lamp(vec3 r, vec3 to, vec3 side, vec2 size, float blur) {
  float ahead = dot(r, to);
  if (ahead <= .02) return 0.;
  vec2 p = abs(vec2(dot(r, side), dot(r, cross(to, side))) / ahead);
  vec2 edge = smoothstep(size + blur, size - blur, p);
  return edge.x * edge.y;
}

vec3 studio(vec3 r) {
  vec3 room = mix(uFloor, uSky, smoothstep(-.5, .8, r.y));
  float top = lamp(r, normalize(vec3(-.25, 1., .15)), vec3(1., 0., 0.), vec2(.85, .5), .22);
  float left = lamp(r, normalize(vec3(-1., .35, .55)), vec3(0., 1., 0.), vec2(.9, .32), .16);
  float right = lamp(r, normalize(vec3(1., .2, .5)), vec3(0., 1., 0.), vec2(1.1, .14), .1);
  return room * .5 + vec3(1.) * (top * 2.4 + left * 1.3 + right * 2.2) * uGloss;
}

vec3 screen(vec3 light) {
  vec3 c = clamp(light, 0., 1.);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
}

void main() {
  float kind = vMark.y;
  if (kind == 1.) {
    vec2 away = vHalf.xy - abs(vTile);
    float thin = 5.5 / 60.;
    float rim = min(away.x, away.y);
    float along = away.x < away.y ? vTile.y : vTile.x;
    float dash = smoothstep(.02, .06, abs(fract(along * 2.5 + .25) - .5) - .16);
    float line = smoothstep(thin + .02, thin - .02, rim) * dash * (gl_FrontFacing ? 1. : .4);
    vec2 cell = vec2(mod(vMark.x, ${ACROSS}.), floor(vMark.x / ${ACROSS}.));
    vec2 spot = ${SPOT};
    float print = !gl_FrontFacing || vMark.x < 0. || any(greaterThan(abs(spot - .5), vec2(.5))) ? 0.
      : texture(uGlyphs, (cell + spot) / vec2(${ACROSS}., ${DOWN}.)).r;
    float seen = max(line, print) * vColour.a;
    if (seen < .01) discard;
    oColour = vec4(screen(vColour.rgb) * seen, seen);
    return;
  }
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vLook);
  vec3 paint = vColour.rgb;
  float gloss = 1.;
  if (kind == 2.) {
    float band = smoothstep(.3, .26, abs(vLocal.y));
    paint = mix(paint, vec3(.93), band);
  } else if (vMark.x >= 0.) {
    vec2 spot = ${SPOT};
    if (all(lessThan(abs(spot - .5), vec2(.5)))) {
      vec2 cell = vec2(mod(vMark.x, ${ACROSS}.), floor(vMark.x / ${ACROSS}.));
      float print = texture(uGlyphs, (cell + spot) / vec2(${ACROSS}., ${DOWN}.)).r;
      paint = mix(paint, vec3(vMark.z), print);
      gloss = 1. - print * .5;
    }
  }
  float sun = max(dot(n, uSun), 0.) * sunlight() * (1. + .16 * vLocal.y);
  float fill = max(dot(n, normalize(vec3(1., .25, .6))), 0.) * .2;
  vec3 open = pow(vec3(vOpen), 1.15 - .65 * paint);
  vec3 round = mix(uFloor, uSky, n.y * .5 + .5) * open;
  vec3 r = reflect(-v, n);
  float facing = max(dot(n, v), 0.);
  float edge = .04 + .5 * pow(1. - facing, 5.);
  vec3 h = normalize(v + uSun);
  float nh = max(dot(n, h), 0.);
  float spread = nh * nh * (.05 - 1.) + 1.;
  float spark = .05 / (3.14159 * spread * spread) * .05 * uGloss;
  vec3 light = paint * (round + uKey * sun + uSky * fill * vOpen) + studio(r) * edge * vOpen * gloss + uKey * spark * sun;
  light = mix(light, vec3(1.), vColour.a);
  oColour = vec4(screen(light), 1.);
}
`;

export const FLOOR_VERTEX = `${HEAD}${SPACE}
layout(location = 0) in vec2 aAt;
layout(location = 1) in vec4 iPlace;
layout(location = 2) in vec4 iShape;
layout(location = 3) in vec2 iMore;
out vec2 vAt;
flat out vec3 vBox;
flat out float vDark;
void main() {
  float reach = iShape.z * 2.6;
  vAt = aAt * (iShape.xy + reach);
  float c = cos(iShape.w);
  float s = sin(iShape.w);
  vec3 at = iPlace.xyz + vec3(vAt.x * c + vAt.y * s, 0., vAt.y * c - vAt.x * s);
  vBox = iShape.xyz;
  vDark = iPlace.w;
  gl_Position = seen(at, iMore);
}
`;

export const FLOOR_FRAGMENT = `${HEAD}
uniform vec3 uTint;
in vec2 vAt;
flat in vec3 vBox;
flat in float vDark;
out vec4 oColour;
vec4 erf(vec4 x) {
  vec4 s = sign(x);
  vec4 a = abs(x);
  x = 1. + (.278393 + (.230389 + .078108 * (a * a)) * a) * a;
  x *= x;
  return s - s / (x * x);
}
void main() {
  vec4 q = vec4(vAt + vBox.xy, vAt - vBox.xy) * (.7071 / vBox.z);
  vec4 i = .5 + .5 * erf(q);
  float dark = (i.x - i.z) * (i.y - i.w) * vDark;
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5;
  dark = clamp(dark + grain / 255., 0., 1.);
  oColour = vec4(uTint * dark, dark);
}
`;
