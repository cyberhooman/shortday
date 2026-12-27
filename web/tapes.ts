/**
 * Draws the measuring tapes: one shader, no library. Every tape is a curved
 * strip of steel seen a little from the front, so its light and its shadow can
 * be worked out per pixel. The picture is only drawn again when something moves.
 */

export interface Tape {
  /** Where the zero mark is, in CSS pixels. */
  zero: number;
  /** Middle of the tape. */
  y: number;
  /** Where the hook is now. */
  end: number;
  /** Where the hook would be if the code was right. */
  meant: number;
  /** How strongly the tape is still swinging, 0 when it is at rest. */
  swing: number;
}

/** Draws the print of one tape. The width is its length at 5 seconds, from the zero mark to the end. */
export type Print = (pen: CanvasRenderingContext2D, index: number, width: number, height: number) => void;

export const MAX_TAPES = 4;
/** Width of the hook, as a share of the tape. */
export const HOOK = 0.27;

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID % 2 * 4 - 1, gl_VertexID / 2 * 4 - 1);
  gl_Position = vec4(p, 0, 1);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
uniform vec2 size;
uniform float ratio, thick, light, count, unit;  // unit: how long the longest tape is meant to be
uniform vec4 tape[${MAX_TAPES}];   // zero, y, end, meant
uniform float swing[${MAX_TAPES}];
uniform sampler2D ink;

const float HOOK = ${HOOK};
const float TILT = .42;                       // how much of the front the viewer sees
const vec3 SUN = normalize(vec3(-.5, -.62, 1.));

float box(vec2 p, vec2 lo, vec2 hi, float soft) {
  vec2 a = smoothstep(lo - soft, lo + soft, p) * (1. - smoothstep(hi - soft, hi + soft, p));
  return a.x * a.y;
}
float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

