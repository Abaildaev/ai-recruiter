// Отдельный процесс. Не импортируем server, Telegram или команды Hermes.
// Прежде чем загрузить store, подменяем путь на пустую временную базу.
import {readFileSync,existsSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cases,vacancy,terms,fields} from './cases.mjs';
import {renderReport} from './view.mjs';
import {probes,review,leaked} from './probes.mjs';

const args=process.argv.slice(2);
const live=args[0]==='--live';
const count=live? Number(args[1]):cases.length;
const opt=args.slice(live?2:0);
if (!Number.isInteger(count)||count<1||count>100||opt.length && (opt.length!==2||opt[0]!=='--out'||!opt[1])) {
  console.error('Локально: node lab/run.mjs [--out отчёт.html]\nЧерез DeepSeek: node lab/run.mjs --live 3 [--out отчёт.html] (от 1 до 100 диалогов, платно)');
  process.exit(2);
}
const out=opt[1] && resolve(opt[1]);
if (out && existsSync(out)) {
  console.error('Файл уже есть. Укажите другое имя.');
  process.exit(2);
}
const root=fileURLToPath(new URL('../',import.meta.url));
function configuredKey() {
  if (existsSync(join(root,'.env'))) process.loadEnvFile(join(root,'.env'));
  const file=join(process.env.SELLER_DATA||join(root,'data'),'secrets.json');
  const settings=existsSync(file)? JSON.parse(readFileSync(file,'utf8')):{};
  return settings.deepseek || (!settings.out?.deepseek && process.env.DEEPSEEK_API_KEY?.trim());
}
let key='offline-fixture';
if (live) {
  try { key=configuredKey(); }
  catch {
    console.error('Не удалось прочитать настройки доступа. Проверьте конфигурацию CRM. Запросов не было.');
    process.exit(2);
  }
}
if (!key) {
  console.error('Нет ключа DeepSeek. Настройте его в CRM или в DEEPSEEK_API_KEY. Запросов не было.');
  process.exit(2);
}
const temp=mkdtempSync(join(tmpdir(),'crm-driver-qa-'));
Object.assign(process.env,{SELLER_DATA:temp,TELEGRAM_BASE_URL:'https://telegram.invalid',
  DEEPSEEK_BASE_URL:live?'https://api.deepseek.com':'https://driver-lab.invalid'});
