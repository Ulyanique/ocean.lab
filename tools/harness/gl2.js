/* ══════════════════════════════════════════════════════════════════════
   HARNESS GL2 — a fake WebGL2 context just good enough for three r180
   to boot and render the whole app headlessly under node.

   No GPU: programs never "compile", draw calls are recorded, uniform
   setters log their values. What this buys us:
     • full app boot + N frames with zero JS exceptions = wiring OK;
     • program → source tracking (which pass draws which shader);
     • uniform log (assert uCloudMode, uSteps, … after frames);
     • draw-call census per pass (cloud backend switching, etc.).

   Gotchas baked in (learned the hard way):
     • create* must return plain objects — three uses them as WeakMap
       keys (primitives throw);
     • ACTIVE_UNIFORMS/ACTIVE_ATTRIBUTES report 0 — three then binds
       nothing, so no GL validation is needed; uniform VALUES are read
       by the harness from the JS-side `pass.u` objects instead.
   ══════════════════════════════════════════════════════════════════════ */
const C = {
  NO_ERROR: 0, INVALID_ENUM: 1280, INVALID_VALUE: 1281, INVALID_OPERATION: 1282,
  OUT_OF_MEMORY: 1285, INVALID_FRAMEBUFFER_OPERATION: 1286,
  VERSION: 7936, VENDOR: 7937, RENDERER: 7938, SHADING_LANGUAGE_VERSION: 35724,
  MAX_TEXTURE_SIZE: 34046, MAX_RENDERBUFFER_SIZE: 34045, MAX_VIEWPORT_DIMS: 2978,
  MAX_TEXTURE_IMAGE_UNITS: 35660, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 35660,
  MAX_COMBINED_TEXTURE_IMAGE_UNITS: 35657, MAX_VERTEX_ATTRIBS: 34921,
  MAX_VERTEX_UNIFORM_VECTORS: 36391, MAX_VARYING_VECTORS: 37338,
  MAX_FRAGMENT_UNIFORM_VECTORS: 36390, MAX_CUBE_MAP_TEXTURE_SIZE: 34076,
  MAX_COLOR_ATTACHMENTS: 36063, ALIASED_POINT_SIZE_RANGE: 2976, ALIASED_LINE_WIDTH_RANGE: 2975,
  RED_BITS: 34036, GREEN_BITS: 34037, BLUE_BITS: 34038, ALPHA_BITS: 34039,
  DEPTH_BITS: 34041, STENCIL_BITS: 34042,
  ARRAY_BUFFER: 34962, ELEMENT_ARRAY_BUFFER: 34963, UNIFORM_BUFFER: 35346,
  STATIC_DRAW: 35044, DYNAMIC_DRAW: 35048, STREAM_DRAW: 35046,
  BUFFER_SIZE: 34660, BUFFER_USAGE: 34661,
  TEXTURE_2D: 3553, TEXTURE_CUBE_MAP: 34067, TEXTURE_3D: 32879,
  TEXTURE0: 33984, TEXTURE2D: 3553,
  FRAMEBUFFER: 36160, RENDERBUFFER: 36161,
  FRAMEBUFFER_COMPLETE: 36048, FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 36054,
  COLOR_ATTACHMENT0: 36064, DEPTH_ATTACHMENT: 36096, STENCIL_ATTACHMENT: 36097,
  DEPTH24_STENCIL8: 35056, RGBA8: 36248, RGBA16F: 34842, RGBA32F: 34836,
  RGBA: 6408, RGB: 6407, DEPTH_COMPONENT: 6402, DEPTH_COMPONENT24: 33190,
  HALF_FLOAT: 5131, FLOAT: 5126, UNSIGNED_BYTE: 5121,
  NEAREST: 9728, LINEAR: 9729, NEAREST_MIPMAP_LINEAR: 9987, LINEAR_MIPMAP_LINEAR: 9989,
  REPEAT: 10497, CLAMP_TO_EDGE: 33071, MIRRORED_REPEAT: 33648,
  CW: 2304, CCW: 2305, FRONT: 1028, BACK: 1029, FRONT_AND_BACK: 1032,
  POINT: 0, LINE: 1, TRIANGLES: 4, LINES: 3,
  ENABLE: 0, DISABLE: 0,
  DEPTH_TEST: 2929, BLEND: 3042, CULL_FACE: 2884, SCISSOR_TEST: 3089,
  DITHER: 3008, STENCIL_TEST: 2960, POLYGON_OFFSET_FILL: 32823, SAMPLE_ALPHA_TO_COVERAGE: 32926,
  LESS: 513, LEQUAL: 515, EQUAL: 512, GREATER: 514, GEQUAL: 518, NOTEQUAL: 517, ALWAYS: 519, NEVER: 516,
  SRC_ALPHA: 770, ONE_MINUS_SRC_ALPHA: 779, ONE: 1, ZERO: 0,
  FUNC_ADD: 32774, FUNC_SUBTRACT: 32778, FUNC_REVERSE_SUBTRACT: 32779,
  GLSL3: 0,
  BYTE: 5120, UNSIGNED_SHORT: 5123,
  QUERY_RESULT: 33776, QUERY_RESULT_AVAILABLE: 33778,
  TIMEOUT_IGNORED: -1,
  PIXEL_PACK_BUFFER: 35051,
  MAX_RENDERBUFFER_SIZE_EXT: 34045,
  VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35632,
  COMPILE_STATUS: 35713, LINK_STATUS: 35714,
  HIGH_FLOAT: 36327, HIGH_INT: 36331,
  UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446,
  FLOAT32: 5126, FLOAT16_VENDOR: 36193,
  TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240,
  TEXTURE_WRAP_S: 10242, TEXTURE_WRAP_T: 10243,
  COLOR_BUFFER_BIT: 16384, DEPTH_BUFFER_BIT: 256, STENCIL_BUFFER_BIT: 1024,
};

