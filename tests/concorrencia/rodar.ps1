# HOM-E2E-01 §5.3 - concorrencia real: duas conexoes PostgreSQL independentes sobre o mesmo horario.
# Sem Docker. Cluster descartavel, apagado ao fim. Dados sinteticos.
param([string]$Pg = 'C:\Program Files\PostgreSQL\17\bin',
      [string]$Work = "$env:TEMP\potala-conc",
      [string]$Repo = "$PSScriptRoot\..\..",
      [int]$Port = 54332)
$ErrorActionPreference = 'Continue'
$data = "$Work\data"; $psql = "$Pg\psql.exe"
$falhas = 0
$registro = "$Work\resultado.txt"
function L($t) { Write-Host $t; Add-Content -Path $registro -Value $t -Encoding UTF8 }
function Q($sql)  { & $psql -h 127.0.0.1 -p $Port -U postgres -d ux -X -A -t -c $sql 2>&1 | Out-String }
function OK($nome, $cond, $det = '') {
  if ($cond) { L "OK    $nome" } else { L "FALHA $nome | $det"; $script:falhas++ }
}
function Disparar($arquivo, $log) {
  Start-Process -FilePath $psql -PassThru -NoNewWindow `
    -ArgumentList "-h","127.0.0.1","-p","$Port","-U","postgres","-d","ux","-X","-A","-t","-f","$Work\$arquivo" `
    -RedirectStandardOutput "$Work\$log" -RedirectStandardError "$Work\$log.err"
}

