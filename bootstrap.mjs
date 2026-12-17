// Установка из неизменённого checkout. Не запрашивает пароли и не создаёт
// приглашений в выводе установки. Первую ссылку выдаёт закрытая команда start-link.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { install } from './hermes.mjs';

const root=dirname(fileURLToPath(import.meta.url)), home=homedir(), runtime=join(root,'.runtime');
const read=p=>readFileSync(p,'utf8');
const file=join(runtime,'install.json');
const lock=join(runtime,'install.lock');
const args=new Set(process.argv.slice(2)), check=args.has('--check'), local=args.has('--local');
const fail=msg=>{ throw new Error(msg); };
const ensure=dir=>mkdirSync(dir,{recursive:true,mode:0o700});
const quote=s=>"'"+String(s).replaceAll("'","'\\''")+"'";
const put=(p,text,mode=0o600)=>{
  const tmp=p+'.'+process.pid;
  writeFileSync(tmp,text,{mode,flag:'wx'});
  renameSync(tmp,p);
};
const run=(bin,params,options={})=>execFileSync(bin,params,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,...options});
const tryRun=(bin,params)=>{try {return run(bin,params).trim();}catch{return null;}};
const checked=(bin,params,help)=>{if(tryRun(bin,params)===null) fail(help);};
const runner=join(runtime,'serve.sh');
const marker='# ai-seller installer '+root;
const label='local.ai-seller.crm';
const mac=process.platform==='darwin';
const unit=mac?join(home,'Library','LaunchAgents',label+'.plist'):join(home,'.config/systemd/user/ai-seller.service');
const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const serviceText=()=>mac?
  `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>${xml(runner)}</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>${xml(join(runtime,'server.log'))}</string>
<key>StandardErrorPath</key><string>${xml(join(runtime,'server.log'))}</string>
</dict></plist>
`:
  `[Unit]
Description=CRM AI seller and recruiter
After=network-online.target

[Service]
Type=simple
ExecStart=/bin/bash "${runner.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$','$$$$')}"
Restart=always
RestartSec=5
TimeoutStopSec=30
NoNewPrivileges=true
UMask=0077

[Install]
WantedBy=default.target
`;

function verifyUnit() {
  const existing=lstatSync(unit,{throwIfNoEntry:false});
  if (existing && (!existing.isFile() || read(unit)!==serviceText())) fail('Существующий автозапуск отличается. Оставил без изменений — '+unit);
  if (mac) {
    checked('launchctl',['print','gui/'+process.getuid()],'Нужен сеанс пользователя macOS. Для проверки без автозапуска используйте --local.');
  } else {
    checked('systemctl',['--user','show','--property=Version'],'Нет доступа к systemd пользователя. Проверьте сеанс SSH и systemctl --user. Пробный запуск без автозапуска — --local.');
  }
}

function startService() {
  ensure(dirname(unit));
  if (!existsSync(unit)) writeFileSync(unit,serviceText(),{mode:0o600,flag:'wx'});
  if (mac) {
    const domain='gui/'+process.getuid();
    const name=domain+'/'+label;
    if (tryRun('launchctl',['print',name])===null) {
      checked('launchctl',['bootstrap',domain,unit],'Не удалось добавить LaunchAgent. Проверьте launchctl и '+unit);
    } else checked('launchctl',['kickstart',name],'Не удалось запустить '+label);
    return 'LaunchAgent включён для текущего пользователя macOS. Автозапуск при входе в систему.';
  }
  checked('systemctl',['--user','daemon-reload'],'Проверьте systemctl --user daemon-reload.');
  checked('systemctl',['--user','enable','--now','ai-seller.service'],'Не удалось включить службу. Проверьте systemctl --user status ai-seller.');
  const username=userInfo().username;
  const linger=()=>tryRun('loginctl',['show-user',username,'--property=Linger','--value'])==='yes';
  if (!linger()) tryRun('loginctl',['--no-ask-password','enable-linger',username]);
  return linger()?'Служба systemd включена, работает после выхода из SSH.':
    'Служба systemd включена. Работа после выхода из SSH не подтверждена. С правами администратора выполните sudo loginctl enable-linger '+quote(username);
}

