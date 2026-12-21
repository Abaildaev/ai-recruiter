// Изолированная CRM, фиктивные Meta, WhatsApp Web и DeepSeek. Без внешней сети.
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const dir=await mkdtemp(join(tmpdir(),'crm-wa-'));
Object.assign(process.env,{SELLER_DATA:dir,CLIENT_WAIT_MS:'30',DEEPSEEK_BASE_URL:'https://model.invalid'});
delete process.env.DEEPSEEK_DAILY_REQUESTS;
const store=await import('../store.mjs'), core=await import('../core.mjs');
const {state,secrets,clients,inbox,messages,rules}=store;
const wa=await import('../whatsapp.mjs'), biz=await import('../business.mjs');
const {desk}=await import('../operations.mjs');
const {cloudDownload}=await import('../whatsapp-cloud.mjs');
const {webEvent,webSession}=await import('../whatsapp-web.mjs');
const tg=await import('../telegram.mjs');
const original=globalThis.fetch;
const policy='https://example.invalid/privacy', account='15550000222', other='15550000999';
const config={phoneId:'12345678901234',token:'offline-token-fixture',secret:'a'.repeat(32),verify:'fixture-verify-code'};
const now=()=>Math.floor(Date.now()/1000);
let peer,id,serial=0,model,mediaUrl,failSend,number;
const outgoing=[],calls=[],downloads=[],unexpected=[];
globalThis.fetch=async(url,options)=>{
  const {hostname,pathname}=new URL(url);
  if (hostname==='graph.facebook.com') {
    assert.equal(options.headers.Authorization,'Bearer '+config.token);
    if (pathname.endsWith('/'+config.phoneId)) return Response.json({id:config.phoneId,display_phone_number:'+'+number});
    if (pathname.endsWith('/messages')) {
      const message=JSON.parse(options.body);
      outgoing.push({...message,id:'sent'+outgoing.length});
      if (failSend) return new Response(null,{status:503});
      return Response.json({messages:[{id:outgoing.at(-1).id}]});
    }
    if (pathname.endsWith('/456')) return Response.json({url:mediaUrl});
  }
  if (hostname==='lookaside.fbsbx.com') {
    downloads.push(url);
    return new Response(Buffer.from('OggS fixture'));
  }
  if (hostname==='model.invalid') {
    if (pathname.endsWith('/balance')) return Response.json({is_available:true});
    if (pathname.endsWith('/asr')) {
      calls.push('voice');
      return Response.json({text:'Когда работает офис?',duration_ms:900});
    }
    calls.push(JSON.parse(options.body));
    return Response.json({choices:[{message:{content:JSON.stringify(await model())}}]});
  }
  unexpected.push(hostname);
  throw new Error('Сеть отключена');
};
await store.open({pauseNew:true});
await rules.add('vacancy','Водитель. Офис открыт по будням.');
async function until(predicate,reason='Условие не выполнено') {
  const deadline=Date.now()+4000;
  while (!await predicate()) {
    if (Date.now()>deadline) throw new Error(reason);
    await wait(10);
  }
}
const settle=async()=>{
  await wait(15);
  await until(()=>!wa.hasPending() && !core.busy(),'Очередь не завершилась');
};
async function hook(body,signature,method='POST',params='') {
  const raw=Buffer.from(typeof body==='string'?body:JSON.stringify(body));
  const req=Readable.from([raw.subarray(0,4),raw.subarray(4)]);
  req.headers={'x-hub-signature-256':signature??'sha256='+createHmac('sha256',config.secret).update(raw).digest('hex')};
  req.url=wa.hookPath+params;
  req.method=method;
  const result={};
  await wa.webhook(req,{writeHead(status){result.status=status;},end(text){result.text=text;}});
  return result;
}
const verify=token=>hook('',null,'GET','?hub.mode=subscribe&hub.challenge=2017&hub.verify_token='+token);
const command=(action,body={})=>wa.configureWhatsApp({code:state.whatsapp?.id,action,...body});
const approve=(pilot='')=>command('approve',{pilot});
const cloud=async(pilot='')=>{
  await command('cloud',config);
  assert.equal((await verify(config.verify)).status,200);
  await approve(pilot);
};
const payload=(data,field='messages',phoneId=config.phoneId)=>({object:'whatsapp_business_account',entry:[{changes:[{field,value:{
  messaging_product:'whatsapp',metadata:{phone_number_id:phoneId},contacts:[{wa_id:peer,profile:{name:'Водитель'}}],...data
}}]}]});
const text=(body,extra={})=>({id:'wamid.'+(++serial),timestamp:String(now()),from:peer,type:'text',text:{body},...extra});
const incoming=async(...items)=>{
  const res=await hook(payload({messages:items.map(item=>typeof item==='string'?text(item):item)}));
  assert.equal(res.status,200);
  await settle();
};
const optIn=async()=>{await incoming('Когда работает офис?');await incoming('Согласен');};
const failedStatus=(key=outgoing.at(-1).id)=>hook(payload({statuses:[{id:key,status:'failed',recipient_id:peer}]}));
async function withFollowUp() {
  await cloud();
  Object.assign(state,{remind:true,dayFrom:0,dayTo:24});
  model=()=>({reply:'Офис открыт по будням. Когда Вам удобно приехать?'});
  await optIn();
  assert.ok((await store.reminders.waiting(id)).length);
  assert.ok((await store.callbacks.list()).some(c=>c.client===id));
}
async function noFollowUps() {
  assert.deepEqual(await store.reminders.waiting(id),[]);
  assert.ok(!(await store.callbacks.list()).some(c=>c.client===id));
}
beforeEach(async()=>{
  peer=String(15550100000+(++serial));
  id=biz.waId(account,peer);
  number=account;
  model=()=>({reply:'Офис открыт по будням.'});
  failSend=false;
  mediaUrl='https://lookaside.fbsbx.com/media/test';
  calls.length=outgoing.length=downloads.length=unexpected.length=0;
  secrets.deepseek='offline';
  Object.assign(state,{automation:true,remind:false,automationSince:0,sources:[{code:'s_abc0011abc',name:'Тест'}]});
});
afterEach(async()=>{
  await settle();
  if (state.whatsapp) await command('forget');
  for (const c of (await clients.list()).people) await clients.remove(c.id);
  assert.deepEqual(unexpected,[]);
});
after(async()=>{
  await wa.stopWhatsApp();
  await store.close();
  globalThis.fetch=original;
  await rm(dir,{force:true,recursive:true});
});