if (-not (Test-Path $psql)) { L "BLOCKED: PostgreSQL nao encontrado em $Pg"; exit 2 }
New-Item -ItemType Directory -Force -Path $Work | Out-Null
Set-Content -Path $registro -Value "concorrencia $(Get-Date -Format o)" -Encoding UTF8
if (Test-Path $data) {
  Start-Process -FilePath "$Pg\pg_ctl.exe" -ArgumentList "-D","`"$data`"","stop","-m","immediate" -NoNewWindow -Wait -EA SilentlyContinue
  Remove-Item $data -Recurse -Force -ErrorAction SilentlyContinue
}
# initdb e pg_ctl por Start-Process: com `*>$null` o PowerShell herda os handles do servidor filho
# e fica esperando ELE terminar, o que nunca acontece.
Start-Process -FilePath "$Pg\initdb.exe" -ArgumentList "-D","`"$data`"","-U","postgres","-A","trust","-E","UTF8","--locale=C" `
  -NoNewWindow -Wait -RedirectStandardOutput "$Work\initdb.out" -RedirectStandardError "$Work\initdb.err"
Start-Process -FilePath "$Pg\pg_ctl.exe" -ArgumentList "-D","`"$data`"","-o","`"-p $Port -c listen_addresses=127.0.0.1`"","-l","`"$Work\pg.log`"","-w","start" `
  -NoNewWindow -Wait -RedirectStandardOutput "$Work\ctl.out" -RedirectStandardError "$Work\ctl.err"
Start-Sleep -Seconds 3
# psql via chamada direta com stdin fechado: com -c ele nao le stdin, mas Start-Process + argumento
# escapado deixava o psql esperando entrada para sempre.
& $psql -h 127.0.0.1 -p $Port -U postgres -d postgres -X -q -c 'create database ux' 2>&1 | Out-Null
L "cluster no ar, base ux criada"

# Um unico psql aplica pre + todas as migrations + cenario, na ordem.
$mestre = "$Work\mestre.sql"
$linhas = @("\set ON_ERROR_STOP on", "\i '$($PSScriptRoot -replace '\\','/')/pre.sql'")
Get-ChildItem "$Repo\supabase\migrations\*.sql" | Sort-Object Name | ForEach-Object {
  $linhas += "\i '$($_.FullName -replace '\\','/')'"
}
$linhas += "\i '$($PSScriptRoot -replace '\\','/')/cenario.sql'"
Set-Content -Path $mestre -Value $linhas -Encoding ASCII
L "aplicando pre + migrations + cenario..."
$saida = & $psql -h 127.0.0.1 -p $Port -U postgres -d ux -X -q -v ON_ERROR_STOP=1 -f $mestre 2>&1 | Out-String
L "preparacao concluida"
if ($saida -match 'ERROR|FATAL') { L "FALHA preparacao | $($saida -replace '\s+',' ')"; exit 1 }

$slot = (Q "select valor from t_ids where nome='slot'").Trim()
$A = '00000000-0000-0000-0000-0000000000a1'; $B = '00000000-0000-0000-0000-0000000000b1'
L "slot=$slot"
OK "cenario pronto: horario disponivel" ((Q "select status from public.appointment_slots where id='$slot'").Trim() -eq 'available')

# --- A03: dois clientes DIFERENTES disputam o mesmo horario, em paralelo ---
foreach ($par in @(@('c1', $A), @('c2', $B))) {
  Set-Content "$Work\$($par[0]).sql" @"
begin;
select set_config('test.uid','$($par[1])',true);
set local role authenticated;
select '$($par[0])=' || (public.submit_appointment_slot_request(gen_random_uuid(), '$slot'))::text;
select pg_sleep(2);
commit;
"@ -Encoding ASCII
}
$p1 = Disparar 'c1.sql' 'c1.out'
$p2 = Disparar 'c2.sql' 'c2.out'
$p1.WaitForExit(60000) | Out-Null; $p2.WaitForExit(60000) | Out-Null
$o1 = ((Get-Content "$Work\c1.out" -Raw -EA SilentlyContinue) + (Get-Content "$Work\c1.out.err" -Raw -EA SilentlyContinue)) -replace '\s+',' '
$o2 = ((Get-Content "$Work\c2.out" -Raw -EA SilentlyContinue) + (Get-Content "$Work\c2.out.err" -Raw -EA SilentlyContinue)) -replace '\s+',' '
L "c1: $o1"
L "c2: $o2"
$pedidos = [int](Q "select count(*) from public.appointment_requests where appointment_slot_id='$slot'").Trim()
OK "A03 somente UMA reserva para o mesmo horario" ($pedidos -eq 1) "pedidos=$pedidos"
OK "A03 o horario ficou 'held' preso a esse pedido" ((Q "select (s.status='held' and s.held_by_request_id=r.id)::text from public.appointment_slots s join public.appointment_requests r on r.appointment_slot_id=s.id where s.id='$slot'").Trim() -eq 'true')
$vencedores = @($o1, $o2) | Where-Object { $_ -match 'c\d=' }
OK "A03 exatamente uma sessao venceu" ($vencedores.Count -eq 1) "vencedores=$($vencedores.Count)"
$perdedor = @($o1, $o2) | Where-Object { $_ -notmatch 'c\d=' }
OK "A03 a perdedora recebeu recusa explicita, sem criar pedido" ($perdedor -match 'PT409|23505|ja|nao esta|indisponiv') "saida=$perdedor"

# --- Idempotencia sob concorrencia: MESMO cliente, MESMA chave, em paralelo ---
Q "update public.appointment_slots set status='available', held_by_request_id=null where id='$slot'" | Out-Null
Q "delete from public.appointment_request_events" | Out-Null
Q "delete from public.appointment_requests" | Out-Null
$chave = (Q "select gen_random_uuid()").Trim()
foreach ($n in @('i1','i2')) {
  Set-Content "$Work\$n.sql" @"
begin;
select set_config('test.uid','$A',true);
set local role authenticated;
select '$n=' || (public.submit_appointment_slot_request('$chave', '$slot'))::text;
select pg_sleep(2);
commit;
"@ -Encoding ASCII
}
$q1 = Disparar 'i1.sql' 'i1.out'
$q2 = Disparar 'i2.sql' 'i2.out'
$q1.WaitForExit(60000) | Out-Null; $q2.WaitForExit(60000) | Out-Null
$n = [int](Q "select count(*) from public.appointment_requests").Trim()
OK "duplo clique concorrente com a mesma chave cria UM pedido" ($n -eq 1) "pedidos=$n"

Start-Process -FilePath "$Pg\pg_ctl.exe" -ArgumentList "-D","`"$data`"","stop","-m","immediate" -NoNewWindow -Wait -EA SilentlyContinue
Remove-Item $data -Recurse -Force -ErrorAction SilentlyContinue
if ($falhas -gt 0) { L "RESULTADO: $falhas falha(s)"; exit 1 }
L "RESULTADO: todas as sondas passaram"
