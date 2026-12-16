// Um campo de partículas serve o fundo persistente e as passagens da navegação.
export function criarFundoCeleste(tela, { transicao = false } = {}) {
  const ctx = tela.getContext("2d");
  let estado = { orbita: 1, cor: [240, 203, 144], direcao: 1, rolagem: 0 };
  let quadro = 0;
  let ligado = false;
  let anterior = 0;
  let fase = 0;
  const particulas = Array.from({ length: transicao ? 430 : 300 }, (_, i) => ({
    x: Math.random(), y: Math.random(), fase: Math.random(),
    luz: .28 + Math.random() * .72, tamanho: .75 + Math.random() * 1.65, braco: i % 2,
  }));

  function desenhar() {
    if (!ctx || !tela.clientWidth) return;
    const { clientWidth: largura, clientHeight: altura } = tela;
    const escala = Math.min(devicePixelRatio || 1, 1.35);
    const w = Math.round(largura * escala);
    const h = Math.round(altura * escala);
    if (tela.width !== w || tela.height !== h) {
      tela.width = w;
      tela.height = h;
    }
    ctx.setTransform(escala, 0, 0, escala, 0, 0);
    ctx.clearRect(0, 0, largura, altura);
    const { orbita, cor, direcao, rolagem = 0 } = estado;
    const rgb = cor.join(",");
    if (orbita > .002) {
      const cx = largura * (transicao ? .52 : largura > 700 ? .67 : .59);
      const cy = altura * (transicao ? .51 : .40);
      const raio = transicao ? Math.max(largura, altura) * .64 : Math.min(largura * .7, altura * .75);
      if (!transicao) {
        const sombra = ctx.createRadialGradient(cx, cy, 0, cx, cy, raio * .85);
        sombra.addColorStop(0, `rgba(11,16,29,${.81 * orbita})`);
        sombra.addColorStop(.48, `rgba(13,21,34,${.60 * orbita})`);
        sombra.addColorStop(1, "rgba(13,21,34,0)");
        ctx.fillStyle = sombra;
        ctx.fillRect(0, 0, largura, altura);
      }
      const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, raio * .73);
      halo.addColorStop(0, `rgba(${rgb},${.46 * orbita})`);
      halo.addColorStop(.29, `rgba(${rgb},${.14 * orbita})`);
      halo.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, largura, altura);
      const giro = fase * (transicao ? .52 : .2) + rolagem * .65;
      for (const braco of [0, Math.PI]) {
        for (const [peso, transparencia] of [[14, .055], [5, .12], [1.35, .44]]) {
          ctx.beginPath();
          for (let i = 1; i <= 62; i++) {
            const t = i / 62;
            const distancia = t ** 1.21 * raio * .82;
            const a = braco + t * 4.48 + giro;
            const dx = Math.cos(a) * distancia;
            const dy = Math.sin(a) * distancia * .48;
            const x = cx + dx * .91 + dy * .39;
            const y = cy - dx * .39 + dy * .91;
            if (i === 1) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.lineWidth = peso;
          ctx.strokeStyle = `rgba(${rgb},${orbita * transparencia})`;
          ctx.stroke();
        }
      }
      ctx.lineWidth = 1;
      for (const estrela of particulas) {
        const r = estrela.x ** 1.21 * raio;
        const a = estrela.braco * Math.PI + estrela.x * 4.7 + (estrela.y - .5) * .76 + giro;
        const dx = Math.cos(a) * r;
        const dy = Math.sin(a) * r * .51;
        const x = cx + dx * .91 + dy * .39;
        const y = cy - dx * .39 + dy * .91;
        const brilho = orbita * estrela.luz * (.76 + .24 * Math.sin(fase * 2.8 + estrela.fase * 19));
        ctx.fillStyle = `rgba(${rgb},${brilho})`;
        ctx.fillRect(x, y, estrela.tamanho, estrela.tamanho);
      }
    }
    if (orbita < .998) {
      for (let i = 0; i < 135; i++) {
        const estrela = particulas[i];
        const passo = (estrela.fase + (fase + .23 * rolagem) * (transicao ? .48 : .068) * (.5 + estrela.luz)) % 1;
        const x = estrela.x * largura + passo * largura * direcao * .13;
        const y = altura * (1.13 - passo * 1.28);
        const brilho = (1 - orbita) * Math.sin(passo * Math.PI) * estrela.luz;
        const trilha = 11 + estrela.luz ** 3 * (transicao ? 47 : 38);
        ctx.beginPath();
        ctx.moveTo(x - trilha * direcao * .39, y + trilha);
        ctx.lineTo(x, y);
        ctx.strokeStyle = `rgba(${rgb},${brilho * .64})`;
        ctx.stroke();
        ctx.fillStyle = `rgba(${rgb},${brilho})`;
        ctx.fillRect(x, y, estrela.tamanho, estrela.tamanho);
      }
    }
  }

  function animar(agora) {
    if (!anterior || agora - anterior >= (transicao ? 16 : 32)) {
      fase += anterior ? Math.min(100, agora - anterior) / 1000 : 0;
      anterior = agora;
      desenhar();
    }
    quadro = requestAnimationFrame(animar);
  }

  return {
    configurar(proximo) {
      estado = proximo;
      if (!ligado) desenhar();
    },
    ativo(ativar) {
      if (ligado === ativar) return;
      ligado = ativar;
      if (ativar) {
        anterior = 0;
        quadro = requestAnimationFrame(animar);
      } else cancelAnimationFrame(quadro);
    },
  };
}
