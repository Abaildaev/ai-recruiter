// Реальная установка на свободном порту. Контакты, .env и профиль владельца не нужны.
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
const home=await mkdtemp(join(tmpdir(),'ai-crm-check-'));
const cwd=join(home,"CRM клиента's copy"),profile=join(home,'owner profile');
const portCheck=createServer((req,res)=>{res.end('port test');});
portCheck.listen(0,'127.0.0.1');
await once(portCheck,'listening');
const port=String(portCheck.address().port),base='http://127.0.0.1:'+port;
const env={HOME:home,HERMES_HOME:profile,PORT:port,PATH:dirname(process.execPath)+':'+process.env.PATH,
  TELEGRAM_BOT_TOKEN:'not-a-CRM-secret',DEEPSEEK_API_KEY:'not-a-CRM-key',DATABASE_URL:'invalid-connection',
  npm_config_cache:process.env.npm_config_cache || join(home,'cache')};
const call=async(program,...args)=>(await promisify(execFile)(program,args,{cwd,env,timeout:600000})).stdout;
const install=(...args)=>call('/bin/bash','install.sh',...args);
const command=join(profile,'scripts','ai-seller');
const cli=(...args)=>call(command,...args);
const pidFile=join(cwd,'.runtime','server.pid');
const pid=async()=>Number(await readFile(pidFile,'utf8'));
async function stop() {
  const own=await pid().catch(()=>0);
  if (!Number.isSafeInteger(own) || own<2) return;
  try { process.kill(own,'SIGTERM'); } catch(e) { if (e.code==='ESRCH') return; throw e; }
  for (let i=0;i<150;i++) {
    await wait(100);
    try { process.kill(own,0); } catch(e) { if (e.code==='ESRCH') return; throw e; }
  }
  throw new Error('Не дождались остановки тестового процесса. Папка — '+home);
}
try {
  const allowed=['install.sh','package-lock.json','package.json','web','hermes','.puppeteerrc.cjs','supabase-ca.crt'];
  for (const name of await readdir(root)) {
    if (name.endsWith('.mjs') || allowed.includes(name)) await cp(join(root,name),join(cwd,name),{recursive:true});
  }
  await assert.rejects(install('--local'),/занят другой программой/);
  await new Promise(resolve=>portCheck.close(resolve));
  const first=await install('--local');
  assert.match(first,/Проверены сайт/);
  assert.doesNotMatch(first,/#invite=|not-a-CRM|invalid-connection/);
  const current=await cli('status');
  assert.match(current,/нужен ключ/);
  assert.match(current,/Название компании указывать необязательно/);
  assert.doesNotMatch(current,/Пример/);
  const id=await pid();
  assert.equal((await stat(join(cwd,'data','cli.key'))).mode&0o777,0o600);
  assert.equal((await stat(command)).mode&0o777,0o700);
  assert.match(await install('--check'),/Проверены сайт/);
  const state=await fetch(base+'/api/state');
  assert.equal(state.status,401);
  const token=new URL((await cli('start-link')).trim()).hash.split('=')[1];
  const post=(name,body,cookie='')=>fetch(base+'/api/'+name,{method:'POST',headers:{origin:base,'content-type':'application/json',cookie},body:JSON.stringify(body)});
  const reg=await post('accept',{token,login:'test.owner',password:'Test-Only.Install.345'});
  assert.equal(reg.status,200);
  const cookie=reg.headers.get('set-cookie').split(';')[0];
  const info=async()=>await (await fetch(base+'/api/state',{headers:{cookie}})).json();
  assert.equal((await info()).hermesReview,false);
  assert.equal((await info()).service.automation,false);
  assert.equal((await info()).db.kind,'local');
  assert.equal((await info()).bot.saved,false);
  await assert.rejects(cli('find','проверка'),/разрешить разбор/);
  assert.equal((await post('hermesAccess',{on:true},cookie)).status,200);
  assert.match(await cli('find','проверка'),/"matches":\[\]/);
  const saved=JSON.parse(await cli('learn','sales','product','Товар 50 EUR')).entry;
  await cli('correct','sales',String(saved.id),saved.revision,'Товар 60 EUR');
  await assert.rejects(cli('correct','sales',String(saved.id),saved.revision,'Товар 80 EUR'),/изменилась/);
  assert.equal((await info()).mode,'hiring');
  await cli('learn','hiring','vacancy','Пробная вакансия');
  assert.equal((await info()).rules[0].text,'Пробная вакансия');
  assert.equal((await post('hermesAccess',{on:false},cookie)).status,200);
  await assert.rejects(cli('find','проверка'),/разрешить разбор/);
  assert.match(await install('--local'),/Уже работает/);
  assert.equal(await pid(),id);
  assert.doesNotMatch(await cli('start-link'),/#invite=/);
  await stop();
  assert.match(await install('--local'),/Проверены сайт/);
  assert.notEqual(await pid(),id);
  assert.match(await cli('knowledge','sales'),/Товар 60 EUR/);
  assert.equal((await info()).rules.length,1);
  assert.equal((await info()).hermesReview,false);
  assert.equal((await info()).service.automation,false);
  console.log('OK · установка, занятый порт, профиль Hermes, права, обучение обоих режимов, вход, повтор и сохранность после перезапуска.');
} finally {
  portCheck.close();
  await stop();
  await rm(home,{recursive:true,force:true});
}
