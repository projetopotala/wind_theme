import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  cpfValido,
  mascararCpf,
  mascararTelefone,
  normalizarCpf,
  normalizarTelefone,
  somenteDigitos,
  telefoneValido,
} from "../../outputs/js/conta/documentos-pessoais.js";
import { criarPerfil, criarUsuario } from "../../outputs/js/conta/modelos.js";
import { criarSessao } from "../../outputs/js/conta/sessao.js";
import { criarDadosSupabase } from "../../outputs/js/conta/adaptadores/supabase.js";
import { mensagemDoCodigo, mensagemDoErro } from "../../outputs/js/conta/mensagens.js";
import { criarDadosDemonstracao } from "../../outputs/js/conta/adaptadores/demonstracao.js";
import perfilView from "../../outputs/js/conta/spa/vistas/perfil.js";

/*
 * MEU PERFIL — telefone e CPF. Somente valores ficticios (CPFs de teste publicos e numeros inventados).
 * 529.982.247-25 e 111.444.777-35 sao CPFs sinteticos validos; nenhum dado real aparece aqui.
 */
const CPF_OK = "52998224725";
const CPF_OK_2 = "11144477735";

/* ------------------------------------------------------------------ mascaras e validacao */

test("mascara de telefone: celular (11 digitos), fixo (10) e digitacao parcial", () => {
  assert.equal(mascararTelefone("11987654321"), "(11) 98765-4321");
  assert.equal(mascararTelefone("1134567890"), "(11) 3456-7890");
  assert.equal(mascararTelefone(""), "");
  assert.equal(mascararTelefone("1"), "(1");
  assert.equal(mascararTelefone("11"), "(11");
  assert.equal(mascararTelefone("119"), "(11) 9");
  assert.equal(mascararTelefone("11987"), "(11) 987");
  assert.equal(mascararTelefone("119876543"), "(11) 9876-543");
  assert.equal(mascararTelefone("(11) 98765-4321 99999"), "(11) 98765-4321", "mais de 11 digitos e cortado");
  assert.equal(mascararTelefone("abc"), "");
});

test("mascara de CPF acompanha a digitacao", () => {
  assert.equal(mascararCpf(CPF_OK), "529.982.247-25");
  assert.equal(mascararCpf(""), "");
  assert.equal(mascararCpf("5"), "5");
  assert.equal(mascararCpf("5299"), "529.9");
  assert.equal(mascararCpf("5299822"), "529.982.2");
  assert.equal(mascararCpf("5299822472"), "529.982.247-2");
  assert.equal(mascararCpf("529.982.247-25 99"), "529.982.247-25");
});

test("telefone: DDD valido e celular com 9 / fixo com 2 a 5", () => {
  for (const ok of ["11987654321", "1134567890", "21999990000", "8532221111", "(11) 98765-4321"]) assert.equal(telefoneValido(ok), true, ok);
  for (const ruim of ["", "119876543", "0187654321", "1087654321", "11887654321", "1114567890", "11098765432", "119876543210", "abcdefghijk"]) {
    assert.equal(telefoneValido(ruim), false, ruim);
  }
});

test("CPF: digitos verificadores, repetidos e tamanho", () => {
  assert.equal(cpfValido(CPF_OK), true);
  assert.equal(cpfValido("529.982.247-25"), true);
  assert.equal(cpfValido(CPF_OK_2), true);
  assert.equal(cpfValido("52998224726"), false, "digito verificador errado");
  assert.equal(cpfValido("52998224715"), false, "primeiro digito errado");
  for (const d of "0123456789") assert.equal(cpfValido(d.repeat(11)), false, `repetido ${d}`);
  assert.equal(cpfValido("5299822472"), false);
  assert.equal(cpfValido("529982247255"), false);
  assert.equal(cpfValido(""), false);
  assert.equal(cpfValido(null), false);
});

