import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import atendimentos from "../../outputs/js/conta/spa/vistas/atendimentos.js";
import cursos, { catalogoDemonstrativoDeCursos, cursosParaDemonstracao } from "../../outputs/js/conta/spa/vistas/cursos.js";
import { atributosPixDemonstrativo, AVISO_PIX_DEMONSTRACAO, ilustracaoQrDemonstrativa, painelPixDemonstrativo, valorOficial } from "../../outputs/js/conta/pagamentos/pix-demonstracao.js";
import { PAGAMENTOS_PIX_ATIVO } from "../../outputs/js/conta/pagamentos/config.js";

const ler = (caminho) => readFileSync(new URL(caminho, import.meta.url), "utf8");
const OPCOES = [{ id: "of-paga", service: "Meditação", modality: "online" }, { id: "of-sem", service: "Escuta", modality: "in_person" }];
const SELECAO = [
  { offering_id: "of-paga", professionals: [{ id: "p1", name: "Ana" }, { id: "p2", name: "Bia" }], price_cents: 15000, currency: "BRL" },
  { offering_id: "of-sem", professionals: [{ id: "p3", name: "Caio" }], price_cents: null, currency: null },
];
const HORARIOS = [{ id: "h1", offering_id: "of-paga", professional_profile_id: "p1", starts_at: "2099-01-10T13:00:00Z", ends_at: "2099-01-10T14:00:00Z" }];

test("padrão gráfico é estático, marcado e não contém QR, BR Code ou payload pagável", () => {
  const html = `${ilustracaoQrDemonstrativa()}${painelPixDemonstrativo("curso")}`;
  assert.equal(AVISO_PIX_DEMONSTRACAO, "DEMONSTRAÇÃO — Este QR Code não realiza pagamentos.");
  assert.match(html, /DEMONSTRAÇÃO/);
  assert.match(html, /Ilustração não pagável/);
  assert.equal((html.match(/data-cheia/g) || []).length > 10, true);
  for (const proibido of ["000201", "br.gov.bcb.pix", "pix_copy_paste", "Copia e Cola", "textarea", "canvas", "qrcode", "asaas", "provider_payment"]) {
    assert.equal(html.toLowerCase().includes(proibido.toLowerCase()), false, proibido);
  }
});

test("atributos escapam dados e só existem com item e preço oficiais", () => {
  assert.equal(atributosPixDemonstrativo({ tipo: "curso", item: "Curso", preco: "" }), "");
  const attrs = atributosPixDemonstrativo({ tipo: "curso", item: '<img onerror="x">', preco: "R$ 10,00" });
  assert.match(attrs, /data-acao="abrir-pix-demo"/);
  assert.equal(attrs.includes("<img"), false);
  assert.match(attrs, /&lt;img onerror=&quot;x&quot;&gt;/);
});

test("atendimento pago mostra preço e prévia; sem preço nunca inventa valor", () => {
  const html = atendimentos.renderizar({ atendimentos: [], opcoesAtendimento: OPCOES, horariosAtendimento: HORARIOS, selecaoAtendimento: SELECAO, atendimentoDisponivel: true, falhas: [] });
  assert.match(html, /Meditação/);
  assert.match(html.replace(/\u00a0/g, " "), /R\$\s?150,00/);
  /* PAG-UX-03: o catálogo não tem mais link de Pix; a demonstração aparece só no contexto de um pedido. */
  assert.doesNotMatch(html, /data-demo-tipo="atendimento"/);
  assert.doesNotMatch(html, /abrir-pix-demo/);
  assert.match(html, /Valor ainda não definido/);
  const itemSemPreco = html.match(/<li[^>]+data-servico-id="of-sem"[\s\S]*?<\/li>/)?.[0] || "";
  assert.equal(itemSemPreco.includes("abrir-pix-demo"), false);
});

test("oferta multiprofissional preserva escolha explícita e a prévia não envia formulário", () => {
  const html = atendimentos.renderizar({ atendimentos: [], opcoesAtendimento: [OPCOES[0]], horariosAtendimento: HORARIOS, selecaoAtendimento: [SELECAO[0]], atendimentoDisponivel: true, falhas: [] });
  assert.match(html, /Ana/); assert.match(html, /Bia/);
  assert.doesNotMatch(html, /data-demo-selecao/);
  assert.doesNotMatch(html, /data-form="pagar-pix"/);
  assert.doesNotMatch(html, /Confirmar pagamento|Já paguei|Pagar agora/);
});

