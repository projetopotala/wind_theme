const vertice = `
  attribute vec2 posicao;
  void main() {
    gl_Position = vec4(posicao, 0.0, 1.0);
  }
`;

const fragmento = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  uniform vec2 resolucao;
  uniform float tempo;
  uniform vec3 ondas[3];

  vec2 ondulacao(vec2 p, vec2 direcao, float frequencia, float fase) {
    return direcao * cos(dot(p, direcao) * frequencia + fase);
  }

  vec2 impacto(vec2 ponto, vec3 onda) {
    vec2 origem = ponto - onda.xy;
    float raio = length(origem);
    float idade = tempo - onda.z;
    float frente = raio - idade * .27;
    float pulso = exp(-15.0 * abs(frente) - 1.5 * idade);
    return origem / max(raio, .012) * sin(frente * 73.0) * pulso;
  }

  void main() {
    vec2 uv = gl_FragCoord.xy / resolucao;
    float proporcao = resolucao.x / resolucao.y;
    vec2 ponto = vec2((uv.x - .5) * proporcao, uv.y);
    vec2 p = vec2(ponto.x, uv.y - .56) * (4.4 / (1.27 - uv.y * .52));
    p += .23 * vec2(sin(p.y * 2.1 - tempo * .54), sin(p.x * 1.65 + tempo * .37));

    vec2 declive = .30 * ondulacao(p, vec2(.42, .91), 3.7, -tempo * 1.09);
    declive += .17 * ondulacao(p, vec2(-.74, .67), 6.8, tempo * .86);
    declive += .10 * ondulacao(p, vec2(.92, .39), 10.5, -tempo * 1.56);
    declive += .057 * ondulacao(p, vec2(-.31, .95), 19.0, tempo * 2.0);

    vec2 centro = vec2(min(.28, proporcao * .27), .70);
    vec2 fonte = (ponto - centro) * vec2(1.0, 1.65);
    float distanciaFonte = length(fonte);
    float crista = distanciaFonte * 53.0 - tempo * 2.8 + .47 * sin(p.x * 3.5 + p.y * 7.0);
    float alcance = smoothstep(.012, .075, distanciaFonte) * (1.0 - smoothstep(.15, .62, distanciaFonte));
    declive += fonte / max(distanciaFonte, .012) * cos(crista) * alcance * .12;

    float veio = p.y * 19.0 + sin(p.x * 4.2 - p.y * 4.7 + tempo * .31) * 1.45 - tempo * 1.8;
    declive.y += .08 * cos(veio);
    for (int i = 0; i < 3; i++) declive += .52 * impacto(ponto, ondas[i]);

    vec3 normal = normalize(vec3(-declive, 1.0));
    vec2 reflexo = ponto + normal.xy * .63;
    vec2 distanciaLuz = (reflexo - centro) * vec2(1.3, 1.9);
    float lanterna = exp(-dot(distanciaLuz, distanciaLuz));
    float cobre = pow(max(0.0, dot(normal, normalize(vec3(-.24, .36, 1.0)))), 40.0);
    float ametista = pow(max(0.0, dot(normal, normalize(vec3(.49, -.25, 1.0)))), 26.0);
    float prata = pow(max(0.0, dot(normal, normalize(vec3(.13, -.41, 1.0)))), 85.0);
    float violeta = smoothstep(.03, .96, length((reflexo - vec2(.35, .46)) * vec2(.75, 1.0)));
    float aneis = pow(.5 + .5 * cos(crista), 12.0) * alcance * (.28 + cobre * .72);
    float reflexosFinos = pow(.5 + .5 * sin(veio), 10.0) * (cobre * lanterna + prata * .48);

    vec3 cor = mix(vec3(.08, .115, .145), vec3(.16, .085, .146), violeta);
    cor += vec3(.46, .25, .165) * cobre * lanterna;
    cor += vec3(.15, .095, .24) * ametista;
    cor += vec3(.18, .27, .28) * prata * (1.0 - lanterna * .63);
    cor += vec3(.27, .20, .17) * aneis + vec3(.20, .165, .14) * reflexosFinos;
    gl_FragColor = vec4(cor, 1.0);
  }
