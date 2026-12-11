import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { caminhosDaConsulta, correspondeAoElenco, fichaOracularDaConsulta, recusaConsulta, termosDoElenco } from "../../outputs/js/atendimentos/consulta-elenco.js";
import { conectarConsultas } from "../../outputs/js/atendimentos/sincronizar-consultas.js";
import { filtrarOfertas, renderizarOfertas } from "../../outputs/js/atendimentos/catalogo-publico.js";
import { enviarRetorno } from "../../outputs/js/atendimentos/feedback.js";

const pagina = readFileSync(new URL("../../outputs/atendimentos.html", import.meta.url), "utf8");
const diretorio = readFileSync(new URL("../../outputs/js/atendimentos/diretorio.js", import.meta.url), "utf8");

test("frases do cliente encontram a prática ou um destino institucional verificável", () => {
  const casos = [
    ["É minha primeira visita", "recepcao.html#primeiro-passo"],
    ["Procuro um oráculo", "oraculos.html"],
    ["Quero atendimento online", "atendimentos.html?modalidade=online#explorar-atendimentos"],
    ["Estou procurando um profissional", "especialistas.html"],
    ["Estou com dificuldades para dormir", "recepcao.html#fale-conosco"],
    ["Preciso de orientação", "recepcao.html#fale-conosco"],
    ["Quero aprender Yoga", "atividades.html"],
    ["Quero conhecer um curso de astrologia", "cursos.html"],
    ["Quero participar de uma atividade", "atividades.html"],
  ];
  for (const [frase, href] of casos) assert.ok(caminhosDaConsulta(frase).some((item) => item.href === href), frase);
  for (const [frase, nome] of [["Procuro psicoterapia", "Psicoterapia"], ["Gostaria de uma massagem", "Massagem"], ["Quero conhecer acupuntura", "Acupuntura"]]) {
    assert.equal(correspondeAoElenco(nome, termosDoElenco(frase)), true, frase);
  }
  assert.ok(caminhosDaConsulta("Não sei qual técnica escolher").some((item) => item.href.startsWith("recepcao.html")));
  assert.ok(caminhosDaConsulta("Não sei qual técnica escolher").some((item) => item.href.endsWith("#aconselhamento-holistico")));
});

test("negação e consulta vazia não fingem uma recomendação", () => {
  assert.equal(recusaConsulta("Não quero massagem"), true);
  assert.deepEqual(caminhosDaConsulta("Não quero massagem"), []);
  assert.deepEqual(caminhosDaConsulta(""), []);
  assert.deepEqual(termosDoElenco("É minha primeira visita"), []);
  assert.equal(correspondeAoElenco("Massagem", []), false);
  assert.deepEqual(termosDoElenco("Quero conhecer"), []);
  assert.deepEqual(caminhosDaConsulta("Quero conhecer"), []);
  assert.match(diretorio, /orientacaoSemTermo && !caminhosDaConsulta\(consulta\)\.length/);
  assert.match(diretorio, /item\.hidden = recusando \|\| orientacaoSemTermo/);
  assert.ok(caminhosDaConsulta("Tenho fibromialgia").some((item) => item.href.startsWith("recepcao.html")));
});

test("digitação, filtros rápidos e limpeza sincronizam as duas pesquisas sem recursão", () => {
  const abertura = new EventTarget();
  const campo = new EventTarget();
  campo.value = "";
  let renderizacoes = 0;
  let textoAbertura = "";
  abertura.addEventListener("resource-hero:set-query", (evento) => { textoAbertura = evento.detail.query; });
  const aplicar = conectarConsultas({ abertura, campo, atualizar: () => { renderizacoes += 1; } });
  abertura.dispatchEvent(new CustomEvent("resource-hero:query-change", { detail: { query: "Procuro um oráculo" } }));
  assert.equal(campo.value, "Procuro um oráculo");
  assert.equal(renderizacoes, 1);
  campo.value = "Psicoterapia";
  campo.dispatchEvent(new Event("input"));
  assert.equal(textoAbertura, "Psicoterapia");
  assert.equal(renderizacoes, 2);
  abertura.dispatchEvent(new CustomEvent("resource-hero:query-change", { detail: { query: "Online", chip: true } }));
  assert.equal(campo.value, "Online");
  abertura.dispatchEvent(new CustomEvent("resource-hero:query-change", { detail: { query: "", chip: true } }));
  assert.equal(campo.value, "");
  aplicar("Massagem");
  assert.equal(textoAbertura, "Massagem");
  aplicar("");
  assert.equal(textoAbertura, "");
  assert.equal(renderizacoes, 6);
});

