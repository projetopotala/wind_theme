/*
 * Mural de Luz no painel: a equipe lê cada intenção ANTES de ela aparecer no site.
 * Aguardando leitura em cima (Aprovar / Recusar); as já publicadas embaixo (Retirar).
 *
 * Lê e atualiza public.mural_messages com a sessão do Owner; quem manda o quê é
 * decidido pelas políticas do banco (só a administração lê tudo e modera). Se a
 * tabela ainda não existe, o cartão avisa que o mural não foi ativado, sem quebrar o painel.
 */
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const e = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const quando = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("pt-BR"); };

export const SITUACOES_DO_MURAL = Object.freeze(["approved", "rejected"]);

export function separarMural(linhas = []) {
  const lista = Array.isArray(linhas) ? linhas : [];
  return {
    aguardando: lista.filter((l) => l.status === "pending"),
    publicadas: lista.filter((l) => l.status === "approved"),
  };
}

export function renderizarMuralPainel(linhas, { carregando = false, erro = "", semTabela = false } = {}) {
  const topo = `<h3 id="mural-painel-titulo">Mural de Luz</h3>`;
  if (semTabela) return `<section class="op-card" aria-labelledby="mural-painel-titulo">${topo}<p class="op-muted">O Mural de Luz ainda não foi ativado no banco do Portal. Quando for, as intenções chegam aqui para a equipe ler antes de aparecerem no site.</p></section>`;
  const { aguardando, publicadas } = separarMural(linhas);
  const item = (l, botoes) => `<li class="mural-adm__item" data-mural-id="${e(l.id)}"><p class="mural-adm__texto">${e(l.intention)}</p><p class="op-muted">${e(l.author_name)} · ${e(quando(l.created_at))}</p><div class="mural-adm__acoes">${botoes}</div></li>`;
  const botao = (id, situacao, rotulo) => `<button type="button" class="op-button" data-mural-acao="${e(situacao)}" data-id="${e(id)}">${e(rotulo)}</button>`;
  return `<section class="op-card" aria-labelledby="mural-painel-titulo">${topo}
    <p class="op-muted">Leia cada intenção antes de aprovar. Só as aprovadas aparecem no site.</p>
    ${erro ? `<p class="op-muted" role="alert">${e(erro)}</p>` : ""}
    <h4>Aguardando leitura${carregando ? "" : ` (${aguardando.length})`}</h4>
    ${carregando ? `<p class="op-muted">Carregando…</p>` : aguardando.length
    ? `<ul class="mural-adm__lista">${aguardando.map((l) => item(l, botao(l.id, "approved", "Aprovar") + botao(l.id, "rejected", "Recusar"))).join("")}</ul>`
    : `<p class="op-empty">Nenhuma intenção aguardando.</p>`}
    <h4>No mural (${publicadas.length})</h4>
    ${publicadas.length ? `<ul class="mural-adm__lista">${publicadas.map((l) => item(l, botao(l.id, "rejected", "Retirar do mural"))).join("")}</ul>` : `<p class="op-empty">Nada publicado ainda.</p>`}
  </section>`;
}

export function createMuralPainel({ root, client } = {}) {
  if (!root || !client?.from) return null;
  let linhas = [];
  let estado = { carregando: true, erro: "", semTabela: false };
  let pedido = null;

  function render() {
    const alvo = root.querySelector("[data-mural-painel]");
    if (!alvo) return;
    alvo.innerHTML = renderizarMuralPainel(linhas, estado);
  }

  async function recarregar() {
    if (pedido) return pedido;
    pedido = (async () => {
      const { data, error } = await client.from("mural_messages").select("id,author_name,intention,status,created_at").order("created_at", { ascending: false }).limit(100);
      if (error) {
        const semTabela = ["PGRST205", "42P01"].includes(error.code);
        estado = { carregando: false, semTabela, erro: semTabela ? "" : "Não foi possível ler o mural agora." };
        linhas = [];
        return;
      }
      linhas = Array.isArray(data) ? data : [];
      estado = { carregando: false, erro: "", semTabela: false };
    })().catch(() => { estado = { carregando: false, erro: "Não foi possível ler o mural agora.", semTabela: false }; })
      .finally(() => { pedido = null; render(); });
    return pedido;
  }

  async function moderar(id, situacao) {
    if (!SITUACOES_DO_MURAL.includes(situacao)) throw new TypeError("Situação inválida.");
    const { data, error } = await client.from("mural_messages").update({ status: situacao, reviewed_at: new Date().toISOString() }).eq("id", id).select("id");
    if (error || !Array.isArray(data) || !data.length) throw new Error("Não foi possível salvar a decisão.");
  }

  root.addEventListener("click", async (evento) => {
    const botao = evento.target?.closest?.("[data-mural-acao]");
    if (!botao || !root.contains(botao)) return;
    botao.disabled = true;
    try {
      await moderar(botao.dataset.id, botao.dataset.muralAcao);
      estado = { ...estado, erro: "" };
    } catch (erro) {
      estado = { ...estado, erro: erro.message };
    }
    await recarregar();
  });

  void recarregar();
  return { render, recarregar, moderar };
}