`;

function montarRenderizador(canvas) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false });
  if (!gl) return null;

  const programa = gl.createProgram();
  for (const [tipo, codigo] of [[gl.VERTEX_SHADER, vertice], [gl.FRAGMENT_SHADER, fragmento]]) {
    const shader = gl.createShader(tipo);
    gl.shaderSource(shader, codigo);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      gl.deleteProgram(programa);
      return null;
    }
    gl.attachShader(programa, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(programa);
  if (!gl.getProgramParameter(programa, gl.LINK_STATUS)) {
    gl.deleteProgram(programa);
    return null;
  }

  const posicao = gl.getAttribLocation(programa, "posicao");
  const resolucao = gl.getUniformLocation(programa, "resolucao");
  const tempo = gl.getUniformLocation(programa, "tempo");
  const ondas = gl.getUniformLocation(programa, "ondas[0]");
  gl.useProgram(programa);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(posicao);
  gl.vertexAttribPointer(posicao, 2, gl.FLOAT, false, 0, 0);

  function ajustarTela() {
    const { clientWidth, clientHeight } = canvas;
    const escala = Math.min(1, Math.sqrt(520000 / Math.max(1, clientWidth * clientHeight)));
    canvas.width = Math.max(1, Math.round(clientWidth * escala));
    canvas.height = Math.max(1, Math.round(clientHeight * escala));
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform2f(resolucao, gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  return {
    ajustarTela,
    desenhar(segundos, impactos) {
      gl.uniform1f(tempo, segundos);
      gl.uniform3fv(ondas, impactos);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

export function criarAguaDaPraca(canvas) {
  const praca = canvas.closest(".p2-praca");
  const impactos = new Float32Array([0, 0, -10, 0, 0, -10, 0, 0, -10]);
  let renderizador;
  let animar = false;
  let quadro = 0;
  let anterior;
  let segundos = 0;
  let indice = 0;
  let ultimoMovimento = -Infinity;

  function desenhar(agora) {
    if (anterior === undefined || agora - anterior >= 29) {
      segundos += anterior === undefined ? 0 : Math.min(.075, (agora - anterior) / 1000);
      anterior = agora;
      renderizador.desenhar(segundos, impactos);
      if (!canvas.hasAttribute("data-pronto")) canvas.setAttribute("data-pronto", "");
    }
    quadro = requestAnimationFrame(desenhar);
  }

  function reconciliar() {
    if (!animar) {
      cancelAnimationFrame(quadro);
      quadro = 0;
      anterior = undefined;
    } else if (!quadro) {
      if (renderizador === undefined) renderizador = montarRenderizador(canvas);
      if (!renderizador) return;
      renderizador.ajustarTela();
      quadro = requestAnimationFrame(desenhar);
    }
  }

  function criarOnda(evento) {
    if (!quadro) return;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    impactos.set([(evento.clientX - left - width / 2) / height, 1 - (evento.clientY - top) / height, segundos], indice * 3);
    indice = (indice + 1) % 3;
  }

  praca.addEventListener("pointermove", evento => {
    if (!quadro || evento.pointerType === "touch" || segundos - ultimoMovimento < .27) return;
    criarOnda(evento);
    ultimoMovimento = segundos;
  }, { passive: true });
  praca.addEventListener("pointerdown", criarOnda, { passive: true });
  window.addEventListener("resize", () => { if (quadro) renderizador.ajustarTela(); });

  canvas.addEventListener("webglcontextlost", evento => {
    evento.preventDefault();
    cancelAnimationFrame(quadro);
    quadro = 0;
    anterior = undefined;
    renderizador = null;
    canvas.removeAttribute("data-pronto");
  });
  canvas.addEventListener("webglcontextrestored", () => {
    renderizador = undefined;
    reconciliar();
  });

  return ativo => {
    if (ativo === animar) return;
    animar = ativo;
    reconciliar();
  };
}