test('Cloud API — адрес подтверждается кодом, тело проверяется по исходным байтам. Секретов в настройках нет',async()=>{
  assert.equal((await verify(config.verify)).status,404);
  await assert.rejects(command('cloud',{...config,secret:''}),/Secret/);
  await command('cloud',config);
  assert.equal(wa.ownerSettings().status,'webhook');
  await assert.rejects(approve(),/webhook/);
  assert.equal((await verify('wrong')).status,403);
  assert.deepEqual(await verify(config.verify),{status:200,text:'2017'});
  await assert.rejects(command('approve',{policy:'http://example.invalid'}),/HTTPS/);
  await assert.rejects(approve(account),/другой/);
  await approve();
  const view=JSON.stringify([wa.ownerSettings(),state.whatsapp]);
  for (const key of [config.token,config.secret,config.verify]) assert.equal(view.includes(key),false);
  const sample=payload({messages:[text('Пример')]});
  assert.equal((await hook(sample,'')).status,403);
  assert.equal((await hook(sample,'sha256='+'0'.repeat(64))).status,403);
  assert.equal((await hook('bad JSON')).status,400);
  assert.equal((await hook(payload({messages:[text('Тест')]},'messages','999999'))).status,200);
  assert.equal((await hook(payload({messages:[text('Тест',{group_id:'other'})]}))).status,200);
  assert.equal((await clients.list()).people.length,0);
  assert.equal(calls.length+outgoing.length,0);
  await assert.rejects(command('web'),/отключите/);
});

test('WhatsApp без ссылки сохраняет проверку вакансии и ключа, Telegram по-прежнему требует HTTPS',async()=>{
  await command('cloud',config);
  await verify(config.verify);
  secrets.deepseek='';
  await assert.rejects(approve(),/DeepSeek/);
  secrets.deepseek='offline';
  const vacancy=rules.all().find(r=>r.kind==='vacancy');
  await rules.remove(vacancy.id);
  try { await assert.rejects(approve(),/вакансию/); }
  finally { await rules.add('vacancy',vacancy.text); }
  assert.throws(()=>biz.checkedPolicy(''),/HTTPS/);
  await command('approve',{policy:'',pilot:peer});
  assert.equal(wa.ownerSettings().status,'active');
  assert.ok(state.whatsapp.policy);
  assert.ok(!('policy' in wa.ownerSettings()));
  await approve(peer);
  await incoming('Здравствуйте');
  const notice=outgoing[0].text.body;
  assert.match(notice,/CRM.*DeepSeek/);
  assert.match(notice,/Отзываю согласие/);
  assert.doesNotMatch(notice,/https?:|whatsapp:|Условия и срок|undefined|null/);
  assert.equal(calls.length,0);
  assert.ok(!biz.authorized(await clients.get(id)));
  await incoming('Согласен');
  assert.ok(biz.authorized(await clients.get(id)));
  await approve();
  assert.ok(biz.authorized(await clients.get(id)));
});

test('Изменение тестового номера сохраняет ранее указанную ссылку и полученное согласие',async()=>{
  await command('cloud',config);
  await verify(config.verify);
  await command('approve',{policy});
  await optIn();
  assert.ok(outgoing[0].text.body.includes(policy));
  await approve(peer);
  assert.equal(state.whatsapp.policy,policy);
  assert.ok(biz.authorized(await clients.get(id)));
});

test('Отклик в WhatsApp без Telegram — согласие, источник, анкета, повторы и перезапуск',async()=>{
  await cloud();
  assert.equal(tg.bot.status,'off');
  const link=biz.advertLink(state.sources[0].code,'','uk',true);
  assert.equal(new URL(link).host,'wa.me');
  assert.equal(new URL(link).pathname,'/'+account);
  const one=text(new URL(link).searchParams.get('text'));
  await incoming(one,one);
  assert.equal(outgoing.length,1);
  assert.match(outgoing[0].text.body,/Згоден/);
  assert.match(outgoing[0].text.body,/CRM.*DeepSeek/);
  assert.doesNotMatch(outgoing[0].text.body,/https?:|whatsapp:|Умови та строк|undefined|null/);
  assert.equal(outgoing[0].to,peer);
  assert.equal(calls.length,0);
  assert.equal((await messages.recent(id,10)).length,0);
  const consent=text('Згоден');
  await incoming(consent,consent);
  assert.equal(outgoing.length,2);
  const person=await clients.get(id);
  assert.equal(person.source,'s_abc0011abc');
  assert.ok(biz.authorized(person));
  assert.equal((await core.card(id)).business.channel,'whatsapp');
  assert.equal((await store.candidateBoard()).leads[0].client,id);
  await wa.stopWhatsApp();
  assert.ok(biz.routeProblem(person));
  await wa.resumeWhatsApp();
  await incoming(one,consent);
  assert.equal(outgoing.length,2);
  assert.deepEqual(await inbox.all(true),[]);
  assert.deepEqual(await inbox.all(),[]);
  assert.equal((await desk({action:'health'})).problems.some(x=>x.includes('Telegram')),false);
});

test('Пилот принимает только выбранный номер. Смена телефона в Meta приостанавливает отправку',async()=>{
  await cloud(peer);
  assert.equal(biz.advertLink(state.sources[0].code,'','ru',true),'');
  await incoming(text('Привет',{from:other}));
  assert.equal(outgoing.length,0);
  await optIn();
  assert.equal(outgoing.length,2);
  number=other;
  await wa.checkWhatsApp();
  assert.equal(wa.ownerSettings().status,'offline');
  assert.match(await core.ownerSays(id,'Здравствуйте','web'),/отключён/);
  assert.equal(outgoing.length,2);
});

