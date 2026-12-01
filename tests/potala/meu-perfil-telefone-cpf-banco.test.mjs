import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

/*
 * Banco (PGlite): a migration do telefone/CPF sobre a tabela real public.profiles (migration da conta do visitante),
 * com auth simulado. Somente valores ficticios. A migration NAO e aplicada em nenhum Supabase por este teste.
 */
const SQL = (p) => readFileSync(new URL(`../../supabase/${p}`, import.meta.url), "utf8");
const U = { ana: "00000000-0000-0000-0000-0000000000a1", bia: "00000000-0000-0000-0000-0000000000b2" };
const CPF_OK = "52998224725";
const CPF_RUIM = "52998224726";

async function montar({ comMigration = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  `);
  await db.exec(SQL("migrations/202609140001_conta_visitante.sql"));
  for (const [id, email] of [[U.ana, "ana@potala.test"], [U.bia, "bia@potala.test"]]) await db.query("insert into auth.users(id,email) values ($1,$2)", [id, email]);
  await db.exec(`grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`);
  if (comMigration) await db.exec(SQL("migrations/202612010003_meu_perfil_telefone_cpf.sql"));
  const como = async (papel, uid, sql, params) => {
    await db.exec(`set test.uid = '${uid ?? ""}'; set role ${papel}`);
    try { return await db.query(sql, params); } finally { await db.exec("reset role; set test.uid = ''"); }
  };
  await db.query("insert into public.profiles(id, display_name) values ($1,'Ana') on conflict (id) do update set display_name = excluded.display_name", [U.ana]);
  await db.query("insert into public.profiles(id, display_name) values ($1,'Bia') on conflict (id) do update set display_name = excluded.display_name", [U.bia]);
  return { db, como };
}

test("cpf_valido: aceita CPF correto e recusa digito errado, repetidos, tamanho e nao-digitos", async () => {
  const { db } = await montar();
  const v = async (x) => (await db.query("select public.cpf_valido($1) as ok", [x])).rows[0].ok;
  assert.equal(await v(CPF_OK), true);
  assert.equal(await v("11144477735"), true);
  assert.equal(await v(CPF_RUIM), false);
  assert.equal(await v("11111111111"), false);
  assert.equal(await v("5299822472"), false);
  assert.equal(await v("529.982.247-25"), false, "o banco guarda so digitos");
  assert.equal(await v("abcdefghijk"), false);
  assert.equal((await db.query("select public.cpf_valido(null) as ok")).rows[0].ok, null, "strict: nulo passa pelo CHECK como nulo");
});

test("a propria pessoa grava e le telefone e CPF; vazio e NULL", async () => {
  const { como } = await montar();
  await como("authenticated", U.ana, "update public.profiles set phone = $1, cpf = $2 where id = $3", ["11987654321", CPF_OK, U.ana]);
  const r = (await como("authenticated", U.ana, "select phone, cpf, display_name from public.profiles where id = $1", [U.ana])).rows[0];
  assert.equal(r.phone, "11987654321");
  assert.equal(r.cpf, CPF_OK);
  assert.equal(r.display_name, "Ana", "nome intacto");
  await como("authenticated", U.ana, "update public.profiles set phone = null, cpf = null where id = $1", [U.ana]);
  const limpo = (await como("authenticated", U.ana, "select phone, cpf from public.profiles where id = $1", [U.ana])).rows[0];
  assert.deepEqual(limpo, { phone: null, cpf: null });
});

test("upsert do proprio perfil (como o app faz) aceita os campos novos", async () => {
  const { como } = await montar();
  await como("authenticated", U.ana, `insert into public.profiles(id, display_name, city, bio, interests, phone, cpf, updated_at)
    values ($1,'Ana','Recife','oi','{Yoga}',$2,$3, now())
    on conflict (id) do update set display_name = excluded.display_name, city = excluded.city, bio = excluded.bio,
      interests = excluded.interests, phone = excluded.phone, cpf = excluded.cpf, updated_at = excluded.updated_at`, [U.ana, "1134567890", CPF_OK]);
  const r = (await como("authenticated", U.ana, "select phone, cpf, city from public.profiles where id=$1", [U.ana])).rows[0];
  assert.deepEqual(r, { phone: "1134567890", cpf: CPF_OK, city: "Recife" });
});

test("o servidor recusa valores invalidos (23514), mesmo que a tela seja burlada", async () => {
  const { como } = await montar();
  const tentar = async (coluna, valor) => {
    try { await como("authenticated", U.ana, `update public.profiles set ${coluna} = $1 where id = $2`, [valor, U.ana]); return null; } catch (e) { return e.code; }
  };
  assert.equal(await tentar("cpf", CPF_RUIM), "23514");
  assert.equal(await tentar("cpf", "11111111111"), "23514");
  assert.equal(await tentar("cpf", "529.982.247-25"), "23514");
  assert.equal(await tentar("cpf", ""), "23514", "texto vazio nao e valor: o app envia NULL");
  assert.equal(await tentar("phone", "01987654321"), "23514");
  assert.equal(await tentar("phone", "11887654321"), "23514");
  assert.equal(await tentar("phone", "(11) 98765-4321"), "23514");
  assert.equal(await tentar("phone", "119876543"), "23514");
  assert.equal(await tentar("phone", "11987654321"), null);
  assert.equal(await tentar("phone", "1134567890"), null);
});

test("isolamento: uma pessoa nao le nem altera o telefone/CPF de outra; anonimo nao acessa", async () => {
  const { db, como } = await montar();
  await como("authenticated", U.ana, "update public.profiles set phone = $1, cpf = $2 where id = $3", ["11987654321", CPF_OK, U.ana]);
  // Bia nao ve a linha da Ana
  const vistas = (await como("authenticated", U.bia, "select id, cpf, phone from public.profiles")).rows;
  assert.deepEqual(vistas.map((l) => l.id), [U.bia]);
  assert.equal(vistas[0].cpf, null);
  // Bia nao consegue alterar a linha da Ana (0 linhas afetadas)
  const alterou = await como("authenticated", U.bia, "update public.profiles set cpf = $1 where id = $2", ["11144477735", U.ana]);
  assert.equal(alterou.affectedRows ?? 0, 0);
  assert.equal((await db.query("select cpf from public.profiles where id=$1", [U.ana])).rows[0].cpf, CPF_OK);
  // Anonimo: sem leitura da tabela nem das colunas novas
  for (const sql of ["select cpf from public.profiles", "select phone from public.profiles", "select * from public.profiles"]) {
    await assert.rejects(() => como("anon", null, sql), (e) => e.code === "42501", sql);
  }
  await assert.rejects(() => como("anon", null, "select public.cpf_valido('52998224725')"), (e) => e.code === "42501");
});

test("migration idempotente; rollback remove so o que foi criado e preserva o restante do perfil", async () => {
  const { db, como } = await montar();
  await db.exec(SQL("migrations/202612010003_meu_perfil_telefone_cpf.sql"));
  await como("authenticated", U.ana, "update public.profiles set phone = $1, cpf = $2, city = 'Recife' where id = $3", ["11987654321", CPF_OK, U.ana]);
  // protegido: com dados guardados o rollback recusa e nada e apagado
  await assert.rejects(() => db.exec(SQL("rollbacks/202612010003_rollback_meu_perfil_telefone_cpf.sql")), /Rollback recusado/);
  await db.exec("rollback"); // encerra a transacao abortada pela recusa
  assert.equal((await db.query("select phone from public.profiles where id=$1", [U.ana])).rows[0].phone, "11987654321");
  // com confirmacao explicita (depois do backup) ele roda
  await db.exec("set potala.rollback_confirmado = 'sim'");
  await db.exec(SQL("rollbacks/202612010003_rollback_meu_perfil_telefone_cpf.sql"));
  const colunas = (await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='profiles'")).rows.map((r) => r.column_name);
  assert.equal(colunas.includes("cpf"), false);
  assert.equal(colunas.includes("phone"), false);
  for (const c of ["display_name", "city", "bio", "interests", "avatar_url"]) assert.ok(colunas.includes(c), c);
  assert.equal((await db.query("select city from public.profiles where id=$1", [U.ana])).rows[0].city, "Recife");
  assert.equal((await db.query("select count(*)::int n from pg_proc where proname='cpf_valido'")).rows[0].n, 0);
  await db.exec(SQL("migrations/202612010003_meu_perfil_telefone_cpf.sql")); // reaplica sem erro
});
