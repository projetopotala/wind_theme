/*
 * TELEFONE E CPF DO PERFIL.
 *
 * Duas coisas separadas, de propósito:
 *   - a MÁSCARA é só apresentação: a pessoa digita e vê (00) 00000-0000 ou
 *     000.000.000-00;
 *   - o VALOR GUARDADO é só dígitos, sem máscara, e é isso que o banco confere
 *     de novo (o servidor não confia na tela).
 *
 * Os dois campos são opcionais. Vazio é válido e vira "sem valor", nunca um
 * texto vazio gravado como se fosse um número.
 *
 * Este módulo não registra nem exibe os números em lugar nenhum: as mensagens de
 * erro dizem o que conferir, sem repetir o que a pessoa digitou.
 */

export function somenteDigitos(valor, maximo = 11) {
  return String(valor ?? "").replace(/\D+/g, "").slice(0, maximo);
}

/* ------------------------------------------------------------------
 * Telefone brasileiro: DDD + celular (9 dígitos) ou fixo (8 dígitos)
 * ------------------------------------------------------------------ */

export function mascararTelefone(valor) {
  const d = somenteDigitos(valor, 11);
  if (!d) return "";
  if (d.length <= 2) return `(${d}`;
  const corte = d.length > 10 ? 7 : 6;
  const inicio = d.slice(2, corte);
  const fim = d.slice(corte);
  return `(${d.slice(0, 2)}) ${inicio}${fim ? `-${fim}` : ""}`;
}

/* DDD de 11 a 99 (nenhum começa ou termina em zero); celular começa em 9; fixo em 2 a 5. */
export function telefoneValido(valor) {
  return /^[1-9][1-9](?:9\d{8}|[2-5]\d{7})$/.test(somenteDigitos(valor, 12));
}

/* ------------------------------------------------------------------
 * CPF
 * ------------------------------------------------------------------ */

export function mascararCpf(valor) {
  const d = somenteDigitos(valor, 11);
  const partes = [d.slice(0, 3), d.slice(3, 6), d.slice(6, 9)].filter(Boolean);
  const final = d.slice(9);
  let saida = partes.join(".");
  if (final) saida += `-${final}`;
  return saida;
}

function digitoVerificador(base) {
  const peso = base.length + 1;
  let soma = 0;
  for (let i = 0; i < base.length; i += 1) soma += Number(base[i]) * (peso - i);
  const resto = (soma * 10) % 11;
  return resto === 10 ? 0 : resto;
}

export function cpfValido(valor) {
  const d = String(valor ?? "").replace(/\D+/g, "");
  if (!/^\d{11}$/.test(d) || d === d[0].repeat(11)) return false;
  const primeiro = digitoVerificador(d.slice(0, 9));
  if (primeiro !== Number(d[9])) return false;
  return digitoVerificador(d.slice(0, 10)) === Number(d[10]);
}

/*
 * O que a pessoa digitou, pronto para guardar: dígitos ou nulo.
 * Devolve `{ valor, erro }` — `erro` é um código de mensagem, nunca o número.
 */
export function normalizarTelefone(entrada) {
  const d = somenteDigitos(entrada, 30);
  if (!d) return { valor: "", erro: null };
  return telefoneValido(d) ? { valor: d, erro: null } : { valor: d.slice(0, 11), erro: "TELEFONE_INVALIDO" };
}

export function normalizarCpf(entrada) {
  const d = somenteDigitos(entrada, 30);
  if (!d) return { valor: "", erro: null };
  return cpfValido(d) ? { valor: d, erro: null } : { valor: d.slice(0, 11), erro: "CPF_INVALIDO" };
}