// Тестовая сеть полностью замкнута в памяти, платных запросов нет.
const waVoice=()=>text('',{type:'audio',audio:{id:'456',mime_type:'audio/ogg; codecs=opus'}});
const waModel='deepseek-v4.1-flash-1214-uncensored';
async function speechFixture(run) {
  const base=globalThis.fetch, voice=[], deep=[], expected='gsk_'+'x'.repeat(28);
  let result=()=>Response.json({text:'Когда работает офис?',duration:3.8});
  secrets.groq=expected;
  secrets.openuncensored='ou-test-answer-only';
  secrets.llm={model:waModel,effort:'high'};
  globalThis.fetch=async(url,req)=>{
    if (url==='https://api.groq.com/openai/v1/audio/transcriptions') {
      voice.push(req);
      return result(req);
    }
    if (url==='https://api.openuncensored.com/v1/chat/completions') {
      deep.push(req);
      return Response.json({choices:[{message:{content:JSON.stringify(await model())}}]});
    }
    return base(url,req);
  };
  try {
    await cloud();
    await run({voice,deep,expected,answer:fn=>{result=fn;}});
  } finally {
    globalThis.fetch=base;
    delete secrets.llm;
    delete secrets.groq;
    delete secrets.openuncensored;
  }
}

test('Ключ из старой установки неизвестного формата не включает расшифровку и не передаёт записи',()=>speechFixture(async({voice})=>{
  const {voiceRoute,validGroqKey}=await import('../models.mjs');
  const {hear}=await import('../brain.mjs');
  assert.equal(voiceRoute(),'groq');
  for (const wrong of [null,{},'old-provider-key','gsk_short','gsk_'+'x'.repeat(32)+'\n']) {
    secrets.groq=wrong;
    assert.equal(validGroqKey(wrong),false);
    assert.equal(voiceRoute(),'');
    await assert.rejects(hear(Buffer.from('OggS'),'audio/ogg'));
  }
  assert.equal(voice.length,0);
}));

test('WhatsApp → Groq получает только звук после согласия, DeepSeek 1214 отвечает по тексту',()=>speechFixture(async({voice,deep,expected})=>{
  assert.match(biz.consentPrompt('uk'),/Groq.*OpenUncensored/);
  const msg=waVoice();
  await incoming(msg);
  assert.match(outgoing[0].text.body,/Groq.*OpenUncensored/);
  assert.equal(voice.length+downloads.length+deep.length,0);
  await incoming('Согласна');
  await incoming(msg);
  assert.equal(downloads.length,1);
  assert.equal(voice.length,1);
  const [asr]=voice;
  assert.equal(asr.headers.Authorization,'Bearer '+expected);
  assert.equal(asr.redirect,'error');
  assert.equal(asr.method,'POST');
  assert.deepEqual([...asr.body.keys()].sort(),['file','model','response_format']);
  assert.equal(asr.body.get('file').name,'voice.ogg');
  assert.equal(asr.body.get('file').type,'audio/ogg');
  assert.equal(await asr.body.get('file').text(),'OggS fixture');
  assert.equal(asr.body.get('model'),'whisper-large-v3-turbo');
  assert.equal(asr.body.get('response_format'),'verbose_json');
  const summary=await store.chatUsage('client',id);
  assert.equal(summary.voices,1);
  assert.equal(summary.audioSecs,3.8);
  assert.equal(summary.billedSecs,10);
  assert.ok(summary.voiceCost>0);
  assert.equal(deep.length,1);
  assert.equal(deep[0].headers.Authorization,'Bearer ou-test-answer-only');
  assert.equal(JSON.parse(deep[0].body).model,waModel);
  assert.match(deep[0].body,/Когда работает офис/);
  assert.doesNotMatch(deep[0].body,/OggS|gsk_|ou-test-answer-only/);
  assert.equal(calls.length,0,'Ключ прямого DeepSeek не задействован');
  assert.match(outgoing.at(-1).text.body,/будням/);
  assert.ok(!(JSON.stringify(await messages.recent(id,10))).includes(expected));
}));

test('Включение Groq требует нового согласия даже при той же модели диалога',()=>speechFixture(async({voice,expected,deep})=>{
  delete secrets.groq;
  await optIn();
  assert.ok(biz.authorized(await clients.get(id)));
  assert.doesNotMatch(outgoing[0].text.body,/Groq/);
  secrets.groq=expected;
  assert.ok(!biz.authorized(await clients.get(id)));
  const previous=deep.length;
  await incoming(waVoice());
  assert.equal(downloads.length+voice.length,0);
  assert.equal(deep.length,previous);
  assert.match(outgoing.at(-1).text.body,/Groq/);
  await incoming('Согласен');
  assert.equal(voice.length,1);
  assert.ok(biz.authorized(await clients.get(id)));
}));

test('Ошибку Groq не пересылаем кандидату или модели, не скачиваем длинный файл',()=>speechFixture(async({voice,answer,deep,expected})=>{
  answer(()=>new Response(expected,{status:401}));
  await incoming(waVoice());
  await incoming('Согласен');
  assert.equal(voice.length,1);
  assert.equal(deep.length+calls.length,0);
  assert.match(outgoing.at(-1).text.body,/текстом/);
  assert.doesNotMatch(JSON.stringify(outgoing),/gsk_|401/);
  const {groqCheck}=await import('../brain.mjs');
  assert.match(groqCheck.status,/Groq отклонил ключ/);
  let loaded=false;
  await core.clientMessage(id,[{kind:'voice',seconds:121,id:'test',from:28510,load:async()=>{loaded=true;}}]);
  assert.equal(loaded,false);
  assert.equal(voice.length,1);
  assert.equal(deep.length,0);
}));

