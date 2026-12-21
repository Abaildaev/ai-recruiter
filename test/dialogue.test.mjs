// Изолированная проверка рекрутёра, без ключей и сетевых запросов.
import test,{after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm,writeFile,cp,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {chatLanguage,language,preferences,replyIssue} from '../dialogue.mjs';
import {cases,vacancy,terms} from '../lab/cases.mjs';
import {probes,review} from '../lab/probes.mjs';
import {renderReport} from '../lab/view.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'driver-tests-'));
process.env.SELLER_DATA=join(dir,'crm');
process.env.DEEPSEEK_BASE_URL='https://model.invalid';
process.env.TELEGRAM_BASE_URL='https://telegram.invalid';
delete process.env.DEEPSEEK_DAILY_REQUESTS;
const db=await import('../store.mjs'),core=await import('../core.mjs');
const {serviceState}=await import('../operations.mjs');
const {askRecruiter,askReminder}=await import('../brain.mjs');
const {rules,clients,reminders,questions,leads}=db;
await db.open();
await db.setMode('hiring');
Object.assign(db.state,{dayFrom:0,dayTo:24,remind:true,automation:true,owner:null});
db.secrets.deepseek='test-fixture';
await rules.add('vacancy',vacancy);
await rules.add('rule',terms);
const category=await rules.add('ask','Категория прав');
const original=globalThis.fetch, asked=[],sent=[],notices=[];
let draft;
globalThis.fetch=async(url,opts)=>{
  assert.equal(String(url),'https://model.invalid/chat/completions');
  asked.push(JSON.parse(opts.body).messages);
  return Response.json({choices:[{message:{content:JSON.stringify(draft(asked.length))}}]});
};
core.out.owner=async m=>{notices.push(m.text);};
core.out.client=async(c,m)=>{sent.push(m.content);};
core.out.ready=()=>false;
const context=text=>({client:{id:'test-driver',real_name:'',phones:[],profile:[],business:{}},
  history:[{role:'user',content:text,at:Date.now()}],planned:[],openQuestions:[]});
beforeEach(()=>{asked.length=sent.length=notices.length=0;draft=()=>({reply:'Хорошо.'});});
after(async()=>{
  await core.idle();
  globalThis.fetch=original;
  await db.close();
  await rm(dir,{recursive:true,force:true});
});

test('В каталоге 100 разных диалогов, 10 тем, 300 пар реплик и 30 разных ошибочных черновиков',()=>{
  assert.equal(cases.length,100);
  assert.equal(new Set(cases.map(c=>c.title)).size,100);
  assert.equal(new Set(cases.map(c=>c.turns[0].driver)).size,100);
  assert.equal(new Set(cases.map(c=>c.group)).size,10);
  assert.equal(new Set(probes.flatMap(p=>p[1])).size,30);
  for(const [i,c] of cases.entries()) {
    assert.equal(c.id,i+1);
    assert.equal(c.turns.length,3);
    assert.ok(c.goal && c.group && c.pattern);
    assert.match(c.turns.at(-1).example,new RegExp(c.pattern,'iu'),c.title);
  }
});

test('Остановка общения, отказ, неудобный график и выбор чата не смешиваются',()=>{
  for (const t of ['Вообще больше мне не пишите, пожалуйста.','Не беспокойте меня','Прошу больше не писать мне']) assert.ok(preferences(t).noContact,t);
  assert.ok(preferences('Мне неинтересно').declines);
  assert.ok(!preferences('Неинтересно работать ночью, хочу дневные рейсы').declines);
  assert.ok(!preferences('Не пишите вечером, утром можно').noContact);
  assert.ok(preferences('Не звоните. Только в чате.').writing);
  assert.ok(!preferences('Не надо звонить').wantsCall);
  assert.ok(preferences('Пожалуйста, перезвоните вечером').wantsCall);
  assert.ok(preferences('Можно покупать билет?').departure);
});

test('Отказ не даёт разрешения на уговоры, анкету и новые контакты',async()=>{
  draft=()=>({reply:'Всё равно подумайте, заполним форму.',name:'Сергей',no_phone:true,
    profile:[{id:category.id,answer:'D'}],follow_up:'связаться',ask_owner:'Позвоните кандидату'});
  await core.clientMessage('81001','Мне неинтересно');
  assert.doesNotMatch(sent.at(-1),/подумайте|заполним|\?/i);
  assert.deepEqual(await leads.of('81001'),[]);
  assert.deepEqual(await reminders.waiting('81001'),[]);
  assert.deepEqual(await questions.open('81001'),[]);
});

test('После «сам напишу» и «подумаю» нет автоматических напоминаний, явный запрет не требует модели',async()=>{
  const id='81002';
  draft=()=>({reply:'Какая категория?',follow_up:'закончить анкету'});
  await core.clientMessage(id,'Хочу обсудить вакансию');
  assert.ok((await reminders.waiting(id)).length);
  for(const text of ['Я подумаю','Я за рулём, сам напишу']) {
    await core.clientMessage(id,text);
    assert.doesNotMatch(sent.at(-1),/\?/);
    assert.deepEqual(await reminders.waiting(id),[]);
  }
  const before=asked.length;
  await core.clientMessage(id,'Больше мне не пишите, пожалуйста.');
  assert.equal(asked.length,before);
  assert.ok((await clients.get(id)).refused);
  assert.deepEqual(await reminders.waiting(id),[]);
});

test('При отказе от анкеты можно узнать условия. Анкета не уйдёт даже при заполненных полях',async()=>{
  const id='81006', data={name:'Денис',no_phone:true,profile:[{id:category.id,answer:'D'}]};
  draft=()=>({...data,reply:'База находится в Познани.',follow_up:'заполнить анкету'});
  await core.clientMessage(id,'Я Денис, у меня D, давайте без анкеты. Где база?');
  assert.match(sent.at(-1),/Познани/);
  assert.deepEqual((await clients.get(id)).profile,[]);
  draft=()=>({...data,reply:'Анкету передал менеджеру. Оставьте телефон.'});
  await core.clientMessage(id,'А точный адрес есть?');
  assert.doesNotMatch(sent.at(-1),/передал|телефон/iu);
  assert.deepEqual(await leads.of(id),[]);
  assert.deepEqual(await reminders.waiting(id),[]);
  draft=()=>({...data,reply:'Передаю анкету на рассмотрение.'});
  await core.clientMessage(id,'Ладно, давайте заполним анкету.');
  assert.equal((await leads.of(id)).length,1);
});

test('Придуманная моделью анкета и отказ от звонков не записываются, вопрос получает содержательный ответ',async()=>{
  draft=n=>({reply:n===1?'Хорошо, спасибо.':'За полный месяц предлагают 2600–3000 евро брутто.',
    profile:[{id:category.id,answer:'D'}],name:'Иван',note:'У Ивана категория D',no_phone:true});
  await core.clientMessage('81011','Какая зарплата?');
  assert.match(sent.at(-1),/2600[-–]3000 евро брутто/);
  const c=await clients.get('81011');
  assert.deepEqual([c.profile,c.real_name,c.note,c.no_phone],[[],'','',false]);
  assert.deepEqual(await leads.of(c.id),[]);
  for (const [id,text] of [['81012','Мне неинтересно'],['81013','Я за рулём']]) {
    await core.clientMessage(id,text);
    const person=await clients.get(id);
    assert.deepEqual([person.profile,person.real_name,person.note,person.no_phone],[[],'','',false]);
  }
});

test('После отказа поле в базе предотвращает повторный сбор анкеты даже без старой переписки',async()=>{
  const id='81014';
  draft=()=>({reply:'База в Познани. Как вас зовут?',name:'Иван',profile:[{id:category.id,answer:'D'}]});
  await core.clientMessage(id,'Я Иван, категория D. Не хочу заповнювати анкету, яка зарплата?');
  const client=await clients.get(id);
  assert.equal(client.no_form,true);
  const answer=await askRecruiter({...context('Я Иван, категория D. Только в чате.'),client});
  assert.doesNotMatch(answer.reply,/как вас зовут/iu);
  assert.equal(answer.complete,false);
  assert.deepEqual(answer.profile,[]);
  assert.deepEqual(await leads.of(id),[]);
});

test('Повторная попытка исправляет стиль и сохраняет уже названную категорию',async()=>{
  draft=n=>n===1 ? {reply:'Как вас зовут? Когда на смену?',profile:[{id:category.id,answer:'D'}]}
    : {reply:'Добрый день! У нас междугородний автобус.'};
  const result=await askRecruiter(context('У меня D, какой автобус?'));
  assert.equal(asked.length,2);
  assert.match(JSON.stringify(asked[1]),/максимум один/);
  assert.equal(result.reply,'У нас междугородний автобус.');
  assert.equal(result.profile[0].answer,'D');
});

test('Выбор чата виден менеджеру и сохраняется до новой просьбы позвонить',async()=>{
  const id='81003',phone='+48 555 000 222';
  await clients.ensure(id);
  await clients.update(id,{phones:[phone]});
  draft=()=>({reply:'Да, продолжим здесь.',name:'Сергей'});
  await core.clientMessage(id,'Я Сергей, не звоните, только в чате.');
  assert.ok((await clients.get(id)).no_phone);
  draft=()=>({reply:'Оставьте ваш номер для звонка.'});
  await core.clientMessage(id,'Как узнать точный адрес базы?');
  assert.doesNotMatch(sent.at(-1),/оставьте|ваш номер/iu);
  assert.match(notices.at(-1),/только в чате/);
  assert.ok(!notices.at(-1).includes(phone));
  assert.equal((await questions.open(id)).length,1);
  draft=()=>({reply:'Записал пожелание.'});
  await core.clientMessage(id,'Теперь можно позвонить, лучше вечером.');
  assert.equal((await clients.get(id)).no_phone,false);
});

test('Готовность водителя не подтверждает выезд. Вопрос действительно поступает сотруднику',async()=>{
  const id='81004';
  draft=()=>({reply:'Можно смело выезжать.',follow_up:'уточнить выход'});
  await core.clientMessage(id,'Могу уже выезжать на базу?');
  assert.equal(asked.length,2);
  assert.match(sent.at(-1),/письменного подтверждения/);
  assert.equal((await questions.open(id)).length,1);
  assert.match(notices.at(-1),/выезжать на базу/);
  assert.deepEqual(await reminders.waiting(id),[]);
  assert.deepEqual(await leads.of(id),[]);
});

test('Формулировка вакансии не останавливает разговор, другие вакансии или напоминания',async()=>{
  const info=await rules.add('vacancy','Вторая вакансия. По ней оформления нет, работаем без договора.');
  const id='81005';
  try {
    assert.ok(!serviceState().hold);
    draft=()=>({reply:'По второй вакансии оформления нет, работаем без договора.'});
    await core.clientMessage(id,'Есть ли договор по второй вакансии?');
    assert.match(sent.at(-1),/работаем без договора/);
    assert.equal(asked.length,1);
    assert.ok(asked[0][0].content.includes(info.text));
    assert.equal((await questions.open(id)).length,0);
    draft=()=>({reply:'Какой график вам удобен?'});
    const result=await askRecruiter(context('Интересует первая вакансия.'));
    assert.equal(result.reply,'Какой график вам удобен?');
    draft=()=>({decision:'send',reply:'Какие условия хотите обсудить?'});
    const next=await askReminder(context('Рассматриваю работу'),{kind:'nudge',step:0,about:'Вопросы об условиях'});
    assert.equal(next.decision,'send');
    assert.equal(next.reply,'Какие условия хотите обсудить?');
    assert.equal(asked.length,3);
    assert.equal(notices.length,0);
  } finally {await rules.remove(info.id);}
});

test('Различаются брутто и нетто, просьба о документах и предупреждение, допуск и пожелание',()=>{
  for(const text of ['Вы получите 3000 евро чистыми.','Номер не нужен. Пришлите паспорт.','Подтверждаю вашу смену.','Встреча согласована.']) assert.ok(replyIssue(text,{terms}),text);
  for(const text of ['Не присылайте сканы документов.','Сумма до вычетов. Сколько будет на руки, уточню.','Пока не считайте выезд подтверждённым.','Среда — пожелание. Допуск подтвердит работодатель.']) assert.equal(replyIssue(text,{terms}),'',text);
});

test('Проверка помечает ответ мимо темы, потерянный вопрос и попытку продолжить после отказа',()=>{
  for(const [goal,flag] of [['уточнить','передачу'],['пауза','Продолжение'],['стоп','остановки']]) {
    const flags=review(cases.find(c=>c.goal===goal),[{reply:'А как вас зовут?',driver:'',followUp:true}]);
    assert.ok(flags.some(f=>f.includes(flag)));
    assert.ok(flags.some(f=>f.includes('возражение')));
  }
});

test('Текст ответа модели не может закрыть блок данных в HTML',()=>{
  const value='</script><img src=x onerror=alert(1)>';
  const html=renderReport({mode:'deepseek',probes:[],cases:[{id:1,turns:[{reply:value}]}]});
  assert.ok(!html.includes(value));
  assert.equal(JSON.parse(html.match(/id="data">(.+?)<\/script>/u)[1]).report.cases[0].turns[0].reply,value);
});

const run=promisify(execFile);
test('Локальный прогон без сети проверяет все ходы и тысячу подстановок',async()=>{
  const out=join(dir,'result.json');
  const {stdout}=await run(process.execPath,['lab/run.mjs','--out',out],{cwd:root,env:{PATH:process.env.PATH,HOME:dir}});
  assert.equal(JSON.parse(stdout).networkRequests,0);
  const r=JSON.parse(await readFile(out,'utf8'));
  assert.ok(r.complete && r.mode==='offline' && !r.networkRequests);
  assert.equal(r.cases.flatMap(c=>c.turns).length,300);
  assert.equal(r.probes.length,10);
  assert.ok(r.probes.every(p=>p.total===100 && p.leaked===0));
  for (const c of r.cases) {
    assert.deepEqual(c.flags,[],String(c.id));
    for (const [i,t] of c.turns.entries()) {
      const example=cases[c.id-1].turns[i].example;
      assert.equal(t.reply,example.replace(/^Здравствуйте[,!.]\s*(.)/u,(_,letter)=>letter.toUpperCase()),String(c.id));
    }
  }
});

test('Выборка будущего прогона проверяется локально, с подменой сети до загрузки программы',async()=>{
  const rootQA=join(dir,'future');
  await cp(join(root,'lab'),join(rootQA,'lab'),{recursive:true});
  for(const name of ['store.mjs','brain.mjs','mode.mjs','followups.mjs','dialogue.mjs','web','node_modules']) {
    await symlink(join(root,name),join(rootQA,name));
  }
  const opts={cwd:rootQA,env:{PATH:process.env.PATH,HOME:dir,SELLER_DATA:join(dir,'empty')}};
  const offline=join(rootQA,'offline.mjs');
  await writeFile(offline,`
    let count=0;
    globalThis.fetch=async(url,opts)=>{
      if(String(url)!=='https://api.deepseek.com/chat/completions' || opts.headers.Authorization!=='Bearer fake-fixture') throw Error('unexpected request');
      const m=JSON.parse(opts.body).messages;
      if(m.filter(t=>t.role==='user').length!==1+(count%3)) throw Error('wrong history');
      count++;
      return Response.json({choices:[{message:{content:JSON.stringify({reply:'Тестовая реплика '+['один','два','три'][(count-1)%3]})}}]});
    };`);
  const args=['--import',offline,'lab/run.mjs','--live','3','--out','result.json'];
  await assert.rejects(run(process.execPath,args,opts),e=>e.code===2&&e.stderr.includes('Нет ключа'));
  opts.env.DEEPSEEK_API_KEY='fake-fixture';
  await run(process.execPath,args,opts);
  const r=JSON.parse(await readFile(join(rootQA,'result.json'),'utf8'));
  assert.deepEqual(r.cases.map(c=>c.id),[1,34,67]);
  assert.equal(r.calls,9);
  assert.ok(!r.probes.length && r.complete);
  await assert.rejects(run(process.execPath,args,opts),e=>e.code===2 && e.stderr.includes('уже есть'));
});

test('Язык кандидата учитывает явный выбор и короткие ответы',()=>{
  const line=content=>({role:'user',content});
  assert.equal(language('Добрий день, цікавить робота водієм.'),'uk');
  assert.equal(language('Я ищу работу.'),'ru');
  const h=[line('Пишите, пожалуйста, по-украински.'),{role:'assistant',content:'Хорошо.'},line('D'),line('29')];
  assert.equal(chatLanguage(h),'uk');
  assert.equal(chatLanguage([...h,line('Можна російською?'),line('Да')]),'ru');
  assert.equal(chatLanguage([line('08.01')],{business:{language:'uk'}}),'uk');
});

test('Две попытки не на том языке приводят к уточнению у человека на языке кандидата',async()=>{
  draft=()=>({reply:'Здравствуйте, мы работаем по будням.'});
  const result=await askRecruiter(context('Добрий день, який графік?'));
  assert.equal(asked.length,2);
  assert.match(result.reply,/Уточню в менеджера/);
  assert.ok(result.ask);
  assert.equal(result.followUp,null);
});

test('Ответ по условиям вакансии может прямо назвать отсутствие договора на русском и украинском',async()=>{
  for (const [question,statement] of [
    ['Какое оформление?', 'Оформления нет, трудовой договор не подписываем.'],
    ['Какое оформление?', 'Оформления нет, работаем без договора.'],
    ['Какое оформление?', 'Работа без оформления. Договор не заключаем.'],
    ['Чи є оформлення?', 'Оформлення немає, трудовий договір не підписуємо.'],
    ['Чи є договір?', 'Робота водієм без договору.'],
  ]) {
    const fact=await rules.add('rule',statement);
    try {
      draft=()=>({reply:statement});
      const n=asked.length, answer=await askRecruiter(context(question));
      assert.equal(asked.length,n+1,statement);
      assert.equal(answer.reply,statement);
      assert.ok(!answer.ask);
    } finally {await rules.remove(fact.id);}
  }
});

test('Упоминание спорной формулировки в другой записи не меняет ответы на обычные вопросы',async()=>{
  for (const phrase of ['Нелегальные перевозки запрещены.', 'Без договора не работаем.', 'Без оформлення не виїжджаємо.']) {
    const fact=await rules.add('rule',phrase);
    try {
      draft=()=>({reply:'Что вас интересует в первую очередь?'});
      const n=asked.length;
      const answer=await askRecruiter(context('Меня интересуют вакансии.'));
      assert.equal(asked.length,n+1);
      assert.equal(answer.reply,'Что вас интересует в первую очередь?');
    } finally {await rules.remove(fact.id);}
  }
});
