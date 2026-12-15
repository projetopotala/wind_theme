import { GLIFOS, normalizar } from "./ceu-calculo.js";

const TAMANHO = 500;
const CENTRO = TAMANHO / 2;
const RAD = Math.PI / 180;
const COR = { gold: "#e6bc79", green: "#88c7b4", copper: "#df9781" };
const FUNDOS = ["#422c28", "#334139", "#433b2d", "#263d42"];
const SIGNOS = ["#edac91", "#afcfaa", "#e7c488", "#a0ccd9"];
const SIMBOLOS = '"Segoe UI Symbol", "Noto Sans Symbols 2", sans-serif';

export function montarMapa(canvas, selecionar) {
  const ctx = canvas.getContext("2d");
  let mapa;
  let destaque;
  let marcas = [];

  function angulo(longitude) {
    return (180 + mapa.asc - longitude) * RAD;
  }

  function ponto(longitude, raio) {
    const t = angulo(longitude);
    return [CENTRO + raio * Math.cos(t), CENTRO + raio * Math.sin(t)];
  }

  function linha(inicio, fim, cor, largura = 1) {
    ctx.beginPath();
    ctx.moveTo(...inicio);
    ctx.lineTo(...fim);
    ctx.strokeStyle = cor;
    ctx.lineWidth = largura;
    ctx.stroke();
  }

  function circulo(x, y, raio, preenchimento, borda) {
    ctx.beginPath();
    ctx.arc(x, y, raio, 0, 2 * Math.PI);
    if (preenchimento) { ctx.fillStyle = preenchimento; ctx.fill(); }
    if (borda) { ctx.strokeStyle = borda; ctx.lineWidth = 1; ctx.stroke(); }
  }

  function texto(rotulo, [x, y], fonte, cor) {
    ctx.font = fonte;
    ctx.fillStyle = cor;
    ctx.fillText(rotulo, x, y);
  }

  function desenhar() {
    if (!mapa || !ctx) return;
    const largura = canvas.clientWidth;
    if (!largura) return;
    const escala = Math.round(largura * Math.min(window.devicePixelRatio || 1, 2)) / TAMANHO;
    canvas.width = canvas.height = Math.round(TAMANHO * escala);
    ctx.setTransform(escala, 0, 0, escala, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    circulo(CENTRO, CENTRO, 219, "#17244a", "#af95667a");
    for (const [indice, glifo] of GLIFOS.entries()) {
      const inicio = indice * 30;
      ctx.beginPath();
      ctx.arc(CENTRO, CENTRO, 217, angulo(inicio), angulo(inicio + 30), true);
      ctx.arc(CENTRO, CENTRO, 195, angulo(inicio + 30), angulo(inicio));
      ctx.closePath();
      ctx.fillStyle = FUNDOS[indice % 4];
      ctx.fill();
      linha(ponto(inicio, 195), ponto(inicio, 218), "#af956685");
      texto(glifo, ponto(inicio + 15, 206), `18px ${SIMBOLOS}`, SIGNOS[indice % 4]);
    }
    circulo(CENTRO, CENTRO, 195, null, "#af95667a");
    for (let grau = 0; grau < 360; grau += 5) {
      linha(ponto(grau, 194), ponto(grau, grau % 10 === 0 ? 188 : 191), "#af956685");
    }
    circulo(CENTRO, CENTRO, 107, "#131a39", "#af956663");

    for (const [indice, casa] of mapa.casas.entries()) {
      linha(ponto(casa, 108), ponto(casa, 194), "#af95664d");
      texto(String(indice + 1), ponto(casa + 15, 119), "11px system-ui", "#d7c39b");
    }

    for (const [grau, legenda] of [[mapa.asc, "ASC"], [mapa.mc, "MC"], [mapa.asc + 180, "DSC"], [mapa.mc + 180, "IC"]]) {
      linha(ponto(grau, 195), ponto(grau, 225), "#e6bc79", 1.4);
      texto(legenda, ponto(grau, 237), "700 11px system-ui", "#f3d5a4");
    }

    for (const { origem, destino, cor, nome } of mapa.aspectos) {
      const emFoco = destaque === origem.id || destaque === destino.id;
      ctx.globalAlpha = destaque ? (emFoco ? .95 : .28) : .67;
      ctx.setLineDash(nome === "Drishti" ? [3, 3] : []);
      linha(ponto(origem.grau, 104), ponto(destino.grau, 104), COR[cor], emFoco ? 1.7 : 1);
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    const faixas = [153, 176, 132, 92];
    marcas = [];
    const corpos = [...mapa.planetas].sort((a, b) => normalizar(a.grau - mapa.asc) - normalizar(b.grau - mapa.asc));
    for (const planeta of corpos) {
      const raio = faixas.find((faixa) => {
        const [x, y] = ponto(planeta.grau, faixa);
        return marcas.every((marca) => Math.hypot(marca.x - x, marca.y - y) >= 23);
      });
      // Em aglomerações extremas, os dados de todos os corpos continuam na lista.
      if (!raio) continue;
      const [x, y] = ponto(planeta.grau, raio);
      const ativo = destaque === planeta.id;
      const cor = ativo ? "#65e0c3" : "#ecd5ac";
      linha(ponto(planeta.grau, 188), ponto(planeta.grau, raio + 11), ativo ? cor : "#ad987454");
      circulo(x, y, 10.5, ativo ? "#154945" : "#293659", "#c7a671a6");
      texto(planeta.glifo, [x, y + .5], `15px ${SIMBOLOS}`, cor);
      marcas.push({ x, y, id: planeta.id });
    }
  }

  new ResizeObserver(desenhar).observe(canvas);
  canvas.addEventListener("click", (evento) => {
    const caixa = canvas.getBoundingClientRect();
    const x = TAMANHO * (evento.clientX - caixa.left) / caixa.width;
    const y = TAMANHO * (evento.clientY - caixa.top) / caixa.height;
    const marca = marcas.find((item) => Math.hypot(item.x - x, item.y - y) <= 12);
    selecionar(marca?.id);
  });

  let quadro = 0;
  const reduzido = matchMedia("(prefers-reduced-motion: reduce)");
  const entre = (a, b, t) => normalizar(a + (normalizar(b - a + 180) - 180) * t);
  return (proximo, proximoDestaque, animar = false) => {
    cancelAnimationFrame(quadro);
    destaque = proximoDestaque;
    const de = mapa;
    if (!animar || !de || reduzido.matches) {
      mapa = proximo;
      desenhar();
      return;
    }
    const anteriores = new Map(de.planetas.map(p => [p.id, p]));
    const inicio = performance.now();
    function avancar(agora) {
      const t = Math.min(1, (agora - inicio) / 360);
      const planetas = proximo.planetas.map(p => ({ ...p, grau: entre(anteriores.get(p.id)?.grau ?? p.grau, p.grau, t) }));
      const porId = new Map(planetas.map(p => [p.id, p]));
      mapa = t === 1 ? proximo : {
        ...proximo, asc: entre(de.asc, proximo.asc, t), mc: entre(de.mc, proximo.mc, t),
        casas: proximo.casas.map((c, i) => entre(de.casas[i], c, t)), planetas,
        aspectos: proximo.aspectos.map(a => ({ ...a, origem: porId.get(a.origem.id), destino: porId.get(a.destino.id) }))
      };
      desenhar();
      if (t < 1) quadro = requestAnimationFrame(avancar);
    }
    quadro = requestAnimationFrame(avancar);
  };
}
