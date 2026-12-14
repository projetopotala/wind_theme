/*
 * PIX-DEMO-01 — prévia visual, sem transação.
 *
 * Este módulo não conhece Supabase, Asaas, RPCs, cobranças, BR Code ou Copia e Cola.
 * O desenho central é um padrão CSS fixo, deliberadamente não codificado.
 */

const AVISO = "DEMONSTRAÇÃO — Este QR Code não realiza pagamentos.";
const retorno = new WeakMap();
const esc = (valor) => String(valor ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

export const AVISO_PIX_DEMONSTRACAO = AVISO;

/*
 * FIN-PROD-10: o QR Code de demonstracao so existe em ambiente EXPLICITAMENTE de demonstracao (estado.demonstracao === true).
 * "dadosEmReserva" indica contingencia de dados (falha de conexao), nao demonstracao: conta real nunca recebe QR ficticio,
 * nem quando a conexao falha.
 */
export function ambienteDeDemonstracao(estado) {
  return estado?.demonstracao === true;
}

export function valorOficial(centavos) {
  if (!Number.isInteger(centavos) || centavos <= 0) return "";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(centavos / 100);
}

/* Padrão decorativo estático: não recebe entrada e não representa dados. */
const PADRAO = Object.freeze([
  "111010111", "101000101", "111011111", "000110000", "101001101",
  "010110010", "111010111", "101101101", "111010111",
]);

export function ilustracaoQrDemonstrativa() {
  const celulas = PADRAO.join("").split("").map((bit) => `<span${bit === "1" ? ' data-cheia="1"' : ""}></span>`).join("");
  return `<div class="mp-pix-demo-figura" role="img" aria-label="Ilustração não pagável de um código QR, marcada como demonstração">
    <div class="mp-pix-demo-padrao" aria-hidden="true">${celulas}</div>
    <strong aria-hidden="true">DEMONSTRAÇÃO</strong>
  </div>`;
}

export function painelPixDemonstrativo(contexto) {
  return `<section class="mp-pix-demo" data-pix-demo="${esc(contexto)}" hidden aria-labelledby="pix-demo-titulo-${esc(contexto)}">
    <p class="mp-pix-demo-aviso" role="status">${AVISO}</p>
    <div class="mp-pix-demo-layout">
      ${ilustracaoQrDemonstrativa()}
      <div class="mp-pix-demo-conteudo">
        <p class="mp-kicker">Pagamento Pix</p>
        <h3 id="pix-demo-titulo-${esc(contexto)}" tabindex="-1">Prévia do pagamento</h3>
        <dl>
          <div><dt data-pix-demo-rotulo>Item</dt><dd data-pix-demo-item></dd></div>
          <div data-pix-demo-linha="profissional"><dt>Profissional</dt><dd data-pix-demo-profissional></dd></div>
          <div data-pix-demo-linha="modalidade"><dt>Modalidade</dt><dd data-pix-demo-modalidade></dd></div>
          <div data-pix-demo-linha="horario"><dt>Data e horário</dt><dd data-pix-demo-horario></dd></div>
          <div><dt>Valor oficial</dt><dd data-pix-demo-preco></dd></div>
        </dl>
        <p>O pagamento real ainda não está disponível. Esta prévia não reserva horário, não ocupa vaga e não confirma atendimento ou matrícula.</p>
        <button class="mp-botao mp-botao-secundario" type="button" data-acao="fechar-pix-demo">Voltar</button>
      </div>
    </div>
  </section>`;
}

/*
 * PAG-UX-03: bloco compacto e reutilizavel, mostrado no contexto do pedido (sem abrir painel, sem botao de pagar/copiar).
 * Recebe so texto de apresentacao. Quando houver QR real e codigo copia-e-cola, este e o ponto onde entram - hoje nao ha payload.
 * Sem valor oficial nao ha bloco: nunca inventa preco. O vinculo com o pedido e de apresentacao (servico e modalidade), nao transacional.
 */
export function pixDemonstrativoCompacto({ servico, profissional = "", valor = "", vinculo = "" } = {}) {
  if (!servico || !valor) return "";
  return `<section class="mp-pix-compacto" data-pix-demo-compacto aria-label="Pagamento Pix, demonstração">
    <p class="mp-pix-demo-aviso" role="note">${AVISO}</p>
    <div class="mp-pix-compacto-corpo">
      ${ilustracaoQrDemonstrativa()}
      <div class="mp-pix-compacto-texto">
        <h4>Pagamento Pix</h4>
        <dl>
          <div><dt>Atendimento</dt><dd>${esc(servico)}</dd></div>
          ${profissional ? `<div><dt>Profissional</dt><dd>${esc(profissional)}</dd></div>` : ""}
          <div><dt>Valor oficial</dt><dd><strong>${esc(valor)}</strong></dd></div>
        </dl>
        <p class="mp-nota">O pagamento real ainda não está disponível. Esta prévia não cobra, não reserva horário e não libera o atendimento. A equipe confirma pelo Portal.${vinculo ? ` ${esc(vinculo)}` : ""}</p>
      </div>
    </div>
  </section>`;
}

export function atributosPixDemonstrativo({ tipo, item, profissional = "", modalidade = "", horario = "", preco = "" }) {
  if (!item || !preco) return "";
  return `data-acao="abrir-pix-demo" data-demo-tipo="${esc(tipo)}" data-demo-item="${esc(item)}" data-demo-profissional="${esc(profissional)}" data-demo-modalidade="${esc(modalidade)}" data-demo-horario="${esc(horario)}" data-demo-preco="${esc(preco)}"`;
}

export function abrirPixDemonstrativo(palco, botao) {
  const painel = palco?.querySelector?.(`[data-pix-demo="${botao?.dataset?.demoTipo || ""}"]`);
  if (!painel || !botao?.dataset?.demoItem || !botao.dataset.demoPreco) return false;
  retorno.set(painel, botao);
  const valores = {
    item: botao.dataset.demoItem,
    profissional: botao.dataset.demoProfissional || "",
    modalidade: botao.dataset.demoModalidade || "",
    horario: botao.dataset.demoHorario || "",
    preco: botao.dataset.demoPreco,
  };
  painel.querySelector("[data-pix-demo-rotulo]").textContent = botao.dataset.demoTipo === "curso" ? "Curso" : "Atendimento";
  for (const [chave, valor] of Object.entries(valores)) {
    painel.querySelector(`[data-pix-demo-${chave}]`).textContent = valor;
    const linha = painel.querySelector(`[data-pix-demo-linha="${chave}"]`);
    if (linha) linha.hidden = !valor;
  }
  painel.hidden = false;
  painel.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  painel.querySelector("h3")?.focus({ preventScroll: true });
  return true;
}

export function fecharPixDemonstrativo(palco, botao) {
  const painel = botao?.closest?.("[data-pix-demo]") || palco?.querySelector?.("[data-pix-demo]:not([hidden])");
  if (!painel) return false;
  painel.hidden = true;
  const origem = retorno.get(painel);
  retorno.delete(painel);
  if (origem?.isConnected) origem.focus({ preventScroll: true });
  return true;
}
