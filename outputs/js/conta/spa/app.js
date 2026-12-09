/*
 * O MEU POTALA COMO SPA.
 *
 * Um documento, um roteador e nove telas. Ir de Salvos para Agenda troca o miolo
 * da página sem recarregar: o topo, o botão da conta e o painel ficam onde
 * estão, e a troca tem uma transição curta em vez de um clarão branco.
 *
 * OS DADOS SÃO LIDOS UMA VEZ POR VISITA. As oito coleções chegam juntas e as
 * telas trabalham sobre essa cópia: trocar de tela não pede nada ao banco.
 * Remover um salvo muda o banco e a cópia, e a tela redesenha na hora.
 *
 * A AUTORIZAÇÃO NÃO MORA AQUI. Esta tela esconde o espaço de quem não entrou por
 * cortesia, não por segurança: quem decide o que cada pessoa lê e grava são as
 * políticas de RLS do banco. Um visitante que forçasse esta tela a desenhar não
 * receberia dado nenhum para mostrar.
 */

import { montarConta } from "../conta.js";
import { mensagemDoErro } from "../mensagens.js";
import { notificacoesPermitidas } from "../leituras.js";
import { TIPOS_DE_NOTIFICACAO, criarCompromisso, criarPreferencia } from "../modelos.js";
import { criarRoteador } from "./roteador.js";
import { aplicarSelecaoNoFormulario, escolherAtendimento } from "./selecao-atendimento.js";
import { confirmacaoMuitoRapida, emRevisao, entrarNaRevisao, linhasDaRevisaoSemHorario, sairDaRevisao } from "./revisao-solicitacao.js";
import { criarGuardaDeDestino } from "./destino-admin.js";
import { manterAbaAtivaVisivel, renderizarCabecalho, renderizarCarregando, renderizarNaoEncontrada, renderizarVisitante } from "./vistas/comum.js";
import { criarAberturaDeAvisos, marcarAvisoNaLista, refletirAvisoLido } from "./avisos.js";
import inicio from "./vistas/inicio.js";
import perfil from "./vistas/perfil.js";
import cursos from "./vistas/cursos.js";
import agenda from "./vistas/agenda.js";
import salvos from "./vistas/salvos.js";
import historico from "./vistas/historico.js";
import acompanhando from "./vistas/acompanhando.js";
import notificacoes from "./vistas/notificacoes.js";
import configuracoes from "./vistas/configuracoes.js";
import atendimentos, { periodoEncerrado } from "./vistas/atendimentos.js";
import { APPOINTMENT_REQUESTS_ENABLED } from "../../appointments/config.js";
import { PAGAMENTOS_PIX_ATIVO, PAGAMENTOS_PIX_INFORMATIVO, SUPORTE_PILOTO_PIX } from "../pagamentos/config.js";
import { chaveDeEnvio } from "../pagamentos/painel-pix.js";
import { erroDaUrl } from "../confirmar-conta.js";
import { lerArtigosPublicados } from "../../blog/artigos-publicados.js";
import { abrirPixDemonstrativo, fecharPixDemonstrativo } from "../pagamentos/pix-demonstracao.js";
import { comVinculo } from "./vinculo-pedido.js";
import { aguardaAtualizacaoDoServidor } from "../pagamentos/liberacao.js";
import { agoraOficial, ajustarRelogio, relogioConfiavel, restanteDoPrazo, textoDaContagem } from "../pagamentos/prazo-pix.js";
import { AVISO_PRAZO_ENCERRADO, AVISO_PRAZO_INDISPONIVEL } from "../pagamentos/painel-pix.js";
import { esconderPixVencido, painelDoPedido } from "../pagamentos/condutor-pix.js";
import { iniciarPixAutomatico } from "../pagamentos/pix-automatico.js";

/* HOM-PROD-08B: rever o estado de pagamento/matricula/confirmacao sem recarregar a pagina. Intervalo e teto fixos. */
export const INTERVALO_DE_REVISAO_MS = 20_000;
export const MAXIMO_DE_REVISOES = 45;

/*
 * LINK DE ACESSO QUE NÃO VALEU.
 *
 * O link de "Esqueci minha senha" volta para /meu-potala/configuracoes. Se ele
 * expirou ou já foi usado, o Supabase devolve a pessoa com #error=... na URL e
 * sem sessão, e a tela de visitante aparecia sem explicar nada. A falha é lida
 * antes de o SDK abrir, a URL é limpa e a tela diz o que aconteceu.
 */
export function avisoDoLinkDeAcesso(href) {
  if (new URL(href).searchParams.get("senha") === "atualizada") {
    return `<p class="mp-aviso" role="status" data-aviso-link>Senha atualizada. Entre com a sua nova senha.</p>`;
  }
  const falha = erroDaUrl(href);
  if (!falha) return "";
  const texto = falha.status === "expirado"
    ? "O link que você abriu expirou ou já foi usado. Para criar uma nova senha, toque em Entrar e depois em “Esqueci minha senha”."
    : "Não foi possível validar o link que você abriu. Peça um novo em Entrar, depois em “Esqueci minha senha”.";
  return `<p class="mp-aviso" role="alert" data-aviso-link>${texto}</p>`;
}

export const VISTAS = Object.freeze({ inicio, perfil, cursos, agenda, atendimentos, salvos, historico, acompanhando, notificacoes, configuracoes });
const COLECOES_DA_AREA = Object.freeze(["salvos", "historico", "acompanhando", "inscricoes", "progressos", "agenda", "notificacoes", "preferencias",
  ...(APPOINTMENT_REQUESTS_ENABLED ? ["atendimentos"] : [])]);

export const leituraAindaPertenceASessao = (requisicao, atual, estado) => atual === requisicao
  && estado.status === "autenticado" && estado.usuario?.id === requisicao.usuarioId;