function checkService(method) {
  if (method==='local') return;
  if (!existsSync(unit) || read(unit)!==serviceText()) fail('Проверьте настройки автозапуска в '+unit);
  if (method==='launchd') {
    const name='gui/'+process.getuid()+'/'+label;
    const output=tryRun('launchctl',['print',name]);
    if (!output || !/state\s*=\s*running/.test(output) || !output.includes(runner)) fail('Проверьте активную службу launchctl print '+name);
  } else {
    for (const action of ['is-enabled','is-active']) {
      checked('systemctl',['--user',action,'--quiet','ai-seller.service'],'Проверьте systemctl --user '+action+' ai-seller.');
    }
    if (tryRun('loginctl',['show-user',userInfo().username,'--property=Linger','--value'])!=='yes') {
      console.log('Работа после выхода из SSH не подтверждена. Проверьте Linger.');
    }
  }
}

function startLocal() {
  const fd=openSync(join(runtime,'server.log'),'a',0o600);
  try {
    const child=spawn('/bin/bash',[runner],{detached:true,cwd:root,stdio:['ignore',fd,fd]});
    child.unref();
    put(join(runtime,'server.pid'),String(child.pid)+'\n');
  } finally { closeSync(fd); }
  return 'Пробный запуск без автозапуска. PID в .runtime/server.pid, журнал в .runtime/server.log.';
}

// Не отправлять ключ CRM чужой службе на том же порту.
async function probe(port,data,starting=false) {
  const nonce=randomBytes(16).toString('hex');
  let res;
  try {
    res=await fetch('http://127.0.0.1:'+port+'/api/instance',{
      headers:{'x-seller-probe':nonce},redirect:'error',signal:AbortSignal.timeout(starting?10000:4000)
    });
  } catch(e) {
    if (e.cause?.code==='ECONNREFUSED') return 'free';
    if (starting && (e.name==='TimeoutError'||['ECONNRESET','UND_ERR_SOCKET'].includes(e.cause?.code))) return 'starting';
    fail('Порт '+port+' не удалось проверить ('+(e.cause?.code || e.name)+'). Не запускаю вторую копию.');
  }
  const key=join(data,'cli.key');
  if (res.ok && existsSync(key)) {
    const reply=await res.json().catch(()=>null);
    if (reply?.proof===createHmac('sha256',read(key).trim()).update('install:'+nonce).digest('hex')) return reply.ready?'ready':'starting';
  }
  fail('Порт '+port+' занят другой программой или старой версией. Не останавливал её. Для новой установки выберите свободный PORT.');
}

function dependencies(fingerprint) {
  const cache=join(runtime,'dependencies');
  if (existsSync(cache) && read(cache)===fingerprint && installed()) return;
  console.log('Устанавливаю зависимости по package-lock.json.');
  try { run('npm',['ci','--omit=dev','--no-audit','--no-fund'],{stdio:'inherit',timeout:600000}); }
  catch { fail('npm ci не завершился. Проверьте интернет и доступ к реестру npm.'); }
  if (!installed()) fail('Не все зависимости установлены. Проверьте Node.js и npm.');
  put(cache,fingerprint);
}
function installed() {
  return Object.entries(JSON.parse(read(join(root,'package.json'))).dependencies).every(([name,version])=>{
    try {return JSON.parse(read(join(root,'node_modules',name,'package.json'))).version===version;}catch{return false;}
  });
}