/** A window and a lamp in a dark room, as polished steel would show them. */
float room(vec3 r) {
  vec2 q = r.xy / max(r.z, .15);
  float window = box(q, vec2(-1.5 + light, -1.45), vec2(.35 + light, -.3), .16);
  float lamp = box(q, vec2(.75 + light, -.9), vec2(1.25 + light, .9), .12);
  return window + .55 * lamp;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * ratio - gl_FragCoord.y) / ratio;
  vec4 c = vec4(0);                            // see-through ground, only its shadows are drawn
  float px = 1. / ratio;

  for (int i = 0; i < ${MAX_TAPES}; i++) {
    if (float(i) >= count) break;
    vec4 t = tape[i];
    float half_ = thick * .5;
    // The bed the tape has left: a flat print in the ground.
    float bed = box(p, vec2(t.z - 4., t.y - half_), vec2(t.w, t.y + half_), .6);
    if (t.w - t.z > 1.) {
      float rim = bed - box(p - vec2(0, 5), vec2(t.z - 4., t.y - half_), vec2(t.w - 1., t.y + half_ + 9.), 5.);
      float dark = bed * .13 + max(rim, 0.) * .22;
      c = mix(c, vec4(0, 0, 0, 1), dark * (1. - c.a));
    }
  }
  for (int i = 0; i < ${MAX_TAPES}; i++) {
    if (float(i) >= count) break;
    vec4 t = tape[i];
    float hookWide = thick * HOOK, half_ = thick * .5, bowl = thick * .17;
    float along = p.x / max(t.z, 1.);
    // It comes in high from the left, hangs a little and rests on its hook.
    float h = 5. + thick * (.42 * exp(-max(p.x, 0.) / 210.) + .05 * sin(along * 6.283)) + swing[i] * sin(along * 7.) * thick * .3 * (1. - along * .6);
    float slope = -thick * .42 / 210. * exp(-max(p.x, 0.) / 210.) + swing[i] * cos(along * 7.) * 7. / max(t.z, 1.) * thick * .3;

    // Shadows: a wide soft one that runs away from the light, and a dark one where it nearly touches.
    float lift = h + bowl;
    vec2 off = vec2(.5, .62) * lift;
    float s = box(p - off, vec2(-200., t.y - half_), vec2(t.z + 3., t.y + half_), 3. + lift * .55) * .42;
    s = max(s, box(p - vec2(2, 5), vec2(-200., t.y - half_), vec2(t.z + 3., t.y + half_), 3.) * .38);
    c = vec4(c.rgb * (1. - s), c.a + s * (1. - c.a));

    // Which point of the curved strip is under this pixel?
    float k = bowl / (half_ * half_), b = TILT * k, d = p.y - t.y + TILT * h;
    float q = (1. - sqrt(max(1. - 4. * b * d, 0.))) / (2. * b);
    float hook = smoothstep(t.z - hookWide - px, t.z - hookWide, p.x);
    float reach = half_ + hook * 1.5;
    float on = (1. - smoothstep(reach - px, reach + px, abs(q))) * (1. - smoothstep(t.z, t.z + px * 1.5, p.x));

    vec3 n = normalize(vec3(-slope, -2. * k * q, 1.));
    vec3 view = normalize(vec3((p.x - size.x * .5) / size.x * -.55, TILT, 1.));
    vec3 r = reflect(-view, n);
    float sun = max(dot(n, SUN), 0.);

    // Yellow enamel with black print.
    float u = clamp((p.x - t.x) / max(t.z - t.x, 1.), 0., 1.);
    float row = (float(i) + clamp((q + half_) / thick, .004, .996)) / ${MAX_TAPES}.;
    float print = texture(ink, vec2(u * (t.w - t.x) / unit, row)).a * step(t.x - .5, p.x);
    vec3 paint = mix(vec3(1., .79, .035), vec3(.075, .06, .045), print);
    vec3 col = paint * mix(vec3(.80, .70, .5), vec3(1.07), smoothstep(.42, .96, sun)) + vec3(1., .96, .86) * room(r) * mix(.27, .12, print);
    col *= 1. - .22 * smoothstep(.55, 1., q / half_);                          // the near lip turns away from the light
    col += .35 * smoothstep(half_ - 2.2, half_ - .8, abs(q)) * (q < 0. ? .25 : 1.) * vec3(1., .93, .7);

    // The steel hook, folded over the end and held by two rivets.
    if (hook > 0.) {
      vec2 e = vec2(t.z - p.x, abs(q));
      float side = min(hookWide - e.x, reach - e.y);
      vec3 m = normalize(n + vec3(-1., 0, 0) * (1. - smoothstep(0., 2.5, side)) * .7);
      vec2 g = vec2(p.x - (t.z - hookWide * .55), e.y - half_ * .45) / (thick * .07);
      float rivet = 1. - smoothstep(.92, 1.05, length(g));
      m = normalize(mix(m, vec3(g * vec2(1., sign(q)) * .9, 1.), rivet));
      vec3 back = reflect(-view, m);
      float shine = room(back);
      vec3 steel = vec3(.50, .52, .54) * (.45 + .5 * max(dot(m, SUN), 0.)) + vec3(.9, .93, .96) * shine * .6;
      steel *= 1. - .45 * (smoothstep(1.45, 1.05, length(g)) - rivet);
      steel += .3 * smoothstep(5., 3., e.x);                                   // the bent edge catches light
      col = mix(col, steel, hook);
    }
    // The shadow the hook throws on the tape.
    col *= 1. - .3 * (1. - hook) * smoothstep(t.z - hookWide - 7., t.z - hookWide, p.x);
    c = mix(c, vec4(col, 1.), on);

    // The lip that goes down to the ground behind the end.
    float top = t.y - half_ - TILT * (h + bowl), foot = t.y + half_ + 3.;
    float lip = box(p, vec2(t.z, top), vec2(t.z + 4.5, foot), .5);
    c = mix(c, vec4(vec3(.80, .82, .84) * (1.06 - .62 * (p.y - top) / (foot - top)), 1.), lip);
  }
  c.rgb += (noise(gl_FragCoord.xy) - .5) * .025 * c.a;
  color = c;                                   // colour already times alpha: shadows are black
}`;

export class Tapes {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly at: Record<string, WebGLUniformLocation | null> = {};
  private readonly pen: CanvasRenderingContext2D;

  /** Gives nothing when the browser cannot do it. The page then shows plain bars. */
  static on(canvas: HTMLCanvasElement): Tapes | undefined {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
    return gl ? new Tapes(canvas, gl) : undefined;
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "shader");
    gl.useProgram(program);
    for (const name of ["size", "ratio", "thick", "light", "count", "unit", "tape", "swing"]) this.at[name] = gl.getUniformLocation(program, name);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.pen = document.createElement("canvas").getContext("2d")!;
  }

  private get ratio(): number {
    return Math.min(Math.max(window.devicePixelRatio, 1.25), 2);
  }

  /** Prints the marks and the numbers. Needed again after a new contract or a new window size. */
  print(lengths: number[], thick: number, print: Print): void {
    const { gl, pen, ratio } = this;
    const sheet = pen.canvas;
    sheet.width = Math.round(Math.max(...lengths) * ratio);
    sheet.height = Math.round(thick * ratio) * MAX_TAPES;
    lengths.slice(0, MAX_TAPES).forEach((length, i) => {
      pen.setTransform(ratio, 0, 0, ratio, 0, (i * sheet.height) / MAX_TAPES);
      print(pen, i, length, thick);
    });
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** `light` moves the reflections, from -1 to 1. `detail` below 1 is coarser and faster. */
  draw(tapes: Tape[], thick: number, light: number, detail: number): void {
    const { gl, canvas, at } = this;
    const ratio = this.ratio * detail;
    const [w, h] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    gl.viewport(0, 0, w, h);
    const four = new Float32Array(4 * MAX_TAPES);
    const swing = new Float32Array(MAX_TAPES);
    tapes.slice(0, MAX_TAPES).forEach((t, i) => {
      four.set([t.zero, t.y, t.end, t.meant], 4 * i);
      swing[i] = t.swing;
    });
    gl.uniform2f(at.size!, canvas.clientWidth, h / ratio);
    gl.uniform1f(at.ratio!, ratio);
    gl.uniform1f(at.thick!, thick);
    gl.uniform1f(at.light!, light * 0.8);
    gl.uniform1f(at.count!, tapes.length);
    gl.uniform1f(at.unit!, Math.max(1, ...tapes.map((t) => t.meant - t.zero)));
    gl.uniform4fv(at.tape!, four);
    gl.uniform1fv(at.swing!, swing);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