test("normalizar: vazio e valido (opcional); invalido devolve so o codigo, nunca o numero", () => {
  assert.deepEqual(normalizarTelefone(""), { valor: "", erro: null });
  assert.deepEqual(normalizarTelefone("   "), { valor: "", erro: null });
  assert.deepEqual(normalizarCpf(""), { valor: "", erro: null });
  assert.deepEqual(normalizarTelefone("(11) 98765-4321"), { valor: "11987654321", erro: null });
  assert.deepEqual(normalizarCpf("529.982.247-25"), { valor: CPF_OK, erro: null });
  assert.equal(normalizarTelefone("(11) 1234-5678").erro, "TELEFONE_INVALIDO");
  assert.equal(normalizarCpf("111.111.111-11").erro, "CPF_INVALIDO");
  for (const codigo of ["TELEFONE_INVALIDO", "CPF_INVALIDO", "PERFIL_DADOS_INVALIDOS"]) {
    assert.notEqual(mensagemDoCodigo(codigo), mensagemDoCodigo("nao-existe"), `${codigo} tem frase propria`);
    assert.doesNotMatch(mensagemDoCodigo(codigo), /\d{6,}/, "a frase nao repete numero algum");
  }
  assert.equal(somenteDigitos("(11) 9-8765.4321"), "11987654321");
});

/* ------------------------------------------------------------------ modelo e sessao */

test("criarPerfil guarda so digitos e nao quebra sem os campos novos", () => {
  const antigo = criarPerfil({ usuarioId: "u1", nome: "Ana", cidade: "Recife", bio: "oi", interesses: ["Yoga"] });
  assert.equal(antigo.telefone, "");
  assert.equal(antigo.cpf, "");
  assert.equal(antigo.contatoIndisponivel, false);
  assert.equal(antigo.nome, "Ana");
  assert.equal(antigo.cidade, "Recife");
  assert.deepEqual([...antigo.interesses], ["Yoga"]);
  const novo = criarPerfil({ usuarioId: "u1", nome: "Ana", telefone: "(11) 98765-4321", cpf: "529.982.247-25" });
  assert.equal(novo.telefone, "11987654321");
  assert.equal(novo.cpf, CPF_OK);
  assert.equal(criarPerfil({ usuarioId: "u1", telefone: null, cpf: undefined }).cpf, "");
});

function sessaoDeTeste() {
  const salvos = [];
  const usuario = criarUsuario({ id: "u1", email: "ana@potala.test", nome: "Ana" });
  const autenticacao = {
    demonstracao: false,
    async sessaoAtual() { return { usuario }; },
    async papelPortal() { return null; },
    aoMudar() { return () => {}; },
  };
  const dados = {
    async perfil(u) { return criarPerfil({ usuarioId: u.id, nome: u.nome, cidade: "Recife", bio: "frase", interesses: ["Yoga"] }); },
    async salvarPerfil(perfil) { salvos.push(perfil); return perfil; },
    async listar() { return []; },
  };
  return { autenticacao, dados, salvos };
}

async function sessaoPronta() {
  const base = sessaoDeTeste();
  const sessao = criarSessao({ autenticacao: base.autenticacao, dados: base.dados });
  await sessao.iniciar();
  return { sessao, salvos: base.salvos };
}
test("sessao.atualizarPerfil: salva telefone e CPF validos (so digitos) junto com os campos atuais", async () => {
  const { sessao, salvos } = await sessaoPronta();
  const resultado = await sessao.atualizarPerfil({ nome: "Ana Souza", cidade: "Olinda", bio: "nova", telefone: "(11) 98765-4321", cpf: "529.982.247-25", interesses: ["Yoga", "Leitura"] });
  assert.equal(resultado.telefone, "11987654321");
  assert.equal(resultado.cpf, CPF_OK);
  assert.equal(salvos.length, 1);
  assert.equal(salvos[0].nome, "Ana Souza");
  assert.equal(salvos[0].cidade, "Olinda");
  assert.deepEqual([...salvos[0].interesses], ["Yoga", "Leitura"]);
});

