
// PAY-02 (NAO PUBLICAR sem autorizacao do Owner). Liga o reconciliador ao Supabase com a credencial privilegiada.
// Chamado por agendamento (ex.: a cada 5 minutos) com o header x-reconcile-token. Nunca cria cobranca.
// HOM-PROD-07C: as chamadas RPC ficam em rpc.ts (testavel sem Deno): la, todo `{ data, error }` e conferido e uma
// gravacao recusada pelo banco nunca e contada como feita.
import { createClient } from "npm:@supabase/supabase-js@2";
import { criarReconciliadorHandler } from "./handler.ts";
import { criarDepsSupabase } from "./rpc.ts";

const env = (nome: string) => Deno.env.get(nome);

Deno.serve((request: Request) => {
  const admin = createClient(env("SUPABASE_URL") ?? "", env("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });
  const handler = criarReconciliadorHandler({
    env,
    fetch: (url, init) => fetch(url, init),
    agora: () => new Date(),
    ...criarDepsSupabase(admin),
    log: (linha) => console.log(JSON.stringify(linha)),
  });
  return handler(request);
});
