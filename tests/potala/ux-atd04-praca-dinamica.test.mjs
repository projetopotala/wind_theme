import test from "node:test";
import assert from "node:assert/strict";
import { selecionarLeituras } from "../../outputs/js/atendimentos/descoberta-publicada.js";

const post = (slug, category, extra = {}) => ({
  slug, title: slug, category, status: "published", publishedAt: "2026-12-01T12:00:00Z", ...extra,
});

test("descoberta mostra somente textos públicos e pertinentes, sem concentrar em Oráculos", () => {
  const posts = [
    post("oraculo-1", "oraculos"), post("oraculo-2", "oraculos"),
    post("escuta", "reflexao", { relatedPortal: [{ href: "atendimentos.html" }] }),
    post("pratica", "terapias"), post("outro", "cultura"),
    post("rascunho", "terapias", { status: "draft" }),
    post("arquivado", "terapias", { status: "archived" }),
    post("futuro", "terapias", { publishedAt: "2027-01-01T00:00:00Z" }),
  ];
  assert.deepEqual(selecionarLeituras(posts, Date.parse("2026-12-10T12:00:00Z")).map(({ slug }) => slug),
    ["oraculo-1", "escuta", "pratica"]);
});

test("fonte vazia ou indisponível não confirma conteúdo", () => {
  assert.deepEqual(selecionarLeituras(null), []);
  assert.deepEqual(selecionarLeituras([]), []);
});

test("vínculo externo, duplicação e link genérico não forçam relação editorial", () => {
  const posts = [post("externo", "cultura", { relatedPortal: [{ href: "https://example.com/atendimentos.html" }] }),
    post("generico", "cultura", { relatedPortal: [{ href: "cursos.html" }, { href: "recepcao.html" }] }),
    post("cuidado", "terapias"), post("cuidado", "terapias")];
  assert.deepEqual(selecionarLeituras(posts).map(({ slug }) => slug), ["cuidado"]);
});
