import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import { createOperationsClient } from "../../outputs/js/admin/operations/client.js";
import { dadosDoCurso, montarPlanoNovoCurso, novoFormulario } from "../../outputs/js/admin/novo-curso.js";
import { executarPlano, idsPorColecao } from "../../outputs/js/admin/organizar-curso.js";

/*
 * HOM-E2E-01 §4.5 | Persistencia composta do "Novo curso" contra o BANCO REAL (PGlite com as migrations de
 * verdade) e pelo ADAPTADOR REAL da operacao (createOperationsClient -> op_snapshot/op_apply).
 * definition.save, offering.save e schedule.save NAO formam uma transacao unica: o plano grava item a item.
 * Estes testes injetam falha entre as etapas e provam que sucesso parcial nao e anunciado como abertura
 * concluida, que os ids gravados ficam ligados ao formulario e que repetir nunca duplica.
 * Dados sinteticos, sem rede, sem Asaas.
 */
const mig = (n) => readFileSync(new URL(`../../supabase/migrations/${n}`, import.meta.url), "utf8");
const OWNER = "00000000-0000-0000-0000-0000000000a1";
const AMANHA = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);

async function montar() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now(), email_confirmed_at timestamptz default now(), last_sign_in_at timestamptz, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table public.users(id uuid primary key, role text not null, active boolean not null default true, name text, email text);
    create table public.appointment_profile_accounts(user_id uuid primary key references auth.users(id), profile_id text not null unique, active boolean not null default true, updated_at timestamptz);
    create function public.is_portal_admin() returns boolean language sql stable security definer set search_path = '' as $$
      select (select auth.uid()) is not null and exists (select 1 from public.users where id = (select auth.uid()) and role in ('owner','admin') and active = true) $$;
  `);
  await db.query("insert into auth.users(id, email) values ($1,'owner@potala.test')", [OWNER]);
  await db.query("insert into public.users(id, role, name, email) values ($1,'owner','Owner','owner@potala.test')", [OWNER]);
  await db.exec(mig("202609170001_operacao_do_instituto.sql"));
  await db.exec(mig("202610230001_restore_operational_guard.sql"));
  await db.exec("grant usage on schema public, auth to authenticated; grant execute on function auth.uid() to authenticated");
  const como = async (uid, sql, params) => {
    await db.exec(`set test.uid = '${uid || ""}'; set role authenticated`);
    try { return await db.query(sql, params); } finally { await db.exec("reset role"); }
  };
  await db.query("insert into public.op_records(collection, id, document) values ('profiles','prof-ana',$1::jsonb)",
    [JSON.stringify({ id: "prof-ana", display_name: "Ana Professora", email: "ana@potala.test", roles: ["professional"], active: true, published: true })]);
  return { db, como };
}

/* Cliente Supabase simulado SO no transporte: o SQL e real. `rede` injeta falha antes ou depois da RPC. */
function cliente(como, uid, rede = {}) {
  return {
    async rpc(nome, args = {}) {
      const chaves = Object.keys(args);
      if (rede.antes?.(nome, args)) return { data: null, error: { message: "Failed to fetch" } };
      const sql = `select public.${nome}(${chaves.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
      const valores = chaves.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
      let r;
      try { r = (await como(uid, sql, valores)).rows[0].r; } catch (e) { return { data: null, error: { code: e.code, message: e.message } }; }
      if (rede.depois?.(nome, args)) return { data: null, error: { message: "Failed to fetch" } };
      return { data: r, error: null };
    },
  };
}
const conta = async (db, col) => Number((await db.query("select count(*)::int n from public.op_records where collection=$1", [col])).rows[0].n);
const formulario = () => ({
  ...novoFormulario(), nome: "Curso de respiracao", descricao: "Curso para iniciantes", valor: "150,00", precoTipo: "pago",
  publicar: true, comTurma: true, professorId: "prof-ana", capacidade: "4",
  aula: { data: AMANHA, inicio: "19:00", fim: "20:30", salaId: "", link: "https://reuniao.exemplo/x" },
});

/* Roda o plano com o adaptador real; `rede` decide onde falhar. */
async function salvar(db, como, dados, rede = {}) {
  const operations = createOperationsClient({ client: cliente(como, OWNER, rede) });
  await operations.refresh();
  const s = operations.snapshot;
  const passos = montarPlanoNovoCurso({ ...dados, cursoId: dados.cursoId || "", turmaId: dados.turmaId || "" }, s);
  const r = await executarPlano({ operations, passos, idsAntes: idsPorColecao(s) });
  await operations.refresh().catch(() => {});
  return { r, operations, passos };
}