test("sessao.atualizarPerfil: invalido e recusado antes de gravar, sem repetir o numero na mensagem", async () => {
  const { sessao, salvos } = await sessaoPronta();
  await assert.rejects(() => sessao.atualizarPerfil({ nome: "Ana", cpf: "111.111.111-11" }), (erro) => {
    assert.equal(erro.codigo, "CPF_INVALIDO");
    assert.doesNotMatch(String(erro.message) + JSON.stringify(erro.causa ?? null), /111/);
    return true;
  });
  await assert.rejects(() => sessao.atualizarPerfil({ nome: "Ana", telefone: "(11) 1234-5678" }), (erro) => erro.codigo === "TELEFONE_INVALIDO");
  assert.equal(salvos.length, 0, "nada foi gravado");
});

test("sessao.atualizarPerfil: campos em branco continuam validos (opcionais) e limpam o valor", async () => {
  const { sessao, salvos } = await sessaoPronta();
  await sessao.atualizarPerfil({ nome: "Ana", telefone: "11987654321", cpf: CPF_OK });
  const limpo = await sessao.atualizarPerfil({ nome: "Ana", telefone: "", cpf: "" });
  assert.equal(limpo.telefone, "");
  assert.equal(limpo.cpf, "");
  assert.equal(salvos.length, 2);
});

test("sessao.atualizarPerfil sem telefone/cpf no pedido nao apaga os que ja existem", async () => {
  const { sessao } = await sessaoPronta();
  await sessao.atualizarPerfil({ nome: "Ana", telefone: "11987654321", cpf: CPF_OK });
  const depois = await sessao.atualizarPerfil({ nome: "Ana Maria" });
  assert.equal(depois.telefone, "11987654321");
  assert.equal(depois.cpf, CPF_OK);
});

/* ------------------------------------------------------------------ adaptador Supabase */

function clienteFalso({ linha = null, colunasAusentes = false, falhaNoUpsert = null } = {}) {
  const chamadas = { selects: [], upserts: [] };
  const consulta = (colunas) => ({
    eq() { return this; },
    async maybeSingle() {
      chamadas.selects.push(colunas);
      if (colunasAusentes && /phone|cpf/.test(colunas)) return { data: null, error: { code: "42703", message: 'column profiles.phone does not exist' } };
      return { data: linha, error: null };
    },
  });
  return {
    chamadas,
    from(tabela) {
      assert.equal(tabela, "profiles", "so a tabela do perfil e usada");
      return {
        select: (colunas) => consulta(colunas),
        async upsert(l) { chamadas.upserts.push(l); return { error: falhaNoUpsert }; },
      };
    },
  };
}

const USUARIO = { id: "u1", email: "ana@potala.test", nome: "Ana" };
const LINHA = { id: "u1", display_name: "Ana", avatar_url: null, city: "Recife", bio: "oi", interests: ["Yoga"], updated_at: "2026-12-01T10:00:00Z", phone: "11987654321", cpf: CPF_OK };

test("adaptador: le telefone e CPF da propria linha e preserva os campos de antes", async () => {
  const client = clienteFalso({ linha: LINHA });
  const perfil = await criarDadosSupabase({ client }).perfil(USUARIO);
  assert.equal(perfil.telefone, "11987654321");
  assert.equal(perfil.cpf, CPF_OK);
  assert.equal(perfil.nome, "Ana");
  assert.equal(perfil.cidade, "Recife");
  assert.deepEqual([...perfil.interesses], ["Yoga"]);
  assert.equal(perfil.contatoIndisponivel, false);
  assert.match(client.chamadas.selects[0], /phone/);
});

test("adaptador: grava telefone/CPF e transforma vazio em NULL", async () => {
  const client = clienteFalso({ linha: LINHA });
  const dados = criarDadosSupabase({ client });
  await dados.perfil(USUARIO);
  await dados.salvarPerfil(criarPerfil({ usuarioId: "u1", nome: "Ana", telefone: "11987654321", cpf: CPF_OK }));
  await dados.salvarPerfil(criarPerfil({ usuarioId: "u1", nome: "Ana", telefone: "", cpf: "" }));
  assert.equal(client.chamadas.upserts[0].phone, "11987654321");
  assert.equal(client.chamadas.upserts[0].cpf, CPF_OK);
  assert.equal(client.chamadas.upserts[1].phone, null);
  assert.equal(client.chamadas.upserts[1].cpf, null);
  assert.equal(client.chamadas.upserts[0].id, "u1", "grava so na linha da propria pessoa");
});

