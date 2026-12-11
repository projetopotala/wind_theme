// A foto permanece imóvel. O shader desloca somente folhas, flores e a chama.
const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uFoto;
uniform vec2 uTela;
uniform vec2 uFotoTamanho;
uniform float uTempo;
out vec4 cor;

float area(vec2 p, vec2 centro, vec2 raio) {
  return 1.0 - smoothstep(0.62, 1.0, length((p - centro) / raio));
}

void main() {
  vec2 tela = vec2(gl_FragCoord.x, uTela.y - gl_FragCoord.y);
  float escala = max(uTela.x / uFotoTamanho.x, uTela.y / uFotoTamanho.y);
  vec2 exibida = uFotoTamanho * escala;
  vec2 uv = (tela - (uTela - exibida) * 0.5) / exibida;
  vec3 base = texture(uFoto, vec2(uv.x, 1.0 - uv.y)).rgb;

  float planta = area(uv, vec2(0.68, 0.23), vec2(0.31, 0.34));
  planta *= 1.0 - smoothstep(0.42, 0.55, uv.y);
  planta *= smoothstep(0.0, 0.055, base.g - base.r * 0.88);
  float flores = area(uv, vec2(0.29, 0.21), vec2(0.17, 0.23));
  flores *= 1.0 - smoothstep(0.31, 0.41, uv.y);
  flores *= smoothstep(0.34, 0.57, base.r) * smoothstep(-0.04, 0.04, base.b - base.r * 0.76);
  float brisa = planta * sin(uTempo * 1.75 + uv.y * 12.0 + uv.x * 6.0) * 0.011
    + flores * sin(uTempo * 1.45 + uv.y * 10.0) * 0.007;
  vec2 origem = uv + vec2(brisa, brisa * 0.18);
  vec3 foto = texture(uFoto, vec2(origem.x, 1.0 - origem.y)).rgb;

  float chama = area(uv, vec2(0.306, 0.416), vec2(0.012, 0.027));
  float pulso = 0.5 + 0.5 * sin(uTempo * 10.0 + sin(uTempo * 3.3));
  foto = mix(foto, vec3(1.0, 0.65, 0.22), chama * pulso * 0.3);
  cor = vec4(foto, 1.0);
}`;

function compilar(gl, tipo, fonte) {
  const shader = gl.createShader(tipo);
  if (!shader) return null;
  gl.shaderSource(shader, fonte);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

export async function iniciarCorpoVento(doc = document, win = window) {
  const canvas = doc.querySelector("[data-care-spectrum-vento]");
  if (!canvas || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return () => {};
  const quadro = canvas.closest("article");
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
  if (!quadro || !gl) return () => {};

  const foto = new Image();
  foto.src = new URL("../../media/atendimentos-sala-viva.webp", import.meta.url).href;
  try { await foto.decode(); } catch { return () => {}; }

  const vertex = compilar(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compilar(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  if (!vertex || !fragment) return () => {};
  const programa = gl.createProgram();
  gl.attachShader(programa, vertex);
  gl.attachShader(programa, fragment);
  gl.linkProgram(programa);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(programa, gl.LINK_STATUS)) return () => {};

  const textura = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, textura);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, foto);
  gl.useProgram(programa);
  gl.uniform1i(gl.getUniformLocation(programa, "uFoto"), 0);
  gl.uniform2f(gl.getUniformLocation(programa, "uFotoTamanho"), foto.naturalWidth, foto.naturalHeight);
  const tela = gl.getUniformLocation(programa, "uTela");
  const tempo = gl.getUniformLocation(programa, "uTempo");
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  let raf = 0;
  let visivel = false;
  let ultimoQuadro = 0;
  const inicio = win.performance.now();
  const desenhar = (agora) => {
    raf = 0;
    if (!visivel || doc.hidden) return;
    if (agora - ultimoQuadro < 42) {
      raf = win.requestAnimationFrame(desenhar);
      return;
    }
    ultimoQuadro = agora;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(tela, canvas.width, canvas.height);
    gl.uniform1f(tempo, (agora - inicio) / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    raf = win.requestAnimationFrame(desenhar);
  };
  const acordar = () => {
    if (visivel && !doc.hidden && !raf) raf = win.requestAnimationFrame(desenhar);
  };
  const redimensionar = () => {
    const dpr = Math.min(win.devicePixelRatio || 1, 1);
    canvas.width = Math.max(1, Math.round(quadro.clientWidth * dpr));
    canvas.height = Math.max(1, Math.round(quadro.clientHeight * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(tela, canvas.width, canvas.height);
    gl.uniform1f(tempo, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    acordar();
  };
  const tamanho = new ResizeObserver(redimensionar);
  const aparicao = new IntersectionObserver((entradas) => {
    visivel = entradas.some((entrada) => entrada.isIntersecting);
    if (visivel) acordar();
    else {
      win.cancelAnimationFrame(raf);
      raf = 0;
    }
  });
  tamanho.observe(quadro);
  aparicao.observe(quadro);
  doc.addEventListener("visibilitychange", acordar);
  redimensionar();
  quadro.classList.add("is-vento");

  return () => {
    win.cancelAnimationFrame(raf);
    tamanho.disconnect();
    aparicao.disconnect();
    doc.removeEventListener("visibilitychange", acordar);
    quadro.classList.remove("is-vento");
    gl.deleteTexture(textura);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(programa);
  };
}

if (typeof document !== "undefined") iniciarCorpoVento();