export async function montarMeuPotala({ documento = document, janela = window } = {}) {
  const palco = documento.querySelector("[data-meu-potala]");
  if (!palco) return null;
  const avisoDoLink = avisoDoLinkDeAcesso(janela.location.href);
  if (avisoDoLink) janela.history?.replaceState?.(null, "", janela.location.pathname);
  const conta = await montarConta({ documento, janela });
  if (!conta) return null;
  const { sessao, painel, anunciar } = conta;

  const reduzido = () => Boolean(janela.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  let dados = null;
  let dono = null;
  let pedido = null;
  let desligarVista = null;
  let geracao = 0;
  let esperaDaLimpeza = 0;
  /* A troca de tela com transição ainda por aplicar, se houver (ver avisos.js). */
  let trocaEmCurso = null;

  /* ------------------------------------------------------------------
   * Dados
   * ------------------------------------------------------------------ */

  /*
   * Uma coleção que falha não derruba as outras.
   *
   * Sem a agenda, Salvos continua útil. A tela avisa que parte não carregou e
   * oferece tentar de novo, em vez de uma página inteira de erro.
   */
  function carregarDados() {
    const usuarioId = sessao.obter().usuario?.id;
    if (dados && dono === usuarioId) return Promise.resolve(dados);
    if (pedido?.usuarioId === usuarioId) return pedido.promessa;

    const leituras = COLECOES_DA_AREA.map((nome) => sessao.colecao(nome).listar()
      .then((lista) => ({ nome, lista }))
      .catch((erro) => ({ nome, lista: [], erro })));
    if (APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.opcoesAtendimento()
      .then((lista) => ({ nome: "opcoesAtendimento", lista }))
      .catch((erro) => ({ nome: "opcoesAtendimento", lista: [], erro })));
    if (APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.horariosAtendimento()
      .then((lista) => ({ nome: "horariosAtendimento", lista }))
      .catch((erro) => ({ nome: "horariosAtendimento", lista: [], erro })));
    /* MP-03: profissionais elegiveis e preco oficial. Funcao ausente no banco: null SEM erro (modo anterior, sem inventar nomes). Qualquer outra falha (sessao, 42501, rede) vira `falhas`, e a tela nao oferece horario nem pedido. */
    if (APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.selecaoAtendimento()
      .then((lista) => ({ nome: "selecaoAtendimento", lista }))
      .catch((erro) => ({ nome: "selecaoAtendimento", lista: null, erro })));
    /* Quem atende vê as consultas atribuídas a si; para os demais a lista volta vazia. */
    if (APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.agendaProfissional()
      .then((lista) => ({ nome: "agendaProfissional", lista }))
      .catch((erro) => ({ nome: "agendaProfissional", lista: [], erro })));
    /* O vínculo profissional ativo (decidido no banco) abre a agenda mesmo sem consultas. */
    if (APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.perfisProfissionais()
      .then((lista) => ({ nome: "perfisProfissionais", lista }))
      .catch((erro) => ({ nome: "perfisProfissionais", lista: [], erro })));
    /* PAY-08: no piloto, o servidor devolve somente o pedido exato autorizado para esta conta. */
    if (SUPORTE_PILOTO_PIX && APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.pilotosPix()
      .then((lista) => ({ nome: "pilotosPix", lista }))
      // A Preview pode anteceder a migration: falha fechada, sem expor o piloto nem degradar o restante do Meu Potala.
      .catch(() => ({ nome: "pilotosPix", lista: [] })));
    if (SUPORTE_PILOTO_PIX && APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.opcoesPagamentoPix()
      .then((lista) => ({ nome: "opcoesPagamentoPix", lista }))
      // A Preview pode anteceder PAY-11: falha fechada, sem liberar qualquer botao.
      .catch(() => ({ nome: "opcoesPagamentoPix", lista: [] })));
    /* FIN-PROD-10B: hora do servidor so para a contagem. Qualquer falha: segue com o relogio local, sem marcar falha de dados. */
    if (SUPORTE_PILOTO_PIX && APPOINTMENT_REQUESTS_ENABLED) {
      const antesDaLeitura = performance.now();
      leituras.push(Promise.resolve().then(() => sessao.relogioDoServidor())
        .then((servidorMs) => {
          if (Number.isFinite(servidorMs)) ajustarRelogio(servidorMs, (antesDaLeitura + performance.now()) / 2);
          return { nome: "relogioDoServidor", lista: Number.isFinite(servidorMs) ? servidorMs : null };
        })
        .catch(() => ({ nome: "relogioDoServidor", lista: null })));
    }
    /* PAG-UX-04: vinculo pedido-horario-valor vindo do banco. Preview anterior a migration: lista vazia, sem degradar o resto. */
    if (APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.contextoPedidos()
      .then((lista) => ({ nome: "contextoPedidos", lista }))
      .catch(() => ({ nome: "contextoPedidos", lista: [] })));
    /* Ler pagamentos proprios nao cria cobranca. No piloto, preserva o QR de uma cobranca ja criada apos reload/revogacao. */
    if ((PAGAMENTOS_PIX_ATIVO || PAGAMENTOS_PIX_INFORMATIVO || SUPORTE_PILOTO_PIX) && APPOINTMENT_REQUESTS_ENABLED) leituras.push(sessao.pagamentosPix()
      .then((lista) => ({ nome: "pagamentosPix", lista }))
      .catch((erro) => ({ nome: "pagamentosPix", lista: [], erro })));
    /* Turmas que a conta ministra (vínculo real no banco): entrada na aula sem matrícula. */
    leituras.push(sessao.aulasDoProfessor()
      .then((lista) => ({ nome: "aulasDoProfessor", lista }))
      .catch((erro) => ({ nome: "aulasDoProfessor", lista: [], erro })));
    leituras.push(sessao.inscricoesCursos()
      .then((lista) => ({ nome: "inscricoesCursos", lista }))
      .catch((erro) => ({ nome: "inscricoesCursos", lista: [], erro })));
    leituras.push(sessao.cursosPublicos()
      .then((lista) => ({ nome: "cursosPublicos", lista }))
      .catch((erro) => ({ nome: "cursosPublicos", lista: [], erro })));
    /* "Para você" só recomenda texto do Blog confirmado no ar; sem confirmação, nenhum. */
    leituras.push(lerArtigosPublicados().then((lista) => ({ nome: "textosDoBlog", lista: lista || [] })));
    const requisicao = { usuarioId, promessa: null };
    const promessa = Promise.all(leituras)
      .then(async (respostas) => {
        if (!leituraAindaPertenceASessao(requisicao, pedido, sessao.obter())) return null;
        const resultado = Object.fromEntries(respostas.map(({ nome, lista }) => [nome, lista]));
        resultado.atendimentos ||= [];
        resultado.inscricoesCursos ||= [];
        resultado.cursosPublicos ||= [];
        resultado.opcoesAtendimento ||= [];
        resultado.horariosAtendimento ||= [];
        if (!Array.isArray(resultado.selecaoAtendimento)) resultado.selecaoAtendimento = null;
        resultado.agendaProfissional ||= [];
        resultado.aulasDoProfessor ||= [];
        resultado.perfisProfissionais ||= [];
        resultado.pagamentosPix ||= [];
        resultado.pilotosPix ||= [];
        resultado.opcoesPagamentoPix ||= [];
        resultado.contextoPedidos ||= [];
        resultado.falhas = respostas.filter((resposta) => resposta.erro).map((resposta) => resposta.nome);
        try {
          resultado.contextosSalaCliente = await sessao.contextosSalaCliente(resultado.atendimentos);
        } catch {
          resultado.contextosSalaCliente = [];
          resultado.falhas.push("contextosSalaCliente");
        }
        /* HOM-PROD-08: leitura complementar. Falha aqui nao e falha de dados: a tela so fica sem o detalhe da liberacao. */
        try {
          resultado.estadosLiberacao = await sessao.estadosLiberacao(resultado.atendimentos);
        } catch {
          resultado.estadosLiberacao = [];
        }
        if (!leituraAindaPertenceASessao(requisicao, pedido, sessao.obter())) return null;
        dados = resultado;
        dono = usuarioId;
        return dados;
      })
      .finally(() => {
        if (pedido?.promessa === promessa) pedido = null;
      });
    requisicao.promessa = promessa;
    pedido = requisicao;
    return promessa;
  }

  const trocarNaCopia = (nome, transformar) => {
    if (dados) dados = { ...dados, [nome]: transformar(dados[nome] || []) };
  };
  const acharEm = (nome, id) => (dados?.[nome] || []).find((item) => item.id === id);

  /* ------------------------------------------------------------------
   * Desenho
   * ------------------------------------------------------------------ */

  function ligarVista(nome) {
    desligarVista?.();
    desligarVista = null;
    const vista = VISTAS[nome];
    if (!vista?.ligar || !palco.querySelector("[data-vista]")) return;
    desligarVista = vista.ligar(palco, { sessao, anunciar, atualizar: () => desenhar("atualizacao") }) || null;
  }

  /*
   * O FOCO DEPOIS DE CADA TROCA.
   *
   * Mudou de tela: vai para o título, e a página volta ao topo — é o que um
   * leitor de tela anuncia como "página nova". Redesenhou a mesma tela (removeu
   * um salvo, trocou um filtro, ligou um aviso): o foco fica onde estava, ou no
   * vizinho mais próximo quando o elemento sumiu. Sem isso, quem usa teclado
   * voltaria ao começo do documento a cada clique.
   */
  /*
   * Leva até o trecho pedido no endereço (#id) depois de a tela ser desenhada.
   * Se o trecho está dentro de um <details> fechado (o histórico recolhido), ele
   * abre antes. O foco vai para o título da tela, como em toda troca, e a
   * rolagem para o trecho. Âncora desconhecida não faz nada.
   */
  function revelarAncora(hash = janela.location?.hash || "", { suave = false } = {}) {
    const id = String(hash).replace(/^#/, "");
    if (!id || !/^[A-Za-z][\w-]*$/.test(id)) return false;
    const alvo = documento.getElementById(id);
    if (!alvo || !palco.contains(alvo)) return false;
    const recolhido = alvo.closest?.("details");
    if (recolhido && !recolhido.open) recolhido.open = true;
    palco.querySelector("[data-vista-titulo]")?.focus({ preventScroll: true });
    /* A página rola até o trecho (a faixa de abas nunca rola a página: ver manterAbaAtivaVisivel). */
    const topo = (alvo.getBoundingClientRect?.().top || 0) + (janela.scrollY || 0) - 16;
    janela.scrollTo?.({ top: Math.max(0, topo), behavior: suave && !reduzido() ? "smooth" : "instant" });
    return true;
  }

  /*
   * FIN-PROD-10B | Apos "Confirmar solicitacao" de um atendimento, a pessoa e levada direto ao pagamento do pedido recem-criado
   * (foco e rolagem no painel). Nao cria cobranca: o Pix so nasce no clique de "Pagar com Pix". Sem painel, nada acontece.
   */
  let conduzirAoPagamento = null; /* id do pedido recem-criado (nunca o de um pagamento anterior) */
  /* FIN-PROD-12A: o MESMO id, so para a confirmacao que acabou de acontecer. Aciona o envio ja existente do painel uma unica vez;
   * abrir ou recarregar a pagina nunca preenche isto. */
  let pixAutomaticoPara = null;
  function conduzirAoPainelDePagamento() {
    if (!conduzirAoPagamento) return false;
    const pedidoId = conduzirAoPagamento;
    conduzirAoPagamento = null;
    const automatico = pixAutomaticoPara === pedidoId;
    pixAutomaticoPara = null;
    const painel = painelDoPedido(palco, pedidoId);
    if (!painel) return false;
    painel.focus?.({ preventScroll: true });
    const topo = (painel.getBoundingClientRect?.().top ?? 0) + (globalThis.scrollY ?? 0) - 12;
    globalThis.scrollTo?.({ top: Math.max(0, topo), behavior: reduzido() ? "auto" : "smooth" });
    if (automatico) iniciarPixAutomatico(palco, pedidoId);
    return true;
  }

  function trocar(html, { nome = null, origem }) {
    const focoAntes = documento.activeElement;
    const focoEstavaAqui = focoAntes && focoAntes !== palco && palco.contains(focoAntes);
    const idDoFoco = focoAntes?.id || null;
    const mudaDeTela = origem === "navegacao" || origem === "historico";

    const aplicar = () => {
      /* A faixa de abas nasce de novo com o cabeçalho; a posição dela vem junto (MP-02). */
      const rolagemDaFaixa = palco.querySelector(".mp-nav ul")?.scrollLeft || 0;
      palco.innerHTML = html;
      manterAbaAtivaVisivel(palco.querySelector(".mp-nav ul"), rolagemDaFaixa);
      ligarVista(nome);
    };
    const depois = () => {
      if (nome && conduzirAoPainelDePagamento()) return;
      /*
       * Entrar ou sair redesenha a página inteira, e o botão que tinha o foco —
       * o "Entrar" do convite — deixa de existir. Sem isto o foco caía no corpo
       * do documento, e a rolagem ficava onde o convite estava.
       */
      if (origem === "sessao" && (!documento.activeElement || documento.activeElement === documento.body)) {
        if (nome && revelarAncora()) return;
        janela.scrollTo?.({ top: 0, behavior: "instant" });
        palco.querySelector("[data-vista-titulo]")?.focus({ preventScroll: true });
        return;
      }
      if (mudaDeTela || (origem === "inicial" && nome)) {
        /* Com âncora (#mp-atendimentos-novo), a tela abre já naquele trecho; sem ela, no topo. */
        if (revelarAncora()) return;
        if (!mudaDeTela) return;
        janela.scrollTo?.({ top: 0, behavior: "instant" });
        palco.querySelector("[data-vista-titulo]")?.focus({ preventScroll: true });
        return;
      }
      if (focoEstavaAqui && !focoAntes.isConnected) {
        const alvo = (idDoFoco && documento.getElementById(idDoFoco))
          || palco.querySelector("[data-foco-reserva]")
          || palco.querySelector("[data-vista-titulo]");
        alvo?.focus({ preventScroll: true });
      }
    };

    if (mudaDeTela && typeof documento.startViewTransition === "function" && !reduzido()) {
      const aplicada = documento.startViewTransition(aplicar).updateCallbackDone.then(depois, depois);
      trocaEmCurso = aplicada;
      const soltar = () => {
        if (trocaEmCurso === aplicada) trocaEmCurso = null;
      };
      aplicada.then(soltar, soltar);
    } else {
      aplicar();
      depois();
    }
  }

  async function desenhar(origem = "navegacao") {
    const minha = ++geracao;
    const { rota, encontrada } = roteador.atual();
    const estado = sessao.obter();
    documento.title = `${encontrada ? rota.titulo : "Meu Potala"} — Instituto Potala`;

    if (estado.status === "carregando") return trocar(renderizarCarregando(), { origem: "carregamento" });
    if (!encontrada) return trocar(renderizarNaoEncontrada(), { origem });
    if (estado.status !== "autenticado") return trocar(`${avisoDoLink}${renderizarVisitante(estado, rota.nome)}`, { origem });

    if (!dados || dono !== estado.usuario.id) {
      if (origem !== "atualizacao") trocar(renderizarCarregando(), { origem: "carregamento" });
      await carregarDados();
      if (minha !== geracao || !dados) return;
    }

    const atual = sessao.obter();
    const pedidosPiloto = (dados.pilotosPix || []).map((item) => item?.request_id).filter(Boolean);
    const opcoesPix = Object.fromEntries((dados.opcoesPagamentoPix || []).filter((item) => item?.request_id).map((item) => [item.request_id, item]));
    const pedidosOperacionais = Object.values(opcoesPix).filter((item) => item.mode === "normal" && item.charge_allowed === true).map((item) => item.request_id);
    const temPagamentoPiloto = (dados.pagamentosPix || []).length > 0;
    const contexto = { ...dados, atendimentos: comVinculo(dados.atendimentos, dados.contextoPedidos).map((item) => ({ ...item, salaCliente: dados.contextosSalaCliente?.find((sala) => sala.request_id === item.id)?.state ?? "unavailable", liberacao: dados.estadosLiberacao?.find((estadoLiberacao) => estadoLiberacao.request_id === item.id)?.state ?? null })), estado: atual, agora: agoraOficial(), parametros: new URLSearchParams(janela.location.search), atendimentoDisponivel: APPOINTMENT_REQUESTS_ENABLED,
      /* FIN-PROD-10B: o servidor e a autoridade. Pedido liberado = piloto autorizado OU opcao "normal" com charge_allowed (sem
         autorizacao individual). Ligar PAGAMENTOS_PIX_ATIVO nao descarta as opcoes financeiras nem as autorizacoes: so abre o
         painel tambem para pedidos que o servidor ainda nao liberou, e para esses o servidor recusa a criacao. */
      pagamentosPix: (PAGAMENTOS_PIX_ATIVO || pedidosPiloto.length || pedidosOperacionais.length || temPagamentoPiloto || Object.keys(opcoesPix).length)
        ? { ativo: PAGAMENTOS_PIX_ATIVO, pedidosAutorizados: [...pedidosPiloto, ...pedidosOperacionais], opcoes: opcoesPix, porPedido: pagamentosPorPedido(dados.pagamentosPix), resultados: resultadosPix }
        : PAGAMENTOS_PIX_INFORMATIVO ? { ativo: false, informativo: true, leituraFalhou: dados.falhas.includes("pagamentosPix"), porPedido: pagamentosPorPedido(dados.pagamentosPix) } : null };
    let corpo;
    try {
      corpo = VISTAS[rota.nome].renderizar(contexto);
    } catch (erro) {
      console.error(`Meu Potala: a tela ${rota.nome} não pôde ser desenhada.`, erro);
      corpo = "<p class=\"mp-aviso\" role=\"alert\">Esta parte do seu espaço não pôde ser mostrada agora.</p>";
    }
    const falhou = dados.falhas.length
      ? "<p class=\"mp-aviso\" role=\"status\">Parte do seu espaço não carregou. <button type=\"button\" class=\"mp-link-botao\" data-acao=\"recarregar\">Tentar de novo</button></p>"
      : "";
    trocar(
      `${renderizarCabecalho({ estado: atual, rota, dados })}${falhou}<div class="mp-vista" data-vista="${rota.nome}">${corpo}</div>`,
      { nome: rota.nome, origem },
    );
    agendarRevisao();
    agendarContagem();
  }

  /*
   * FIN-PROD-10 | Contagem regressiva do prazo da reserva do horario (somente apresentacao).
   * O instante final e o prazo oficial gravado pelo servidor (data-prazo-ate); recarregar a pagina nao o reinicia.
   * Ao chegar a zero a tela e redesenhada uma vez com os dados que ja tem (o painel passa a dizer que o prazo terminou).
   * Nunca cancela, libera ou confirma nada: isso continua sendo do servidor.
   */
  let temporizadorDeContagem = 0;
  function pararContagem() {
    if (temporizadorDeContagem) janela.clearInterval?.(temporizadorDeContagem);
    temporizadorDeContagem = 0;
  }
  function agendarContagem() {
    pararContagem();
    if (typeof janela.setInterval !== "function" || !palco.querySelector?.("[data-prazo-ate]")) return;
    temporizadorDeContagem = janela.setInterval(() => {
      const relogios = palco.querySelectorAll?.("[data-prazo-ate]") ?? [];
      if (!relogios.length) { pararContagem(); return; }
      /* O QR vencido sai da tela no mesmo instante (sem esperar a releitura); os demais pagamentos seguem contando. */
      const { escondidos, ativos } = esconderPixVencido(palco, {
        documento,
        restanteMs: (ate) => restanteDoPrazo(ate, agoraOficial()),
        confiavel: relogioConfiavel(),
        textoEncerrado: AVISO_PRAZO_ENCERRADO,
        textoSemReferencia: AVISO_PRAZO_INDISPONIVEL,
        textoContagem: textoDaContagem,
      });
      if (!ativos) pararContagem();
      if (escondidos) aoEncerrarPrazo();
    }, 1000);
  }

  /*
   * O prazo chegou a zero na tela: le o estado REAL no servidor (sem cancelar, liberar ou confirmar nada pelo navegador).
   * - Quem esta digitando num campo nao perde o que escreveu: a leitura espera (nova tentativa a cada 15 s, ate 5 min).
   * - Leitura falhou (rede): redesenha com o que ja se tem, que passa a dizer que o prazo terminou, sem oferecer o QR.
   */
  let tentativasDeFimDePrazo = 0;
  async function aoEncerrarPrazo() {
    const resultado = await revalidarEstado(true).catch(() => "falhou");
    if (resultado === "ocupado" && tentativasDeFimDePrazo < 20 && typeof janela.setTimeout === "function") {
      tentativasDeFimDePrazo += 1;
      janela.setTimeout(aoEncerrarPrazo, 15_000);
      return;
    }
    tentativasDeFimDePrazo = 0;
    if (resultado !== "feito" && resultado !== "ocupado") await desenhar("atualizacao");
  }

  /*
   * HOM-PROD-08B | Atualizacao depois do pagamento, SEM recarregar a pagina.
   * Quando a tela espera algo que o servidor muda sozinho (Pix a pagar, pagamento a processar, confirmacao ou matricula a
   * concluir), le o estado de novo a cada 20 s (ate 45 vezes) e quando a aba volta a ficar visivel (a pessoa pagou no app do
   * banco e voltou). Nunca decide nada: so le o que o servidor gravou. Nao interrompe quem esta digitando, nao roda com a aba
   * escondida, nao troca o que esta na tela por uma leitura que falhou e para sozinho quando o estado e definitivo.
   */
  let temporizadorDeRevisao = 0;
  let revisoes = 0;
  /* Devolve "feito" (releu e redesenhou), "ocupado" (a pessoa digita: nada foi lido), "falhou" (leitura sem sucesso) ou "ignorado". */
  async function revalidarEstado(forcar = false) {
    if (!dados || pedido || trocaEmCurso || (!forcar && !aguardaAtualizacaoDoServidor(dados))) return "ignorado";
    const foco = documento.activeElement;
    if (foco && palco.contains(foco) && foco.matches?.("input, textarea, select")) return "ocupado";
    const antes = dados;
    const donoAntes = dono;
    revisoes += 1;
    dados = null;
    dono = null;
    let novo = null;
    try { novo = await carregarDados(); } catch { novo = null; }
    if (!novo || novo.falhas.length > 0) {
      /* Leitura falhou ou veio incompleta: mantem na tela o que a pessoa ja via (se a sessao ainda e a mesma pessoa). */
      if (sessao.obter().usuario?.id === donoAntes) { dados = antes; dono = donoAntes; }
      return "falhou";
    }
    await desenhar("atualizacao");
    return "feito";
  }
  function agendarRevisao() {
    if (temporizadorDeRevisao || revisoes >= MAXIMO_DE_REVISOES || !dados || !aguardaAtualizacaoDoServidor(dados)) return;
    if (typeof janela.setTimeout !== "function") return;
    temporizadorDeRevisao = janela.setTimeout(async () => {
      temporizadorDeRevisao = 0;
      if (documento.visibilityState !== "hidden") await revalidarEstado().catch(() => null);
      agendarRevisao();
    }, INTERVALO_DE_REVISAO_MS);
  }
  const aoVoltarParaAba = () => {
    if (documento.visibilityState === "hidden" || !dados || !aguardaAtualizacaoDoServidor(dados)) return;
    janela.clearTimeout?.(temporizadorDeRevisao);
    temporizadorDeRevisao = 0;
    revisoes = Math.min(revisoes, MAXIMO_DE_REVISOES - 1);
    revalidarEstado().catch(() => null).finally(() => agendarRevisao());
  };

  /* ------------------------------------------------------------------
   * Ações
   * ------------------------------------------------------------------ */

  async function agir(botao, trabalho, sucesso, rotuloOcupado = null, depois = null) {
    const rotuloAntes = botao?.textContent;
    if (botao) {
      botao.disabled = true;
      botao.setAttribute("aria-busy", "true");
      if (rotuloOcupado) botao.textContent = rotuloOcupado;
    }
    try {
      const retorno = await trabalho();
      if (sucesso) anunciar(sucesso);
      depois?.(retorno);
      desenhar("atualizacao");
    } catch (erro) {
      anunciar(mensagemDoErro(erro));
      if (botao?.isConnected) {
        botao.disabled = false;
        botao.removeAttribute("aria-busy");
        if (rotuloOcupado && rotuloAntes != null) botao.textContent = rotuloAntes;
      }
    }
  }

  const removerDe = (colecao, id) => async () => {
    await sessao.colecao(colecao).remover(id);
    trocarNaCopia(colecao, (lista) => lista.filter((item) => item.id !== id));
  };

  /* Espera a troca de tela já começada aplicar o HTML dela, e a que vier depois, se vier. */
  async function esperarTrocasEmCurso() {
    while (trocaEmCurso) await trocaEmCurso.catch(() => null);
  }

  const aberturaDeAvisos = criarAberturaDeAvisos({
    acharAviso: (id) => acharEm("notificacoes", id),
    persistir: (id, quando) => sessao.colecao("notificacoes").marcarLida(id, quando),
    esperarTroca: esperarTrocasEmCurso,
    /*
     * A cópia e o botão da conta mudam sempre; na tela, só o necessário. A
     * pessoa pode já estar em outra tela, escrevendo (D1): ver refletirAvisoLido.
     */
    aoConfirmar: (id, quando) => {
      trocarNaCopia("notificacoes", (lista) => marcarAvisoNaLista(lista, id, quando));
      conta.recontarAvisos();
      refletirAvisoLido({ palco, rota: roteador.atual().rota, dados, redesenhar: () => desenhar("atualizacao") });
    },
  });

  /* O botão "Mais" da barra do celular: abre e fecha o resto do menu. */
  function alternarMenu(botao, aberto = botao.getAttribute("aria-expanded") !== "true") {
    botao.setAttribute("aria-expanded", String(aberto));
    botao.closest(".mp-nav")?.toggleAttribute("data-aberto", aberto);
  }
  function fecharMenu({ devolverFoco = false } = {}) {
    const botao = palco.querySelector(".mp-nav-mais[aria-expanded='true']");
    if (!botao) return false;
    alternarMenu(botao, false);
    if (devolverFoco) botao.focus({ preventScroll: true });
    return true;
  }

  const ACOES = {
    "abrir-pix-demo": (botao) => abrirPixDemonstrativo(palco, botao),
    "fechar-pix-demo": (botao) => fecharPixDemonstrativo(palco, botao),
    /* PAG-UX-03: so prepara o formulario existente (dispara "change", que descarta revisao e chave anteriores). Nunca envia. */
    "escolher-atendimento": (botao) => { escolherAtendimento(palco, botao); },
    "menu-mais": (botao) => alternarMenu(botao),
    "remover-salvo": (botao, id) => {
      const item = acharEm("salvos", id);
      return agir(botao, removerDe("salvos", id), item ? `“${item.titulo}” saiu de Salvos.` : "Item removido de Salvos.");
    },
    "remover-historico": (botao, id) => agir(botao, removerDe("historico", id), "Removido do histórico."),
    "deixar-de-acompanhar": (botao, id) => {
      const item = acharEm("acompanhando", id);
      return agir(botao, removerDe("acompanhando", id), item ? `Você deixou de acompanhar ${item.rotulo}.` : "Você deixou de acompanhar.");
    },
    "remover-compromisso": (botao, id) => agir(botao, removerDe("agenda", id), "Compromisso removido da agenda."),

    /* Apagar tudo pede um segundo toque em cinco segundos: não há como desfazer. */
    "limpar-historico": (botao) => {
      if (!botao.dataset.confirmando) {
        botao.dataset.confirmando = "true";
        botao.textContent = "Toque de novo para apagar tudo";
        clearTimeout(esperaDaLimpeza);
        esperaDaLimpeza = setTimeout(() => {
          if (!botao.isConnected) return;
          delete botao.dataset.confirmando;
          botao.textContent = "Limpar histórico";
        }, 5000);
        return null;
      }
      clearTimeout(esperaDaLimpeza);
      return agir(botao, async () => {
        await sessao.colecao("historico").limpar();
        trocarNaCopia("historico", () => []);
      }, "Histórico apagado.");
    },

    "marcar-lida": (botao, id) => agir(botao, async () => {
      const quando = new Date().toISOString();
      await sessao.colecao("notificacoes").marcarLida(id, quando);
      trocarNaCopia("notificacoes", (lista) => lista.map((item) => (item.id === id ? { ...item, lidaEm: quando } : item)));
      conta.recontarAvisos();
    }, "Aviso marcado como lido."),

    "marcar-todas": (botao) => agir(botao, async () => {
      const quando = new Date().toISOString();
      const pendentes = notificacoesPermitidas(dados.notificacoes, dados.preferencias).filter((item) => !item.lidaEm);
      for (const item of pendentes) await sessao.colecao("notificacoes").marcarLida(item.id, quando);
      const lidos = new Set(pendentes.map((item) => item.id));
      trocarNaCopia("notificacoes", (lista) => lista.map((item) => (lidos.has(item.id) ? { ...item, lidaEm: quando } : item)));
      conta.recontarAvisos();
    }, "Todos os avisos foram marcados como lidos."),

    /*
     * O link segue normalmente; marcar como lido vai junto, sem segurar a
     * navegação. A cópia, o contador e o botão da conta só mudam quando a
     * gravação confirma (MP-01). Uma falha deixa o aviso novo, como está no banco.
     */
    "abrir-aviso": (_botao, id) => {
      aberturaDeAvisos.abrir(id)?.catch((erro) => console.error("Meu Potala: o aviso lido não pôde ser redesenhado.", erro));
      return null;
    },

    sair: (botao) => agir(botao, () => sessao.sair(), "Você saiu. Até a próxima travessia."),

    recarregar: () => {
      dados = null;
      dono = null;
      return desenhar("atualizacao");
    },
  };

  /* PAY-02: estado so em memoria. A chave de idempotencia fica ate o Pix chegar: repetir o clique reaproveita a mesma cobranca. */
  const resultadosPix = {};
  const chavesPix = new Map();
  const pagamentosPorPedido = (lista) => {
    const mapa = {};
    for (const linha of Array.isArray(lista) ? lista : []) if (linha?.request_id && !(linha.request_id in mapa)) mapa[linha.request_id] = linha;
    return mapa;
  };
  const copiarPix = async (botao) => {
    const campo = botao.closest("[data-pagamento-pix]")?.querySelector("[data-pix-codigo]");
    const texto = campo?.value || "";
    if (!texto) return;
    try {
      await globalThis.navigator.clipboard.writeText(texto);
      anunciar("Código Pix copiado.");
    } catch {
      campo.focus?.(); campo.select?.();
      anunciar("Não foi possível copiar sozinho. O código está selecionado: copie manualmente.");
    }
  };

  const aoClicar = (evento) => {
    if (PAGAMENTOS_PIX_ATIVO || SUPORTE_PILOTO_PIX) {
      const copiar = evento.target.closest?.("[data-acao='copiar-pix']");
      if (copiar && palco.contains(copiar)) { copiarPix(copiar); return; }
    }
    const voltarDaRevisao = evento.target.closest?.("[data-revisao-voltar]");
    if (voltarDaRevisao && palco.contains(voltarDaRevisao)) { sairDaRevisao(voltarDaRevisao.closest("form")); return; }
    const abrir = evento.target.closest?.("[data-conta-abrir]");
    if (abrir) {
      painel.abrir({ estado: abrir.dataset.contaAbrir, origem: abrir });
      return;
    }
    /* Tocar fora do menu aberto, ou num link dele, fecha o menu. */
    if (!evento.target.closest?.(".mp-nav-mais, .mp-nav-extra") || evento.target.closest?.(".mp-nav-extra a")) fecharMenu();
    const botao = evento.target.closest?.("[data-acao]");
    if (!botao || !palco.contains(botao)) return;
    ACOES[botao.dataset.acao]?.(botao, botao.dataset.id);
  };

  const aoMudarPreferencia = (evento) => {
    const formulario = evento.target.closest?.("[data-form='atendimento']");
    if (formulario) {
      delete formulario.dataset.idempotencia;
      sairDaRevisao(formulario, { focar: false });
      aplicarSelecaoNoFormulario(formulario);
      return;
    }
    /* Sem horario: mudar qualquer campo descarta a revisao antiga e a chave do pedido anterior (dados novos, pedido novo). */
    const formularioSemHorario = evento.target.closest?.("[data-form='atendimento-sem-horario']");
    if (formularioSemHorario) {
      delete formularioSemHorario.dataset.idempotencia;
      sairDaRevisao(formularioSemHorario, { focar: false });
      return;
    }
    const chave = evento.target.closest?.("[data-preferencia]");
    if (!chave) return;
    const tipo = chave.dataset.preferencia;
    const ativa = chave.checked;
    const rotulo = TIPOS_DE_NOTIFICACAO.find((opcao) => opcao.id === tipo)?.rotulo || "Aviso";
    chave.disabled = true;

    sessao.colecao("preferencias").gravar(criarPreferencia({ tipo, ativa }))
      .then(() => {
        trocarNaCopia("preferencias", (lista) => [...lista.filter((item) => item.tipo !== tipo), criarPreferencia({ tipo, ativa })]);
        anunciar(`${rotulo}: ${ativa ? "ligado" : "desligado"}.`);
        conta.recontarAvisos();
        desenhar("atualizacao");
      })
      .catch((erro) => {
        chave.checked = !ativa;
        chave.disabled = false;
        anunciar(mensagemDoErro(erro));
      });
  };

  const aoEnviar = (evento) => {
    const pagarCurso = evento.target.closest?.("[data-form='pagar-pix-curso']");
    if (pagarCurso) {
      evento.preventDefault();
      const pedidoId = pagarCurso.getAttribute("data-pedido") || "";
      const aviso = pagarCurso.querySelector("[data-form-status]");
      const campos = Object.fromEntries(new FormData(pagarCurso));
      const recuperar = pagarCurso.getAttribute("data-recuperar") === "true";
      if (!recuperar && (!String(campos.nome || "").trim() || !String(campos.documento || "").trim())) { aviso.textContent = "Informe o nome completo e o CPF ou CNPJ."; return; }
      if (!globalThis.crypto?.randomUUID) { aviso.textContent = "Seu navegador não oferece a proteção necessária para pagar agora."; return; }
      if (!chavesPix.has(`curso:${pedidoId}`)) chavesPix.set(`curso:${pedidoId}`, globalThis.crypto.randomUUID());
      agir(pagarCurso.querySelector("[type='submit']"), async () => {
        const resposta = await sessao.criarPagamentoCurso({ pedidoId, idempotencia: chavesPix.get(`curso:${pedidoId}`), nome: campos.nome, documento: campos.documento });
        if (resposta?.pix) chavesPix.delete(`curso:${pedidoId}`);
        dados = null; dono = null;
      }, null);
      return;
    }
    const cancelarInscricao = evento.target.closest?.("[data-form='cancelar-inscricao-curso']");
    if (cancelarInscricao) {
      evento.preventDefault();
      const id = cancelarInscricao.getAttribute("data-inscricao");
      agir(cancelarInscricao.querySelector("[type='submit']"), async () => {
        await sessao.cancelarInscricaoCurso(id);
        dados = null;
        dono = null;
      }, "Inscrição cancelada.");
      return;
    }
    /* PAY-02: a unica porta para gerar cobranca e este envio, por clique. Abrir a pagina nunca chega aqui. */
    const pagarPix = (PAGAMENTOS_PIX_ATIVO || SUPORTE_PILOTO_PIX) ? evento.target.closest?.("[data-form='pagar-pix']") : null;
    if (pagarPix) {
      evento.preventDefault();
      const pedidoId = pagarPix.getAttribute("data-pedido") || "";
      const campos = Object.fromEntries(new FormData(pagarPix));
      const aviso = pagarPix.querySelector("[data-form-status]");
      /* FIN-PROD-12A: envio acionado pelo app logo apos a confirmacao (mesmo caminho do clique). Marca de uso unico. */
      const automatico = pagarPix.getAttribute("data-automatico") === "true";
      pagarPix.removeAttribute("data-automatico");
      if (automatico && aviso) aviso.textContent = "Preparando seu Pix\u2026";
      if (!globalThis.crypto?.randomUUID) { aviso.textContent = "Seu navegador não oferece a proteção necessária para pagar agora."; return; }
      if (pagarPix.querySelector("[name='documento']") && (!String(campos.nome || "").trim() || !String(campos.documento || "").trim())) { aviso.textContent = "Informe o nome completo e o CPF ou CNPJ."; return; }
      if (pagarPix.querySelector("[type='submit']")?.getAttribute("aria-busy") === "true") return; // envio em andamento: nao gera outra chave
      const chaveDoEnvio = chaveDeEnvio(chavesPix, pedidoId, pagarPix.closest("[data-pagamento-pix]")?.dataset.status, () => globalThis.crypto.randomUUID());
      /* Feedback imediato: o botao fica desabilitado e passa a dizer "Gerando Pix…" durante a requisicao real. */
      agir(pagarPix.querySelector("[type='submit']"), async () => {
        let resposta;
        try {
          resposta = await sessao.criarPagamentoPix({ pedidoId, idempotencia: chaveDoEnvio, nome: campos.nome, documento: campos.documento });
        } catch (erro) {
          /* FIN-PROD-12A: "Preparando seu Pix\u2026" nao pode ficar parado depois de uma falha. A mesma chave recupera a cobranca ja aberta. */
          if (automatico && aviso?.isConnected) aviso.textContent = "N\u00e3o foi poss\u00edvel preparar o Pix agora. Toque em \u201cPagar com Pix\u201d para tentar de novo; nenhuma segunda cobran\u00e7a ser\u00e1 criada.";
          throw erro;
        }
        /* O documento digitado nunca fica na tela nem em memoria: so o resultado volta. */
        resultadosPix[pedidoId] = resposta;
        /* needs_payer: o servidor ja encerrou aquela chave como "cancelado"; o proximo envio (com os dados) usa chave nova. */
        if (resposta?.pix || resposta?.needsPayer) chavesPix.delete(pedidoId);
        dados = null;
        dono = null;
      }, null, "Gerando Pix…");
      return;
    }
    const semHorario = evento.target.closest?.("[data-form='atendimento-sem-horario']");
    if (semHorario) {
      evento.preventDefault();
      const campos = Object.fromEntries(new FormData(semHorario));
      const aviso = semHorario.querySelector("[data-form-status]");
      const opcao = semHorario.querySelector("select[name='ofertaId']")?.selectedOptions?.[0];
      if (!campos.ofertaId || !opcao) { aviso.textContent = "Escolha o serviço."; return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(campos.dataPreferida || ""))) { aviso.textContent = "Escolha o dia de preferência."; return; }
      /* O minimo (hoje, fuso de Sao Paulo) vem do proprio campo; o formulario e novalidate, entao e conferido aqui. */
      const minimo = semHorario.querySelector("input[name='dataPreferida']")?.getAttribute("min") || "";
      if (minimo && String(campos.dataPreferida) < minimo) { aviso.textContent = "Escolha um dia a partir de hoje."; return; }
      if (!["manha", "tarde", "noite"].includes(campos.periodoPreferido)) { aviso.textContent = "Escolha o período."; return; }
      if (periodoEncerrado(String(campos.dataPreferida), campos.periodoPreferido)) { aviso.textContent = "Esse período de hoje já terminou. Escolha outro período ou outro dia."; return; }
      /* Pedido equivalente (mesmo servico, dia e periodo) ainda aguardando: nao cria outro. */
      const servicoEscolhido = String(opcao.dataset.servico || opcao.textContent || "").replace(/ · (Online|Presencial)\s*$/, "").trim();
      if ((dados?.atendimentos || []).some((p) => ["recebida", "em_contato"].includes(p.status) && p.servico === servicoEscolhido
        && p.dataPreferida === campos.dataPreferida && p.periodoPreferido === campos.periodoPreferido)) {
        aviso.textContent = "Você já tem uma solicitação igual aguardando confirmação. Não precisa enviar de novo.";
        return;
      }
      const diaEscolhido = String(campos.dataPreferida).split("-").reverse().join("/");
      if (!globalThis.crypto?.randomUUID) { aviso.textContent = "Seu navegador não oferece a proteção necessária para enviar agora."; return; }
      /* PAG-UX-02: o primeiro envio só abre a revisão (nada é gravado); quem grava é "Confirmar solicitação". */
      if (!emRevisao(semHorario)) {
        aviso.textContent = "";
        entrarNaRevisao(semHorario, linhasDaRevisaoSemHorario({
          servico: servicoEscolhido,
          modalidade: opcao.dataset.modalidade,
          valorTexto: opcao.dataset.valor,
          dia: campos.dataPreferida,
          periodo: semHorario.querySelector("select[name='periodoPreferido']")?.selectedOptions?.[0]?.textContent,
        }), Date.now());
        return;
      }
      if (confirmacaoMuitoRapida(semHorario, Date.now())) return;
      if (semHorario.querySelector("[type='submit']")?.getAttribute("aria-busy") === "true") return;
      semHorario.dataset.idempotencia ||= globalThis.crypto.randomUUID();
      agir(semHorario.querySelector("[type='submit']"), async () => {
        await sessao.solicitarAtendimento({
          idempotencia: semHorario.dataset.idempotencia,
          ofertaId: campos.ofertaId,
          modalidade: opcao.dataset.modalidade === "online" ? "online" : "presencial",
          dataPreferida: campos.dataPreferida,
          periodoPreferido: campos.periodoPreferido,
        });
        delete semHorario.dataset.idempotencia;
        dados = null;
        dono = null;
      }, `Solicitação recebida para ${diaEscolhido}. A equipe vai escolher profissional e horário; ainda não é uma consulta confirmada.`);
      return;
    }
    const pedido = evento.target.closest?.("[data-form='atendimento']");
    if (pedido) {
      evento.preventDefault();
      const campos = Object.fromEntries(new FormData(pedido));
      const aviso = pedido.querySelector("[data-form-status]");
      if (!campos.horarioId) {
        aviso.textContent = "Escolha um horário disponível.";
        return;
      }
      if (!globalThis.crypto?.randomUUID) {
        aviso.textContent = "Seu navegador não oferece a proteção necessária para enviar agora.";
        return;
      }
      /* PAG-UX-02: o primeiro envio só abre a revisão (nada é gravado); quem grava é "Confirmar solicitação". */
      if (!emRevisao(pedido)) { aviso.textContent = ""; entrarNaRevisao(pedido, null, Date.now()); return; }
      if (confirmacaoMuitoRapida(pedido, Date.now())) return;
      if (pedido.querySelector("[type='submit']")?.getAttribute("aria-busy") === "true") return;
      pedido.dataset.idempotencia ||= globalThis.crypto.randomUUID();
      agir(pedido.querySelector("[type='submit']"), async () => {
        const recibo = await sessao.solicitarHorarioAtendimento({ idempotencia: pedido.dataset.idempotencia, horarioId: campos.horarioId });
        delete pedido.dataset.idempotencia;
        dados = null;
        dono = null;
        return recibo?.id ?? null;
      }, "Solicitação recebida. Ela ainda não é uma consulta confirmada.", null, (idDoPedido) => { conduzirAoPagamento = typeof idDoPedido === "string" && idDoPedido ? idDoPedido : null; pixAutomaticoPara = conduzirAoPagamento; });
      return;
    }
    const form = evento.target.closest?.("[data-form='compromisso']");
    if (!form) return;
    evento.preventDefault();
    const campos = Object.fromEntries(new FormData(form));
    const aviso = form.querySelector("[data-form-status]");

    if (!String(campos.titulo || "").trim() || !campos.data || !campos.hora) {
      aviso.textContent = "Diga o quê, o dia e a hora.";
      return;
    }
    let registro;
    try {
      /* "2026-09-20T19:00", sem fuso: o navegador lê como hora local de quem anotou. */
      registro = criarCompromisso({ tipo: "outro", titulo: campos.titulo, inicio: new Date(`${campos.data}T${campos.hora}`), local: campos.local, origem: "pessoal" });
    } catch {
      aviso.textContent = "Confira o dia e a hora.";
      return;
    }
    if (new Date(registro.inicio) < new Date()) {
      aviso.textContent = "Esse horário já passou.";
      return;
    }
    agir(form.querySelector("[type='submit']"), async () => {
      const gravado = await sessao.colecao("agenda").gravar(registro);
      trocarNaCopia("agenda", (lista) => [...lista, gravado || registro]);
    }, `“${registro.titulo}” está na sua agenda.`);
  };

  /* ------------------------------------------------------------------
   * Ligação
   * ------------------------------------------------------------------ */

  const roteador = criarRoteador({ janela, documento, aoMudar: (_resolucao, { origem }) => desenhar(origem) });

  const retrato = (estado) => ({ status: estado.status, usuarioId: estado.usuario?.id || null, perfil: estado.perfil });
  let anterior = retrato(sessao.obter());
  const guardaDeDestino = criarGuardaDeDestino({ sessao, janela, habilitado: APPOINTMENT_REQUESTS_ENABLED });
  const desligarSessao = sessao.assinar((estado) => {
    /* Owner com vínculo profissional ativo fica; os demais papéis administrativos vão para a Central. */
    if (guardaDeDestino(estado)) return;
    const agora = retrato(estado);
    if (agora.usuarioId !== dono) {
      dados = null;
      dono = null;
      pedido = null;
    }
    const mudouPessoa = agora.status !== anterior.status || agora.usuarioId !== anterior.usuarioId;
    const mudouPerfil = agora.perfil !== anterior.perfil;
    anterior = agora;
    if (mudouPessoa) desenhar("sessao");
    else if (mudouPerfil && !palco.querySelector("[data-perfil-form][data-alterado]")) desenhar("atualizacao");
  });

  /*
   * O navegador pode focar uma aba parcialmente visível sem revelar seu anel.
   *
   * SÓ PARA O TECLADO (MP-FIX-03.9). Clique e toque também focam o link — no
   * mousedown, ou no fim do toque —, antes de o clique terminar. Rolar a faixa
   * nesse instante tirava o link de baixo do dedo, o clique acabava em outro
   * lugar e a navegação não acontecia. Para ponteiro, a aba tocada já está à
   * vista; o MP-02 cuida dela depois da troca de tela.
   *
   * A modalidade é a da última entrada: uma tecla devolve o "teclado" na hora,
   * então quem usou o mouse e depois aperta Tab volta a ter a aba revelada.
   */
  let ultimaEntrada = "teclado";
  const aoTeclar = (evento) => {
    ultimaEntrada = "teclado";
    if (evento?.key === "Escape" && fecharMenu({ devolverFoco: true })) evento.stopPropagation?.();
  };
  const aoApontar = () => {
    ultimaEntrada = "ponteiro";
  };
  function aoFocarAba(evento) {
    if (ultimaEntrada !== "teclado") return;
    const aba = evento.target.closest?.(".mp-nav ul a");
    if (!aba) return;
    const faixa = aba.closest("ul");
    manterAbaAtivaVisivel(faixa, faixa.scrollLeft, aba);
  }

  const aoMudarAncora = () => revelarAncora(janela.location?.hash || "", { suave: true });
  janela.addEventListener?.("hashchange", aoMudarAncora);
  documento.addEventListener("visibilitychange", aoVoltarParaAba);
  documento.addEventListener("keydown", aoTeclar, true);
  documento.addEventListener("pointerdown", aoApontar, true);
  palco.addEventListener("focusin", aoFocarAba);
  palco.addEventListener("click", aoClicar);
  palco.addEventListener("change", aoMudarPreferencia);
  palco.addEventListener("submit", aoEnviar);
  roteador.iniciar();

  return {
    roteador,
    desenhar,
    destroy() {
      desligarVista?.();
      desligarSessao();
      roteador.destroy();
      janela.clearTimeout?.(temporizadorDeRevisao);
      temporizadorDeRevisao = 0;
      documento.removeEventListener("visibilitychange", aoVoltarParaAba);
      documento.removeEventListener("keydown", aoTeclar, true);
      janela.removeEventListener?.("hashchange", aoMudarAncora);
      documento.removeEventListener("pointerdown", aoApontar, true);
      palco.removeEventListener("focusin", aoFocarAba);
      palco.removeEventListener("click", aoClicar);
      palco.removeEventListener("change", aoMudarPreferencia);
      palco.removeEventListener("submit", aoEnviar);
    },
  };
}

if (typeof document !== "undefined" && document.querySelector?.("[data-meu-potala]")) {
  montarMeuPotala().catch((erro) => {
    console.error("Não foi possível abrir o Meu Potala.", erro);
    const palco = document.querySelector("[data-meu-potala]");
    if (palco) palco.innerHTML = "<p class=\"mp-aviso\" role=\"alert\">Seu espaço não abriu agora. Recarregue a página em alguns instantes.</p>";
  });
}