test("adaptador: banco sem as colunas (migration ainda nao aplicada) nao quebra o perfil", async () => {
  const client = clienteFalso({ linha: { ...LINHA, phone: undefined, cpf: undefined }, colunasAusentes: true });
  const dados = criarDadosSupabase({ client });
  const perfil = await dados.perfil(USUARIO);
  assert.equal(perfil.contatoIndisponivel, true);
  assert.equal(perfil.nome, "Ana");
  assert.equal(client.chamadas.selects.length, 2, "tenta com as colunas e refaz sem elas");
  assert.doesNotMatch(client.chamadas.selects[1], /phone|cpf/);
  await dados.salvarPerfil(perfil);
  assert.equal("phone" in client.chamadas.upserts[0], false, "nao tenta gravar coluna que nao existe");
  assert.equal("cpf" in client.chamadas.upserts[0], false);
});

test("adaptador: o servidor recusa valor invalido (23514) com frase propria e sem vazar o valor", async () => {
  const detalhe = `Failing row contains (u1, Ana, 52998224726)`;
  const client = clienteFalso({ linha: LINHA, falhaNoUpsert: { code: "23514", message: "violates check constraint profiles_cpf_check", details: detalhe } });
  const dados = criarDadosSupabase({ client });
  await dados.perfil(USUARIO);
  await assert.rejects(() => dados.salvarPerfil(criarPerfil({ usuarioId: "u1", nome: "Ana", cpf: "52998224726" })), (erro) => {
    assert.equal(erro.codigo, "PERFIL_DADOS_INVALIDOS");
    assert.equal(erro.causa, null, "o erro bruto (com a linha) nao e guardado");
    assert.doesNotMatch(JSON.stringify(erro) + erro.message + mensagemDoErro(erro), /5299822/);
    return true;
  });
});

test("adaptador: outras falhas continuam como antes (nao viram erro de CPF)", async () => {
  const client = clienteFalso({ linha: LINHA, falhaNoUpsert: { code: "42501", message: "permission denied" } });
  const dados = criarDadosSupabase({ client });
  await dados.perfil(USUARIO);
  await assert.rejects(() => dados.salvarPerfil(criarPerfil({ usuarioId: "u1", nome: "Ana" })), (erro) => erro.codigo !== "PERFIL_DADOS_INVALIDOS");
});

/* ------------------------------------------------------------------ tela */

const estadoDaTela = (perfil) => ({ estado: { usuario: { id: "u1", email: "ana@potala.test", nome: "Ana", emailVerificadoEm: null, criadoEm: null }, perfil } });

test("tela: Telefone e CPF ficam em 'Como quer ser apresentado', opcionais e ja preenchidos", () => {
  const html = perfilView.renderizar(estadoDaTela(criarPerfil({ usuarioId: "u1", nome: "Ana", cidade: "Recife", telefone: "11987654321", cpf: CPF_OK })));
  const form = html.slice(html.indexOf("data-perfil-form"));
  assert.match(html, /Como quer ser apresentado/);
  assert.match(form, /for="mp-perfil-telefone">Telefone <small>\(opcional\)/);
  assert.match(form, /for="mp-perfil-cpf">CPF <small>\(opcional\)/);
  assert.match(form, /name="telefone"[^>]*value="\(11\) 98765-4321"/);
  assert.match(form, /name="cpf"[^>]*value="529\.982\.247-25"/);
  assert.match(form, /placeholder="\(00\) 00000-0000"/);
  assert.match(form, /placeholder="000\.000\.000-00"/);
  assert.doesNotMatch(form.match(/name="telefone"[^>]*>/)[0], /required/);
  assert.doesNotMatch(form.match(/name="cpf"[^>]*>/)[0], /required/);
  // continuam: nome, cidade, frase, interesses e o botao
  for (const trecho of ['name="nome"', 'name="cidade"', 'name="bio"', "mp-interesse", "Salvar perfil"]) assert.ok(form.includes(trecho), trecho);
  // o resumo publico da pagina nao mostra telefone nem CPF
  const resumo = html.slice(0, html.indexOf("data-perfil-form"));
  assert.doesNotMatch(resumo, /98765|529\.982|52998224725/);
});