test("catálogo oficial simulado filtra profissional, modalidade e técnica sem inventar disponibilidade", () => {
  const ofertas = [
    { id: "a", service: "Psicoterapia", summary: "Escuta", modality: "online", professionals: ["Ana"] },
    { id: "b", service: "Massagem", summary: "Prática corporal", modality: "presencial", professionals: ["Bia"] },
  ];
  assert.deepEqual(filtrarOfertas(ofertas, "Ana", "online", "Ana").map((item) => item.id), ["a"]);
  assert.deepEqual(filtrarOfertas(ofertas, "massagem", "presencial").map((item) => item.id), ["b"]);
  assert.deepEqual(filtrarOfertas(ofertas, "massagem", "online"), []);
  assert.deepEqual(filtrarOfertas([], "", "online"), []);
  const status = { textContent: "" };
  const lista = { replaceChildren(...itens) { this.itens = itens; } };
  const raiz = { querySelector(seletor) { return seletor.includes("status") ? status : lista; }, ownerDocument: { createElement() { return { append() {}, setAttribute() {} }; } } };
  renderizarOfertas(raiz, [], "vazio");
  assert.match(status.textContent, /Ainda não há ofertas/);
  renderizarOfertas(raiz, [], "indisponivel");
  assert.match(status.textContent, /indisponível/);
});

test("modalidade oracular específica abre a ficha existente", () => {
  const fichas = [{ nome: "Tarô de Marselha", href: "oraculos.html#taro-de-marselha" }, { nome: "Búzios", href: "oraculos.html#buzios" }];
  assert.equal(fichaOracularDaConsulta("Quero conhecer Tarô de Marselha", fichas)?.href, "oraculos.html#taro-de-marselha");
  assert.equal(fichaOracularDaConsulta("Não quero Tarô de Marselha", fichas), null);
});

test("o catálogo permanece separado do elenco e não põe frases livres em URLs", () => {
  assert.match(diretorio, /buscarOfertasPublicas\(\)/);
  assert.doesNotMatch(readFileSync(new URL("../../outputs/js/sections/resource-hero.js", import.meta.url), "utf8"), /encodeURIComponent\(query\.trim\(\)\)/);
  assert.match(pagina, /id="tecnicas"/);
  assert.match(pagina, /id="catalogo"/);
  assert.match(pagina, /data-care-feedback/);
});

test("retorno do visitante confirma somente envio real, limita texto e evita duplicação", async () => {
  const grupo = { disabled: false };
  const status = { textContent: "" };
  const enviados = [];
  const enviar = async (dados) => { enviados.push(dados); };
  await enviarRetorno({ resposta: "partial", sugestao: "x".repeat(550), grupo, status, enviar });
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].kind, "retorno-recepcao");
  assert.equal(enviados[0].page, "/atendimentos.html");
  assert.equal(enviados[0].details.suggestion.length, 500);
  assert.match(status.textContent, /enviado à equipe/);
  await enviarRetorno({ resposta: "partial", sugestao: "repetição", grupo, status, enviar });
  assert.equal(enviados.length, 1);
  const outroGrupo = { disabled: false };
  const outroStatus = { textContent: "" };
  await enviarRetorno({ resposta: "no", sugestao: "sem dados pessoais", grupo: outroGrupo, status: outroStatus, enviar: async () => { throw Error("rede"); } });
  assert.equal(outroGrupo.disabled, false);
  assert.match(outroStatus.textContent, /Não foi possível enviar/);
});
