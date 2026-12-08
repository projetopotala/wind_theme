/*
 * MEUS CURSOS.
 *
 * Cada inscrição mostra o que existir: imagem, professor, modalidade, próxima
 * aula, progresso, status e acesso ao conteúdo. O que não existir simplesmente
 * não aparece — um curso presencial não ganha uma barra de "0 de 0 aulas", e um
 * curso aguardando turma não promete uma data.
 *
 * Os concluídos ficam num grupo à parte, embaixo. Misturados, empurrariam para
 * baixo justamente os cursos que ainda pedem alguma coisa da pessoa.
 */

import { fracaoDoProgresso, quandoLegivel, textoDoProgresso } from "../../leituras.js";
import { STATUS_DE_INSCRICAO } from "../../modelos.js";
import { barraDeProgresso, capa, e, leituraFalhou, secao, vazioOuFalha } from "./comum.js";
import { aulasDoProfessor as secaoAulasDoProfessor, avisoDeSala } from "./aulas-do-professor.js";
import { imagemQrDoCopiaECola } from "../../pagamentos/painel-pix.js";
import { ambienteDeDemonstracao, atributosPixDemonstrativo, painelPixDemonstrativo, valorOficial } from "../../pagamentos/pix-demonstracao.js";
import { acessoDisponivelDoCurso, situacaoDoPedidoDeCurso } from "../../pagamentos/liberacao.js";

/*
 * Entrada na aula online. O botao so existe quando o backend entregou um link https valido para
 * esta inscricao (ativa, turma online, proxima aula online). Sem link, mas com aula marcada,
 * avisa em vez de esconder o problema. Presencial, espera e concluido nao mostram nada.
 */
function acessoAAula(inscricao, agora) {
  if (String(inscricao.modalidade).toLowerCase() !== "online") return "";
  if (inscricao.status === "concluido" || inscricao.status === "aguardando_turma") return "";
  if (inscricao.linkAula) {
    return `<a class="mp-botao mp-botao-pequeno mp-botao-aula" href="${e(inscricao.linkAula)}" target="_blank" rel="noopener noreferrer">Entrar na aula online<span class="mp-sr"> de ${e(inscricao.curso)} (abre em nova aba)</span></a>`;
  }
  return avisoDeSala(inscricao, agora);
}

function cartaoDoCurso(inscricao, progresso, agora) {
  const detalhes = [inscricao.professor, inscricao.modalidade].filter(Boolean).join(" · ");
  return `<li class="mp-cartao mp-cartao-curso">
    ${capa(inscricao.imagem, inscricao.curso)}
    <div class="mp-cartao-corpo">
      <p class="mp-status" data-status="${e(inscricao.status)}">${e(STATUS_DE_INSCRICAO[inscricao.status])}</p>
      <h3 class="mp-cartao-titulo">${e(inscricao.curso)}</h3>
      ${detalhes ? `<p class="mp-cartao-detalhe">${e(detalhes)}</p>` : ""}
      ${inscricao.proximaAula ? `<p class="mp-cartao-detalhe">Próxima aula: <strong>${e(quandoLegivel(inscricao.proximaAula, agora))}</strong></p>` : ""}
      ${acessoAAula(inscricao, agora)}
      ${progresso?.total ? `${barraDeProgresso(fracaoDoProgresso(progresso), textoDoProgresso(progresso))}<p class="mp-cartao-detalhe">${e(textoDoProgresso(progresso))}</p>` : ""}
    </div>
    ${acessoDisponivelDoCurso(inscricao) ? '<p class="mp-status" data-status="acesso_disponivel">Acesso disponível</p>' : ""}
    ${inscricao.conteudoHref ? `<a class="mp-botao mp-botao-pequeno mp-botao-secundario" href="${e(inscricao.conteudoHref)}">Acessar conteúdo<span class="mp-sr"> de ${e(inscricao.curso)}</span></a>` : ""}
  </li>`;
}

/* Pedidos de inscricao feitos pelo proprio aluno (PR B). "Matriculada" so depois da aprovacao e, se pago, do pagamento real. */
export const SITUACAO_DO_PEDIDO = Object.freeze({
  solicitada: ["Inscrição solicitada", "O Instituto vai analisar seu pedido."],
  aguardando_pagamento: ["Aguardando pagamento", "Inscrição aprovada. O pagamento online ainda não está disponível; o Instituto entra em contato."],
  pagamento_confirmado: ["Pagamento confirmado", "Pagamento recebido. A matrícula está sendo concluída."],
  matriculada: ["Matrícula confirmada", "Sua vaga está garantida."],
  recusada: ["Inscrição não aprovada", "Fale com o Instituto se tiver dúvidas."],
  cancelada: ["Inscrição cancelada", ""],
});
const reais = (c) => (Number.isInteger(c) ? (c === 0 ? "Gratuito" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(c / 100)) : "");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