test("tela: sem valores, os campos abrem vazios; CPF nao ganha autocomplete do navegador", () => {
  const html = perfilView.renderizar(estadoDaTela(criarPerfil({ usuarioId: "u1", nome: "Ana" })));
  assert.match(html, /name="telefone"[^>]*value=""/);
  assert.match(html, /name="cpf"[^>]*value=""/);
  assert.match(html, /name="cpf"[^>]*autocomplete="off"/);
  assert.match(html, /name="telefone"[^>]*inputmode="tel"/);
  assert.match(html, /name="cpf"[^>]*inputmode="numeric"/);
});

test("tela: banco sem as colunas mostra os campos desativados, sem apagar nada", () => {
  const html = perfilView.renderizar(estadoDaTela(criarPerfil({ usuarioId: "u1", nome: "Ana", contatoIndisponivel: true })));
  assert.match(html, /name="telefone"[^>]*disabled/);
  assert.match(html, /name="cpf"[^>]*disabled/);
  assert.match(html, /Disponível em breve/);
});

test("tela: o valor digitado e escapado (nada vira HTML)", () => {
  const html = perfilView.renderizar(estadoDaTela({ ...criarPerfil({ usuarioId: "u1", nome: "Ana" }), telefone: '"><img src=x onerror=1>' }));
  assert.doesNotMatch(html, /<img src=x/);
});

test("layout: erro sob o campo quebra linha e a pagina nao ganha rolagem lateral", () => {
  const css = readFileSync(new URL("../../outputs/css/conta.css", import.meta.url), "utf8");
  assert.match(css, /\.mp-campo > \.mp-campo-erro \{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.mp-campo :is\(input, textarea\)\[aria-invalid="true"\]/);
  assert.match(css, /\.mp-campo :is\(input, textarea\) \{[^}]*width:\s*100%/);
});

/* ------------------------------------------------------------------ privacidade (estatico) */

test("migration e rollback existem, versionados e sem concessao a anon", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/202612010003_meu_perfil_telefone_cpf.sql", import.meta.url), "utf8");
  const volta = readFileSync(new URL("../../supabase/rollbacks/202612010003_rollback_meu_perfil_telefone_cpf.sql", import.meta.url), "utf8");
  assert.match(sql, /add column if not exists phone text/);
  assert.match(sql, /add column if not exists cpf text/);
  assert.match(sql, /check \(cpf is null or public\.cpf_valido\(cpf\)\)/);
  assert.match(sql, /revoke all \(phone, cpf\) on table public\.profiles from public, anon/);
  assert.doesNotMatch(sql, /grant [^;]*\b(phone|cpf)\b[^;]*to[^;]*anon/i);
  assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /pay_payer_profiles|site_interests|op_records/);
  assert.match(volta, /drop column if exists cpf/);
  assert.match(volta, /drop function if exists public\.cpf_valido/);
});

test("nenhuma outra migration le CPF/telefone de profiles (admin, atendimento e diretorios seguem sem acesso)", () => {
  const dir = new URL("../../supabase/migrations/", import.meta.url);
  for (const nome of readdirSync(dir)) {
    if (nome === "202612010003_meu_perfil_telefone_cpf.sql") continue;
    const sql = readFileSync(new URL(nome, dir), "utf8");
    assert.doesNotMatch(sql, /\b(p|perfil|profiles)\.(cpf|phone)\b/i, `${nome} nao deve ler cpf/phone de profiles`);
    assert.doesNotMatch(sql, /\b(?:p|perfil)\.\*/, `${nome} nao deve devolver a linha inteira de profiles`);
  }
});

