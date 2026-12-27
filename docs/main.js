// Boots the .NET game (WebGame.cs) and gives it a canvas to draw on, sounds, input and the HTML menu.
// The game draws in a 1280 x 720 layout; this scales it to fit the window (letterboxed), sharp on high-DPI screens.
import { dotnet } from './_framework/dotnet.js';

const VIEW_W = 1280, VIEW_H = 720;
const canvas = document.getElementById('table');
let dpr = 1, scale = 1, offX = 0, offY = 0;

// How sharp the picture is, 1 = the screen's own pixels. Very dense screens (phones) start a little under that, and if
// frames keep coming late it steps down (see the frame loop): fewer pixels to fill, the same game.
let quality = 1;
const MAX_DPR = 2;

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR) * quality;
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  scale = Math.min(innerWidth / VIEW_W, innerHeight / VIEW_H);
  offX = (innerWidth - VIEW_W * scale) / 2;
  offY = (innerHeight - VIEW_H * scale) / 2;
  words.restart();
}

// Headings, buttons and names in Cinzel (Roman capitals: the royal look); the rest in the system font.
const font = (size, bold) => bold ? `700 ${size}px Cinzel, Georgia, "Times New Roman", serif`
  : `400 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
document.fonts?.load('700 20px Cinzel').then(() => words.restart()).catch(() => {});

// ---------------------------------------------------------------- the picture (WebGL)
// The game sends each frame as one mesh of coloured triangles (Gfx.cs); text is triangles too, over a texture that
// each piece of text is painted into once. So a frame is one or two draw calls for the bars, the balls and the players, and a few for
// the hall, whose shapes stay on the graphics card.
const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: false, stencil: false, powerPreference: 'high-performance' })
  || canvas.getContext('webgl', { alpha: false, antialias: true, depth: false, stencil: false });

// The text texture: words side by side in rows, white, coloured as they're drawn.
const words = {
  size: 2048, version: 0, x: 0, y: 0, row: 0, full: false, tex: null,
  pen: document.createElement('canvas').getContext('2d', { willReadFrequently: true }),
  /** Empties it: the game asks for its words again (it watches `version`). */
  restart() { this.version++; this.x = 8; this.y = 0; this.row = 8; this.full = false; },
  measure(s, px, bold) { this.pen.font = font(px, bold); return this.pen.measureText(s).width; },
  /** Paints s; returns [reads how wide, padding, width, height, left, top, right, bottom (in the texture, 0..65535)]. */
  paint(s, px, bold) {
    const pen = this.pen, pad = 2 + Math.ceil(px * 0.12);
    const advance = this.measure(s, px, bold), w = Math.ceil(advance) + pad * 2, h = Math.ceil(px * 1.3) + pad * 2;
    if (w > this.size) return [];
    if (this.x + w > this.size) { this.x = 0; this.y += this.row; this.row = 0; }
    if (this.y + h > this.size) { this.full = true; return []; }   // started again at the next frame
    if (pen.canvas.width < w || pen.canvas.height < h) { pen.canvas.width = Math.max(pen.canvas.width, w); pen.canvas.height = Math.max(pen.canvas.height, h); }
    pen.clearRect(0, 0, w, h);
    pen.font = font(px, bold);
    pen.textBaseline = 'top';
    pen.fillStyle = '#fff';
    pen.fillText(s, pad, pad);
    // Only how solid each pixel is matters.
    const rgba = pen.getImageData(0, 0, w, h).data, a = new Uint8Array(w * h);
    for (let i = 0; i < a.length; i++) a[i] = rgba[i * 4 + 3];
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, this.x, this.y, w, h, gl.ALPHA, gl.UNSIGNED_BYTE, a);
    const k = 65535 / this.size, x = this.x, y = this.y;
    this.x += w + 1;
    this.row = Math.max(this.row, h + 1);
    return [advance, pad, w, h, Math.round(x * k), Math.round(y * k), Math.round((x + w) * k), Math.round((y + h) * k)];
  },
};

let flat = null, solid = null;   // the two programs: flat shapes and text; the hall in 3D
const meshes = {};
// Which vertex layout is in use: remembered by the card where it can (WebGL 2), else set again each time.
function layout(m, set) {
  if (!gl.bindVertexArray) { set(); return; }
  if (!m.vao) { m.vao = gl.createVertexArray(); gl.bindVertexArray(m.vao); set(); } else gl.bindVertexArray(m.vao);
}
function setUpPicture() {
  const shader = (type, text) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const link = (vertex, fragment, attributes, uniforms) => {
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment));
    attributes.forEach((name, i) => gl.bindAttribLocation(program, i, name));
    gl.linkProgram(program);
    const p = { program };
    for (const name of uniforms) p[name] = gl.getUniformLocation(program, name);
    return p;
  };
  flat = link(`
    attribute vec2 pos; attribute vec2 tex; attribute vec4 col;
    uniform vec4 view;                          // scale x y, offset x y
    varying vec2 at; varying lowp vec4 colour;
    void main() { gl_Position = vec4(pos * view.xy + view.zw, 0.0, 1.0); at = tex; colour = vec4(col.rgb * col.a, col.a); }`, `
    precision mediump float;
    uniform sampler2D words;
    varying vec2 at; varying lowp vec4 colour;
    void main() { gl_FragColor = colour * texture2D(words, at).a; }`, ['pos', 'tex', 'col'], ['view']);
  // The baked hall: points in table coordinates (mm), placed here. A corner of a line, strip or disc is moved out from
  // its point on the screen by its width, the same way as Baked.Draw does it for the other apps.
  solid = link(`
    attribute vec3 p; attribute vec3 q;         // the point; a line's other end
    attribute vec4 kind;                        // what it is (KIND in gfx.piece), and its sizes
    attribute vec2 corner; attribute vec4 plane; attribute vec4 col;
    uniform vec4 view; uniform vec3 eye, right, up, ahead; uniform vec3 mid;   // mid: middle of the view x y, focal length
    uniform float pixels;                       // real pixels to a layout pixel
    varying lowp vec4 colour; varying vec4 round;   // where in a disc, its inner edge, its radius in pixels
    const float NEAR = 40.0;
    vec3 seen(vec3 a) { a -= eye; return vec3(dot(a, right), -dot(a, up), dot(a, ahead)); }
    void main() {
      vec3 a = seen(p);
      vec2 out_ = vec2(0.0);
      float fade = 1.0;
      bool hide = dot(plane.xyz, eye) <= plane.w && dot(plane.xyz, plane.xyz) > 0.0;
      round = vec4(0.0, 0.0, -1.0, 1000.0);
      if (kind.x > 0.5 && kind.x < 4.5) {       // a line or a strip
        vec3 b = seen(q);
        float middle = (a.z + b.z) * 0.5, wa = kind.y, wb = kind.z;
        if (a.z < NEAR && b.z < NEAR) hide = true;
        else if (a.z < NEAR) { float t = (NEAR - a.z) / (b.z - a.z); a = mix(a, b, t); wa = mix(wa, wb, t); }
        else if (b.z < NEAR) b = mix(b, a, (NEAR - b.z) / (a.z - b.z));
        vec2 d = b.xy / max(b.z, NEAR) - a.xy / max(a.z, NEAR);
        float len = length(d);
        d = len < 0.01 ? vec2(1.0, 0.0) : d / len;
        vec2 n = vec2(-d.y, d.x);
        float half_;
        if (kind.x < 2.5) {
          float w = kind.y;
          if (kind.x > 1.5) { w = kind.y * mid.z / max(middle, 60.0); if (w < corner.y || middle < 60.0) hide = true; w = clamp(w, kind.z, kind.w); }
          if (w * pixels < 1.0) { fade = max(w * pixels, 0.25); w = 1.0 / pixels; }
          half_ = w * 0.5;
          out_ = n * corner.x * half_;
        } else {
          half_ = wa * 0.5 * mid.z / a.z + 0.5;
          // (Its light: a line along it, a little to one side.)
          out_ = kind.x < 3.5 ? n * corner.x * half_ : n * (corner.y * half_ * 0.45 + corner.x * 0.5);
        }
      } else if (kind.x > 4.5) {                // a disc or a ring
        float r = kind.y * mid.z / max(a.z, NEAR), thick = 0.0;
        if (a.z < 60.0) hide = true;
        if (kind.x < 5.5) { if (r < kind.w) hide = true; r = max(r, kind.z); round.z = -1.0; }
        else { thick = max(1.0, kind.z * mid.z / max(a.z, NEAR)); r += thick * 0.5; round.z = 1.0 - thick / r; }
        float edge = 1.0 + 1.0 / (r * pixels);
        round.xy = corner * edge; round.w = r * pixels;
        out_ = corner * edge * r;
      }
      if (hide) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); colour = vec4(0.0); return; }
      gl_Position = vec4(a.xy * view.xy + ((mid.xy + out_) * view.xy + view.zw) * a.z, a.z - 2.0 * NEAR, a.z);
      float alpha = col.a * fade;
      colour = vec4(col.rgb * alpha, alpha);
    }`, `
    precision highp float;
    varying lowp vec4 colour; varying vec4 round;
    void main() {
      float d = length(round.xy);
      gl_FragColor = colour * clamp((1.0 - d) * round.w + 0.5, 0.0, 1.0) * clamp((d - round.z) * round.w + 0.5, 0.0, 1.0);
    }`, ['p', 'q', 'kind', 'corner', 'plane', 'col'], ['view', 'eye', 'right', 'up', 'ahead', 'mid', 'pixels']);
  for (const name of ['pos', 'tex', 'col', 'tri']) meshes[name] = gl.createBuffer();
  meshes.vao = null;
  hall.clear();
  meshes.set = () => {
    const attribute = (i, name, n, type, norm) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, meshes[name]);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, type, norm, 0, 0);
    };
    attribute(0, 'pos', 2, gl.FLOAT, false);
    attribute(1, 'tex', 2, gl.UNSIGNED_SHORT, true);
    attribute(2, 'col', 4, gl.UNSIGNED_BYTE, true);
    if (!gl.bindVertexArray) for (let i = 3; i < 6; i++) gl.disableVertexAttribArray(i);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, meshes.tri);
  };
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  // The text texture starts clear, but for a solid spot in its corner: what plain colours look at.
  words.tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, words.tex);
  const start = new Uint8Array(words.size * words.size);
  for (let y = 0; y < 4; y++) start.fill(255, y * words.size, y * words.size + 4);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.ALPHA, words.size, words.size, 0, gl.ALPHA, gl.UNSIGNED_BYTE, start);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  words.restart();
}

// The hall's baked pieces on the graphics card, by number: { points, tris, ends: where each of its groups ends in tris }.
const hall = new Map();
const CORNER = 17;   // numbers to a corner: p 3, q 3, kind 4, corner 2, plane 4, colour 1

/** Copies a baked piece (Client/Baked.cs: Shape, 14 numbers each) to the card, as triangles its program can place. */
function buildPiece(id, shapeBytes, ptBytes, triBytes, endBytes) {
  const f = new Float32Array(shapeBytes.buffer), n = new Int32Array(shapeBytes.buffer), pts = new Float32Array(ptBytes.buffer),
    cut = new Uint16Array(triBytes.buffer), groupEnds = new Int32Array(endBytes.buffer), count = n.length / 14;
  // How many corners and triangles it will be.
  let corners = 0, indices = 0;
  for (let s = 0; s < count; s++) {
    const o = s * 14, kind = n[o] & 255;
    if (kind === 0) { corners += n[o + 2]; indices += (n[o + 2] - 2) * 3; }
    else if (kind === 1) { corners += n[o + 2]; indices += n[o + 4]; }
    else { const k = kind === 4 && f[o + 8] > 0 ? 2 : 1; corners += 4 * k; indices += 6 * k; }
  }
  const v = new Float32Array(corners * CORNER), colours = new Uint32Array(v.buffer), tri = corners > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  const ends = new Int32Array(groupEnds.length);
  let c = 0, t = 0, g = 0, o = 0, colour = 0, sided = false;
  const corner = (a, b, k, k1, k2, k3, cx, cy) => {
    const at = c++ * CORNER;
    v[at] = pts[a * 3]; v[at + 1] = pts[a * 3 + 1]; v[at + 2] = pts[a * 3 + 2];
    if (b >= 0) { v[at + 3] = pts[b * 3]; v[at + 4] = pts[b * 3 + 1]; v[at + 5] = pts[b * 3 + 2]; }
    v[at + 6] = k; v[at + 7] = k1; v[at + 8] = k2; v[at + 9] = k3; v[at + 10] = cx; v[at + 11] = cy;
    if (sided) { v[at + 12] = f[o + 10]; v[at + 13] = f[o + 11]; v[at + 14] = f[o + 12]; v[at + 15] = f[o + 13]; }
    colours[at + 16] = colour;
  };
  const quad = () => { const a = c - 4; tri[t++] = a; tri[t++] = a + 1; tri[t++] = a + 2; tri[t++] = a; tri[t++] = a + 2; tri[t++] = a + 3; };
  for (let s = 0; s < count; s++) {
    o = s * 14;
    const kind = n[o] & 255, first = n[o + 1], points = n[o + 2], argb = n[o + 5], A = f[o + 6], B = f[o + 7], C = f[o + 8], D = f[o + 9];
    sided = ((n[o] >> 8) & 255) !== 0;
    colour = ((argb & 0xff00ff00) | ((argb >>> 16) & 255) | ((argb & 255) << 16)) >>> 0;
    const start = c, a = first, b = first + 1;
    if (kind < 2) {
      for (let i = 0; i < points; i++) corner(first + i, -1, 0, 0, 0, 0, 0, 0);
      if (kind === 0) for (let i = 1; i + 1 < points; i++) { tri[t++] = start; tri[t++] = start + i; tri[t++] = start + i + 1; }
      else for (let i = 0; i < n[o + 4]; i++) tri[t++] = start + cut[n[o + 3] + i];
    } else if (kind < 5) {
      // (From the far end the other side is the other way round, so its sign changes.)
      const k = kind === 2 ? 1 : kind === 3 ? 2 : 3, extra = kind === 3 ? C : 0, w1 = kind === 4 ? B : A, x = kind === 4 ? B : B, y = kind === 4 ? A : B;
      corner(a, b, k, A, x, D, 1, extra); corner(b, a, k, w1, y, D, -1, extra); corner(b, a, k, w1, y, D, 1, extra); corner(a, b, k, A, x, D, -1, extra);
      quad();
      if (kind === 4 && C > 0) {
        const base = colour, up = i => Math.min(255, ((base >>> i) & 255) + 70) << i;
        colour = (up(0) | up(8) | up(16) | (Math.floor((base >>> 24) * 0.7) << 24)) >>> 0;
        corner(a, b, 4, A, B, 0, 1, 1); corner(b, a, 4, B, A, 0, -1, -1); corner(b, a, 4, B, A, 0, 1, -1); corner(a, b, 4, A, B, 0, -1, 1);
        quad();
      }
    } else {
      const k = kind === 5 ? 5 : 6;
      corner(a, -1, k, A, B, C, -1, -1); corner(a, -1, k, A, B, C, 1, -1); corner(a, -1, k, A, B, C, 1, 1); corner(a, -1, k, A, B, C, -1, 1);
      quad();
    }
    while (g < ends.length && groupEnds[g] === s + 1) ends[g++] = t;
  }
  let piece = hall.get(id);
  if (!piece) { piece = { points: gl.createBuffer(), tris: gl.createBuffer(), vao: null }; hall.set(id, piece); }
  if (gl.bindVertexArray) gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, piece.points);
  gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, piece.tris);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tri, gl.STATIC_DRAW);
  piece.ends = ends;
  piece.type = corners > 65535 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  piece.bytes = tri.BYTES_PER_ELEMENT;
}
function pieceLayout() {
  gl.bindBuffer(gl.ARRAY_BUFFER, this.points);
  let at = 0;
  [3, 3, 4, 2, 4].forEach((size, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, CORNER * 4, at); at += size * 4; });
  gl.enableVertexAttribArray(5);
  gl.vertexAttribPointer(5, 4, gl.UNSIGNED_BYTE, true, CORNER * 4, at);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.tris);
}

if (gl) {
  setUpPicture();
  // A phone can take the graphics away while the page is in the background, and give them back later.
  canvas.addEventListener('webglcontextlost', e => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', setUpPicture);
} else {
  document.getElementById('loading').textContent = 'This game needs WebGL, which is turned off or missing in this browser.';
  throw new Error('No WebGL');
}
addEventListener('resize', resize);
resize();

// The mesh is copied out of the game's memory into this, then to the graphics card.
let copy = new Uint8Array(1 << 20);
function upload(target, name, bytes) {
  const n = bytes.length;
  if (copy.length < n) copy = new Uint8Array(n * 2);
  const part = copy.subarray(0, n);
  bytes.copyTo(part);
  gl.bindBuffer(target, meshes[name]);
  gl.bufferData(target, part, gl.STREAM_DRAW);
}
let view = [1, 1, 0, 0], pixels = 1;   // from layout pixels to the canvas: scale x y, offset x y

const gfx = {
  /** Clears the canvas; returns how many real pixels a layout pixel is. */
  begin(bg) {
    if (words.full) words.restart();
    const w = canvas.width, h = canvas.height, k = scale * dpr;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, w, h);
    gl.clearColor(((bg >>> 16) & 255) / 255, ((bg >>> 8) & 255) / 255, (bg & 255) / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    view = [2 * k / w, -2 * k / h, 2 * offX * dpr / w - 1, 1 - 2 * offY * dpr / h];
    pixels = k;
    // Nothing outside the 1280 x 720 picture.
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(Math.round(offX * dpr), Math.round(offY * dpr), Math.ceil(VIEW_W * k), Math.ceil(VIEW_H * k));
    return k;
  },
  version: () => words.version,
  mesh(pos, tex, col, tri) {
    gl.useProgram(flat.program);
    gl.uniform4fv(flat.view, view);
    layout(meshes, meshes.set);
    upload(gl.ARRAY_BUFFER, 'pos', pos);
    upload(gl.ARRAY_BUFFER, 'tex', tex);
    upload(gl.ARRAY_BUFFER, 'col', col);
    upload(gl.ELEMENT_ARRAY_BUFFER, 'tri', tri);
    gl.drawElements(gl.TRIANGLES, tri.length / 2, gl.UNSIGNED_SHORT, 0);
  },
  piece: (id, shapes, pts, tris, ends) => buildPiece(id, shapes.slice(), pts.slice(), tris.slice(), ends.slice()),
  /** Draws baked pieces: [number, from group, up to group] each. */
  pieces(which, camera) {
    const w = new Int32Array(which.slice().buffer), c = new Float32Array(camera.slice().buffer);
    gl.useProgram(solid.program);
    gl.uniform4fv(solid.view, view);
    gl.uniform3fv(solid.eye, c.subarray(0, 3)); gl.uniform3fv(solid.right, c.subarray(3, 6)); gl.uniform3fv(solid.up, c.subarray(6, 9));
    gl.uniform3fv(solid.ahead, c.subarray(9, 12)); gl.uniform3fv(solid.mid, c.subarray(12, 15));
    gl.uniform1f(solid.pixels, pixels);
    let last = 0;
    for (let i = 0; i < w.length; i += 3) {
      const p = hall.get(w[i]);
      if (!p) continue;
      if (w[i] !== last) { layout(p, pieceLayout.bind(p)); last = w[i]; }
      const from = w[i + 1] > 0 ? p.ends[w[i + 1] - 1] : 0, to = p.ends[w[i + 2] - 1];
      if (to > from) gl.drawElements(gl.TRIANGLES, to - from, p.type, from * p.bytes);
    }
  },
  text: (s, px, bold) => words.paint(s, px, bold),
  measure: (s, px, bold) => words.measure(s, px, bold),
};

// ---------------------------------------------------------------- sound (Web Audio)
// Browsers only allow sound after the player has clicked or tapped, so decoding waits for that.
let audio = null;
const rawSounds = new Map(), buffers = new Map();
function unlockAudio() {
  if (audio) { if (audio.state === 'suspended') audio.resume(); music.apply(); return; }
  audio = new (window.AudioContext || window.webkitAudioContext)();
  for (const [name, bytes] of rawSounds) decode(name, bytes);
  music.apply();
}
function decode(name, bytes) {
  audio.decodeAudioData(bytes.buffer.slice(0)).then(b => {
    buffers.set(name, b);
    // A loop asked for before it could play (the music, before the first click): start it now.
    if (wanted.has(name)) sounds.loop(name, wanted.get(name));
  }).catch(() => {});
}
const wanted = new Map();   // each loop's volume as last asked for
const sounds = {
  load(name, view) {
    const bytes = view.slice(); // copy now: the view is only valid during this call
    rawSounds.set(name, bytes);
    if (audio) decode(name, bytes);
  },
  play(name, volume, rate) {
    const b = buffers.get(name);
    if (!audio || !b || volume <= 0.01) return;
    const src = audio.createBufferSource();
    src.buffer = b;
    src.playbackRate.value = rate;
    const gain = audio.createGain();
    gain.gain.value = volume * 0.8;
    src.connect(gain).connect(audio.destination);
    src.start();
  },
  // Rolling, the room and the music: one looping copy each, its volume eased to `volume` (0 stops it).
  loop(name, volume) {
    wanted.set(name, volume);
    const b = buffers.get(name);
    if (!audio || !b) return;
    let l = loops.get(name);
    if (volume <= 0.001) {
      if (l) { l.gain.gain.setTargetAtTime(0, audio.currentTime, 0.05); l.src.stop(audio.currentTime + 0.3); loops.delete(name); }
      return;
    }
    if (!l) {
      const src = audio.createBufferSource();
      src.buffer = b;
      src.loop = true;
      const gain = audio.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(audio.destination);
      src.start();
      l = { src, gain };
      loops.set(name, l);
    }
    l.gain.gain.setTargetAtTime(volume * 0.8, audio.currentTime, 0.05);
  },
};
const loops = new Map();

// The arena's songs: the .mp3s in arenas/<City>/music/ (listed in arenas/music.txt by scripts/build-web.sh), one
// after another from a random one, streamed through an <audio> element into Web Audio (so its volume works on
// phones too). An arena with no songs plays Sukkur's. Only the songs of the arena on show are downloaded.
const music = {
  list: null, at: -1, el: null, gain: null, vol: 0,
  async init(folder) {
    try {
      const text = await (await fetch('arenas/music.txt', { cache: 'no-cache' })).text();
      const all = text.split('\n').map(s => s.trim()).filter(Boolean);
      let mine = all.filter(p => p.startsWith(folder + '/'));
      if (!mine.length) mine = all.filter(p => p.startsWith('Sukkur/'));
      this.list = mine;
      this.at = Math.floor(Math.random() * mine.length) - 1;
    } catch { this.list = []; }
    this.apply();
  },
  next() {
    this.at = (this.at + 1) % this.list.length;
    this.el.src = 'arenas/' + this.list[this.at].split('/').map(encodeURIComponent).join('/');
    this.el.loop = this.list.length === 1;
  },
  set(v) { this.vol = v; this.apply(); },
  apply() {
    if (!audio || !this.list || !this.list.length) return;   // before the first touch, or no songs
    if (!this.el) {
      this.el = new Audio();
      this.el.preload = 'auto';
      this.el.addEventListener('ended', () => { this.next(); this.apply(); });
      this.el.addEventListener('error', () => { if (this.list.length > 1) { this.next(); this.apply(); } });
      this.gain = audio.createGain();
      audio.createMediaElementSource(this.el).connect(this.gain).connect(audio.destination);
      this.next();
    }
    this.gain.gain.setTargetAtTime(this.vol * 0.8, audio.currentTime, 0.1);
    if (this.vol <= 0.001) { if (!this.el.paused) this.el.pause(); return; }
    if (this.el.paused) this.el.play().catch(() => {});
  },
};
sounds.music = v => music.set(v);

// ---------------------------------------------------------------- menu
const menu = document.getElementById('menu');
const form = document.getElementById('menu-form');
const message = document.getElementById('message');
const nameBox = document.getElementById('name');
const serverBox = document.getElementById('server');
const codeBox = document.getElementById('code');
const levelBox = document.getElementById('level');
let menuOpen = true;

const levelsPanel = document.getElementById('levels');
const ui = {
  showMenu(text) {
    menuOpen = true;
    levelsPanel.classList.add('hidden');
    menu.classList.remove('hidden');
    message.classList.remove('busy');
    message.textContent = text || '';
    for (const b of form.querySelectorAll('button')) b.disabled = false;
  },
  hideMenu() {
    menuOpen = false;
    menu.classList.add('hidden');
    levelsPanel.classList.add('hidden');
  },
  showLevels() { showLevels(); },
};

// ---------------------------------------------------------------- challenges: the level picker
const PROGRESS = 'snooker.progress';
function stars() { return (localStorage.getItem(PROGRESS) || '').split(',').map(n => Math.max(0, Math.min(3, Number(n) || 0))); }
function showLevels() {
  menuOpen = true;
  menu.classList.add('hidden');
  levelsPanel.classList.remove('hidden');
  const grid = document.getElementById('level-grid');
  grid.textContent = '';
  const got = stars();
  let total = 0;
  const levels = JSON.parse(game.ChallengeList());
  for (const lv of levels) {
    const s = got[lv.n - 1] || 0;
    total += s;
    const open = lv.n === 1 || (got[lv.n - 2] || 0) > 0;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'level' + (open ? '' : ' locked') + (s > 0 ? ' done' : '');
    b.disabled = !open;
    const head = document.createElement('span'); head.className = 'lv-head';
    head.textContent = `${lv.n}  ${lv.title}`;
    const goal = document.createElement('span'); goal.className = 'lv-goal';
    goal.textContent = open ? lv.goal : `Pass level ${lv.n - 1} to open.`;
    const st = document.createElement('span'); st.className = 'lv-stars';
    st.textContent = '★'.repeat(s) + '☆'.repeat(3 - s);
    b.append(head, goal, st);
    b.addEventListener('click', () => start('solo', lv.n));
    grid.append(b);
  }
  document.getElementById('levels-sub').textContent =
    `Pass a level to open the next. Fewer shots win more stars.  ${total} / ${levels.length * 3} stars`;
}
document.getElementById('open-levels').addEventListener('click', () => {
  if (!nameBox.value.trim()) { message.textContent = 'Type your name first.'; nameBox.focus(); return; }
  localStorage.setItem('snooker.name', nameBox.value.trim());
  showLevels();
});
document.getElementById('levels-back').addEventListener('click', () => ui.showMenu(''));

// ---------------------------------------------------------------- start .NET
const { setModuleImports, getAssemblyExports, getConfig, runMain } = await dotnet.create();
// ---------------------------------------------------------------- full screen
// A browser only goes full screen straight from a click or tap, so the button on the table (drawn by the game,
// at FULL_BUTTON in the 1280 x 720 layout) and the one on the menu are handled here.
const root = document.documentElement;
const canFullscreen = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
function enterFullscreen() {
  if (!canFullscreen() || isFullscreen()) return;
  const go = root.requestFullscreen || root.webkitRequestFullscreen;
  const p = go && go.call(root, { navigationUI: 'hide' });
  // On a phone, turn the game sideways too where the browser allows it (Chrome on Android does).
  const landscape = () => { try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch { } };
  if (p && p.then) p.then(landscape, () => {}); else landscape();
}
function toggleFullscreen() {
  if (isFullscreen()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else enterFullscreen();
}
const FULL_BUTTON = { x: 10, y: 644, w: 82, h: 26 };

setModuleImports('main.js', { gfx, audio: sounds, ui, page: {
  isHttps: () => location.protocol === 'https:', canFullscreen, isFullscreen,
  pointerLocked: () => document.pointerLockElement === canvas,
  loadProgress: () => localStorage.getItem(PROGRESS) || '',
  saveProgress: text => localStorage.setItem(PROGRESS, text),
} });
const exports = await getAssemblyExports(getConfig().mainAssemblyName);
const game = exports.WebClient.WebGame;
await runMain();

document.getElementById('title').textContent = game.GameName().toUpperCase();
// The hall: ?arena=lahore picks another (Client/Arenas), for its look and its music.
music.init(game.SetArena(new URLSearchParams(location.search).get('arena') || ''));
nameBox.value = localStorage.getItem('snooker.name') || '';
// Opened from this computer (Run: web client (local)): play against the local server unless told otherwise.
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const savedServer = localStorage.getItem(isLocal ? 'snooker.server.local' : 'snooker.server');
serverBox.value = savedServer || (isLocal ? game.LocalServer() : game.DefaultServer());
levelBox.value = localStorage.getItem('snooker.level') || '1';
document.getElementById('loading').classList.add('hidden');
ui.showMenu('');
// The first touch or key anywhere (the menu too) lets sound start, so the music plays over the menu.
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, unlockAudio, { capture: true });

async function start(kind, soloLevel) {
  unlockAudio();
  // Browsers only allow full screen straight after a click or tap, so it happens here, as the game starts.
  if (autoFull && autoFull.checked) enterFullscreen();
  if (kind === 'join' && codeBox.value.trim().length !== 4) { message.textContent = 'Codes have 4 letters.'; return; }
  localStorage.setItem('snooker.name', nameBox.value.trim());
  localStorage.setItem(isLocal ? 'snooker.server.local' : 'snooker.server', serverBox.value.trim());
  localStorage.setItem('snooker.level', levelBox.value);
  for (const b of form.querySelectorAll('button')) b.disabled = true;
  message.classList.add('busy');
  message.textContent = 'Connecting…';
  const code = kind === 'join' ? codeBox.value.trim() : kind === 'private' ? 'NEW' : '';
  const level = kind === 'solo' ? soloLevel : Number(levelBox.value);
  const error = await game.Start(kind === 'join' ? 'private' : kind, nameBox.value, level, code, serverBox.value);
  if (error) ui.showMenu(error);
}
form.addEventListener('submit', e => { e.preventDefault(); start('quick'); });
const fullLink = document.getElementById('fullscreen');
const autoFull = document.getElementById('autofull');
if (canFullscreen()) {
  fullLink.addEventListener('click', e => { e.preventDefault(); toggleFullscreen(); });
  autoFull.checked = localStorage.getItem('snooker.autofull') !== 'no';
  autoFull.addEventListener('change', () => localStorage.setItem('snooker.autofull', autoFull.checked ? 'yes' : 'no'));
} else {
  fullLink.remove();
  autoFull.closest('label').remove();
}
for (const b of form.querySelectorAll('button[type=button][data-kind]')) b.addEventListener('click', () => start(b.dataset.kind));

// ---------------------------------------------------------------- input
const toView = e => [(e.clientX - offX) / scale, (e.clientY - offY) / scale];
// With the mouse captured (pointer lock) the pointer doesn't move: keep a virtual one from the movement instead.
let lockX = 0, lockY = 0;
function pointer(kind, e) {
  if (menuOpen) return;
  let [x, y] = toView(e);
  if (document.pointerLockElement === canvas) {
    lockX += (e.movementX || 0) / scale;
    lockY += (e.movementY || 0) / scale;
    [x, y] = [lockX, lockY];
  }
  game.Pointer(kind, e.pointerId, x, y, e.button, e.pointerType === 'touch', e.shiftKey);
}
canvas.addEventListener('pointerdown', e => {
  unlockAudio();
  if (!menuOpen && canFullscreen() && game.AtTable()) {
    const [x, y] = toView(e);
    const b = FULL_BUTTON;
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) { toggleFullscreen(); e.preventDefault(); return; }
  }
  if (!menuOpen && e.pointerType === 'mouse' && document.pointerLockElement !== canvas) {
    const [x, y] = toView(e);
    if (game.LockOnClick(x, y) && canvas.requestPointerLock) {
      lockX = x; lockY = y;
      const p = canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    }
  }
  // (Not while the mouse is captured: browsers refuse that with an error, and the press was lost.)
  if (document.pointerLockElement !== canvas) try { canvas.setPointerCapture(e.pointerId); } catch { }
  pointer(0, e);
  e.preventDefault();
});
document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== canvas) game.PointerLockLost(); });
canvas.addEventListener('pointermove', e => pointer(1, e));
canvas.addEventListener('pointerup', e => pointer(2, e));
canvas.addEventListener('pointercancel', e => pointer(3, e));
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => { if (!menuOpen) { game.Wheel(e.deltaY); e.preventDefault(); } }, { passive: false });
addEventListener('keydown', e => {
  if (menuOpen) return;
  game.Key(e.key, true);
  if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault();
});
addEventListener('keyup', e => { if (!menuOpen) game.Key(e.key, false); });

// ---------------------------------------------------------------- the frame loop
let last = performance.now();
// Keeping up: when frames keep coming late although the game's own work is quick, it's the filling of pixels that takes
// the time, so the picture is made a step less sharp. If that doesn't help (a screen that only runs at 30, a phone
// saving its battery), it goes back and stays.
const pace = { frames: 0, time: 0, work: 0, before: 0, settled: false };
function keepPace(gap, work) {
  if (pace.settled || document.hidden) return;
  if (gap > 250) { pace.frames = pace.time = pace.work = 0; return; }   // came back from another tab
  pace.frames++; pace.time += gap; pace.work += work;
  if (pace.frames < 120) return;
  const average = pace.time / pace.frames, busy = pace.work / pace.frames;
  pace.frames = pace.time = pace.work = 0;
  if (pace.before && average > pace.before * 0.9) { quality = Math.min(1, quality + 0.15); pace.settled = true; resize(); return; }
  if (average < 22 || busy > average * 0.6) { pace.before = 0; return; }
  if (quality < 0.65) { pace.settled = true; return; }
  pace.before = average;
  quality -= 0.15;
  resize();
}
function frame(now) {
  const gap = now - last, dt = Math.min(0.1, gap / 1000), start = performance.now();
  last = now;
  if (!gl.isContextLost()) game.Frame(dt);
  if (document.pointerLockElement === canvas && !game.WantsPointerLock()) document.exitPointerLock();
  keepPace(gap, performance.now() - start);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