test('Расходы в карточке охватывают сообщения до начала видимой страницы и не смешивают контакты',async()=>{
  await cloud();
  await optIn();
  const usage={calls:1,inputs:1,input:500,outputs:1,output:36,cost:0.003,priced:1,measured:1,cached:300,prompt:500};
  await messages.add(id,'assistant','Старая запись',false,'',[],null,{usage});
  for(let i=0;i<105;i++) await messages.add(id,'user','Реплика '+i);
  await messages.add(id,'assistant','Новая запись',false,'',[],null,{usage});
  assert.equal((await core.card(id)).messages.length,100);
  const total=await store.chatUsage('client',id);
  assert.equal(total.cost,0.006);
  assert.equal(total.cached,600);
  assert.equal(total.output,72);
  assert.equal(total.input,1000);
  assert.equal(await store.chatUsage('client',biz.waId(account,other)),null);
});

test('В контексте WhatsApp последние 80 сообщений этого чата, включая давнюю договорённость',async()=>{
  await cloud();
  await optIn();
  await messages.add(id,'user','За границей окна');
  await messages.add(id,'user','Ранее договорились о встрече в пятницу');
  for (let n=0;n<78;n++) {
    const written=await messages.add(id,n%2?'user':'assistant','Контрольная фраза '+n);
    if (written.failed) await messages.update(written.id,{failed:false});
  }
  await incoming('Когда работает офис?');
  const turns=calls.at(-1).messages.filter(m=>m.role!=='system');
  assert.equal(turns.length,80);
  assert.match(turns[0].content,/встрече в пятницу/);
  assert.match(turns.at(-1).content,/Когда работает офис/);
  assert.doesNotMatch(JSON.stringify(turns),/За границей окна/);
});

test('Без распознавания голосовых WhatsApp просит текст. Файл не скачивается, запасной ключ не используется',async()=>{
  try {
    secrets.llm={model:'deepseek-v4.1-flash-1214-uncensored',effort:'high'};
    secrets.openuncensored='offline';
    await cloud();
    await incoming(text('',{type:'audio',audio:{id:'456',mime_type:'audio/ogg; codecs=opus'}}));
    await incoming('Согласен');
    assert.match(outgoing.at(-1).text.body,/текстом/);
    assert.equal(downloads.length,0);
    assert.equal(calls.length,0);
    assert.equal(unexpected.length,0);
  } finally {
    delete secrets.llm;
    delete secrets.openuncensored;
  }
});

test('Голосовые и фото запрашиваются только после согласия, ссылка вне домена Meta отклоняется',async()=>{
  await cloud();
  const sound=text('',{type:'audio',audio:{id:'456',mime_type:'audio/ogg; codecs=opus'}});
  await incoming(sound);
  assert.equal(downloads.length,0);
  assert.equal(calls.length,0);
  await incoming('Согласна');
  assert.equal(calls[0],'voice');
  assert.equal(downloads.length,1);
  const [user]=await messages.recent(id,10);
  assert.match(user.content,/офис/);
  assert.equal(user.files[0].kind,'voice');
  assert.match((await wa.downloadWhatsApp(user.files[0].id)).toString(),/OggS/);
  await incoming(text('',{type:'image',image:{id:'456',mime_type:'image/jpeg',caption:'Вакансия'}}));
  assert.equal(downloads.length,3);
  assert.ok((await messages.recent(id,10)).some(x=>x.files[0]?.kind==='photo'));
  mediaUrl='https://fake.invalid/media';
  await assert.rejects(cloudDownload(config,'456'),/недоступно/);
  await incoming('Отзываю согласие');
  await incoming({...sound,id:'second'});
  assert.equal(downloads.length,3);
  assert.ok((await clients.get(id)).paused);
});

test('Эхо ответа с телефона останавливает ИИ, возврат в CRM и ручное сообщение соблюдают окно 24 часа',async()=>{
  await cloud();
  await optIn();
  const count=calls.length;
  const staff=text('Отвечаю лично',{from:account,to:peer});
  await hook(payload({message_echoes:[staff]},'smb_message_echoes'));
  await settle();
  assert.ok((await clients.get(id)).paused);
  await incoming('Договорились');
  assert.equal(calls.length,count);
  assert.ok((await messages.recent(id,10)).some(x=>x.owner && x.content==='Отвечаю лично'));
  await core.release(id);
  assert.equal(await core.ownerSays(id,'Проверим','web','Кадры'),'');
  assert.equal(outgoing.at(-1).text.body,'Проверим');
  const person=await clients.get(id);
  await clients.update(id,{business:{...person.business,lastIn:Date.now()-86400000}});
  assert.match(await core.ownerSays(id,'Поздно','web'),/24 часа/);
  assert.equal(outgoing.at(-1).text.body,'Проверим');
});

test('Прерывание и отказ от напоминаний. Пауза в Telegram не останавливает обработку WhatsApp',async()=>{
  await cloud();
  await optIn();
  await incoming('Не напоминайте');
  assert.ok((await clients.get(id)).silent);
  const before=outgoing.length;
  await hook(payload({messages:[text('Кто на связи?')]}));
  await until(()=>wa.hasPending());
  tg.stop();
  await inbox.clear();
  await settle();
  assert.equal(outgoing.length,before+1);
  await incoming('Менеджер');
  assert.equal((await clients.get(id)).business.request,'human');
  await incoming('Удалите мои данные');
  assert.ok((await store.questions.open(id)).some(x=>x.text.includes('удалить')));
  assert.ok(!biz.authorized(await clients.get(id)));
});

test('Ошибка доставки от Meta видна в CRM. Нет слепого повтора и переадресации в Telegram',async()=>{
  await cloud();
  await optIn();
  await hook(payload({statuses:[{id:outgoing.at(-1).id,status:'failed',recipient_id:peer}]}));
  assert.ok((await messages.recent(id,1))[0].failed);
  failSend=true;
  assert.match(await core.ownerSays(id,'уточняю','web'),/Meta/);
  const count=outgoing.length;
  await core.sweep();
  assert.equal(outgoing.length,count);
});

