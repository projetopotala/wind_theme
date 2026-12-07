// HOM-PROD-07 | TEMPORARIA. Sem cliente de banco: nao ha como escrever no Supabase a partir desta funcao.
import { criarDiagHandler } from "./handler.ts";

const handler = criarDiagHandler({
  env: (nome: string) => Deno.env.get(nome),
  fetch: (url, init) => fetch(url, init),
  log: (linha) => console.log(JSON.stringify(linha)),
});

Deno.serve((request: Request) => handler(request));
