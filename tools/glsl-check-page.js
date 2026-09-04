/* In-page GLSL compile checker: compiles every reconstructed shader stage
   in a real WebGL2 context and returns the compiler info logs. */
window.__glslCheck = async (shaders) => {
  const cv = document.createElement('canvas');
  const gl = cv.getContext('webgl2');
  if (!gl) return [{ error: 'no webgl2' }];
  const out = [];
  for (const s of shaders) {
    const sh = gl.createShader(s.kind === 'vertexShader' ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER);
    gl.shaderSource(sh, s.source);
    gl.compileShader(sh);
    const log = String(gl.getShaderInfoLog(sh) || '').trim();
    const ok = gl.getShaderParameter(sh, gl.COMPILE_STATUS);
    out.push({
      file: s.file, kind: s.kind, ok, lines: s.lines,
      log: log ? log.slice(0, 2000) : '(clean)',
    });
    gl.deleteShader(sh);
  }
  return out;
};