async function setup() {
  if ([...args].some(a=>!['--local','--check','--schedule'].includes(a)) || (check && args.has('--schedule'))) fail('Используйте bash install.sh [--local] [--schedule] или bash install.sh --check');
  if (!['linux','darwin'].includes(process.platform)) fail('Нужен Linux или macOS.');
  const old=existsSync(file)?JSON.parse(read(file)):null;
  const port=Number(process.env.PORT || old?.port || 8770);
  if (!Number.isInteger(port)||port<1024||port>65535) fail('Нужен свободный PORT от 1024 до 65535.');
  const data=resolve(process.env.SELLER_DATA || old?.data || join(root,'data'));
  const profile=resolve(process.env.HERMES_HOME || old?.profile || join(home,'.hermes'));
  const method=local?'local':check && old?old.method:mac?'launchd':'systemd';
  if ([root,data,profile,process.execPath,home].some(p=>/[\x00-\x1f`]/.test(p))) fail('Выберите пути без управляющих символов и обратных кавычек.');
  if (old && (old.port!==port || old.data!==data || old.profile!==profile || root!==old.root)) fail('Другая папка, профиль Hermes, база или порт. Проверьте .runtime/install.json. Вторую копию не запускал.');
  Object.assign(process.env,{PORT:String(port),SELLER_DATA:data,HERMES_HOME:profile});
  const cli=join(profile,'scripts','ai-seller'),skill=join(profile,'skills','ai-seller','SKILL.md');
  let status=await probe(port,data);
  const live=status!=='free';
  if (!check && live && (!old || old.method!==method)) fail('CRM уже запущена другим способом. Проверьте действующую службу перед сменой автозапуска.');
  const fingerprint=createHash('sha256').update(read(join(root,'package-lock.json'))).update(process.versions.modules).digest('hex');
  if (check) {
    if (!old || !live) fail('Нет доступной установки. Проверьте службу и папку CRM.');
  } else {
    if (!local) verifyUnit();
    install(false,{checkOnly:true,protectExisting:true});
    if (!live) {
      dependencies(fingerprint);
      // Hermes может использовать собственные ключи Telegram, модели и БД.
      // Сервер получает только свои настройки и собственный .env.
      const clean={HOME:home,USER:userInfo().username,LANG:process.env.LANG || 'en_US.UTF-8',
        PATH:dirname(process.execPath)+':/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',PORT:String(port),SELLER_DATA:data,HERMES_HOME:profile};
      const env=Object.entries(clean).map(([k,v])=>k+'='+quote(v)).join(' ');
      if (existsSync(runner) && !read(runner).includes(marker+'\n')) fail('Неизвестный файл '+runner);
      put(runner,`#!/bin/bash\n${marker}\nset -eu\numask 077\ncd ${quote(root)}\nexec /usr/bin/env -i ${env} ${quote(process.execPath)} server.mjs\n`,0o700);
      put(file,JSON.stringify({root,port,data,profile,method},null,2)+'\n');
      console.log(local?startLocal():startService());
    } else {
      if (old.method!=='local' && !existsSync(unit)) fail('CRM уже работает, но файл службы отсутствует. Проверьте автозапуск.');
      if (old.method==='local') console.log('Уже работает без автозапуска.');
      else console.log('CRM уже работает. Вторую копию не запускал.');
    }
  }
  const deadline=Date.now()+90000;
  while (Date.now()<deadline && status!=='ready') {
    await pause(500);
    status=await probe(port,data,true);
  }
  if (status!=='ready') fail('CRM и база не подтвердили запуск. Проверьте журнал службы или .runtime/server.log.');
  checkService(method);
  if (!installed() || !existsSync(join(runtime,'dependencies')) || read(join(runtime,'dependencies'))!==fingerprint) {
    fail('У работающей CRM изменились зависимости. Для обновления согласуйте остановку и создайте резервную копию.');
  }
  if (!check) console.log(install(args.has('--schedule'),{protectExisting:true}));
  if (!existsSync(skill) || !existsSync(cli) || !read(skill).includes(quote(join(root,'cli.mjs'))) || !read(cli).includes(quote(join(root,'cli.mjs')))) fail('Навык или команда Hermes не найдены. Проверьте HERMES_HOME.');
  const info=tryRun(cli,['status']);
  if (!info) fail('CRM работает, но команда Hermes не смогла проверить доступ к базе.');
  const html=await fetch('http://127.0.0.1:'+port+'/',{redirect:'error',signal:AbortSignal.timeout(5000)});
  if (!html.ok || !(await html.text()).includes('id="gateSend"')) fail('Сайт CRM не прошёл проверку.');
  console.log('Проверены сайт, база и локальная команда Hermes. Запуск — '+method+'.');
  console.log('Команда для этого профиля — '+quote(cli));
  console.log('Вход владельца в закрытом канале — '+quote(cli)+' start-link');
  console.log('Состояние — '+quote(cli)+' status');
  console.log('Локальный адрес — http://127.0.0.1:'+port+' (для удалённого доступа нужен HTTPS или SSH-туннель).');
  const list=tryRun('hermes',['skills','list']);
  if (list===null) console.log('Не удалось выполнить hermes skills list. Проверьте команду hermes и доступ к этому профилю из агента.');
  else if (/\bai-seller\b/.test(list)) console.log('Hermes видит навык ai-seller в этом профиле.');
  else console.log('Файлы установлены, но ai-seller отсутствует в списке навыков. Проверьте HERMES_HOME и включён ли терминал.');
}

try {
  process.umask(0o077);
  if (!check) {
    ensure(runtime);
    if (lstatSync(runtime).isSymbolicLink()) fail('Папка .runtime не должна быть ссылкой.');
    try { writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600}); }
    catch { fail('Проверьте, не идёт ли другая установка. Файл блокировки — '+lock); }
  }
  try { await setup(); } finally { if (!check) unlinkSync(lock); }
} catch (error) {
  console.error('Установка не подтверждена. '+error.message);
  process.exitCode=1;
}
