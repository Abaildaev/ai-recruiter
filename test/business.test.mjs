// Только локальные фикстуры. Ни один пользователь или реальный токен не нужен.
import { test, beforeEach, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';

const dir=await mkdtemp(join(tmpdir(),'crm-business-'));
process.env.SELLER_DATA=dir;
process.env.DEEPSEEK_BASE_URL='https://model.invalid';
process.env.TELEGRAM_BASE_URL='https://telegram.invalid';
process.env.CLIENT_WAIT_MS='40';
delete process.env.DEEPSEEK_DAILY_REQUESTS;
const store=await import('../store.mjs'), core=await import('../core.mjs');
const business=await import('../business.mjs'), tg=await import('../telegram.mjs');
const {clients,state,secrets,messages,reminders,rules}=store;
const {desk,inspectReplies,period,serviceState}=await import('../operations.mjs');
const {notify}=await import('../hermes.mjs');
const tool={role:'tool'};
await store.open();
const original=globalThis.fetch;
const requests=[], transport=[];
let seq=100, peer=500, id, respond, failure;
const profile=47001, gateway=9001, link='fixture_connection', policy='https://company.example/privacy';
const now=()=>Math.floor(Date.now()/1000);
const connection = (rights=true) => ({id:link,user:{id:profile,username:'staff_account'},is_enabled:true,rights:{can_reply:rights}});
const texts=()=>transport.filter(r=>r.method==='sendMessage');
globalThis.fetch=async(url,req)=>{
  const {hostname,pathname}=new URL(url);
  if (hostname==='model.invalid' && pathname.endsWith('/user/balance')) return Response.json({is_available:failure!=='model'});
  const method=pathname.split('/').at(-1), body=JSON.parse(req.body);
  if (hostname==='model.invalid') {
    requests.push(body);
    if (failure==='model') return new Response(null,{status:402});
    const reply=await respond(req);
    if (reply instanceof Response) return reply;
    return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
  }
  assert.equal(hostname,'telegram.invalid');
  transport.push({method,body});
  if (failure==='verify' && method==='getBusinessConnection') return new Response(null,{status:503});
  if (failure==='send' && method==='sendMessage') return Response.json({ok:false,error_code:403});
  return Response.json({ok:true,result:method==='getBusinessConnection' ? connection() : {message_id:1000+transport.length}});
};

async function fire(event) {
  const update={update_id:++seq,...event};
  await store.inbox.put([update],seq+1);
  await tg.accept(update);
  return update;
}
const incoming=(text,extra={})=>fire({business_message:{
  message_id:seq+1,from:{id:peer,first_name:'Пример'},chat:{id:peer,type:'private'},
  business_connection_id:link,date:now(),text,...extra,
}});
// Восстановление с диска может завершиться после задержки объединения реплик.
// Ждём реального окончания обеих очередей вместо гонки с таймером.
async function settle() {
  const deadline=Date.now()+3000;
  while (tg.hasPending() || core.busy()) {
    if (Date.now()>deadline) throw Error('Не завершилась обработка входящего Telegram');
    await wait(5);
  }
}
const authorize=()=>business.configureBusiness({action:'approve',code:state.business.code,policy});
async function optIn() {
  await incoming('Когда работает офис?');
  await incoming('Согласен');
  await settle();
}
beforeEach(async()=>{
  peer++;
  id=business.workId(profile,peer);
  await store.setMode('hiring');
  Object.assign(state,{reports:false,owner:null,business:null,automation:true,remind:false,automationSince:0});
  Object.assign(secrets,{deepseek:'fixture',telegram:'fixture'});
  Object.assign(tg.bot,{id:gateway,status:'on',username:'company_test',secretary:true,lastPoll:Date.now(),lastFailure:0});
  transport.length=requests.length=0;
  failure='';
  respond=()=>({reply:'Офис открыт по будням.'});
  if (!rules.all().length) await rules.add('vacancy','Офисный консультант. Работа в будни.');
  await fire({business_connection:connection()});
  await authorize();
});
afterEach(async()=>{
  await settle();
  tg.stop();
  await store.inbox.clear();
  await store.setMode('hiring');
  for (const c of (await clients.list()).people) await clients.remove(c.id);
});
after(async()=>{
  globalThis.fetch=original;
  await store.close();
  await rm(dir,{recursive:true,force:true});
});

test('Telegram Business · кэш входных токенов виден в CRM и отсутствует в сообщении кандидату',async()=>{
  respond=()=>Response.json({usage:{prompt_tokens:1200,prompt_cache_hit_tokens:960,completion_tokens:10},
    choices:[{message:{content:JSON.stringify({reply:'Офис открыт по будням.'})}}]});
  await optIn();
  const last=(await core.card(id)).messages.at(-1);
  assert.equal(last.inference.usage.cached,960);
  assert.equal(last.inference.usage.prompt,1200);
  assert.ok(!Object.hasOwn(requests[0],'routing'));
  assert.match(JSON.stringify(transport),/Офис открыт/);
  assert.doesNotMatch(JSON.stringify(transport),/inference|Кэш|cache/);
});

test('Рабочая привязка требует подтверждения владельца, разрешения и HTTPS. Чужие чаты исключены',async()=>{
  state.business.confirmed=false;
  await incoming('Сторонний чат');
  await assert.rejects(business.configureBusiness({action:'approve',code:'wrong',policy}),/изменилось/);
  await assert.rejects(business.configureBusiness({action:'approve',code:state.business.code,policy:'javascript:test'}),/HTTPS/);
  await authorize();
  await fire({business_connection:{...connection(),id:'foreign',user:{id:111}}});
  assert.equal(state.business.id,link);
  await incoming('Чужое подключение',{business_connection_id:'foreign'});
  await incoming('Группа',{chat:{type:'group',id:peer}});
  await incoming('Эхо',{sender_business_bot:{id:gateway},from:{id:profile}});
  await incoming('Запланированное',{from:{id:profile},is_from_offline:true});
  await fire({business_connection:connection(false)});
  await incoming('Запрещено');
  assert.equal(business.businessState().active,false);
  assert.equal(await clients.get(id),undefined);
  assert.equal(transport.length,0);
  assert.equal(requests.length,0);
});

test('Отрицание согласия отличается от возражения к графику, просьбы о менеджере и вопроса об условиях',()=>{
  for (const text of ['Я не даю согласия на обработку моих данных.','Я не згоден на обробку моїх даних',
    'Больше не пишите, я передумал','Я не даю згоди на зберігання даних','Будь ласка, більше не пишіть мені',
    'Я не согласна на передачу данных','Я не дозволяю передавати дані','Прекратите мне писать.']) {
    assert.equal(business.choice(text,true),'stop',text);
  }
  for (const text of ['Оператор, пожалуйста','Потрібна людина','Покличте менеджера','Нужен живой человек',
    'Будь ласка, з’єднайте з оператором','Менеджер!','Я хочу поговорить с сотрудником']) {
    assert.equal(business.choice(text,true),'human',text);
  }
  for (const text of ['Я не согласен на такой график','Не згодна з оплатою','Кто мой менеджер?']) {
    assert.equal(business.choice(text,true),'message',text);
  }
  assert.equal(business.choice('Согласен?',false),'message');
});

test('Перестановка слов в отказе, просьба об удалении и вопрос о процедуре',()=>{
  for (const text of ['Я не хочу, чтобы вы обрабатывали мои данные','Не используйте мои данные',
    'Мои данные не храните','Я передумал и отзываю согласие','Согласие отзываю',
    'Согласия на обработку данных не даю','Я против обработки моих данных',
    'Не хочу щоб ви обробляли мої дані','Не даю згоду на збір даних',
    'Прошу больше со мной не связываться','Не хочу больше получать сообщения']) {
    assert.equal(business.choice(text,true),'stop',text);
  }
  for (const text of ['Прошу удалить информацию обо мне','Видаліть інформацію про мене','Прошу удалить мои персональные данные']) {
    assert.equal(business.choice(text,true),'stop',text);
    assert.equal(business.erasureRequested(text),true,text);
  }
  for (const text of ['Как удалить мои данные?', 'Мне надо узнать, как удалить мои данные']) {
    assert.equal(business.choice(text,true),'human',text);
    assert.equal(business.erasureRequested(text),false,text);
  }
  for (const text of ['Не згоден на такий графік','Я не против обработки данных',
    'Я не согласен на оплату раз в месяц','Я не хочу давать номер телефона, давайте здесь']) {
    assert.equal(business.choice(text,true),'message',text);
  }
});

test('Telegram не подтвердил отправку условий, последующее согласие не открывает доступ',async()=>{
  failure='send';
  await incoming('Когда работает офис?');
  failure='';
  await incoming('Согласен');
  await settle();
  const person=await clients.get(id);
  assert.equal(requests.length,0);
  assert.equal(texts().length,1);
  assert.equal(person.business.request,'human');
  assert.ok(person.paused && !business.authorized(person) && !person.business.prompted);
});

test('В режиме продаж Telegram принимает отзыв и просьбу об удалении только для прежнего диалога',async()=>{
  await optIn();
  const sent=texts().length,calls=requests.length, person=await clients.get(id);
  await reminders.add(id,'asked','Завтра',Date.now()+86400000);
  await store.setMode('sales');
  try {
    await incoming('Стоп',{business_connection_id:'foreign'});
    await incoming('Обычное сообщение');
    await incoming('Стоп',{from:{id:peer+1},chat:{id:peer+1,type:'private'}});
    const event=await incoming('Я не даю згоди на обробку. Видаліть мої дані.');
    await tg.accept(event);
    assert.equal(await clients.get(id),undefined);
  } finally { await store.setMode('hiring'); }
  const result=await clients.get(id);
  assert.equal(await clients.get(business.workId(profile,peer+1)),undefined);
  assert.equal(result.handoff,person.handoff+1);
  assert.ok(result.paused && !business.authorized(result));
  assert.deepEqual(await reminders.waiting(id),[]);
  assert.equal((await store.questions.open(id)).length,1);
  assert.equal(texts().length,sent);
  assert.equal(requests.length,calls);
});

test('Согласие до передачи текста, обработка исходного вопроса и отправка только от рабочего аккаунта',async()=>{
  await incoming('Когда работает офис?');
  assert.equal(requests.length,0);
  assert.match(texts()[0].body.text,/Согласен/);
  assert.deepEqual(await messages.recent(id,3),[]);
  await incoming('Согласна');
  await settle();
  assert.match(JSON.stringify(requests),/Когда работает офис/);
  assert.doesNotMatch(texts()[1].body.text,/Я ИИ-помощник/);
  assert.equal(texts().length,2);
  assert.ok(transport.every(({body})=>body.business_connection_id===link && body.chat_id===peer));
  assert.ok(transport.some(r=>r.method==='sendChatAction'));
  const history=await messages.recent(id,10);
  assert.equal(history.length,2);
  assert.ok(history.every(m=>!m.failed && m.business_ids.length));
  assert.equal((await store.inbox.all()).length,0);
  assert.equal(await clients.get(String(peer)),undefined);
});

test('Ввод с телефона перехватывает беседу и не пересылается повторно. Возврат ИИ явный',async()=>{
  await optIn();
  const count=texts().length, calls=requests.length;
  await incoming('Вопрос до перехвата');
  await incoming('Я отвечу сам',{from:{id:profile}});
  assert.equal((await clients.get(id)).paused,true);
  await incoming('Новый вопрос');
  await settle();
  assert.equal(texts().length,count);
  assert.equal(requests.length,calls);
  const history=await messages.recent(id,5);
  assert.equal(history.filter(m=>m.owner).length,1);
  assert.equal(history.find(m=>m.owner).content,'Я отвечу сам');
  assert.ok(history.some(m=>m.content==='Вопрос до перехвата' && m.cancelled));
  await core.release(id);
  await core.sweep();
  assert.equal(texts().length,count);
  await incoming('А завтра?');
  await settle();
  assert.equal(texts().length,count+1);
});

test('Перехват во время генерации и быстрый возврат не выпускают старый ответ',async()=>{
  await optIn();
  const count=texts().length;
  let held,ready;
  const blocked=new Promise(resolve=>held=resolve);
  const started=new Promise(resolve=>ready=resolve);
  respond=async()=>{ready();await blocked;return {reply:'Поздний ответ.'};};
  await incoming('Подождите');
  await Promise.race([started,wait(1500,0,{ref:false}).then(()=>{throw Error('Запрос не начался');})]);
  await incoming('На связи сотрудник',{from:{id:profile}});
  await core.release(id);
  held();
  await settle();
  assert.equal(texts().length,count);
  assert.ok(!(await messages.recent(id,5)).some(m=>m.content==='Поздний ответ.'));
});

test('Выбор сотрудника и отзыв согласия блокируют распознавание, генерацию и напоминания',async()=>{
  await optIn();
  const count=requests.length;
  await reminders.add(id,'nudge','Напоминание',Date.now());
  await incoming('Хочу поговорить с менеджером');
  assert.ok((await clients.get(id)).paused);
  assert.equal((await reminders.waiting(id)).length,0);
  await incoming('',{voice:{file_id:'voice',duration:2}});
  await settle();
  assert.ok(!transport.some(m=>m.method==='getFile'));
  await incoming('Отзываю согласие');
  await assert.rejects(core.release(id),/согласие/);
  await incoming('Второй вопрос');
  assert.equal(requests.length,count);
});

test('Окно 24 часа считается от входящего Telegram. Исходящие, напоминания и перезапуск его не открывают',async()=>{
  await optIn();
  const p=await clients.get(id);
  await clients.update(id,{business:{...p.business,lastIn:Date.now()-86400001}});
  const count=texts().length,calls=requests.length;
  await core.remindNow(id);
  assert.match(await core.ownerSays(id,'Мой ответ','web'),/24 часа/);
  assert.equal(texts().length,count);
  assert.equal(requests.length,calls);
  await store.close();await store.open();
  business.invalidateBusiness();
  assert.equal(business.businessState().status,'unverified');
  await tg.verifyBusiness();
  assert.ok(business.businessState().active);
  assert.match(business.routeProblem(await clients.get(id),{manual:true}),/24 часа/);
});

test('Редактирование до отправки, удаление и повторная доставка обновления не создают дубли',async()=>{
  await optIn();
  const event=await incoming('Первоначальное');
  await tg.accept(event);
  await fire({edited_business_message:{...event.business_message,text:'Исправлено'}});
  await settle();
  const rows=await messages.recent(id,10);
  assert.equal(rows.filter(m=>m.content==='Исправлено').length,1);
  assert.ok(!rows.some(m=>m.content==='Первоначальное'));
  const count=texts().length;
  await fire({deleted_business_messages:{business_connection_id:link,chat:event.business_message.chat,message_ids:[event.business_message.message_id]}});
  assert.ok((await messages.recent(id,10)).some(m=>m.redacted));
  assert.ok((await clients.get(id)).paused);
  assert.equal(texts().length,count);
});

test('При ошибке отправки через рабочий аккаунт нет повтора от обычного бота',async()=>{
  await optIn();
  failure='send';
  const count=texts().length;
  await incoming('Тест ошибки');
  await settle();
  await core.sweep();
  assert.equal(texts().length,count+1);
  assert.ok((await messages.recent(id,1))[0].failed);
  assert.ok(texts().every(m=>m.body.business_connection_id===link));
});

test('Hermes получает только коды. Пауза, перехват и освобождение не рассылают старые сообщения',async()=>{
  await optIn();
  const [c]=await desk({action:'chats'},tool);
  assert.match(c.ref,/^[0-9A-F]{10}$/);
  assert.equal(c.business,true);
  for (const key of ['name','id','username','phones','content','connection']) assert.ok(!Object.hasOwn(c,key));
  await assert.rejects(desk({action:'take',ref:'bad'},tool),/код/);
  assert.equal((await desk({action:'take',ref:c.ref},tool)).paused,true);
  await incoming('График?');
  await settle();
  await desk({action:'automation',on:false},tool);
  await desk({action:'release',ref:c.ref},tool);
  await incoming('Здравствуйте?');
  await settle();
  await desk({action:'automation',on:true},tool);
  await core.sweep();
  assert.equal(requests.length,1);
  await incoming('Когда можно зайти?');
  await settle();
  assert.equal(requests.length,2);
  await store.setMode('sales');
  assert.deepEqual(await desk({action:'chats'},tool),[]);
  await assert.rejects(desk({action:'release',ref:c.ref},tool),/не найден/);
  assert.equal((await desk({action:'report'},tool)).automatic,0);
});

test('Сводка, качество и мониторинг не возвращают имена, идентификаторы Telegram и текст кандидата',async()=>{
  await optIn();
  await incoming('Менеджер');
  const c=await clients.get(id);
  const report=await desk({action:'report'},tool);
  assert.equal(report.incoming,1);
  assert.equal(report.automatic,1);
  assert.equal(report.waiting,1);
  assert.equal(report.paused,1);
  const quality=await desk({action:'quality'},tool);
  assert.equal(quality.total,1);
  const now=Date.now();
  const w=await desk({action:'watch'},tool,now);
  assert.equal(w.service.ok,true);
  assert.equal(w.waiting[0].split('-')[0],c.ref);
  assert.equal(w.daily,null);
  assert.doesNotMatch(JSON.stringify([quality,w,report]),/Офис|Пример|fixture|biz-|company_test|staff_account/);
  await assert.rejects(desk({action:'watch'},{role:'owner'}),/Hermes/);
  await incoming('Отзываю согласие');
  assert.equal((await desk({action:'quality'},tool)).total,0);
  failure='model';
  const alarm=await desk({action:'health'},tool,now+4*60_000);
  assert.equal(alarm.ok,false);
  assert.match(alarm.problems.join(' '),/Telegram.*DeepSeek/);
  assert.ok(serviceState().modelError);
  failure='';
  await desk({action:'health'},tool);
  assert.ok(!serviceState().modelError && serviceState().modelChecked);
});

test('Синтетические примеры. Повторы, лишние вопросы, гарантия и контакт отмечаются без цитирования',()=>{
  const text='Гарантируем трудоустройство. Имя? Адрес? Стаж? Напишите example@mail.test';
  const input=[{example:1,content:text},{example:2,content:'График уточню. Какой вариант удобнее?'},{example:1,content:text}];
  const q=inspectReplies(input);
  assert.deepEqual(q.checks.map(c=>c.count),[1,2,0,2,2]);
  assert.equal(q.flagged,2);
  assert.equal(q.chats,2);
  assert.doesNotMatch(JSON.stringify(q),/Имя|Какой|example@mail/);
});

test('Сводка за прошлый день, переход летнего времени, тишина до срока и дедупликация алармов',async()=>{
  const oldZone=state.zone;
  store.useZone('Europe/Berlin');
  try {
    const now=+new Date('2026-03-30T09:01:00+02:00');
    const p=period(now,true);
    assert.equal(p.date,'2026-03-29');
    assert.equal(p.end-p.start,23*3600000);
    await assert.rejects(desk({action:'daily',on:true,at:'24:01'},tool));
    await desk({action:'daily',on:true,at:'09:00'},tool);
    assert.equal((await desk({action:'watch'},tool,now-2*60_000)).daily,null);
    const res=await desk({action:'watch'},tool,now);
    assert.equal(res.daily.date,p.date);
    const out=notify({},res,now);
    assert.match(out.text,/2026-03-29/);
    assert.equal(notify(out.state,res,now+1).text,'');
    assert.equal((await desk({action:'watch',previous:out.state.day},tool,now)).daily,null);
    const down=notify(out.state,null,now);
    assert.match(down.text,/CRM/);
    assert.equal(notify(down.state,null,now+300000).text,'');
    assert.match(notify(down.state,null,now+3600000).text,/CRM/);
    assert.match(notify(down.state,res,now+700000).text,/восстановлена/);
  } finally {store.useZone(oldZone);}
});

test('Перезапуск во время набора. Согласие восстанавливает исходный вопрос только после проверки прав',async()=>{
  await incoming('Расскажите про офис');
  await incoming('Согласна');
  tg.stop();
  assert.equal((await store.inbox.all()).length,1);
  await store.close();
  await store.open();
  await tg.replay();
  await settle();
  assert.equal(requests.length,0);
  assert.equal((await store.inbox.all()).length,1);
  await tg.verifyBusiness();
  await tg.replay();
  await settle();
  assert.equal((await store.inbox.all()).length,0);
  assert.equal(requests.length,1);
  assert.match(JSON.stringify(requests[0]),/Расскажите про офис/);
  await tg.replay();
  await settle();
  assert.equal(requests.length,1);
});

test('Явный ответ через Hermes идёт от рабочего профиля. Код ищется в CRM, после отказа отправка запрещена',async()=>{
  await optIn();
  await incoming('Можно живого менеджера?');
  const [c]=await desk({action:'chats'},tool);
  assert.equal((await clients.list(c.ref,'waiting')).people[0].id,id);
  const calls=requests.length;
  const sent=await desk({action:'reply',ref:c.ref,text:'На связи сотрудник'},tool);
  assert.equal(sent.paused,true);
  const {body}=texts().at(-1);
  assert.deepEqual([body.chat_id,body.business_connection_id,body.text],[peer,link,'На связи сотрудник']);
  assert.equal(requests.length,calls);
  assert.equal((await clients.list(c.ref,'waiting')).people.length,0);
  assert.equal((await clients.get(id)).paused,true);
  await incoming('Стоп');
  await assert.rejects(desk({action:'reply',ref:c.ref,text:'Проверка'},tool),/запрета/);
  await assert.rejects(desk({action:'release',ref:c.ref},tool),/согласие/);
});

test('Быстрый перехват во время сбора сообщений отделяет новое входящее от старой очереди',async()=>{
  await optIn();
  await incoming('Не отвечать');
  await core.takeOver(id);
  await core.release(id);
  await incoming('Уже можно');
  await settle();
  assert.equal(requests.length,2);
  const users=requests.at(-1).messages.filter(m=>m.role==='user');
  assert.equal(users.at(-1).content,'Уже можно');
  assert.equal((await store.inbox.all()).length,0);
});

test('После отзыва согласия во время скачивания вложение не попадает в DeepSeek',async()=>{
  await optIn();
  let resume,ready;
  const block=new Promise(r=>resume=r),started=new Promise(r=>ready=r);
  const job=core.clientMessage(id,[{kind:'photo',id:'fake-picture',mime:'image/jpeg',load:async()=>{
    ready();await block;return Buffer.from('fixture');
  }}]);
  await started;
  await incoming('Отзываю согласие');
  resume();
  await job;
  assert.equal(requests.length,1);
  assert.ok(!(await messages.recent(id,10)).some(m=>m.files?.length));
});

test('Три контрольных диалога через модель не используют переписки и не создают сообщений, анкет или напоминаний',async()=>{
  await optIn();
  const sent=texts().length, before=await desk({action:'report'},tool);
  requests.length=0;
  const answers=[
    {reply:'Понимаю. Что для вас важнее помимо суммы?'},
    {reply:'Решение за работодателем.'},
    {reply:'Больше не пишу.',stop:true},
  ];
  respond=()=>answers.shift();
  const results=await desk({action:'examples'},tool);
  assert.equal(results.length,3);
  assert.ok(results.every(r=>r.flags.length===0));
  assert.equal(requests.length,3);
  assert.doesNotMatch(JSON.stringify(requests),/Когда работает офис|staff_account|fixture_connection/);
  assert.equal(texts().length,sent);
  assert.deepEqual(await desk({action:'report'},tool),before);
  assert.equal((await clients.controls()).length,1);
  assert.equal(await clients.get('test-examples'),undefined);
  assert.equal((await reminders.waiting(id)).length,0);
});

test('Транспорт подключается к Bot API и запрашивает все события рабочего профиля',async()=>{
  const saved=globalThis.fetch;
  let resolve;
  const started=new Promise(r=>resolve=r);
  globalThis.fetch=async(url,req)=>{
    if (String(url).endsWith('/getMe')) return Response.json({ok:true,result:{id:gateway,username:'fixture',can_connect_to_business:true}});
    if (String(url).endsWith('/getUpdates')) {
      resolve(JSON.parse(req.body));
      tg.stop();
      return Response.json({ok:true,result:[]});
    }
    return saved(url,req);
  };
  try {
    await tg.connect('fixture');
    const poll=await started;
    for (const action of ['business_connection','business_message','edited_business_message','deleted_business_messages','message','callback_query']) {
      assert.ok(poll.allowed_updates.includes(action));
    }
    assert.equal(tg.bot.secretary,true);
    assert.ok(transport.some(r=>r.method==='getBusinessConnection' && r.body.business_connection_id===link));
  } finally {globalThis.fetch=saved;}
});

test('Отложенный ответ модели не блокирует немедленную отправку от сотрудника',async()=>{
  await optIn();
  let resume,ready;
  const block=new Promise(r=>resume=r),started=new Promise(r=>ready=r);
  respond=async()=>{ready();await block;return {reply:'Автоматический ответ.'};};
  await incoming('Уточните, пожалуйста');
  await started;
  try {
    const {ref}=await clients.get(id);
    const answer=await Promise.race([desk({action:'reply',ref,text:'Я на связи'},tool),wait(1000,null,{ref:false})]);
    assert.equal(answer?.paused,true);
    assert.equal(texts().at(-1).body.text,'Я на связи');
  } finally { resume(); await settle(); }
  assert.equal(texts().at(-1).body.text,'Я на связи');
});

test('Если первым сообщением был запрос сотрудника, после его ответа можно запросить согласие без отправки текста модели',async()=>{
  await incoming('Менеджер');
  const {ref}=await clients.get(id);
  assert.equal(texts().length,0);
  await assert.rejects(desk({action:'release',ref},tool),/сотрудника/);
  await incoming('Я на связи',{from:{id:profile}});
  const released=await desk({action:'release',ref},tool);
  assert.equal(released.needsConsent,true);
  assert.equal(texts().length,0);
  await incoming('График работы?');
  assert.match(texts()[0].body.text,/Согласен/);
  assert.equal(requests.length,0);
  await incoming('Согласен');
  await settle();
  assert.equal(requests.length,1);
});

test('Telegram Business · текст вакансии не отключает профиль и ссылки для отклика',async()=>{
  const rule=await rules.add('rule','Оформления нет, работаем без договора.');
  try {
    await authorize();
    assert.ok(business.advertLink('s_abcdef0123','company_test').startsWith('https://t.me/'));
    respond=()=>({reply:rule.text});
    await incoming('Оформление есть?');
    await incoming('Согласен');
    await settle();
    assert.equal(requests.length,1);
    assert.ok(texts().at(-1).body.text.includes(rule.text));
  } finally {await rules.remove(rule.id);}
});

test('Рабочие ссылки по языкам и источник только после согласия, без метки в DeepSeek',async()=>{
  const code='s_abcdef0123';
  state.sources=[{name:'Группа',code}];
  try {
    state.business.confirmed=false;
    assert.equal(business.advertLink(code,'company_test'),'');
    state.business.confirmed=true;
    const name=state.business.username;
    state.business.username='';
    assert.equal(business.advertLink(code,'company_test'),'');
    state.business.username=name;
    const ua=new URL(business.advertLink(code,'company_test','uk'));
    assert.equal(ua.pathname,'/staff_account');
    assert.match(new URL(business.advertLink(code,'company_test')).searchParams.get('text'),/пассажирских/);
    assert.equal(business.advertSource('[s_123456789a]'),undefined);
    const draft=ua.searchParams.get('text');
    assert.match(draft,/пасажирських/);
    respond=()=>({reply:'Яка у вас категорія прав?'});
    await incoming(draft);
    assert.equal(requests.length,0);
    assert.match(texts()[0].body.text,/Згоден/);
    assert.equal((await clients.get(id)).source,'');
    await incoming('Згодна');
    await settle();
    assert.equal((await clients.get(id)).source,code);
    assert.equal((await clients.get(id)).business.language,'uk');
    assert.match(texts().at(-1).body.text,/Яка у вас/);
    assert.doesNotMatch(JSON.stringify(requests),new RegExp(code));
    await incoming('Відкликаю згоду');
    const c=await clients.get(id);
    assert.ok(c.paused && c.business.revoked && !c.business.consent);
  } finally { state.sources=[]; }
});

test('Просьба позвать человека на украинском останавливает автоответ',async()=>{
  await incoming('Добрий день!');
  await incoming('Жива людина');
  const c=await clients.get(id);
  assert.ok(c.paused && c.business.request==='human');
  assert.equal(requests.length,0);
});

test('Воронка без двойного учёта первых сообщений и первой смены',async()=>{
  assert.deepEqual(store.stages.all().map(s=>s.id),['new','interested','form','work','documents','contract','ready','paid','lost']);
  const board=async()=> (await store.candidateBoard()).leads.filter(l=>l.client===id);
  await incoming('Когда работает офис?');
  assert.deepEqual(await board(),[]);
  await incoming('Согласен'); await settle();
  assert.equal((await board())[0].status,'new');
  await clients.update(id,{profile:[{id:1,answer:'D'}]});
  assert.equal((await board())[0].status,'interested');
  assert.equal((await store.badges()).fresh,0);
  const lead=await store.leads.add({client:id,name:'Пример',contact:'Чат',items:'Категория',answers:'[]',status:'form'});
  assert.equal((await board()).length,1);
  assert.equal((await store.badges()).fresh,1);
  await store.leads.update(lead.id,{status:'ready'});
  assert.equal((await store.badges()).firstShift,1);
  await store.leads.update(lead.id,{status:'paid'});
  assert.equal((await store.badges()).firstShift,0);
});

test('Обычная диагностика не имитирует работу расписания Hermes',async()=>{
  state.lastWatch=0;
  const time=Date.now(), check=t=>desk({action:'health'},tool,t);
  assert.match((await check(time)).problems.join(' '),/Hermes/);
  assert.equal(state.lastWatch,0);
  await desk({action:'watch'},tool,time);
  assert.doesNotMatch((await check(time+30_000)).problems.join(' '),/Hermes/);
  assert.match((await check(time+16*60_000)).problems.join(' '),/Hermes/);
});

for (const text of ['Отзываю согласие. Удалите мои данные.', 'Відкликаю згоду, видаліть мої дані.']) {
  test('Составной отзыв с задачей на удаление · '+text,async()=>{
    await optIn();
    const sent=texts().length,calls=requests.length;
    await reminders.add(id,'asked','Завтра',Date.now()+1000);
    await incoming(text);
    await incoming(text);
    await settle();
    const person=await clients.get(id);
    assert.ok(person.paused && !business.authorized(person));
    assert.deepEqual(await reminders.waiting(id),[]);
    const tasks=await store.questions.open(id);
    assert.equal(tasks.length,1);
    assert.match(tasks[0].text,/удалить персональные данные/);
    assert.equal(requests.length,calls);
    assert.equal(texts().length,sent);
    assert.match(business.routeProblem(person,{manual:true}),/отозвано/);
  });
}

test('Редактирование сообщения на отзыв вычищает ожидающую очередь до запроса к модели',async()=>{
  await optIn();
  const calls=requests.length,sent=texts().length;
  const event=await incoming('Когда приём?');
  await fire({edited_business_message:{...event.business_message,text:'Отзываю согласие'}});
  await settle();
  assert.ok(!business.authorized(await clients.get(id)));
  assert.deepEqual(await store.inbox.all(),[]);
  assert.equal(requests.length,calls);
  assert.equal(texts().length,sent);
  assert.equal(business.choice('В инструкции написано «Отзываю согласие». Что будет потом?',true),'human');
});

test('Стоп прерывает выполняющийся запрос. После ответа 503 повторов нет',async()=>{
  await optIn();
  const sent=texts().length,calls=requests.length;
  let signal;
  respond=async req=>{
    signal=req.signal;
    await incoming('Стоп');
    return new Response(null,{status:503});
  };
  await incoming('Какой график?');
  await settle();
  assert.ok(signal.aborted);
  assert.equal(requests.length,calls+1);
  assert.equal(texts().length,sent);
  assert.ok(!business.authorized(await clients.get(id)));
});

test('Отзыв во время распознавания голоса отменяет повтор и дальнейшую обработку',async()=>{
  await optIn();
  const base=globalThis.fetch, calls=requests.length,sent=texts().length;
  let attempts=0,signal;
  globalThis.fetch=async(url,req)=>{
    if (!String(url).endsWith('/tools/asr')) return base(url,req);
    signal=req.signal;
    attempts++;
    await incoming('Відкликаю згоду');
    return new Response(null,{status:503});
  };
  try {
    await core.clientMessage(id,[{kind:'voice',id:'fake',seconds:2,load:async()=>Buffer.from('fixture')}]);
  } finally { globalThis.fetch=base; }
  assert.ok(signal.aborted);
  assert.equal(attempts,1);
  assert.equal(requests.length,calls);
  assert.equal(texts().length,sent);
});

test('Личный бот в найме даёт ссылку без скачивания и обработки. Старую очередь не возобновляет',async()=>{
  const message={from:{id:peer},chat:{id:peer,type:'private'},message_id:1,date:now(),text:'Расскажите про график'};
  await fire({message});
  await fire({edited_message:{...message,text:'И про зарплату'}});
  await fire({message:{...message,message_id:2,text:'',voice:{file_id:'voice',duration:2}}});
  await settle();
  assert.equal(texts().length,2);
  assert.ok(texts().every(m=>m.body.text.includes('https://t.me/staff_account')));
  assert.ok(!transport.some(m=>m.method==='getFile'));
  assert.equal(await clients.get(String(peer)),undefined);
  const legacy=await clients.ensure(String(peer));
  await messages.receive(legacy.id,'Старое входящее до перехода на рабочий профиль');
  const old=await reminders.add(legacy.id,'asked','Старое напоминание',Date.now()-500);
  await core.sweep();
  assert.equal((await reminders.get(old.id)).status,'skipped');
  assert.equal(requests.length,0);
  assert.equal(texts().length,2);
});

for (const early of [true,false]) {
  test('Отключение напоминаний '+(early?'до':'после')+' согласия сохраняет диалог и карточку',async()=>{
    if (early) {
      await incoming('Какой график?');
      await incoming('Не напоминайте');
      assert.equal(requests.length,0);
      await incoming('Согласна');
    } else {
      await optIn();
      await incoming('Не нагадуйте, будь ласка.');
    }
    await settle();
    await core.takeOver(id);
    await core.release(id);
    await incoming('Давайте продолжим. А в субботу?');
    await settle();
    const c=await clients.get(id);
    assert.ok(business.authorized(c) && c.silent && !c.paused && !c.refused);
    assert.ok((await store.candidateBoard()).leads.some(row=>row.client===id));
    assert.deepEqual(await reminders.waiting(id),[]);
    assert.ok(requests.at(-1).messages.some(m=>m.role==='user' && m.content.includes('субботу')));
  });
}

test('После временной ошибки проверки прав договорённость выполняется один раз',async()=>{
  await optIn();
  const sent=texts().length,calls=requests.length;
  const r=await reminders.add(id,'asked','Обсудить график',Date.now()-500);
  failure='verify';
  await tg.verifyBusiness();
  await core.sweep();
  assert.equal((await reminders.get(r.id)).status,'waiting');
  assert.equal(requests.length,calls);
  failure='';
  await tg.verifyBusiness();
  respond=()=>({reply:'Удобно обсудить график?'});
  await core.sweep();
  await core.sweep();
  assert.equal((await reminders.get(r.id)).status,'sent');
  assert.equal(texts().length,sent+1);
});

test('Если за время проверки прав окно закрылось, договорённость остаётся у сотрудника',async()=>{
  await optIn();
  const sent=texts().length;
  const r=await reminders.add(id,'asked','Связаться по договорённости',Date.now()-500);
  business.invalidateBusiness();
  await core.sweep();
  await core.sweep(Date.now()+25*3600000);
  assert.equal((await reminders.get(r.id)).status,'skipped');
  assert.ok((await store.callbacks.list()).some(c=>c.client===id && c.reason==='requested'));
  assert.equal(texts().length,sent);
});

test('Вложение и соседний текст хранятся отдельно, а для ответа составляют одну реплику',async()=>{
  await optIn();
  const first=await incoming('',{document:{file_id:'fixture',file_name:'doc.txt',mime_type:'text/plain'},caption:'Первая часть'});
  const other=await incoming('Вторая часть');
  await settle();
  assert.ok(requests.at(-1).messages.some(m=>m.role==='user' && /Первая часть\nВторая часть/u.test(m.content)));
  const sent=texts().length;
  await fire({deleted_business_messages:{business_connection_id:link,chat:other.business_message.chat,
    message_ids:[other.business_message.message_id]}});
  const rows=await messages.recent(id,10);
  const original=rows.find(m=>m.business_ids.includes(first.business_message.message_id));
  assert.match(original.content,/Первая часть/);
  assert.equal(original.files[0].id,'fixture');
  assert.ok(!rows.some(m=>m.content.includes('Вторая часть')));
  assert.equal(texts().length,sent);
  assert.deepEqual(await store.inbox.all(),[]);
});

test('Hermes показывает все коды порциями по 15, включая очередь больше 100',async()=>{
  const ids=[];
  try {
    for (let i=0;i<101;i++) {
      const key=business.workId(profile,400000+i);
      ids.push(key);
      await clients.ensure(key);
      await store.questions.add(key,'Ожидает ответа');
    }
    const {waiting}=await desk({action:'watch'},tool);
    assert.equal(waiting.length,ids.length);
    const result={service:{problems:[]},waiting};
    const codes=[];
    let previous={};
    for (let i=0;i<7;i++) {
      const page=notify(previous,result,Date.now());
      codes.push(...page.text.match(/[0-9A-F]{10}/g));
      previous=page.state;
      assert.equal(previous.waiting.length,Math.min(15*(i+1),ids.length));
    }
    assert.deepEqual(codes,waiting.map(k=>k.split('-')[0]));
    assert.equal(notify(previous,result,Date.now()).text,'');
    assert.deepEqual(notify(previous,{...result,waiting:[]},Date.now()).state.waiting,[]);
  } finally { for (const key of ids) await clients.remove(key); }
});

test('Удаление во время загрузки сохраняет соседнюю реплику и убирает только удалённый файл',async()=>{
  await optIn();
  let ready,resume;
  const opened=new Promise(r=>ready=r),waitForFile=new Promise(r=>resume=r);
  const incoming=core.clientMessage(id,[{text:'Оставить',from:21001},
    {kind:'voice',id:'fixture',from:21002,load:async()=>{ready();await waitForFile;return Buffer.from('fake');}}]);
  await opened;
  try {
    await fire({deleted_business_messages:{business_connection_id:link,chat:{type:'private',id:peer},message_ids:[21002]}});
  } finally { resume(); }
  await incoming;
  await settle();
  const rows=await messages.recent(id,10);
  assert.ok(rows.some(m=>m.content==='Оставить'));
  assert.ok(!rows.some(m=>m.files?.length || (m.business_ids.includes(21002) && !m.redacted)));
  assert.equal(requests.length,1);
});

test('Переадресация при найме не мешает продажам через личный чат бота',async()=>{
  await store.setMode('sales');
  await rules.add('product','Билет на экскурсию.');
  const message={from:{id:peer},chat:{type:'private',id:peer},message_id:1,date:now(),text:'Есть билеты?'};
  respond=()=>({reply:'На какой день вам нужен билет?'});
  try {
    await fire({message});
    await settle();
    assert.ok(requests.some(r=>r.messages.some(m=>m.role==='user' && m.content==='Есть билеты?')));
    assert.ok(texts().some(r=>r.body.chat_id===String(peer) && !r.body.business_connection_id));
  } finally { await clients.remove(String(peer)); }
});

test('При запуске подтверждённая отправка считается доставленной, неизвестная видна без дубля',async()=>{
  await optIn();
  const sent=texts().length;
  const pending=await reminders.add(id,'asked','Первая договорённость',Date.now()-900);
  const confirmed=await reminders.add(id,'asked','Вторая договорённость',Date.now()-500);
  assert.ok(await reminders.claim(pending));
  assert.ok(await reminders.claim(confirmed));
  const m=await messages.add(id,'assistant','Ответ',false,'',[],confirmed.id);
  await messages.update(m.id,{failed:false,business_ids:[444]});
  tg.stop();
  await store.close();
  await store.open();
  await tg.verifyBusiness();
  await core.sweep(Date.now()+600000);
  const history=(await core.followUps()).past;
  const unknown=history.find(r=>r.id===pending.id);
  assert.equal(unknown.status,'unknown');
  assert.match(unknown.why,/Проверьте чат/);
  assert.equal(history.find(r=>r.id===confirmed.id).status,'sent');
  assert.ok((await reminders.get(pending.id)).claimed_at);
  assert.equal(texts().length,sent);
});

test('Маркировка документов в тексте, старой истории и подписи к фото на обоих языках',async()=>{
  const {privateText}=await import('../brain.mjs');
  const phrases=['Моє посвідчення водія ААА 123456','Водійське посвідчення № ABС 123 456',
    'Номер прав ААА 123456','Водительское удостоверение ABC-123456'];
  for (const phrase of phrases) {
    assert.doesNotMatch(privateText(phrase),/123/);
    assert.doesNotMatch(core.hidePhones({phones:[]},phrase),/123/);
  }
  await optIn();
  requests.length=0;
  const photos=state.photos;
  state.photos=true;
  try {
    respond=()=>({description:phrases[0],document:true,reply:'Не надсилайте особисті дані.'});
    await core.clientMessage(id,[{kind:'photo',id:'photo',mime:'image/jpeg',caption:phrases[1],load:async()=>Buffer.from('fixture')}]);
    assert.ok(requests.some(req=>req.messages.some(m=>Array.isArray(m.content))));
    assert.ok(!requests.some(req=>JSON.stringify(req.messages).includes('123456') || JSON.stringify(req.messages).includes('123 456')));
    assert.ok(!(await messages.recent(id,10)).some(m=>m.content.includes('123')));
  } finally { state.photos=photos; }
});

test('Вставные слова и цитирование не меняют решение об остановке обработки',()=>{
  for (const text of ['Удалите, пожалуйста, мои данные','Видаліть, будь ласка, мої дані',
    'Я прошу вас прекратить обработку персональных данных', 'Прошу припинити обробку моїх даних',
    'Я відкидаю пропозицію. Відкликаю надану раніше згоду', 'Отзываю ранее данное мною согласие']) {
    assert.equal(business.choice(text,true),'stop',text);
  }
  for (const text of ['Не удаляйте мои данные','Не прекращайте обработку моих данных','Я не отзываю согласие']) {
    assert.equal(business.erasureRequested(text),false,text);
    assert.notEqual(business.choice(text,true),'stop',text);
  }
  for (const text of ['Как прекратить обработку моих данных?', 'Объясните фразу «Видаліть, будь ласка, мої дані».',
    'Написано «Менеджер, удалите мои данные». Как это работает?']) {
    assert.equal(business.choice(text,true),'human',text);
    assert.equal(business.erasureRequested(text),false,text);
  }
});

test('Голос Telegram через Groq может отозвать согласие. Модель диалога не вызывается',async()=>{
  const base=globalThis.fetch;
  let voices=0;
  const llm=[];
  secrets.groq='gsk_'+'r'.repeat(25);
  secrets.llm={model:'deepseek-v4.1-flash-1214-uncensored',effort:'auto'};
  secrets.openuncensored='ou-test-only';
  globalThis.fetch=async(url,req)=>{
    if (String(url).endsWith('/audio/transcriptions')) {
      voices++;
      return Response.json({text:'Отзываю согласие',duration:3});
    }
    if (String(url).startsWith('https://api.openuncensored.com/')) {
      llm.push(req.body);
      return Response.json({choices:[{message:{content:JSON.stringify({reply:'Офис открыт по будням.'})}}]});
    }
    return base(url,req);
  };
  try {
    await optIn();
    assert.match(texts()[0].body.text,/Groq/);
    assert.ok(business.authorized(await clients.get(id)));
    const n=llm.length;
    assert.ok(n);
    await core.clientMessage(id,[{kind:'voice',mime:'audio/ogg',from:8731,id:'test-audio',seconds:3,load:async()=>Buffer.from('OggS')}]);
    assert.equal(voices,1);
    assert.equal(llm.length,n);
    assert.equal(business.authorized(await clients.get(id)),false);
  } finally {
    globalThis.fetch=base;
    delete secrets.llm; delete secrets.openuncensored; delete secrets.groq;
  }
});

test('Голосовой отзыв в серии блокирует следующие вложения и текст до передачи чат-модели',async()=>{
  await optIn();
  const base=globalThis.fetch,calls=requests.length,sent=texts().length;
  const photos=state.photos;
  const loaded=[];
  globalThis.fetch=async(url,req)=>String(url).endsWith('/tools/asr')
    ? Response.json({text:'Видаліть, будь ласка, мої дані',duration_ms:1230}) : base(url,req);
  const file=(kind,n)=>({kind,id:'part-'+n,from:n,seconds:2,load:async()=>{
    loaded.push(n);
    return Buffer.from('fixture');
  }});
  try {
    state.photos=true;
    await reminders.add(id,'asked','Позже',Date.now()+30000);
    await core.clientMessage(id,[file('photo',901),file('voice',902),file('voice',903),{text:'Позже',from:904}]);
  } finally { globalThis.fetch=base; state.photos=photos; }
  assert.deepEqual(loaded,[902]);
  assert.equal(requests.length,calls);
  assert.equal(texts().length,sent);
  assert.equal(business.authorized(await clients.get(id)),false);
  assert.deepEqual(await reminders.waiting(id),[]);
  assert.equal((await store.questions.open(id)).filter(q=>q.kind==='erasure').length,1);
  assert.ok(!(await messages.recent(id,20)).some(m=>m.content.includes('Видаліть')));
});
