import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const bin="C:/Program Files/PostgreSQL/18/bin";
const port=55513;
const tmp=mkdtempSync(join(tmpdir(),"pay13-pg-"));
const data=join(tmp,"data");
const exe=n=>join(bin,n+".exe");
function run(n,args,opts={}){const r=spawnSync(exe(n),args,{encoding:"utf8",...opts});if(r.status!==0)throw Error(n+": "+(r.stderr||r.stdout));return r.stdout.trim()}
const psql=["-h","127.0.0.1","-p",String(port),"-U","postgres","-d","postgres","-X","-A","-t","-v","ON_ERROR_STOP=1"];
function sql(s){return run("psql",[...psql,"-c",s])}
function file(s){const p=join(tmp,"sql-"+Math.random().toString(16).slice(2)+".sql");writeFileSync(p,s);run("psql",[...psql,"-f",p])}
function session(s,delay=0){return new Promise(resolve=>setTimeout(()=>{const p=spawn(exe("psql"),[...psql,"-c",s]);let out="",err="";p.stdout.on("data",d=>out+=d);p.stderr.on("data",d=>err+=d);p.on("close",code=>resolve({code,out:out.trim(),err:err.trim()}))},delay))}
const owner="00000000-0000-0000-0000-0000000000f1",a="00000000-0000-0000-0000-0000000000a1",b="00000000-0000-0000-0000-0000000000b1";
let started=false;
try{
 run("initdb",["-D",data,"-U","postgres","-A","trust","-E","UTF8","--locale=C"]);
 const start=spawnSync(exe("pg_ctl"),["-D",data,"-o","-p "+port+" -c listen_addresses=127.0.0.1","-l",join(tmp,"log.txt"),"-w","start"],{stdio:"ignore"});
 if(start.status!==0)throw Error("pg_ctl start: "+readFileSync(join(tmp,"log.txt"),"utf8").slice(-500));started=true;
 const test=readFileSync(join(root,"tests/potala/pay13-modo-piloto-exclusivo.test.mjs"),"utf8");
 const pre=/await db\.exec\(`([\s\S]*?)`\);/.exec(test)?.[1];if(!pre)throw Error("preamble missing");
 file("create extension if not exists pgcrypto;\n"+pre);
 for(const name of readdirSync(join(root,"supabase/migrations")).filter(x=>x.endsWith(".sql")).sort())file(readFileSync(join(root,"supabase/migrations",name),"utf8"));
 file("grant usage on schema public,auth to anon,authenticated,service_role; grant execute on function auth.uid() to anon,authenticated,service_role;");
 sql("insert into auth.users(id,email) values ('"+owner+"','owner@pay13.test'),('"+a+"','a@pay13.test'),('"+b+"','b@pay13.test'); insert into public.users(id,role,name,email,active) values ('"+owner+"','owner','Owner','owner@pay13.test',true)");
 sql("insert into public.op_records(collection,id,document) values ('profiles','pay13-prof','{\"display_name\":\"Profissional\",\"active\":true,\"published\":true,\"roles\":[\"professional\"]}'),('activity_definitions','pay13-def','{\"id\":\"pay13-def\",\"kind\":\"appointment\",\"title\":\"Atendimento\"}'),('activity_offerings','pay13-oferta','{\"definition_id\":\"pay13-def\",\"active\":true,\"published\":true,\"professional_id\":\"pay13-prof\"}'); insert into public.appointment_service_prices(offering_id,amount_cents,active) values ('pay13-oferta',10000,true)");
 sql("select set_config('test.uid','"+owner+"',false); select public.admin_set_pay_offering_policy('pay13-oferta',true,true); select public.admin_pay_set_pilot_only(true)");
 const make=(uid,h)=>{const req=sql("insert into public.appointment_requests(idempotency_key,service,modality,requester_name,contact_type,contact,preferred_date,preferred_period,requester_user_id,offering_id) values (gen_random_uuid(),'Atendimento','online','Cliente','email','x@pay13.test',current_date+3,'tarde','"+uid+"','pay13-oferta') returning id").split(/\r?\n/).find(x=>/^[0-9a-f-]{36}$/.test(x.trim()))?.trim();if(!req)throw Error("request missing");const slot=sql("insert into public.appointment_slots(offering_id,professional_profile_id,starts_at,ends_at,status,held_by_request_id,created_by) values ('pay13-oferta','pay13-prof',now()+interval '3 days "+h+" hours',now()+interval '3 days "+(h+1)+" hours','held','"+req+"','"+owner+"') returning id").split(/\r?\n/).find(x=>/^[0-9a-f-]{36}$/.test(x.trim()))?.trim();if(!slot)throw Error("slot missing");sql("update public.appointment_requests set appointment_slot_id='"+slot+"' where id='"+req+"'");return req;};
 const r1=make(a,1),r2=make(b,3);
 const grant=(r,u,sleep)=>"begin; select set_config('test.uid','"+owner+"',true); select public.admin_set_pay_pilot_authorization('"+r+"','"+u+"',now()+interval '2 hours',true); "+(sleep?"select pg_sleep(2);":"")+" commit;";
 const [g1,g2]=await Promise.all([session(grant(r1,a,true)),session(grant(r2,b,false),300)]);
 const count=sql("select count(*) from public.pay_pilot_authorizations where enabled and expires_at>now()");
 if([g1,g2].filter(x=>x.code===0).length!==1||count!=="1")throw Error("grant race failed: "+JSON.stringify({g1,g2,count}));
 console.log("PASS concurrent grants: one committed, one rejected");
 const chosen=g1.code===0?{r:r1,u:a}:{r:r2,u:b};
 sql("update public.pay_runtime_settings set charges_enabled=true where singleton");
 const pay=(sleep)=>"begin; select (public.pay_prepare_appointment_payment('"+chosen.u+"','"+chosen.r+"',gen_random_uuid(),30))->>'id'; "+(sleep?"select pg_sleep(2);":"")+" commit;";
 const [p1,p2]=await Promise.all([session(pay(true)),session(pay(false),300)]);
 const rows=sql("select count(*) from public.appointment_payments where request_id='"+chosen.r+"'");
 const ids=[p1,p2].map(x=>x.out.split("\n").find(y=>/^[0-9a-f-]{36}$/.test(y.trim()))?.trim());
 if(p1.code!==0||p2.code!==0||rows!=="1"||!ids[0]||ids[0]!==ids[1])throw Error("payment race failed: "+JSON.stringify({p1,p2,rows,ids}));
 console.log("PASS concurrent preparation: one row, same payment id");
}finally{if(started)run("pg_ctl",["-D",data,"-m","fast","-w","stop"]);console.log("Disposable PostgreSQL stopped; artifacts in "+tmp)}