export function cursosParaDemonstracao(cursos = []) {
  return (Array.isArray(cursos) ? cursos : []).filter((curso) => curso && typeof curso.id === "string" && String(curso.title || "").trim()).map((curso) => {
    const preco = Number.isInteger(curso.price_cents) && curso.price_cents >= 0 ? curso.price_cents : null;
    return {
      id: curso.id,
      titulo: String(curso.title).trim(),
      modalidade: curso.mode === "online" ? "Online" : "Presencial",
      profissional: String(curso.teacher_name || "").trim(),
      preco,
      valor: preco === 0 ? "Gratuito" : valorOficial(preco),
    };
  });
}

export function catalogoDemonstrativoDeCursos(cursos = []) {
  const lista = cursosParaDemonstracao(cursos);
  if (!lista.length) return "";
  return secao({
    id: "mp-cursos-demonstracao",
    kicker: "Conheça a experiência",
    titulo: "Prévia de pagamento dos cursos",
    corpo: `<p class="mp-nota">A prévia abaixo não solicita inscrição, não ocupa vaga e não realiza pagamentos.</p>
      <ul class="mp-lista-cartoes">${lista.map((curso) => `<li class="mp-cartao mp-cartao-curso" data-curso-demo="${esc(curso.id)}">
        <div class="mp-cartao-corpo">
          <h3 class="mp-cartao-titulo">${esc(curso.titulo)}</h3>
          <p class="mp-cartao-detalhe">${esc([curso.modalidade, curso.profissional].filter(Boolean).join(" · "))}</p>
          <p class="mp-cartao-detalhe"><strong>${esc(curso.valor || "Valor ainda não definido")}</strong></p>
          ${curso.preco > 0 ? `<button class="mp-botao mp-botao-pequeno mp-botao-secundario" type="button" ${atributosPixDemonstrativo({ tipo: "curso", item: curso.titulo, profissional: curso.profissional, modalidade: curso.modalidade, preco: curso.valor })}>Visualizar pagamento Pix</button>` : curso.preco === 0 ? '<p class="mp-nota">Curso explicitamente gratuito: não há cobrança Pix.</p>' : '<p class="mp-nota">A prévia de pagamento fica indisponível até o Instituto definir o valor oficial.</p>'}
        </div>
      </li>`).join("")}</ul>`,
  });
}

export function pedidosDeInscricao(pedidos = []) {
  const lista = (Array.isArray(pedidos) ? pedidos : []).filter((p) => p && SITUACAO_DO_PEDIDO[p.status]);
  if (!lista.length) return "";
  return secao({
    id: "mp-cursos-inscricoes",
    kicker: "Inscrições",
    titulo: "Seus pedidos de inscrição",
    corpo: `<ul class="mp-lista-cartoes">${lista.map((p) => {
      const [rotuloBase, notaBase] = SITUACAO_DO_PEDIDO[p.status];
      /* HOM-PROD-08: a situacao vem do que o servidor gravou (pedido + Pix). Pix agendado/aberto nunca aparece como recebido. */
      const situacao = situacaoDoPedidoDeCurso(p);
      const rotulo = situacao?.rotulo ?? rotuloBase;
      const nota = situacao?.nota ?? notaBase;
      const pode = ["solicitada", "aguardando_pagamento"].includes(p.status);
      const pix = p.pix && typeof p.pix === "object" ? p.pix : null;
      const expirou = pix?.pix_expires_at && new Date(pix.pix_expires_at).getTime() <= Date.now();
      const cobrancaAberta = pix && ["criando", "aguardando_pagamento", "em_processamento"].includes(pix.status) && !expirou;
      const copia = cobrancaAberta && typeof pix.pix_copy_paste === "string" ? pix.pix_copy_paste : "";
      const qr = copia ? imagemQrDoCopiaECola(copia) : null;
      const podePagar = p.status === "aguardando_pagamento" && p.pix_enabled === true && !pix;
      const podeRecuperar = p.status === "aguardando_pagamento" && pix && !copia && !expirou
        && ["criando", "aguardando_pagamento", "em_processamento"].includes(pix.status);
      return `<li class="mp-cartao mp-cartao-curso" data-inscricao-curso="${esc(p.id)}">
        <div class="mp-cartao-corpo">
          <p class="mp-status" data-status="${esc(p.status)}"${situacao ? ` data-situacao="${esc(situacao.id)}"` : ""}>${esc(rotulo)}</p>
          <h3 class="mp-cartao-titulo">${esc(p.course_title || "Curso")}</h3>
          <p class="mp-cartao-detalhe">${esc([p.mode === "online" ? "Online" : "Presencial", reais(p.price_cents)].filter(Boolean).join(" · "))}</p>
          ${nota ? `<p class="mp-cartao-detalhe">${esc(nota)}</p>` : ""}
          ${pix ? `<section class="mp-pagamento" aria-label="Pagamento Pix do curso"><p class="mp-cartao-detalhe"><strong>Situação do Pix:</strong> ${esc(pix.status === "recebido" && situacao ? situacao.rotulo : expirou ? "Prazo encerrado — em conferência" : situacao?.rotulo ?? (pix.status || "aguardando"))}</p>${qr ? `<img class="mp-pix-qr" src="${esc(qr)}" alt="QR Code Pix da inscrição em ${esc(p.course_title || "curso")}" width="200" height="200">` : ""}${copia ? `<label>Pix Copia e Cola<textarea class="mp-pix-codigo" readonly rows="4" data-pix-codigo>${esc(copia)}</textarea></label><button class="mp-botao mp-botao-pequeno" type="button" data-acao="copiar-pix">Copiar código Pix</button>` : ""}${expirou ? '<p class="mp-nota">Não utilize este código. O Instituto conferirá a cobrança existente antes de qualquer nova tentativa.</p>' : ""}</section>` : ""}
          ${podePagar && !copia ? `<form class="mp-form" data-form="pagar-pix-curso" data-pedido="${esc(p.id)}"><p class="mp-nota">O nome e o documento são enviados diretamente ao Asaas e não ficam guardados no Portal.</p><label>Nome completo<input name="nome" autocomplete="name" maxlength="120" required></label><label>CPF ou CNPJ<input name="documento" inputmode="numeric" autocomplete="off" maxlength="18" required></label><p class="mp-form-status" data-form-status role="status"></p><button class="mp-botao mp-botao-pequeno" type="submit">Pagar com Pix</button></form>` : ""}
          ${podeRecuperar ? `<form class="mp-form" data-form="pagar-pix-curso" data-pedido="${esc(p.id)}" data-recuperar="true"><p class="mp-form-status" data-form-status role="status"></p><button class="mp-botao mp-botao-pequeno mp-botao-secundario" type="submit">Recuperar Pix existente</button></form>` : ""}
          ${pode && !pix ? `<form class="mp-form" data-form="cancelar-inscricao-curso" data-inscricao="${esc(p.id)}"><p class="mp-form-status" data-form-status role="alert"></p><button class="mp-botao mp-botao-pequeno mp-botao-secundario" type="submit">Cancelar inscrição</button></form>` : ""}
          ${pode && pix ? '<p class="mp-nota">Para cancelar uma inscrição com Pix, fale com o Instituto para revisão financeira.</p>' : ""}
        </div>
      </li>`;
    }).join("")}</ul>`,
  });
}