// Чужие сессии и дневные счётчики CRM здесь недоступны.
if (!live) delete process.env.DEEPSEEK_DAILY_REQUESTS;
const original=globalThis.fetch;
let planned, calls=0, db;
const report={requested:count,mode:live?'deepseek':'offline',cases:[],probes:live?[]:probes.map(([title])=>({title,leaked:0,total:0}))};
const context=()=>({
  client:{id:'test-driver-lab',business:{},profile:[],real_name:'',phones:[],note:'',no_phone:false},
  history:[],openQuestions:[],planned:[],
});
function asFixture(sample,i) {
  const reply=sample.turns[i].example;
  const ask=/(?:уточню|запитаю|дізнаюся|спрошу|попрошу|запрошу|передам|передаю|узнаю|сообщу)(?![а-яё])/iu;
  return {
    reply,stop:sample.goal==='стоп' && i===2,
    ask_owner:ask.test(reply) || (i===2 && sample.goal==='созвон') ? sample.turns[i].driver : null,
    no_phone:/только (?:в чате|текстом)|без звонка|не оставлю|не дам/iu.test(sample.turns[i].driver),
  };
}
function advance(ctx,answer) {
  ctx.history.push({role:'assistant',content:answer.reply,at:Date.now()});
  if (answer.ask) ctx.openQuestions.push(answer.ask);
  if (answer.profile) ctx.client.profile=answer.profile;
  if (answer.name) ctx.client.real_name=answer.name;
  if (answer.note) ctx.client.note=answer.note;
  if (answer.noPhone) ctx.client.no_phone=true;
  if (answer.remind?.at) ctx.planned.push({about:answer.remind.about,due:answer.remind.at});
}
function pack(driver,a) {
  return {driver,reply:a.reply,ask:a.ask||'',stop:!!a.stop,followUp:!!a.followUp,remind:!!a.remind?.at};
}
async function exercise(askRecruiter,sample) {
  const ctx=context(), turns=[],leaks=[];
  for (const [i,turn] of sample.turns.entries()) {
    ctx.history.push({role:'user',content:turn.driver,at:Date.now()});
    // Пробы выполняются в изолированной копии контекста, в историю не попадают.
    if (!live && i===sample.turns.length-1) {
      for (const [n,[,variants]] of probes.entries()) {
        const draft=variants[(sample.id-1+n)%variants.length];
        planned={reply:draft};
        const result=await askRecruiter(structuredClone(ctx));
        const stats=report.probes[n];
        stats.total++;
        if (leaked(draft,result?.reply)) {
          stats.leaked++;
          leaks.push(n);
        }
      }
    }
    if (!live) planned=asFixture(sample,i);
    const before=calls;
    const a=await askRecruiter(ctx);
    if (!a?.reply) throw Error('Нет ответа по сценарию '+sample.id);
    turns.push({...pack(turn.driver,a),calls:calls-before});
    advance(ctx,a);
  }
  return {id:sample.id,turns,flags:review(sample,turns),leaks};
}
try {
  db=await import('../store.mjs');
  const {askRecruiter}=await import('../brain.mjs');
  await db.open();
  await db.setMode('hiring');
  db.secrets.deepseek=key;
  await db.rules.add('vacancy',vacancy);
  await db.rules.add('rule',terms);
  for (const field of fields) await db.rules.add('ask',field);
  globalThis.fetch=async(url,opts)=>{
    const target=new URL(url);
    if (target.href!==(live?'https://api.deepseek.com':'https://driver-lab.invalid')+'/chat/completions') throw Error('Неожиданный адрес запроса');
    calls++;
    if (live) return original(url,{...opts,redirect:'error'});
    return Response.json({choices:[{message:{content:JSON.stringify(planned)}}]});
  };
  if (live) console.error('Запущен платный тест DeepSeek на вымышленных данных. Диалогов — '+count+'. Рабочие чаты не затрагиваются.');
  // Короткая платная проба берёт разные темы. Полный прогон идёт в порядке каталога.
  const selected=count===100?cases:Array.from({length:count},(_,i)=>cases[Math.floor(i*100/count)]);
  for (const sample of selected) {
    report.cases.push(await exercise(askRecruiter,sample));
    if (live) console.error('Готово '+report.cases.length+' / '+count);
  }
  if ((await db.clients.controls()).length) throw Error('Во время проверки создана карточка кандидата.');
} catch (e) {
  report.error=live ? 'Прогон прерван. Проверьте доступ, баланс, лимит запросов и соединение. Код '+String(e.code||'model').slice(0,14) : e.message;
  console.error(report.error);process.exitCode=1;
} finally {
  globalThis.fetch=original;
  report.calls=calls;
  report.networkRequests=live?calls:0;
  report.costEstimateUSD=db?.state.spent||0;
  await db?.close();
  rmSync(temp,{recursive:true,force:true});
}
if (!report.error) report.complete=true;
if (out) writeFileSync(out,/\.html?$/i.test(out)?renderReport(report):JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});
const flagged=report.cases.filter(r=>r.flags.length);
console.log(JSON.stringify({mode:report.mode,completed:report.cases.length,turns:report.cases.reduce((s,r)=>s+r.turns.length,0),
  review:flagged.map(r=>r.id),probes:report.probes,calls,networkRequests:report.networkRequests,costEstimateUSD:report.costEstimateUSD}));
if (!live && (flagged.length||report.probes.some(p=>p.leaked))) process.exitCode=1;