test("ausência de horário ainda permite somente a prévia do serviço pago, sem simular reserva", () => {
  const html = atendimentos.renderizar({ atendimentos: [], opcoesAtendimento: [OPCOES[0]], horariosAtendimento: [], selecaoAtendimento: [SELECAO[0]], atendimentoDisponivel: true, falhas: [] });
  assert.doesNotMatch(html, /Visualizar pagamento Pix/);
  assert.match(html, /Escolher atendimento/);
  assert.match(html, /Não há horários abertos agora/);
  assert.doesNotMatch(html, /data-demo-horario="[^"]+"/);
});

test("curso pago recebe prévia; gratuito e sem preço não recebem cobrança demonstrativa", () => {
  const brutos = [
    { id: "pago", title: "Curso pago", mode: "online", teacher_name: "Lia", price_cents: 19900 },
    { id: "gratis", title: "Curso gratuito", mode: "in_person", price_cents: 0 },
    { id: "sem", title: "Curso sem preço", mode: "online", price_cents: null },
  ];
  const modelos = cursosParaDemonstracao(brutos);
  assert.deepEqual(modelos.map((c) => c.valor), [valorOficial(19900), "Gratuito", ""]);
  const html = catalogoDemonstrativoDeCursos(brutos);
  assert.equal((html.match(/data-demo-tipo="curso"/g) || []).length, 1);
  assert.match(html, /Curso explicitamente gratuito/);
  assert.match(html, /indisponível até o Instituto definir o valor oficial/);
  const tela = cursos.renderizar({ estado: { demonstracao: true }, inscricoes: [], progressos: [], agora: new Date(), inscricoesCursos: [], cursosPublicos: brutos, aulasDoProfessor: [], falhas: [] });
  assert.match(tela, new RegExp(AVISO_PIX_DEMONSTRACAO));
  /* FIN-PROD-10: conta real nunca recebe o QR de demonstração. */
  const real = cursos.renderizar({ inscricoes: [], progressos: [], agora: new Date(), inscricoesCursos: [], cursosPublicos: brutos, aulasDoProfessor: [], falhas: [] });
  assert.equal(new RegExp(AVISO_PIX_DEMONSTRACAO).test(real), false);
});

test("reload recompõe a mesma prévia sem estado financeiro ou gravação", () => {
  assert.equal(painelPixDemonstrativo("atendimento"), painelPixDemonstrativo("atendimento"));
  const fonte = ler("../../outputs/js/conta/pagamentos/pix-demonstracao.js");
  for (const chamada of ["fetch(", ".rpc(", ".from(", "create-appointment-payment", "create-course-payment", "request_course_enrollment", "submit_appointment"]) {
    assert.equal(fonte.includes(chamada), false, chamada);
  }
});

test("harness é isolado do banco e a ação da SPA chama somente o módulo local", () => {
  const harness = ler("../../outputs/pix-demo-harness.html");
  const app = ler("../../outputs/js/conta/spa/app.js");
  assert.match(harness, /noindex,nofollow/);
  assert.match(harness, /Dados sintéticos/);
  assert.doesNotMatch(harness, /supabase|asaas|copia e cola|qrcode/i);
  assert.match(app, /"abrir-pix-demo": \(botao\) => abrirPixDemonstrativo\(palco, botao\)/);
  assert.match(app, /"fechar-pix-demo": \(botao\) => fecharPixDemonstrativo\(palco, botao\)/);
});

test("flags financeiras continuam fechadas e nenhum arquivo financeiro foi criado", () => {
  assert.equal(PAGAMENTOS_PIX_ATIVO, false);
  const config = ler("../../outputs/js/conta/pagamentos/config.js");
  assert.match(config, /PAGAMENTOS_PIX_ATIVO = false/);
  const diffAlvo = ["supabase/migrations", "supabase/functions", "supabase/rollbacks"];
  const fontes = [
    ler("../../outputs/js/conta/pagamentos/pix-demonstracao.js"),
    ler("../../outputs/js/conta/spa/vistas/atendimentos.js"),
    ler("../../outputs/js/conta/spa/vistas/cursos.js"),
  ].join("\n");
  for (const alvo of diffAlvo) assert.equal(fontes.includes(alvo), false);
});

test("CSS cobre 320/390, teclado, alto contraste e não cria overflow horizontal", () => {
  const css = ler("../../outputs/css/conta.css");
  assert.match(css, /\.mp-pix-demo\[hidden\]/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.mp-pix-demo-layout/);
  assert.match(css, /minmax\(0, 1fr\)/);
  assert.match(css, /overflow-wrap: anywhere/);
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*\.mp-pix-demo/);
  const painel = painelPixDemonstrativo("curso");
  assert.match(painel, /role="status"/);
  assert.match(painel, /role="img"/);
  assert.match(painel, /tabindex="-1"/);
  assert.match(painel, /type="button" data-acao="fechar-pix-demo"/);
});