test('Нельзя дать согласие в одном пакете с первым откликом, если Meta вернула 503',async()=>{
  await cloud();
  failSend=true;
  await incoming('Здравствуйте','Согласен');
  const person=await clients.get(id);
  assert.equal(calls.length,0);
  assert.equal(outgoing.length,1);
  assert.ok(!biz.authorized(person) && !person.business.prompted && person.paused);
  assert.equal(person.business.request,'human');
});

test('Первый отклик и согласие в одном webhook приходят раньше условий даже при успешной отправке',async()=>{
  await cloud();
  await incoming('Вакансия','Согласен');
  const person=await clients.get(id);
  assert.equal(calls.length,0);
  assert.equal(outgoing.length,1);
  assert.ok(!biz.authorized(person) && person.business.prompted);
  await incoming('Согласен');
  assert.ok(biz.authorized(await clients.get(id)));
  assert.equal(calls.length,1);
});

test('За пределами окна отправки пропущенный запрос не даёт права обрабатывать ответ',async()=>{
  await cloud();
  state.whatsapp.started=now()-100000;
  await incoming(text('Отклик',{timestamp:String(now()-90000)}));
  assert.equal(outgoing.length,0);
  await incoming('Согласен');
  assert.equal(calls.length,0);
  assert.equal(biz.authorized(await clients.get(id)),false);
  assert.match(outgoing.at(-1).text.body,/Согласен/);
});

test('Отрицательный статус запроса согласия снимает разрешение и все запланированные отправки',async()=>{
  await withFollowUp();
  const count=calls.length;
  await failedStatus(outgoing[0].id);
  await incoming('Согласен');
  const person=await clients.get(id);
  assert.ok(!biz.authorized(person) && !person.business.prompted && !person.business.promptId);
  assert.equal(person.business.request,'human');
  assert.ok(person.paused);
  assert.equal(calls.length,count);
  await noFollowUps();
});

test('Отказ в доставке старого ответа не ставит чат на паузу, для последнего достаточно одного перехвата',async()=>{
  await cloud();
  await optIn();
  const old=outgoing.at(-1).id;
  await incoming('А завтра?');
  await failedStatus(old);
  assert.ok((await messages.recent(id,4))[1].failed);
  const before=await clients.get(id);
  assert.equal(before.paused,false);
  await failedStatus();
  await failedStatus();
  const person=await clients.get(id);
  assert.ok(person.paused);
  assert.equal(person.business.request,'human');
  assert.equal(person.handoff,before.handoff+1);
  await incoming('Стоп');
  await failedStatus(outgoing[0].id);
  assert.equal((await clients.get(id)).business.request,'stop');
});

for (const trigger of ['Стоп','Не напоминайте','Оператор, пожалуйста','failed']) {
  test('Во время продаж отменяются напоминания рекрутёра · '+trigger,async()=>{
    await withFollowUp();
    const before=await clients.get(id), count=calls.length, sent=outgoing.length;
    await store.setMode('sales');
    try {
      await incoming('Обычное сообщение');
      if (trigger==='failed') await failedStatus();
      else {
        const event=text(trigger);
        await incoming(event,event);
      }
      assert.equal(await clients.get(id),undefined);
    } finally { await store.setMode('hiring'); }
    const person=await clients.get(id), silent=trigger==='Не напоминайте';
    assert.equal(person.handoff,before.handoff+1);
    assert.equal(person.paused,!silent);
    assert.equal(person.silent,silent);
    assert.equal(biz.authorized(person),trigger!=='Стоп');
    if (!silent) assert.equal(person.business.request,trigger==='Стоп'?'stop':'human');
    if (trigger==='failed') assert.ok((await messages.recent(id,1))[0].failed);
    assert.equal(calls.length,count);
    assert.equal(outgoing.length,sent);
    await noFollowUps();
  });
}

for (const target of ['условия','ответ','ручное сообщение']) {
  test('Meta присылает failed раньше подтверждения HTTP · '+target,async()=>{
    await cloud();
    if (target!=='условия') await incoming('Когда работает офис?');
    if (target==='ручное сообщение') await incoming('Согласен');
    const base=globalThis.fetch;
    globalThis.fetch=async(url,opts)=>{
      const response=await base(url,opts);
      if (new URL(url).pathname.endsWith('/messages')) await failedStatus();
      return response;
    };
    try {
      if (target==='ручное сообщение') assert.ok(await core.ownerSays(id,'Здравствуйте','web'));
      else await incoming(target==='условия'?'Вакансия':'Согласен');
    } finally { globalThis.fetch=base; }
    const person=await clients.get(id);
    assert.ok(person.paused);
    assert.equal(person.business.request,'human');
    if (target==='условия') assert.ok(!person.business.prompted && !biz.authorized(person));
    else assert.ok((await messages.recent(id,1))[0].failed);
    await noFollowUps();
  });
}

for (const manual of [true,false]) {
  test('Сразу после 503 нужен сотрудник · '+(manual?'ручное сообщение':'ответ ИИ'),async()=>{
    await withFollowUp();
    failSend=true;
    if (manual) assert.ok(await core.ownerSays(id,'Уточню','web'));
    else await incoming('В субботу можно?');
    const person=await clients.get(id);
    assert.ok(person.paused);
    assert.equal(person.business.request,'human');
    assert.ok((await messages.recent(id,1))[0].failed);
    await noFollowUps();
  });
}

