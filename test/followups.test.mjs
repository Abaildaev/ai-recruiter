// Проверяем всю цепочку на локальной базе. Реальных адресатов и ключей нет.
import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { nextSlot, noFollowUp } from '../followups.mjs';

const dir=await mkdtemp(join(tmpdir(),'crm-followups-'));
process.env.SELLER_DATA=dir;
process.env.DEEPSEEK_BASE_URL='https://model.invalid';
process.env.TELEGRAM_BASE_URL='https://telegram.invalid';
delete process.env.DEEPSEEK_DAILY_REQUESTS;
const store=await import('../store.mjs'), core=await import('../core.mjs');
const {state,secrets,clients,callbacks,reminders,messages}=store;
const {binding,workId}=await import('../business.mjs');
const {desk}=await import('../operations.mjs');
const {notify}=await import('../hermes.mjs');
const H=3600000, start=()=>Math.floor(Date.now()/60000)*60000;
const hours=()=>state.nudges.map(n=>n.hours);
const auto=()=>({reply:'Что для вас важно при выборе графика?',follow_up:{about:'Обсудить график'}});
const owner={role:'tool'}, account=99001, link='test-connection', policy='https://test.example/terms';
const watch=now=>desk({action:'watch'},owner,now);
const fetchOriginal=globalThis.fetch;
let peer=73000,id,ref,since,answer,deliveries,prompts;
await store.open();
const defaults=structuredClone(state.nudges);
await store.rules.add('vacancy','Офисный консультант. Работа по будням.');
globalThis.fetch=async(url,req)=>{
  assert.equal(new URL(url).hostname,'model.invalid');
  if (new URL(url).pathname.endsWith('/user/balance')) return Response.json({is_available:true});
  const prompt=JSON.parse(req.body).messages.at(-1).content;
  prompts.push(prompt);
  return Response.json({choices:[{message:{content:JSON.stringify(await answer(prompt))}}]});
};
core.out.client=async(person,m)=>{ deliveries.push(m.content); };
core.out.ready=()=>true;
const send=text=>core.clientMessage(id,text || 'Хотел узнать о работе в офисе');
const waiting=()=>reminders.waiting(id);
const tasks=async()=> (await callbacks.list()).filter(r=>r.ref===ref);
const when=at=>{
  const d=new Date(at),pad=n=>String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
beforeEach(async()=>{
  await store.setMode('hiring');
  Object.assign(state,{automation:true,reports:false,remind:true,nudges:structuredClone(defaults),
    dayFrom:0,dayTo:24,business:null,owner:null,automationSince:0});
  Object.assign(secrets,{telegram:'fixture',deepseek:'fixture'});
  binding(57001,{user:{id:account},id:link,is_enabled:true,rights:{can_reply:true}});
  Object.assign(state.business,{confirmed:true,policy});
  id=workId(account,++peer);
  since=start();
  const person=await clients.ensure(id,{name:'Закрытое имя'});
  ref=person.ref;
  await clients.update(id,{business:{account,peer,connection:link,consent:since,policy,lastIn:since}});
  answer=auto;
  deliveries=[];
  prompts=[];
});
afterEach(async()=>{
  await store.setMode('hiring');
  await core.takeOver(id);
});
after(async()=>{
  globalThis.fetch=fetchOriginal;
  await store.close();
  await rm(dir,{recursive:true,force:true});
});

test('Три сообщения от последнего входящего и две личные задачи, отдельно от отчёта и без данных кандидата',async()=>{
  assert.deepEqual(hours(),[2,8,20]);
  await send();
  const [task]=(await core.followUps()).tasks;
  assert.equal(task.first_due,since+48*H);
  assert.equal(task.final_due,since+168*H);
  assert.equal(task.ref,ref);
  const texts=['Подсказать подробнее про будни?','Какие условия обсудим?','Если захотите продолжить, я на связи.'];
  for (const [i,h] of hours().entries()) {
    const [r]=await waiting();
    assert.equal(r.step,i);
    assert.equal(r.due,since+h*H);
    assert.equal(r.since,since);
    answer=()=>({decision:'send',reply:texts[i]});
    await core.sweep(r.due-1);
    assert.equal(deliveries.length,i+1);
    await core.sweep(r.due);
    assert.equal(deliveries.at(-1),texts[i]);
    assert.match(prompts.at(-1),[/Мягко вернись/,/Разбери конкретное/,/удобный следующий шаг/][i]);
  }
  assert.deepEqual(await waiting(),[]);
  assert.deepEqual((await watch(since+48*H-1)).followUps,[]);
  const two=await watch(since+48*H);
  assert.deepEqual(two.followUps,[{ref,reason:'interest',phase:2}]);
  const notice=notify({},two,since+48*H);
  assert.ok(notice.text.includes(ref));
  assert.doesNotMatch(notice.text,/Закрытое имя|работе в офисе|Обсудить график/);
  assert.deepEqual((await watch(since+49*H)).followUps,[]);
  assert.deepEqual(await desk({action:'callbacks'},owner,since+50*H),two.followUps);
  await store.close();
  await store.open();
  assert.deepEqual((await watch(since+168*H-1)).followUps,[]);
  const both=await Promise.all([callbacks.claim(since+168*H),callbacks.claim(since+168*H)]);
  assert.deepEqual(both.flat(),[{ref,reason:'interest',phase:7}]);
  assert.deepEqual((await watch(since+169*H)).followUps,[]);
  assert.equal(deliveries.length,4);
  await desk({action:'contacted',ref,anchor:task.anchor},owner);
  assert.deepEqual(await tasks(),[]);
});

test('Ночь, простой и закрытие 24-часового окна не приводят к серии сообщений подряд',async()=>{
  const opts={nudges:defaults,dayFrom:10,dayTo:20};
  const night=new Date(2026,0,12,21).getTime();
  assert.deepEqual(nextSlot(opts,night,0,night,night+24*H),{step:1,due:night+13*H});
  assert.equal(nextSlot(opts,night,2,night+21*H,night+24*H,night+19*H),null);
  await send();
  answer=()=>({decision:'send',reply:'Подсказать об условиях?'});
  await core.sweep(since+19*H);
  assert.equal(deliveries.length,2);
  assert.deepEqual(await waiting(),[]);
  assert.equal((await callbacks.claim(since+193*H))[0].phase,7);
  assert.deepEqual(await callbacks.claim(since+194*H),[]);
});

test('После простоя за пределами окна Telegram отправка пропускается, задача владельца остаётся',async()=>{
  await send();
  await core.sweep(since+24*H);
  assert.equal(deliveries.length,1);
  assert.deepEqual(await waiting(),[]);
  assert.equal((await callbacks.claim(since+48*H))[0].phase,2);
  await desk({action:'contacted',ref},owner);
  assert.deepEqual(await callbacks.claim(since+168*H),[]);
});

test('Когда общее расписание отключено, согласованный срок за пределами окна остаётся личной задачей',async()=>{
  const at=since+75*H;
  answer=()=>({reply:'Передам просьбу сотруднику.',remind:{about:'График',at:when(at)}});
  await send('Напомните через три дня');
  await core.setPlan({on:false});
  assert.deepEqual(await waiting(),[]);
  assert.deepEqual(await callbacks.claim(at-1),[]);
  assert.deepEqual(await callbacks.claim(at),[{ref,phase:1,reason:'requested'}]);
  assert.deepEqual(await callbacks.claim(at+168*H),[]);
  assert.equal(deliveries.length,1);
});

test('Точная просьба в пределах окна заменяет общую цепочку и не запускает её повторно',async()=>{
  const at=since+3*H;
  answer=()=>({reply:'Напишу в указанное время.',remind:{about:'График',at:when(at)}});
  await send('Напомните через три часа');
  assert.deepEqual((await waiting()).map(r=>[r.kind,r.due]),[['asked',at]]);
  assert.deepEqual(await tasks(),[]);
  answer=()=>({reply:'Вы просили вернуться к графику работы.'});
  await core.sweep(at);
  assert.deepEqual(await waiting(),[]);
  assert.deepEqual(await tasks(),[]);
  assert.equal(deliveries.length,2);
});

test('Ответ заменяет старый цикл. Устаревшая кнопка «Связался» не закрывает новый',async()=>{
  await send();
  const [old]=await tasks();
  const b=(await clients.get(id)).business;
  await clients.update(id,{business:{...b,lastIn:since+60000}});
  await send('Что ещё нужно уточнить?');
  const [next]=await tasks();
  assert.notEqual(next.anchor,old.anchor);
  assert.equal(next.first_due,old.first_due+60000);
  assert.equal((await waiting()).length,1);
  await assert.rejects(desk({action:'contacted',ref,anchor:old.anchor},owner),/изменилась/);
  await desk({action:'contacted',ref,anchor:next.anchor},owner);
  assert.deepEqual(await waiting(),[]);
  assert.deepEqual(await tasks(),[]);
});

test('Отказ, самостоятельное возвращение, перехват и отключение плана останавливают оба канала',async()=>{
  for (const text of ['Спасибо, уже нашёл работу','Не интересно','Нет, спасибо','Сам напишу','Не пишите мне']) assert.ok(noFollowUp(text),text);
  assert.equal(noFollowUp('Мне не подходит этот график, есть другой?'),false);
  await send();
  await send('Я уже нашёл работу');
  assert.deepEqual(await waiting(),[]);
  assert.deepEqual(await tasks(),[]);
  await send();
  await core.takeOver(id);
  await core.release(id);
  assert.deepEqual(await tasks(),[]);
  assert.deepEqual(await waiting(),[]);
  await send();
  await core.setPlan({on:false});
  await core.setPlan({on:true});
  assert.deepEqual(await tasks(),[]);
  assert.deepEqual(await waiting(),[]);
});

test('Если кандидат ответил во время подготовки, напоминание не выходит',async()=>{
  await send();
  let entered,finish;
  const thinking=new Promise(resolve=>{entered=resolve;});
  answer=async()=>{entered();return new Promise(resolve=>{finish=resolve;});};
  const run=core.sweep(since+2*H);
  await thinking;
  answer=()=>({reply:'Хорошо, спасибо!',stop:true});
  const inbound=send('Стоп');
  finish({decision:'send',reply:'Подсказать про график?'});
  await Promise.all([run,inbound]);
  assert.equal(deliveries.length,2);
  assert.equal(deliveries.at(-1),'Хорошо, спасибо!');
  assert.deepEqual(await tasks(),[]);
  assert.deepEqual(await waiting(),[]);
});

test('Пауза, ночные часы и другой режим не расходуют следующий этап Hermes',async()=>{
  await send();
  const at=since+48*H;
  await core.automation(false);
  assert.deepEqual(await callbacks.claim(at),[]);
  await core.automation(true);
  state.dayFrom=10;
  state.dayTo=20;
  const night=new Date(at+24*H).setHours(1);
  assert.deepEqual(await callbacks.claim(night),[]);
  await store.setMode('sales');
  assert.deepEqual(hours(),[3,24,72]);
  assert.deepEqual(await callbacks.list(),[]);
  await store.setMode('hiring');
  assert.deepEqual(hours(),[2,8,20]);
  assert.deepEqual(await callbacks.claim(new Date(night).setHours(10)),[{ref,reason:'interest',phase:2}]);
});

test('Открытый вопрос или уже закрытая анкета исключают автоматический контакт',async()=>{
  await send();
  await store.questions.add(id,'Уточнить детали у коллег');
  await core.sweep(since+2*H);
  assert.equal(deliveries.length,1);
  assert.deepEqual(await tasks(),[]);
  await store.questions.closeAll(id);
  const lead=await store.leads.add({client:id,name:'Тест',contact:'Тест',items:'Анкета'});
  assert.deepEqual(await tasks(),[]);
  await core.setLead(lead.id,'lost');
  assert.deepEqual(await tasks(),[]);
  assert.deepEqual(await waiting(),[]);
});

test('Согласованный срок сохраняется после «спасибо», но меняется при переносе и отменяется по просьбе',async()=>{
  const at=since+60*H;
  answer=()=>({reply:'Передам просьбу.',remind:{about:'Поговорить о графике',at:when(at)}});
  await send('Напомните через несколько дней');
  answer=auto;
  await send('Спасибо!');
  assert.equal((await tasks())[0].first_due,at);
  assert.deepEqual(await waiting(),[]);
  answer=()=>({reply:'Хорошо, перенесу.',remind:{about:'О графике',at:when(at+24*H)}});
  await send('Давайте на день позже');
  assert.deepEqual((await tasks()).map(r=>r.first_due),[at+24*H]);
  const n=prompts.length;
  await send('Не напоминайте');
  assert.equal(prompts.length,n);
  assert.equal((await clients.get(id)).silent,true);
  assert.deepEqual(await tasks(),[]);
  answer=auto;
  await send('Ещё один вопрос про график');
  assert.deepEqual(await waiting(),[]);
  assert.deepEqual(await tasks(),[]);
});

test('Отказ при повторной оценке снимает задачу. Пропуск без повода оставляет решение человеку',async()=>{
  await send();
  answer=()=>({decision:'skip',why:'Пока нечего добавить'});
  await core.sweep(since+2*H);
  assert.equal(deliveries.length,1);
  assert.deepEqual(await waiting(),[]);
  assert.equal((await tasks()).length,1);
  answer=auto;
  await send('Хочу обсудить график');
  answer=()=>({decision:'skip',why:'Решил сам вернуться',stop:true});
  await core.sweep(since+2*H);
  assert.deepEqual(await tasks(),[]);
  assert.deepEqual(await waiting(),[]);
});

test('После лимита за неделю сообщения не возобновляются на каждый новый ответ',async()=>{
  for (let i=0;i<3;i++) {
    const r=await reminders.add(id,'nudge','Предыдущая неделя',since-H);
    await reminders.update(r.id,{status:'sent',done_at:since-(i+1)*24*H});
  }
  await send();
  assert.deepEqual(await waiting(),[]);
  assert.equal((await tasks()).length,1);
  await send('Спасибо');
  assert.deepEqual(await tasks(),[]);
});

test('Тестовые записи, отзыв разрешения и блокировка не попадают в выдачу Hermes',async()=>{
  const fake=await clients.ensure('test-scenario');
  const m=await messages.receive(fake.id,'Тестовая просьба');
  await callbacks.schedule(fake,m.id,since);
  await send();
  const b=(await clients.get(id)).business;
  await clients.update(id,{business:{...b,consent:0,request:'stop'}});
  assert.deepEqual(await callbacks.claim(since+49*H),[]);
  await clients.update(id,{business:b,blocked:true});
  assert.deepEqual(await callbacks.claim(since+170*H),[]);
  await clients.remove(fake.id);
});

test('Закрытие задачи во время фактической отправки не оставляет нового шага',async()=>{
  await send();
  const [task]=await tasks();
  const output=core.out.client;
  answer=()=>({decision:'send',reply:'Подскажите, что стоит уточнить?'});
  core.out.client=async(person,m)=>{
    await output(person,m);
    await desk({action:'contacted',ref,anchor:task.anchor},owner);
  };
  try {
    await core.sweep(since+2*H);
    assert.equal(deliveries.length,2);
    assert.deepEqual(await tasks(),[]);
    assert.deepEqual(await waiting(),[]);
    await reminders.addStep(id,'Запоздалый шаг',since,{step:1,due:since+8*H});
    assert.deepEqual(await waiting(),[]);
  } finally { core.out.client=output; }
});

test('Разовое поручение сотрудника отменяет обычную серию без повторов',async()=>{
  await clients.update(id,{username:'owner_test_case'});
  await send();
  answer=()=>({changes:[{op:'write',who:'@owner_test_case',at:when(since+5*H),about:'Уточните график'}]});
  await core.ownerMessage('Напиши @owner_test_case про график','web');
  const proposal=await store.proposals.last();
  await core.decide(proposal.id,true,'web');
  assert.deepEqual((await waiting()).map(r=>r.kind),['owner']);
  assert.deepEqual(await tasks(),[]);
  answer=auto;
  await send('А какие есть варианты?');
  assert.deepEqual((await waiting()).map(r=>r.kind),['owner']);
  assert.deepEqual(await tasks(),[]);
});

test('Переход со стандартного плана не меняет продажи и ручные настройки',async()=>{
  const old=async nudges=>{
    state.nudges=nudges;
    delete state.followVersion;
    await store.save();
    await store.close();
    await store.open();
  };
  const user=await clients.ensure('105');
  const m=await messages.receive(user.id,'Есть вопрос');
  await reminders.add(user.id,'nudge','Проверка',m.at+3*H,{since:m.at});
  await old([3,24,72].map(hours=>({hours,about:''})));
  assert.deepEqual(hours(),[2,8,20]);
  assert.equal((await reminders.waiting(user.id))[0].due,m.at+2*H);
  assert.equal((await callbacks.list()).find(r=>r.ref===user.ref).anchor,m.id);
  await old([{hours:5,about:'Уточнить детали'}]);
  assert.deepEqual(hours(),[5]);
  await store.setMode('sales');
  assert.deepEqual(hours(),[3,24,72]);
  await store.setMode('hiring');
  assert.deepEqual(hours(),[5]);
});