export function makeGL(opts = {}){
  const gl = {};
  Object.assign(gl, C);            // three reads constants off the context (gl.VERSION, …)
  gl.draws = [];        // {program, mode, count, n}
  gl.uniformLog = {};   // name → last value (per program scope, flat: last-writer-wins per name)
  gl.texImages = [];    // {target, w, h, size, format, type}
  gl.reads = 0;
  gl.__progSeq = 0;
  gl.__uniformScope = null;
  const cur = { buffer: {}, texture: {}, fbo: null, vao: null, program: null, bufferTarget: 0 };

  const strParams = {
    [C.VERSION]: 'WebGL 2.0 (harness)',
    [C.VENDOR]: 'harness',
    [C.RENDERER]: 'harness-gl2',
    [C.SHADING_LANGUAGE_VERSION]: 'WebGL GLSL ES 3.00 (harness)',
  };
  const numParams = {
    [C.MAX_TEXTURE_SIZE]: 16384, [C.MAX_RENDERBUFFER_SIZE]: 16384,
    [C.MAX_VIEWPORT_DIMS]: [16384, 16384],
    [C.MAX_TEXTURE_IMAGE_UNITS]: 32, [C.MAX_VERTEX_TEXTURE_IMAGE_UNITS]: 32,
    [C.MAX_COMBINED_TEXTURE_IMAGE_UNITS]: 64,
    [C.MAX_VERTEX_ATTRIBS]: 16, [C.MAX_VERTEX_UNIFORM_VECTORS]: 256,
    [C.MAX_VARYING_VECTORS]: 32, [C.MAX_FRAGMENT_UNIFORM_VECTORS]: 224,
    [C.MAX_CUBE_MAP_TEXTURE_SIZE]: 16384, [C.MAX_COLOR_ATTACHMENTS]: 8,
    [C.ALIASED_POINT_SIZE_RANGE]: [1, 1024], [C.ALIASED_LINE_WIDTH_RANGE]: [1, 1],
    [C.RED_BITS]: 8, [C.GREEN_BITS]: 8, [C.BLUE_BITS]: 8, [C.ALPHA_BITS]: 8,
    [C.DEPTH_BITS]: 24, [C.STENCIL_BITS]: 8,
  };

  /* ── parameters ──────────────────────────────────────────────────── */
  gl.getParameter = p =>
    strParams[p] !== undefined ? strParams[p] :
    numParams[p] !== undefined ? numParams[p] : 0;

  /* ── objects ─────────────────────────────────────────────────────── */
  gl.createShader = type => ({ __kind: 'shader', type, source: '' });
  gl.shaderSource = (sh, src) => { sh.source = src; };
  gl.compileShader = () => {};
  gl.getShaderParameter = (sh, p) => (p === C.COMPILE_STATUS ? true : 0);
  gl.getShaderInfoLog = () => opts.shaderInfoLog || '';
  gl.deleteShader = () => {};
  gl.getShaderSource = sh => sh.source || '';

  gl.createProgram = () => ({ __kind: 'program', id: ++gl.__progSeq, vs: '', fs: '', attached: [] });
  gl.attachShader = (p, sh) => p.attached.push(sh);
  gl.linkProgram = p => {
    for (const sh of p.attached) p[sh.type === C.VERTEX_SHADER ? 'vs' : 'fs'] = sh.source;
  };
  gl.useProgram = p => { cur.program = p; gl.__uniformScope = p; };
  gl.deleteProgram = () => {};
  gl.getProgramParameter = (p, q) => {
    if (q === C.LINK_STATUS) return true;
    if (q === C.COMPILE_STATUS) return true;
    if (q === C.ACTIVE_ATTRIBUTES) return 0;
    if (q === C.ACTIVE_UNIFORMS) return 0;
    if (q === C.ACTIVE_UNIFORM_BLOCKS) return 0;
    return 0;
  };
  gl.getProgramInfoLog = () => opts.programInfoLog || '';
  gl.getActiveAttrib = () => null;
  gl.getActiveUniform = () => null;
  gl.getActiveUniformBlock = () => null;
  gl.getUniformBlockIndex = () => -1;
  gl.getUniformLocation = (p, name) => ({ __loc: 1, name, prog: p });
  gl.getAttribLocation = (p, name) => ({ __loc: 1, name, prog: p });
  gl.bindAttribLocation = () => {};
  gl.getProgramResourceName = () => null;

  /* ── buffers ─────────────────────────────────────────────────────── */
  gl.createBuffer = () => ({ __kind: 'buffer', bytes: 0 });
  gl.bindBuffer = (t, b) => { gl.__curBuffer = { t, b }; };
  gl.bufferData = (t, data, usage) => {
    const b = gl.__curBuffer && gl.__curBuffer.b;
    if (b) b.bytes = typeof data === 'number' ? data : (data && data.byteLength) || 0;
    if (opts.trackBuffers) opts.trackBuffers.push({ t, bytes: b && b.bytes });
  };
  gl.bufferSubData = () => {};
  gl.getBufferParameter = (b, p) => (p === C.BUFFER_SIZE ? (b.bytes || 0) : 0);
  gl.deleteBuffer = () => {};

  /* ── textures ────────────────────────────────────────────────────── */
  gl.createTexture = () => ({ __kind: 'texture', w: 0, h: 0, size: 0 });
  gl.bindTexture = (t, x) => { gl.__curTex = { t, x }; };
  gl.texImage2D = (...args) => {
    const { t, x } = gl.__curTex || {};
    let w = 0, h = 0, size = 0;
    if (args.length === 6){ w = args[3]; h = args[4]; }
    else if (args.length === 9){ w = args[3]; h = args[4]; }
    if (x) { x.w = w; x.h = h; x.size = size; }
    gl.texImages.push({ t, w, h, size, args: args.length });
    if (opts.texLimit && gl.texImages.length > opts.texLimit) gl.texImages.shift();
  };
  gl.texStorage2D = gl.texImage2D;
  gl.texSubImage2D = () => {};
  gl.texParameteri = () => {};
  gl.texParameterf = () => {};
  gl.getTextureParameter = () => 0;
  gl.getTexParameter = () => 0;
  gl.activeTexture = u => { gl.__activeTexUnit = u; };
  gl.generateMipmap = () => {};
  gl.deleteTexture = () => {};

  /* ── renderbuffers / framebuffers ────────────────────────────────── */
  gl.createRenderbuffer = () => ({ __kind: 'rb' });
  gl.bindRenderbuffer = (t, rb) => { gl.__curRB = rb; };
  gl.renderbufferStorage = (t, fmt, w, h) => {};
  gl.deleteRenderbuffer = () => {};
  gl.createFramebuffer = () => ({ __kind: 'fbo', size: 0 });
  gl.bindFramebuffer = (t, f) => { cur.fbo = f; };
  gl.framebufferTexture2D = (t, att, tgt, tex, level) => {
    if (cur.fbo) cur.fbo.size = Math.max(cur.fbo.size, (tex && tex.w) || 0, (tex && tex.h) || 0);
  };
  gl.framebufferRenderbuffer = () => {};
  gl.framebufferParameteri = () => {};
  gl.getFramebufferAttachmentParameter = () => 0;
  gl.checkFramebufferStatus = () => C.FRAMEBUFFER_COMPLETE;
  gl.blitFramebuffer = () => {};
  gl.deleteFramebuffer = () => {};
  gl.readPixels = (x, y, w, h, fmt, type, arr) => {
    gl.reads++;
    if (arr){
      if (arr instanceof Uint16Array) arr.fill(16384);
      else if (arr instanceof Float32Array) arr.fill(0.5);
      else if (arr instanceof Uint8Array) arr.fill(128);
    }
  };
  gl.readBuffer = () => {};

  /* ── state ───────────────────────────────────────────────────────── */
  gl.viewport = (x, y, w, h) => { gl.__viewport = [x, y, w, h]; };
  gl.scissor = () => {};
  gl.scissorTest = v => {};
  gl.isEnabled = () => false;
  gl.enable = () => {};
  gl.disable = () => {};
  gl.blendFunc = () => {};
  gl.blendFuncSeparate = () => {};
  gl.blendEquation = () => {};
  gl.blendEquationSeparate = () => {};
  gl.depthFunc = () => {};
  gl.depthMask = () => {};
  gl.depthRange = () => {};
  gl.cullFace = () => {};
  gl.frontFace = () => {};
  gl.polygonOffset = () => {};
  gl.lineWidth = () => {};
  gl.colorMask = () => {};
  gl.stencilFunc = () => {};
  gl.stencilMask = () => {};
  gl.stencilOp = () => {};
  gl.clear = () => {};
  gl.clearColor = () => {};
  gl.clearDepth = () => {};
  gl.clearStencil = () => {};
  gl.pixelStorei = () => {};
  gl.flush = () => {};
  gl.finish = () => {};
  gl.getError = () => C.NO_ERROR;
  gl.isContextLost = () => false;
  gl.drawingBufferWidth = opts.width || 1600;
  gl.drawingBufferHeight = opts.height || 900;

  /* ── VAOs / attributes ───────────────────────────────────────────── */
  gl.createVertexArray = () => ({ __kind: 'vao' });
  gl.bindVertexArray = v => { cur.vao = v; };
  gl.deleteVertexArray = () => {};
  gl.enableVertexAttribArray = () => {};
  gl.disableVertexAttribArray = () => {};
  gl.vertexAttribPointer = () => {};
  gl.vertexAttribIPointer = () => {};
  gl.vertexAttribDivisor = () => {};
  gl.vertexAttrib1f = () => {};
  gl.vertexAttrib2f = () => {};
  gl.vertexAttrib3f = () => {};
  gl.vertexAttrib4f = () => {};
  gl.getVertexAttrib = () => ({ x: 0, y: 0, z: 0, w: 0 });

  /* ── uniforms (logged) ───────────────────────────────────────────── */
  const logU = (name, v) => { if (gl.__uniformScope) gl.uniformLog[gl.__uniformScope.id + ':' + name] = v; };
  gl.uniform1f = (l, v) => logU(l.name, v);
  gl.uniform1i = (l, v) => logU(l.name, v);
  gl.uniform1fv = (l, v) => logU(l.name, Array.from(v));
  gl.uniform1iv = (l, v) => logU(l.name, Array.from(v));
  gl.uniform2f = (l, x, y) => logU(l.name, [x, y]);
  gl.uniform2i = (l, x, y) => logU(l.name, [x, y]);
  gl.uniform2fv = (l, v) => logU(l.name, Array.from(v));
  gl.uniform3f = (l, x, y, z) => logU(l.name, [x, y, z]);
  gl.uniform3i = (l, x, y, z) => logU(l.name, [x, y, z]);
  gl.uniform3fv = (l, v) => logU(l.name, Array.from(v));
  gl.uniform4f = (l, x, y, z, w) => logU(l.name, [x, y, z, w]);
  gl.uniform4i = (l, x, y, z, w) => logU(l.name, [x, y, z, w]);
  gl.uniform4fv = (l, v) => logU(l.name, Array.from(v));
  gl.uniformMatrix2fv = (l, t, v) => logU(l.name, Array.from(v).length + 'x2');
  gl.uniformMatrix3fv = (l, t, v) => logU(l.name, Array.from(v).length + 'x3');
  gl.uniformMatrix4fv = (l, t, v) => logU(l.name, Array.from(v).length + 'x4');

  /* ── draws ───────────────────────────────────────────────────────── */
  const record = (mode, count) => {
    gl.draws.push({ program: cur.program && cur.program.id, mode, count, n: gl.draws.length });
    if (opts.drawLimit && gl.draws.length > opts.drawLimit) gl.draws.shift();
  };
  gl.drawArrays = (m, f, c) => record(m, c);
  gl.drawElements = (m, c, t, o) => record(m, c);
  gl.drawArraysInstanced = (m, f, c, i) => record(m, c);
  gl.drawElementsInstanced = (m, c, tt, o, i) => record(m, c);
  gl.drawBuffers = () => {};
  gl.clearBufferfi = () => {};
  gl.clearBufferfv = () => {};
  gl.clearBufferData = () => {};
  gl.clearBufferSubData = () => {};
  gl.invalidateFramebuffer = () => {};
  gl.invalidateSubFramebuffer = () => {};

  /* ── queries (only if the extension were present — it is not) ────── */
  gl.createQuery = () => ({ __kind: 'query' });
  gl.beginQuery = () => {};
  gl.endQuery = () => {};
  gl.getQueryParameter = () => false;
  gl.deleteQuery = () => {};

  /* ── context plumbing ────────────────────────────────────────────── */
  gl.getExtension = name => {
    if (name === 'EXT_color_buffer_float') return { __ext: name };
    if (name === 'OES_texture_float_linear') return { __ext: name };
    if (name === 'EXT_float_blend') return { __ext: name };
    if (name === 'EXT_texture_filter_anisotropic') return { __ext: name, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 16 };
    return null;   // incl. EXT_disjoint_timer_query_webgl2 → gpuTimer off
  };
  gl.getSupportedExtensions = () => ['EXT_color_buffer_float', 'OES_texture_float_linear', 'EXT_float_blend'];
  gl.getShaderPrecisionFormat = () => ({ rangeMin: 127, rangeMax: 127, precision: 23 });
  gl.getContextAttributes = () => ({
    alpha: false, antialias: false, depth: true, stencil: false,
    premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance',
  });
  gl.canvas = { width: opts.width || 1600, height: opts.height || 900 };

  /* explicit WebGL2 methods three probes at boot (no-ops / zeros) */
  gl.texImage3D = () => {};
  gl.texStorage3D = () => {};
  gl.texSubImage3D = () => {};
  gl.texParameterfv = () => {};
  gl.getFragDataLocation = () => -1;
  gl.getInternalformatParameter = () => 0;
  gl.getCompressedTexImage = () => null;
  gl.bufferStorage = () => {};
  gl.vertexAttribI4i = () => {};
  gl.drawBuffers = gl.drawBuffers || (() => {});

  /* test helpers */
  gl.programOf = id => gl.__programs && gl.__programs.get(id);
  gl.__programs = new Map();
  const _link = gl.linkProgram;
  gl.linkProgram = p => { _link(p); gl.__programs.set(p.id, p); };
  gl.drawsOf = srcFragment => gl.draws.filter(d => {
    const p = gl.__programs.get(d.program);
    return p && (p.fs || '').includes(srcFragment);
  });

  /* anything else three calls is a no-op returning 0 — keep the harness
     alive on minor three upgrades instead of crashing on a new probe */
  return new Proxy(gl, {
    get(t, k){
      if (typeof k === 'symbol') return t[k];
      if (k in t) return t[k];
      if (!t['__missing_' + k]) t['__missing_' + k] = () => 0;
      return t['__missing_' + k];
    },
    set(t, k, v){ t[k] = v; return true; },
    has(t, k){ return k in t || typeof k === 'string'; },
  });
}