class TestWeb extends EventEmitter {
  info={wid:{_serialized:account+'@c.us'}};
  async initialize() { this.emit('qr','offline synthetic test qr'); }
  async destroy() {}
  async logout() { this.logoutCalled=true; }
  async sendMessage(to,body) {
    const m=this.message(body,true);
    outgoing.push({to,body});
    this.emit('message_create',m);
    await wait(8);
    return m;
  }
  async getContactLidAndPhone() { return [{pn:peer+'@c.us'}]; }
  message(body,mine=false) {
    const key='web'+(++serial);
    return {type:'chat',fromMe:mine,id:{id:key,_serialized:key},from:(mine?account:peer)+'@c.us',to:(mine?peer:account)+'@c.us',
      body,timestamp:now(),rawData:{notifyName:'Водитель'}};
  }
}
test('Повторный запрос QR освобождает профиль Chrome с Puppeteer 26 и не закрывает браузер дважды',async()=>{
  for (const closesItself of [false,true]) {
    const device=new TestWeb();
    let closes=0;
    const browser=device.pupBrowser={
      connected:true,
      async close() { closes++; await wait(5); this.connected=false; }
    };
    device.destroy=async()=>{
      if (closesItself) await browser.close();
    };
    const session=webSession(device,{failure:()=>assert.fail('Ошибка закрытия браузера')});
    await session.close();
    assert.equal(browser.connected,false);
    assert.equal(closes,1);
    assert.ok(!device.logoutCalled);
  }
});
async function linked() {
  const client=new TestWeb();
  await wa.configureWhatsApp({action:'web'},async()=>client);
  await until(()=>wa.ownerSettings().status==='qr');
  const v=String(wa.ownerSettings().qr);
  assert.equal(wa.qrImage(v).toString('hex',0,8),'89504e470d0a1a0a');
  assert.equal(wa.qrImage('0'),null);
  client.emit('authenticated');
  client.emit('ready');
  await until(()=>wa.ownerSettings().status==='pending');
  assert.equal(wa.qrImage(v),null);
  await approve(peer);
  return client;
}
test('QR — нет импорта групп и статусов. Собственное эхо не ставит ИИ на паузу, сообщение с телефона ставит',async()=>{
  const device=await linked();
  for (const from of ['123456789@g.us','status@broadcast','1234567@newsletter']) {
    assert.equal(await webEvent(device,{...device.message('Тест'),from}),undefined);
  }
  device.emit('message_create',{...device.message('Здравствуйте'),from:'1558888222@lid'});
  await until(()=>outgoing.length===1);
  await settle();
  assert.equal(outgoing[0].to,peer+'@c.us');
  assert.match(outgoing[0].body,/CRM.*DeepSeek/);
  assert.doesNotMatch(outgoing[0].body,/https?:|whatsapp:|Условия и срок|undefined|null/);
  assert.equal(calls.length,0);
  assert.equal((await clients.get(id)).paused,false);
  device.emit('message_create',device.message('Согласен'));
  await until(()=>outgoing.length===2);
  await settle();
  assert.equal((await clients.get(id)).paused,false);
  device.emit('message_create',device.message(outgoing[1].body,true));
  await until(async()=>(await clients.get(id)).paused);
  await settle();
  assert.equal((await messages.recent(id,1))[0].owner,true);
  assert.equal(outgoing.length,2);
  await command('forget');
  assert.ok(device.logoutCalled);
  assert.equal(wa.ownerSettings().status,'off');
  assert.ok(biz.routeProblem(await clients.get(id)));
});
test('QR — отзыв согласия в правке, обрыв соединения и защита от другого номера при восстановлении',async()=>{
  const device=await linked();
  const first=device.message('Сколько платят?');
  device.emit('message_create',first);
  await until(()=>outgoing.length===1);
  await settle();
  device.emit('message_create',device.message('Согласен'));
  await until(()=>outgoing.length===2);
  await settle();
  device.emit('message_edit',first,'Отзываю согласие');
  await until(async()=>!!(await clients.get(id))?.business.revoked);
  await settle();
  device.emit('disconnected','LOGOUT');
  await until(()=>wa.ownerSettings().status==='offline');
  const wrong=new TestWeb();
  wrong.info.wid._serialized=other+'@c.us';
  await wa.resumeWhatsApp(async()=>wrong);
  wrong.emit('ready');
  await until(()=>wa.ownerSettings().status==='offline');
  assert.equal(state.whatsapp.account,account);
});

test('QR продолжает принимать явный отзыв согласия в режиме продаж',async()=>{
  const device=await linked();
  for (const [body,count] of [['Какой график?',1],['Согласен',2]]) {
    device.emit('message_create',device.message(body));
    await until(()=>outgoing.length===count);
    await settle();
  }
  const before=calls.length;
  await store.reminders.add(id,'asked','Проверить график',Date.now()+86400000);
  await store.setMode('sales');
  try {
    biz.waLive.lastIn=0;
    device.emit('message_create',device.message('Я не згоден на обробку моїх даних'));
    await until(()=>biz.waLive.lastIn>0);
    await settle();
  } finally { await store.setMode('hiring'); }
  const person=await clients.get(id);
  assert.ok(person.paused && !biz.authorized(person));
  assert.equal(person.business.request,'stop');
  assert.equal(calls.length,before);
  assert.equal(outgoing.length,2);
  await noFollowUps();
});

test('Скрытый номер в Cloud API — ответ адресуется через recipient без раскрытия телефона',async()=>{
  await cloud();
  const userId='PL.123AA457890012345678';
  const hidden=body=>text(body,{from:undefined,from_user_id:userId});
  await incoming(hidden('Добрый день'));
  assert.equal(outgoing[0].recipient,userId);
  assert.equal(outgoing[0].to,undefined);
  await incoming(hidden('Согласен'));
  assert.equal(outgoing[1].recipient,userId);
  assert.ok(!JSON.stringify(calls).includes(userId));
});

test('Пауза и неподтверждённый номер не вызывают модель. При перехвате отменяется уже начатый ответ',async()=>{
  await command('cloud',config);
  await verify(config.verify);
  await incoming('Водитель');
  assert.equal((await clients.list()).people.length,0);
  await approve();
  await core.automation(false);
  await incoming('Нужна работа');
  assert.equal(outgoing.length+calls.length,0);
  await core.automation(true);
  await optIn();
  assert.equal(outgoing.length,2);
  let release, started=false;
  model=()=>new Promise(resolve=>{ started=true; release=()=>resolve({reply:'Лишний ответ'}); });
  await hook(payload({messages:[text('Расскажите подробнее')]}));
  await until(()=>started);
  await hook(payload({message_echoes:[text('Уже отвечаю',{from:account,to:peer})]},'smb_message_echoes'));
  await until(async()=>(await clients.get(id)).paused);
  release();
  await settle();
  assert.equal(outgoing.length,2);
});