test("falha na turma: o curso fica em RASCUNHO, nunca publicado, e o id volta para o formulario", async () => {
  const { db, como } = await montar();
  const { r } = await salvar(db, como, formulario(), {
    antes: (nome, args) => nome === "op_apply" && args.p_action === "offering.save",
  });
  assert.equal(r.ok, false, "o plano para no primeiro item que nao gravou");
  assert.equal(r.falha.passo.chave, "turma");
  assert.ok(r.refs.curso, "o id do curso gravado volta para o formulario");
  assert.equal(await conta(db, "activity_definitions"), 1);
  assert.equal(await conta(db, "activity_offerings"), 0, "nenhuma turma");
  assert.equal(await conta(db, "schedule_items"), 0, "nenhuma aula");
  const d = (await db.query("select document from public.op_records where collection='activity_definitions'")).rows[0].document;
  assert.notEqual(d.published, true, "sucesso parcial NAO publica: publicacao e o ultimo passo");
  await db.close();
});

test("falha na aula: turma gravada, curso e turma seguem em rascunho, e repetir conclui sem duplicar", async () => {
  const { db, como } = await montar();
  const primeira = await salvar(db, como, formulario(), {
    antes: (nome, args) => nome === "op_apply" && args.p_action === "schedule.save",
  });
  assert.equal(primeira.r.ok, false);
  assert.equal(primeira.r.falha.passo.chave, "aula:1");
  assert.equal(await conta(db, "activity_offerings"), 1);
  assert.equal(await conta(db, "schedule_items"), 0);
  const of = (await db.query("select document from public.op_records where collection='activity_offerings'")).rows[0].document;
  assert.notEqual(of.published, true, "turma nao divulgada enquanto a abertura nao concluiu");

  /* O formulario guarda os ids: a nova tentativa ATUALIZA, nunca cria outro curso ou turma. */
  const segunda = await salvar(db, como, { ...formulario(), cursoId: primeira.r.refs.curso, turmaId: primeira.r.refs.turma });
  assert.equal(segunda.r.ok, true, segunda.r.falha?.motivo);
  assert.equal(await conta(db, "activity_definitions"), 1, "sem curso duplicado");
  assert.equal(await conta(db, "activity_offerings"), 1, "sem turma duplicada");
  assert.equal(await conta(db, "schedule_items"), 1, "a aula entrou uma vez");
  const d2 = (await db.query("select document from public.op_records where collection='activity_definitions'")).rows[0].document;
  assert.equal(d2.published, true, "concluido, agora publica");
  await db.close();
});

test("falha DEPOIS da gravacao (rede caiu com o dado salvo) nao duplica: o motor confere no banco", async () => {
  const { db, como } = await montar();
  let caiu = false;
  const { r } = await salvar(db, como, formulario(), {
    depois: (nome, args) => {
      if (nome === "op_apply" && args.p_action === "offering.save" && !caiu) { caiu = true; return true; }
      return false;
    },
  });
  assert.equal(caiu, true, "a falha foi injetada depois do op_apply da turma");
  assert.equal(r.ok, true, "o motor releu o banco, achou a turma gravada e seguiu");
  assert.equal(await conta(db, "activity_offerings"), 1, "uma unica turma, apesar da resposta perdida");
  assert.equal(await conta(db, "schedule_items"), 1);
  await db.close();
});

test("salvar duas vezes (duplo envio) nao duplica: o segundo envio e o que a tela monta, sem aula nova", async () => {
  const { db, como } = await montar();
  const um = await salvar(db, como, formulario());
  assert.equal(um.r.ok, true, um.r.falha?.motivo);
  await um.operations.refresh();
  /* Depois de gravar, a tela reconstroi o formulario com dadosDoCurso: os campos de nova aula voltam vazios.
     E esse o segundo envio real de um duplo clique ou de um "salvar de novo". */
  const relido = { ...dadosDoCurso(um.operations.snapshot, um.r.refs.curso), publicar: true };
  const dois = await salvar(db, como, relido);
  assert.equal(dois.r.ok, true, dois.r.falha?.motivo);
  assert.equal(await conta(db, "activity_definitions"), 1);
  assert.equal(await conta(db, "activity_offerings"), 1);
  assert.equal(await conta(db, "schedule_items"), 1, "a aula nao entra de novo");
});