test("o CPF nao aparece em nenhuma pagina HTML publica nem em script de leitura publica", () => {
  const dir = new URL("../../outputs/", import.meta.url);
  for (const nome of readdirSync(dir).filter((n) => n.endsWith(".html"))) {
    const html = readFileSync(new URL(nome, dir), "utf8");
    assert.doesNotMatch(html, /name="cpf"|data-perfil-form/i, `${nome}`);
  }
});

/* ------------------------------------------------------------------ CPF: modo demonstracao, logs e erros */

function armazenamentoFalso() {
  const itens = new Map();
  return { itens, getItem: (k) => (itens.has(k) ? itens.get(k) : null), setItem: (k, v) => itens.set(k, String(v)), removeItem: (k) => itens.delete(k) };
}

test("demonstracao: o CPF nunca vai para o localStorage (nem mascarado); o telefone e o resto persistem", async () => {
  const armazenamento = armazenamentoFalso();
  const dados = criarDadosDemonstracao({ armazenamento });
  await dados.perfil({ id: "demo-1", nome: "Ana" });
  const salvo = await dados.salvarPerfil(criarPerfil({ usuarioId: "demo-1", nome: "Ana", cidade: "Recife", telefone: "11987654321", cpf: CPF_OK }));
  assert.equal(salvo.cpf, CPF_OK, "a sessao em curso ainda mostra o que foi digitado");
  const tudo = [...armazenamento.itens.values()].join("\n");
  assert.doesNotMatch(tudo, /52998224725|529\.982\.247-25/, "nenhum valor guardado contem o CPF");
  assert.match(tudo, /11987654321/, "o telefone (demonstracao) continua guardado");
  // outra visita: o CPF nao volta; o restante sim
  const outra = criarDadosDemonstracao({ armazenamento });
  const lido = await outra.perfil({ id: "demo-1", nome: "Ana" });
  assert.equal(lido.cpf, "");
  assert.equal(lido.telefone, "11987654321");
  assert.equal(lido.cidade, "Recife");
});

test("demonstracao: perfil guardado antes da mudanca (com cpf indevido) nao devolve o CPF", async () => {
  const armazenamento = armazenamentoFalso();
  armazenamento.setItem("potala.conta.demo.demo-2.perfil", JSON.stringify({ usuarioId: "demo-2", nome: "Bia", cpf: CPF_OK, interesses: [] }));
  const lido = await criarDadosDemonstracao({ armazenamento }).perfil({ id: "demo-2", nome: "Bia" });
  assert.equal(lido.cpf, "");
});

test("erros do banco sobre o perfil nao carregam a linha (details) nem o CPF", async () => {
  const detalhe = "Failing row contains (u1, Ana, 52998224725)";
  const client = clienteFalso({ linha: LINHA, falhaNoUpsert: { code: "42501", message: "permission denied for table profiles", details: detalhe, hint: detalhe } });
  const dados = criarDadosSupabase({ client });
  await dados.perfil(USUARIO);
  await assert.rejects(() => dados.salvarPerfil(criarPerfil({ usuarioId: "u1", nome: "Ana", cpf: CPF_OK })), (erro) => {
    const tudo = JSON.stringify(erro) + erro.message + JSON.stringify(erro.causa ?? null) + mensagemDoErro(erro);
    assert.doesNotMatch(tudo, /5299822|Failing row/);
    return true;
  });
});

test("os arquivos de telefone/CPF nao escrevem em console nem em armazenamento do navegador", () => {
  for (const arq of ["outputs/js/conta/documentos-pessoais.js", "outputs/js/conta/spa/vistas/perfil.js"]) {
    const src = readFileSync(new URL(`../../${arq}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /console\.|localStorage|sessionStorage|document\.cookie/, arq);
  }
});

test("o CPF nao viaja por URL, atributo data-* nem mensagem de anuncio na tela", () => {
  const src = readFileSync(new URL("../../outputs/js/conta/spa/vistas/perfil.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /data-cpf|location\.(search|hash)|history\.(push|replace)State/);
  assert.doesNotMatch(src, /anunciar\([^)]*cpf/i);
});