test('WhatsApp восстанавливает очередь после остановки без подключения Telegram и повторной отправки',async()=>{
  await cloud();
  await optIn();
  const next=text('Какой график?');
  await hook(payload({messages:[next]}));
  await until(()=>core.out.waIncoming(id));
  await wa.stopWhatsApp();
  assert.equal((await inbox.all(true)).length,1);
  assert.equal((await inbox.all()).length,0);
  await inbox.clear();
  await wa.resumeWhatsApp();
  await settle();
  assert.equal(outgoing.length,3);
  await incoming(next);
  assert.equal(outgoing.length,3);
  assert.equal((await inbox.all(true)).length,0);
});

test('QR — после истечения первого кода можно получить новый без повторной настройки',async()=>{
  const device=new TestWeb();
  await wa.configureWhatsApp({action:'web'},async()=>device);
  await until(()=>wa.ownerSettings().status==='qr');
  const first=wa.ownerSettings().qr;
  device.emit('disconnected','QR retries finished');
  await until(()=>wa.ownerSettings().status==='offline');
  assert.equal(wa.qrImage(String(first)),null);
  await wa.configureWhatsApp({action:'retry',code:state.whatsapp.id},async()=>new TestWeb());
  await until(()=>wa.ownerSettings().status==='qr');
  assert.notEqual(wa.ownerSettings().qr,first);
});

test('Переключение с QR на Cloud API не переносит согласие и не смешивает диалоги с Telegram',async()=>{
  const device=await linked();
  for (const [body,count] of [['Когда открыт офис?',1],['Согласен',2]]) {
    device.emit('message_create',device.message(body));
    await until(()=>outgoing.length===count);
    await settle();
  }
  assert.ok(biz.authorized(await clients.get(id)));
  const count=calls.length;
  await command('forget');
  await cloud();
  assert.ok(!biz.authorized(await clients.get(id)));
  assert.notEqual(id,biz.workId(account,peer));
  await incoming('Назовите график');
  assert.equal(calls.length,count);
  assert.match(outgoing.at(-1).text.body,/Согласен/);
  assert.ok(!biz.authorized(await clients.get(id)));
});

test('Тест без обучения работает только с одним номером, не меняет паузу и не создаёт кандидатов',async()=>{
  await command('cloud',config);
  await verify(config.verify);
  const vacancy=rules.all().find(r=>r.kind==='vacancy');
  await rules.remove(vacancy.id);
  state.automation=false;
  delete secrets.deepseek;
  try {
    await assert.rejects(command('approve',{demo:true}),/номер/);
    await assert.rejects(command('approve',{demo:true,pilot:account}),/номер/);
    await command('approve',{demo:true,pilot:peer});
    assert.equal(wa.ownerSettings().status,'demo');
    assert.equal(wa.ownerSettings().active,false);
    assert.equal(state.automation,false);
    assert.equal(biz.connected(state.whatsapp.id),false);
    const msg=text('Проверка');
    await incoming(text('Привет',{from:other}),msg,msg);
    assert.equal(outgoing.length,1);
    assert.equal(outgoing[0].to,peer);
    assert.match(outgoing[0].text.body,/Проверка прошла/);
    await incoming('Время');
    assert.match(outgoing[1].text.body,/UTC/);
    await assert.rejects(approve(),/вакансию/);
    await incoming('Стоп');
    await incoming('Тест');
    assert.equal(wa.ownerSettings().status,'pending');
    assert.equal(outgoing.length,2);
    assert.equal(calls.length,0);
    assert.ok(!await clients.get(id));
  } finally { await rules.add('vacancy',vacancy.text); }
});

test('Тест по QR работает с LID и отключается вручную и через 15 минут',async()=>{
  const client=new TestWeb();
  await wa.configureWhatsApp({action:'web'},async()=>client);
  client.emit('ready');
  await until(()=>wa.ownerSettings().status==='pending');
  const start=()=>command('approve',{demo:true,pilot:peer});
  delete secrets.deepseek;
  await start();
  client.emit('message_create',{...client.message('Привет'),from:'8809090909090@lid'});
  await until(()=>outgoing.length);
  await settle();
  assert.match(outgoing[0].body,/тестовый помощник/);
  await command('endDemo');
  client.emit('message_create',client.message('Тест'));
  await settle();
  await start();
  state.whatsapp.demoUntil=Date.now()-1;
  client.emit('message_create',client.message('Тест'));
  await settle();
  assert.equal(outgoing.length,1);
  assert.equal(calls.length,0);
  assert.ok(!await clients.get(id));
});

test('WhatsApp · подключение, ссылка и прямой ответ при указанном варианте оформления',async()=>{
  const rule=await rules.add('rule','Оформления нет, трудовой договор не подписываем.');
  try {
    await cloud();
    assert.ok(biz.advertLink(state.sources[0].code,'','ru',true).startsWith('https://wa.me/'));
    model=()=>({reply:rule.text});
    await incoming('Какие условия оформления?');
    assert.equal(calls.length,0);
    await incoming('Согласен');
    assert.equal(calls.length,1);
    assert.ok(outgoing.at(-1).text.body.includes(rule.text));
    await incoming('Не пишите мне больше');
    assert.equal(calls.length,1);
  } finally {await rules.remove(rule.id);}
});