test("redigitar a MESMA aula e recusado pela guarda de agenda, com conflito nomeado e sem duplicar", async () => {
  const { db, como } = await montar();
  const um = await salvar(db, como, formulario());
  assert.equal(um.r.ok, true, um.r.falha?.motivo);
  /* Caminho diferente do duplo clique: o Owner digita de novo a mesma data e hora. O banco recusa, e a
     mensagem nomeia o conflito. Comportamento desejado: a aula NAO e duplicada e o motivo e compreensivel. */
  const dedo = await salvar(db, como, { ...formulario(), cursoId: um.r.refs.curso, turmaId: um.r.refs.turma });
  assert.equal(dedo.r.ok, false, "a segunda aula igual nao passa");
  assert.equal(dedo.r.falha.passo.chave, "aula:1");
  assert.match(dedo.r.falha.motivo, /conflito/i, "o motivo nomeia o conflito de agenda");
  assert.equal(await conta(db, "schedule_items"), 1, "continua uma aula so");
  assert.equal(await conta(db, "activity_definitions"), 1);
  assert.equal(await conta(db, "activity_offerings"), 1);
});

test("reabrir depois de salvar apresenta o que foi de fato persistido", async () => {
  const { db, como } = await montar();
  const { r, operations } = await salvar(db, como, formulario());
  assert.equal(r.ok, true, r.falha?.motivo);
  await operations.refresh();
  const d = dadosDoCurso(operations.snapshot, r.refs.curso);
  assert.equal(d.cursoId, r.refs.curso);
  assert.equal(d.turmaId, r.refs.turma);
  assert.equal(d.professorId, "prof-ana", "professor relido do banco");
  assert.equal(String(d.capacidade), "4", "vagas relidas do banco");
  assert.equal(d.publicar, true);
  assert.equal(d.turmaPublicada, true);
  assert.equal(d.aulasFuturas, 1, "a aula futura e reconhecida");
  assert.equal(d.aulasDaTurmaFuturas.length, 1);
  assert.deepEqual(d.aula, { data: "", inicio: "", fim: "", salaId: "", link: "" }, "campos de nova aula seguem vazios");
  assert.equal(d.totalTurmas, 1);
  await db.close();
});

test("§4.2 segunda turma: salvar a turma pedida nao troca para a primeira na releitura", async () => {
  const { db, como } = await montar();
  /* Curso com DUAS turmas, criadas pelo caminho real da operacao. */
  const um = await salvar(db, como, formulario());
  assert.equal(um.r.ok, true, um.r.falha?.motivo);
  const cursoId = um.r.refs.curso; const turma1 = um.r.refs.turma;
  const operations = createOperationsClient({ client: cliente(como, OWNER) });
  await operations.refresh();
  /* A segunda turma entra pelo mesmo comando oficial, com outro horario para nao bater na agenda. */
  const t2 = await operations.command("offering.save", {
    title: "Turma da tarde", definition_id: cursoId, professional_id: "prof-ana",
    mode: "online", capacity: 9, price_cents: 15000, summary: "Curso para iniciantes", published: false,
  });
  await operations.refresh();
  const turma2 = t2.id;
  assert.notEqual(turma2, turma1);

  /* Sem id explicito, dadosDoCurso encontra ambiguidade e nao escolhe por conta propria. */
  const ambiguo = dadosDoCurso(operations.snapshot, cursoId);
  assert.equal(ambiguo.totalTurmas, 2);
  assert.equal(ambiguo.turmaAmbigua, true);

  /* Com id explicito, a gravacao vai para a turma pedida e a releitura VOLTA para ela. */
  const d2 = dadosDoCurso(operations.snapshot, cursoId, turma2);
  assert.equal(d2.turmaId, turma2);
  assert.equal(String(d2.capacidade), "9");
  const r2 = await salvar(db, como, { ...d2, capacidade: "7", publicar: false });
  assert.equal(r2.r.ok, true, r2.r.falha?.motivo);
  assert.equal(r2.r.refs.turma || turma2, turma2, "gravou a turma pedida");
  await r2.operations.refresh();
  const relido = dadosDoCurso(r2.operations.snapshot, cursoId, r2.r.refs.turma || turma2);
  assert.equal(relido.turmaId, turma2, "a releitura volta para a MESMA turma, nao para a primeira");
  assert.equal(String(relido.capacidade), "7", "a alteracao foi na turma pedida");
  /* E a primeira turma ficou intacta. */
  const outra = dadosDoCurso(r2.operations.snapshot, cursoId, turma1);
  assert.equal(String(outra.capacidade), "4", "a outra turma nao foi tocada");
  assert.equal(await conta(db, "activity_offerings"), 2, "nenhuma turma nova criada");
});
