# PAG-UX-04B: concorrencia REAL com duas sessoes PostgreSQL, em cluster descartavel (initdb proprio, porta 54329).
# Nao usa Docker, nao toca nos servicos PostgreSQL da maquina, nao usa Supabase nem dado real.
# Uso:  powershell -File executar.ps1 [-Pg "C:\Program Files\PostgreSQL\17\bin"] [-Work C:\PotalaBackups\pagux04\pgcc]
param([string]$Pg = 'C:\Program Files\PostgreSQL\17\bin', [string]$Work = 'C:\PotalaBackups\pagux04\pgcc', [int]$Port = 54329)
$ErrorActionPreference = 'Continue'
$Repo = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$data = "$Work\data"; $psql = "$Pg\psql.exe"
$env:PGPASSWORD = ''
function Q($sql, $db = 'ux04') { & $psql -h 127.0.0.1 -p $Port -U postgres -d $db -X -A -t -v ON_ERROR_STOP=1 -c $sql 2>&1 }
if (Test-Path $data) { & "$Pg\pg_ctl.exe" -D $data stop -m immediate 2>$null | Out-Null; Remove-Item $data -Recurse -Force }
New-Item -ItemType Directory -Force $Work | Out-Null
& "$Pg\initdb.exe" -D $data -U postgres -A trust -E UTF8 --locale=C 2>&1 | Out-Null
Start-Process -FilePath "$Pg\pg_ctl.exe" -ArgumentList "-D `"$data`" -o `"-p $Port -c listen_addresses=127.0.0.1`" -l `"$Work\pg.log`" -w start" -NoNewWindow -RedirectStandardOutput "$Work\ctl.out" -RedirectStandardError "$Work\ctl.err"
try {
  for ($i = 0; $i -lt 60; $i++) { & "$Pg\pg_isready.exe" -h 127.0.0.1 -p $Port *> $null; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep -Milliseconds 500 }
  Q 'create database ux04' postgres | Out-Null
  # Preambulo identico ao dos testes PGlite (papeis, auth.uid() por test.uid, storage minimo).
  $js = [IO.File]::ReadAllText("$Repo\tests\potala\pay11-pix-ofertas-banco.test.mjs")
  $pre = [regex]::Match($js, 'db\.exec\(`([\s\S]*?)`\);').Groups[1].Value
  [IO.File]::WriteAllText("$Work\pre.sql", "create extension if not exists pgcrypto schema public;`n" + $pre, (New-Object Text.UTF8Encoding $false))
  & $psql -h 127.0.0.1 -p $Port -U postgres -d ux04 -X -q -v ON_ERROR_STOP=1 -f "$Work\pre.sql" 2>&1 | Out-Null
  foreach ($m in Get-ChildItem "$Repo\supabase\migrations\*.sql" | Sort-Object Name) {
    $r = & $psql -h 127.0.0.1 -p $Port -U postgres -d ux04 -X -q -v ON_ERROR_STOP=1 -f $m.FullName 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw "migration $($m.Name): $r" }
  }
  Q 'grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role' | Out-Null
  & $psql -h 127.0.0.1 -p $Port -U postgres -d ux04 -X -q -v ON_ERROR_STOP=1 -f "$PSScriptRoot\seed.sql" 2>&1 | Out-Null
  $reqs = (Q "select id from public.appointment_requests order by contact" ) -split "`n" | Where-Object { $_ }
  $R1 = $reqs[0].Trim(); $R2 = $reqs[1].Trim()
  $S3 = (Q "select id from public.appointment_slots where status='available'").Trim()
  $C1 = '00000000-0000-0000-0000-0000000000a1'; $C2 = '00000000-0000-0000-0000-0000000000b1'
  $k = { [guid]::NewGuid().ToString() }
  function Sessao($nome, $sql, $espera) {
    $f = "$Work\$nome.sql"; [IO.File]::WriteAllText($f, $sql, (New-Object Text.UTF8Encoding $false))
    Start-Job -ArgumentList $psql, $Port, $f, $espera -ScriptBlock { param($p, $port, $f, $e) Start-Sleep -Milliseconds $e; & $p -h 127.0.0.1 -p $port -U postgres -d ux04 -X -A -t -f $f 2>&1 | ForEach-Object { "$_" } | Out-String }
  }
  $res = [ordered]@{}
  # --- Cenario 1: o varredor encontra a cobranca sendo criada (A prepara, B varre) -> B NAO libera.
  $a = Sessao 'c1a' "begin; select public.pay_prepare_appointment_payment('$C1'::uuid,'$R1'::uuid,'$(& $k)'::uuid,30) is not null; select pg_sleep(4); commit;" 0
  $b = Sessao 'c1b' "select 'varredor_liberou=' || public.pay_release_unpaid_prepayment_holds(now(), interval '30 minutes', 50);" 1200
  Wait-Job $a, $b | Out-Null; $res['1 prepare x varredor (varredor)'] = (Receive-Job $b).Trim(); Receive-Job $a | Out-Null
  $res['1 estado final'] = Q "select 'pedido=' || r.status || ' horario=' || s.status || ' cobrancas=' || (select count(*) from public.appointment_payments where request_id=r.id) from public.appointment_requests r join public.appointment_slots s on s.id=r.appointment_slot_id where r.id='$R1'"
  Q "update public.appointment_requests set created_at = now() - interval '2 hours' where id='$R2'" | Out-Null
  # --- Cenario 2: o varredor vence a corrida (B varre e demora a confirmar; A tenta cobrar) -> A e recusada, nada e cobrado.
  $b = Sessao 'c2b' "begin; select 'varredor_liberou=' || public.pay_release_unpaid_prepayment_holds(now(), interval '30 minutes', 50); select pg_sleep(4); commit;" 0
  $a = Sessao 'c2a' "select public.pay_prepare_appointment_payment('$C1'::uuid,'$R2'::uuid,'$(& $k)'::uuid,30);" 1200
  Wait-Job $a, $b | Out-Null; $res['2 varredor (liberou)'] = ((Receive-Job $b) -split "`n" | Where-Object { $_ -match 'varredor' }) -join ''
  $res['2 prepare depois do varredor'] = ((Receive-Job $a) -replace '\s+', ' ').Trim()
  $res['2 estado final'] = Q "select 'pedido=' || r.status || ' horario=' || s.status || ' cobrancas=' || (select count(*) from public.appointment_payments where request_id=r.id) from public.appointment_requests r join public.appointment_slots s on s.id=r.appointment_slot_id where r.id='$R2'"
  # --- Cenario 3: dois clientes, mesmo horario livre, ao mesmo tempo.
  $sql = { param($uid) "begin; set local role authenticated; select set_config('test.uid','$uid',true); select 'ok:' || (public.submit_appointment_slot_request('$(& $k)'::uuid,'$S3'::uuid)->>'id'); select pg_sleep(3); commit;" }
  $a = Sessao 'c3a' (& $sql $C1) 0; $b = Sessao 'c3b' (& $sql $C2) 300
  Wait-Job $a, $b | Out-Null
  $res['3 cliente A'] = ((Receive-Job $a) -replace '\s+', ' ').Trim(); $res['3 cliente B'] = ((Receive-Job $b) -replace '\s+', ' ').Trim()
  $res['3 estado final'] = Q "select 'pedidos_no_horario=' || count(*) || ' horario=' || (select status from public.appointment_slots where id='$S3') from public.appointment_requests where appointment_slot_id='$S3' and status in ('recebida','em_contato','encerrada')"
  # --- Cenario 4: desligar as cobrancas DURANTE a varredura. O varredor le a chave global com 'for share' depois de
  # travar pedido e horario: espera o commit de A, re-le o valor commitado e desiste. Sem isso, liberaria o horario de
  # um pedido que ja nao exige pre-pagamento. (A politica da oferta tem protecao dupla: mexer nela move updated_at e o
  # pedido passa a ser anterior a politica, saindo do escopo por outra condicao.)
  $R3 = (Q "select id from public.appointment_requests where appointment_slot_id='$S3' and status='recebida' limit 1").Trim()
  Q "update public.appointment_requests set created_at = now() - interval '2 hours' where id='$R3'" | Out-Null
  $a = Sessao 'c4a' "begin; update public.pay_runtime_settings set charges_enabled=false where singleton; select pg_sleep(4); commit;" 0
  $b = Sessao 'c4b' "select 'varredor_liberou=' || public.pay_release_unpaid_prepayment_holds(now(), interval '30 minutes', 50);" 1200
  Wait-Job $a, $b | Out-Null; $res['4 desligar cobrancas x varredor (varredor)'] = ((Receive-Job $b) -replace '\s+', ' ').Trim(); Receive-Job $a | Out-Null
  $res['4 estado final'] = Q "select 'pedido=' || r.status || ' horario=' || s.status || ' charges_enabled=' || public.pay_charges_enabled() from public.appointment_requests r join public.appointment_slots s on s.id=r.appointment_slot_id where r.id='$R3'"
  # --- Controle: com as cobrancas ligadas e sem concorrencia, o MESMO pedido e liberado (o cenario 4 nao passou por acidente).
  Q "update public.pay_runtime_settings set charges_enabled=true where singleton" | Out-Null
  $res['5 controle (varredor sozinho)'] = (Q "select 'varredor_liberou=' || public.pay_release_unpaid_prepayment_holds(now(), interval '30 minutes', 50)").Trim()
  $res['5 estado final'] = Q "select 'pedido=' || r.status || ' horario=' || (select status from public.appointment_slots where id='$S3') from public.appointment_requests r where r.id='$R3'"
  $res.GetEnumerator() | ForEach-Object { "{0}: {1}" -f $_.Key, $_.Value }
} finally {
  & "$Pg\pg_ctl.exe" -D $data stop -m immediate 2>$null | Out-Null
}
