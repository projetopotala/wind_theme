import assert from "node:assert/strict";
import test from "node:test";
import { aplicarLeitura, calcularCeu, diferencaAngular, formatarLongitude, LOCAIS } from "../../outputs/js/atendimentos/ceu-calculo.js";
import { dataCivil, instanteLocal } from "../../outputs/js/atendimentos/ceu-de-agora.js";

const INSTANTE = new Date("2026-12-11T13:14:00Z");
const ceu = calcularCeu(INSTANTE, LOCAIS.saoPaulo);

test("as longitudes geocêntricas concordam com o referencial do JPL Horizons", () => {
  // Instante acima, centro 500@399, tabela de observador, quantidade 31.
  const horizontes = { Sun: 259.5032727, Moon: 286.8030303, Uranus: 63.0312046, Neptune: 1.6134512 };
  for (const [id, esperado] of Object.entries(horizontes)) {
    const planeta = ceu.planetas.find((item) => item.id === id);
    assert.ok(Math.abs(diferencaAngular(planeta.grau, esperado)) < .01, id);
  }
  assert.deepEqual(ceu.planetas.filter(({ retrogrado }) => retrogrado).map(({ id }) => id), ["Uranus", "Neptune"]);
  assert.equal(ceu.fase, "Lua crescente");
  assert.equal(formatarLongitude(359.99999), "29°59′ Peixes");
});

test("cada linha usa o próprio zodíaco, casas e aspectos para o mesmo céu", () => {
  const moderna = aplicarLeitura(ceu, "moderna");
  const tradicional = aplicarLeitura(ceu, "tradicional");
  const vedica = aplicarLeitura(ceu, "vedica");
  assert.equal(formatarLongitude(moderna.asc), "25°38′ Aquário");
  assert.equal(moderna.casas[0], moderna.asc);
  assert.equal(tradicional.casas[0], 300);
  assert.equal(tradicional.planetas.length, 7);
  assert.match(tradicional.texto, /Saturno.*casa 3/);
  assert.match(vedica.titulo, /Purva Ashadha/);
  assert.match(vedica.texto, /tithi 3/);
  assert.ok(vedica.aspectos.every(({ nome }) => nome === "Drishti"));
  assert.ok(Math.abs(diferencaAngular(vedica.planetas[0].grau, moderna.planetas[0].grau) + ceu.lahiri) < 1e-9);
  assert.notEqual(calcularCeu(INSTANTE, LOCAIS.indaiatuba).asc, ceu.asc);
});

test("o campo de data usa horário de Brasília e valida horas inexistentes", () => {
  assert.equal(dataCivil(INSTANTE), "2026-12-11T10:14");
  assert.equal(instanteLocal("2026-12-11T10:14").toISOString(), INSTANTE.toISOString());
  assert.equal(instanteLocal("2018-12-11T10:14").toISOString(), "2018-12-11T12:14:00.000Z");
  assert.equal(instanteLocal("2018-11-04T00:30"), null);
  assert.equal(instanteLocal("2026-02-30T10:14"), null);
});