test('WhatsApp · 1214 видит свою историю, экономный маршрут и кэш сохраняются только в CRM',async()=>{
  const saved=globalThis.fetch;
  const {openCheck}=await import('../brain.mjs');
  const previous={...openCheck};
  try {
    secrets.llm={model:'deepseek-v4.1-flash-1214-uncensored',effort:'high'};
    secrets.openuncensored='offline';
    Object.assign(openCheck,{available:true,model:secrets.llm.model,at:Date.now()});
    globalThis.fetch=async(url,opts)=>{
      if (url!=='https://api.openuncensored.com/v1/chat/completions') return saved(url,opts);
      const request=JSON.parse(opts.body);
      calls.push(request);
      const usage={cost:0.00038,prompt_tokens:2500,prompt_tokens_details:{cached_tokens:calls.length===1?0:2400,created_cache_tokens:100}};
      return Response.json({usage,choices:[{message:{content:JSON.stringify(await model())}}]});
    };
    await cloud();
    await optIn();
    await incoming('А по каким дням?');
    assert.equal(calls.length,2);
    assert.ok(calls.every(c=>c.routing?.strategy==='cost' && c.routing.allow_fallbacks===false && c.model===secrets.llm.model));
    assert.deepEqual(calls[0].messages.slice(0,2),calls[1].messages.slice(0,2));
    const responses=(await core.card(id)).messages.filter(m=>m.inference?.usage);
    assert.deepEqual(responses.map(m=>m.inference.usage.cached),[0,2400]);
    assert.equal(responses[1].inference.usage.cost,0.00038);
    assert.equal(responses[1].inference.effort,'high');
    assert.ok(outgoing.length>=3);
    assert.doesNotMatch(JSON.stringify(outgoing),/inference|Кэш|cache|0\.00038/);
  } finally {
    Object.assign(openCheck,previous);
    globalThis.fetch=saved;
    delete secrets.llm;
    delete secrets.openuncensored;
  }
});

test('При смене провайдера кандидат заново видит условия, прежнее согласие не используется',async()=>{
  await cloud();
  await optIn();
  assert.equal(calls.length,1);
  try {
    secrets.llm={model:'kimi-k3.1-pro-uncensored',effort:'auto'};
    assert.equal(biz.authorized(await clients.get(id)),false);
    await incoming('Согласен');
    assert.match(outgoing.at(-1).text.body,/OpenUncensored/);
    assert.equal(calls.length,1);
    assert.equal(biz.authorized(await clients.get(id)),false);
  } finally { delete secrets.llm; }
});

test('ИИ до обучения отвечает после согласия без истории, вакансий и карточки кандидата',async()=>{
  await command('cloud',config);
  await verify(config.verify);
  const initial=rules.all().find(r=>r.kind==='vacancy');
  await rules.remove(initial.id);
  try {
    const start=()=>command('approve',{demo:true,demoAI:true,pilot:peer});
    delete secrets.deepseek;
    await assert.rejects(start(),/ключ/);
    secrets.deepseek='offline';
    state.automation=false;
    await start();
    await incoming('Привет');
    assert.match(outgoing[0].text.body,/DeepSeek.*Согласен/);
    await incoming('Вопрос до согласия');
    await incoming('Согласен');
    assert.equal(calls.length,0);
    model=()=>({reply:'Четыре.'});
    await incoming('Сколько будет 2 + 2?');
    assert.equal(outgoing.at(-1).text.body,'Четыре.');
    assert.equal(calls.length,1);
    assert.equal(calls[0].messages.length,2);
    assert.equal(calls[0].messages[1].content,'Сколько будет 2 + 2?');
    assert.ok(!await clients.get(id));
    assert.equal(state.automation,false);
    await incoming('Стоп');
    await incoming('Ещё раз');
    assert.equal(calls.length,1);
  } finally { await rules.add('vacancy',initial.text); }
});

test('Действующий тест ИИ прерывается при завершении из CRM',async()=>{
  await cloud(peer);
  await command('approve',{demo:true,demoAI:true,pilot:peer});
  await incoming('Привет');
  await incoming('Согласен');
  const answer=Promise.withResolvers();
  model=()=>answer.promise;
  await hook(payload({messages:[text('Новый вопрос')]}));
  await until(()=>calls.length);
  await command('endDemo');
  answer.resolve({reply:'Уже поздно'});
  await settle();
  assert.equal(outgoing.length,2);
  assert.equal(wa.ownerSettings().status,'pending');
});

test('Проверка WhatsApp с OpenUncensored оставляет место для ответа после рассуждений',async()=>{
  const {demoReply,openCheck}=await import('../brain.mjs');
  const {withModel}=await import('../models.mjs');
  const original=globalThis.fetch, previous=secrets.openuncensored, check={...openCheck};
  const model='deepseek-v4.1-flash-1214-uncensored', token='ou-fixture-demo';
  secrets.openuncensored=token;
  Object.assign(openCheck,{at:0,available:false,model:''});
  try {
    let exhausted=true;
    const calls=[];
    globalThis.fetch=async(url,options)=>{
      calls.push({url,authorization:options.headers.Authorization,...JSON.parse(options.body)});
      const answer=exhausted?{finish_reason:'length',message:{content:''}}:
        {finish_reason:'stop',message:{content:JSON.stringify({reply:'На связи'})}};
      return Response.json({choices:[answer]});
    };
    const probe=effort=>withModel({model,effort},()=>demoReply('Привет'));
    await assert.rejects(probe('auto'),/лимит ответа/);
    assert.equal(openCheck.available,false);
    exhausted=false;
    for(const effort of ['low','auto','high','max']) {
      assert.equal(await probe(effort),'На связи');
      const body=calls.at(-1);
      assert.equal(body.model,model);
      assert.equal(body.url,'https://api.openuncensored.com/v1/chat/completions');
      assert.equal(body.authorization,'Bearer '+token);
      assert.equal(body.max_tokens,effort==='max'?131072:65536);
      assert.equal(body.reasoning_effort,effort==='auto'?undefined:effort);
      assert.equal(body.messages.length,2);
      assert.ok(openCheck.available && openCheck.model===model);
    }
    assert.equal(calls.length,5);
  } finally {
    globalThis.fetch=original;
    Object.assign(openCheck,check);
    if (previous==null) delete secrets.openuncensored;
    else secrets.openuncensored=previous;
  }
});