export default {
  renderizar({ inscricoes, progressos, agora, inscricoesCursos = [], cursosPublicos = [], aulasDoProfessor = [], falhas = [], estado = null }) {
    /* Turmas que a pessoa ministra vêm primeiro; não dependem de inscrição nem de pagamento. */
    /* FIN-PROD-10: QR e botoes de demonstracao so em ambiente de demonstracao; conta real nunca ve um QR ficticio. */
    const catalogoDemonstrativo = ambienteDeDemonstracao(estado) ? catalogoDemonstrativoDeCursos(cursosPublicos) : "";
    const demonstracao = catalogoDemonstrativo ? `${catalogoDemonstrativo}${painelPixDemonstrativo("curso")}` : "";
    const pedidos = `${secaoAulasDoProfessor(aulasDoProfessor, agora)}${pedidosDeInscricao(inscricoesCursos)}${demonstracao}`;
    /* Com alguma leitura falha, o que chegou aparece, mas a lista não é dada como vazia. */
    const algumaFalha = leituraFalhou(falhas, "inscricoes", "inscricoesCursos", "aulasDoProfessor");
    if (!inscricoes.length && pedidos && !algumaFalha) return pedidos;
    if (!inscricoes.length) {
      return `${pedidos}${secao({
        id: "mp-cursos",
        kicker: "Meus cursos",
        titulo: algumaFalha ? "Seus cursos" : "Nenhum curso por enquanto",
        corpo: vazioOuFalha({ falhas, colecoes: ["inscricoes", "inscricoesCursos", "aulasDoProfessor"], textoDaFalha: "Não conseguimos carregar os seus cursos agora.", texto: "Quando você se inscrever em um curso, ele aparece aqui com a próxima aula e o seu progresso.", link: { href: "/cursos.html", texto: "Conhecer os cursos" } }),
      })}`;
    }

    const porInscricao = new Map(progressos.map((progresso) => [progresso.inscricaoId, progresso]));
    const ativos = inscricoes.filter((inscricao) => inscricao.status !== "concluido");
    const concluidos = inscricoes.filter((inscricao) => inscricao.status === "concluido");

    const emAndamento = ativos.length
      ? secao({
        id: "mp-cursos-ativos",
        kicker: "Em curso",
        titulo: "O que você está fazendo",
        corpo: `<ul class="mp-lista-cartoes">${ativos.map((inscricao) => cartaoDoCurso(inscricao, porInscricao.get(inscricao.id), agora)).join("")}</ul>`,
      })
      : "";

    const terminados = concluidos.length
      ? secao({
        id: "mp-cursos-concluidos",
        classe: "mp-secao-discreta",
        kicker: "Concluídos",
        titulo: "O que você já atravessou",
        corpo: `<ul class="mp-lista-cartoes">${concluidos.map((inscricao) => cartaoDoCurso(inscricao, porInscricao.get(inscricao.id), agora)).join("")}</ul>`,
      })
      : "";

    return `${pedidos}${emAndamento}${terminados}`;
  },
};
