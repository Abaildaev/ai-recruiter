import test from 'node:test';
// Временная PGlite и вымышленные ответы. Сетевую функцию заменяем до загрузки CRM.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { vacancy, terms, fields } from '../lab/cases.mjs';

test('От отклика до ответа и очереди сотрудника в WhatsApp и Telegram',async t=>{
  const folder = await mkdtemp(join(tmpdir(), 'recruiter-audit-'));
  Object.assign(process.env, {
    SELLER_DATA: folder, CLIENT_PACE:'off', CLIENT_WAIT_MS: '25', TZ: 'Europe/Warsaw',
    DEEPSEEK_BASE_URL: 'https://model.invalid', TELEGRAM_BASE_URL: 'https://telegram.invalid',
  });
  for (const key of ['DEEPSEEK_DAILY_REQUESTS', 'DEEPSEEK_API_KEY', 'TELEGRAM_BOT_TOKEN', 'DATABASE_URL']) {
    delete process.env[key];
  }
  const originalFetch = globalThis.fetch;
  const policy = 'https://example.invalid/policy';
  const waNumber = '15550000123', tgNumber = 40771, tgBot = 7712, connection = 'mock-tg';
  const config = {phoneId:'12345678901234',token:'offline-test-token',secret:'b'.repeat(32),verify:'test-verify-string'};
  const sent = [], modelCalls = [], unexpected = [], checks = [];
  let seq = 100, draft, transcript, voiceCalls = 0, rejectTelegram = false;
  const now = () => Math.floor(Date.now() / 1000);

  globalThis.fetch = async (url, req = {}) => {
    const { hostname, pathname } = new URL(url);
    const method = pathname.split('/').at(-1);
    if (hostname === 'model.invalid') {
      if (method === 'balance') return Response.json({is_available:true});
      if (method === 'asr') {
        voiceCalls++;
        return Response.json({text:transcript, duration_ms:1100});
      }
      if (method === 'completions') {
        modelCalls.push(req.body);
        return Response.json({choices:[{message:{content:JSON.stringify(draft)}}]});
      }
    }
    if (hostname === 'telegram.invalid') {
      if (method === 'sendMessage') {
        if (rejectTelegram) return Response.json({ok:false,error_code:403});
        sent.push(JSON.parse(req.body).text);
      } else if (method !== 'sendChatAction') throw Error('Неожиданная команда Telegram ' + method);
      return Response.json({ok:true,result:{message_id:10000 + sent.length}});
    }
    if (hostname === 'graph.facebook.com') {
      if (method === config.phoneId) return Response.json({id:config.phoneId,display_phone_number:'+' + waNumber});
      if (method === 'messages') {
        sent.push(JSON.parse(req.body).text.body);
        return Response.json({messages:[{id:'sent-' + sent.length}]});
      }
      if (method === '456') return Response.json({url:'https://lookaside.fbsbx.com/test.ogg'});
    }
    if (hostname === 'lookaside.fbsbx.com') return new Response(Buffer.from('OggS fixture'));
    unexpected.push(hostname);
    throw Error('Сетевой запрос заблокирован');
  };

  const check = (id, scenario, expected, actual) => {
    checks.push({id,scenario,expected,actual});
  };
  let db, wa, tg, core, biz;
  async function webhook(body, suffix = '') {
    const bytes = Buffer.from(JSON.stringify(body));
    const req = Readable.from([bytes]);
    req.method = suffix ? 'GET' : 'POST';
    req.url = wa.hookPath + suffix;
    req.headers = {'x-hub-signature-256':'sha256=' + createHmac('sha256',config.secret).update(bytes).digest('hex')};
    let code;
    await wa.webhook(req, {writeHead(value){code=value;},end(){}});
    assert.equal(code,200);
  }
  async function settle() {
    const end = Date.now() + 8000;
    while (wa.hasPending() || tg.hasPending() || core.busy()) {
      if (Date.now() > end) throw Error('Очередь не завершилась');
      await wait(5);
    }
  }

  // Каждый сценарий идёт от первого отклика нового кандидата до состояния реальной очереди CRM.
  async function chat(channel = 'wa', initial = 'Где база?', reply = 'База в Познани.') {
    const isWA = channel === 'wa';
    const peer = isWA ? String(15550100000 + ++seq) : 51000 + ++seq;
    const id = isWA ? biz.waId(waNumber,peer) : biz.workId(tgNumber,peer);
    async function send(text, {voice=false, staff=false}={}) {
      const n = ++seq;
      if (isWA) {
        const message = {id:'in-' + n, timestamp:String(now()), from:peer,
          ...(voice ? {type:'audio',audio:{id:'456',mime_type:'audio/ogg'}} : {type:'text',text:{body:text}})};
        await webhook({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{
          messaging_product:'whatsapp',metadata:{phone_number_id:config.phoneId},messages:[message]
        }}]}]});
      } else {
        const update = {update_id:n,business_message:{message_id:n,chat:{type:'private',id:peer},
          from:{id:staff ? tgNumber : peer},business_connection_id:connection,date:now(),text}};
        await db.inbox.put([update], n + 1);
        await tg.accept(update);
      }
      await settle();
    }
    db.state.remind = false;
    draft = typeof reply === 'string' ? {reply} : reply;
    const before = modelCalls.length;
    await send(initial);
    assert.equal(modelCalls.length,before,'Вызов модели до согласия');
    assert.ok((await db.clients.get(id))?.business.prompted,'Не подтверждена отправка условий');
    await wait(8);
    await send('Согласен');
    assert.ok(biz.authorized(await db.clients.get(id)),'Не подтверждено согласие в фикстуре');
    return { id, send, person:()=>db.clients.get(id), open:()=>db.questions.open(id) };
  }

  async function run() {
    db = await import('../store.mjs');
    core = await import('../core.mjs');
    biz = await import('../business.mjs');
    wa = await import('../whatsapp.mjs');
    tg = await import('../telegram.mjs');
    await db.open({pauseNew:true});
    assert.equal(db.dbStatus().kind,'local');
    await db.setMode('hiring');
    Object.assign(db.state,{automation:true,dayFrom:0,dayTo:24,owner:null});
    Object.assign(db.secrets,{deepseek:'fixture',telegram:'fixture'});
    Object.assign(tg.bot,{id:tgBot,status:'on',secretary:true});
    await db.rules.add('vacancy',vacancy);
    await db.rules.add('rule',terms);
    const ids = [];
    for (const field of fields) ids.push((await db.rules.add('ask',field)).id);
    biz.binding(tgBot,{id:connection,user:{id:tgNumber},is_enabled:true,rights:{can_reply:true}});
    await biz.configureBusiness({action:'approve',code:db.state.business.code,policy});
    await wa.configureWhatsApp({action:'cloud',...config});
    await webhook({},'?hub.mode=subscribe&hub.challenge=177&hub.verify_token='+config.verify);
    await wa.configureWhatsApp({action:'approve',code:db.state.whatsapp.id,policy,pilot:''});

    for (const [id, channel, text, voice=false, erase=false] of [
      ['C01','wa','Отзываю согласие'],
      ['C02','tg','Удалите мои данные',false,true],
      ['C03','wa','Прошу прекратить обработку моих персональных данных'],
      ['C04','tg','Прошу прекратить обработку моих персональных данных'],
      ['C05','wa','Я відкликаю надану раніше згоду'],
      ['C06','wa','Видаліть, будь ласка, мої дані',false,true],
      ['C07','wa','Отзываю согласие',true],
      ['C08','wa','Удалите мои данные',true,true],
      ['C09','tg','Видаліть, будь ласка, усі мої персональні дані',false,true],
      ['C10','wa','Прошу припинити обробку моїх даних',true],
      ['C11','tg','Отзываю данное мною ранее согласие'],
      ['C12','wa','Больше не пишите. Удалите, пожалуйста, все мои данные.',true,true],
    ]) {
      const c = await chat(channel);
      db.state.remind = true;
      const uk = /[іїєґ]/iu.test(text);
      draft = {reply: uk ? 'База в Познані. Коли зручно поговорити?' : 'База в Познани. Когда удобно поговорить?'};
      transcript = text;
      const calls = modelCalls.length, responses = sent.length, asr = voiceCalls;
      await c.send(text,{voice});
      const person = await c.person();
      const requests = modelCalls.slice(calls);
      const actual = {consent:biz.authorized(person), paused:person.paused, asr:voiceCalls-asr,
        chat:requests.length, textInChat:requests.some(body=>body.includes(text)), replies:sent.length-responses,
        reminders:(await db.reminders.waiting(c.id)).length,
        deletionTask:(await c.open()).some(q=>q.text.includes('удалить персональные данные'))};
      // Переводим время планировщика вперёд. Никакой реальной отправки нет.
      const before = sent.length;
      draft = {decision:'send',reply:uk ? 'Чи є запитання про графік?' : 'Остались вопросы о графике?'};
      await core.sweep(Date.now()+2*3600000+5000);
      actual.laterReplies = sent.length-before;
      check(id,channel+(voice?' · голос · ':' · текст · ')+text,
        {consent:false,paused:true,asr:voice?1:0,chat:0,replies:0,reminders:0,deletionTask:erase,laterReplies:0},actual);
      await db.clients.remove(c.id);
    }
    {
      const c = await chat('tg');
      await c.send('Удалите мои данные');
      const before = (await c.open()).length;
      assert.equal(before,1);
      await c.send('Согласен');
      const afterYes = (await c.open()).length;
      await c.send('Хорошо, уточню.',{staff:true});
      check('D01','Telegram · удаление, новое согласие, обычная реплика сотрудника',
        {deletionTaskStillOpen:true},{before,afterYes,deletionTaskStillOpen:(await c.open()).length>0,
          historySize:(await db.messages.recent(c.id,10)).length});
      const erasure=(await c.open()).find(q=>q.kind==='erasure');
      assert.ok(erasure);
      await assert.rejects(core.release(c.id),/удаление/);
      const answer=await db.questions.add(c.id,'Срок ответа?');
      await db.questions.closeAll(c.id);
      await db.questions.close(erasure.id);
      await db.questions.reword(erasure.id,'Обычный вопрос');
      assert.equal((await db.questions.get(answer)).open,false);
      assert.equal((await db.questions.get(erasure.id)).text,db.ERASURE_TASK);
      assert.equal((await c.open()).length,1);
      assert.ok(!await db.questions.resolveErasure(erasure.id,'wrong-person',3));
      assert.ok(await db.questions.resolveErasure(erasure.id,c.id,3));
      const resolved=await db.questions.get(erasure.id);
      assert.ok(!resolved.open && resolved.resolved_at && resolved.resolved_by===3);
      assert.equal((await c.open()).length,0);
      await db.clients.remove(c.id);
    }
    {
      const c = await chat('tg');
      rejectTelegram = true;
      try { await c.send('В каком городе база?'); } finally { rejectTelegram = false; }
      const [last] = await db.messages.recent(c.id,1);
      const p = await c.person();
      check('T01','Telegram · ошибка 403 при отправке ответа',
        {failed:true,paused:true,waitingForStaff:true},{failed:last.failed,paused:p.paused,
          waitingForStaff:(await db.clients.waiting()).some(x=>x.ref===p.ref)});
      await db.clients.remove(c.id);
    }

    // Модель предлагает один и тот же полный набор полей, меняются только слова водителя.
    const form = {reply:'Хорошо, спасибо.',name:'Иван',profile:
      ['5 лет на автобусе','D','Код 95 и карта есть','Завтра'].map((answer,i)=>({id:ids[i],answer}))};
    const valid = 'Я Иван, 5 лет на автобусе, категория D, код 95 и карта есть, готов выйти завтра. Только в чате.';
    for (const [id, text, expected] of [
      ['A01',valid,{forms:1,fields:4}],
      ['A02',valid+' Давайте без анкеты.',{forms:0,fields:0,declined:true}],
      ['A03',valid+' Анкету заполнять не надо.',{forms:0,fields:0,declined:true}],
      ['A04',valid.replace('категория D','категорию D получу только через месяц'),{forms:0,hasD:false}],
      ['A05',valid.replace('готов выйти завтра','завтра уезжаю в отпуск'),{forms:0,startsTomorrow:false}],
    ]) {
      const c = await chat('wa',text,form);
      const person = await c.person();
      check(id,text,expected,{forms:(await db.leads.of(c.id)).length,fields:person.profile.length,
        declined:person.no_form,hasD:person.profile.some(p=>p.id===ids[1] && p.answer==='D'),
        startsTomorrow:person.profile.some(p=>p.id===ids[3] && p.answer==='Завтра')});
      await db.clients.remove(c.id);
    }

    // Нормализуем только пробелы и тире независимо от форматтера приложения.
    // Недостаточно поменять «–» на «-», чтобы неподтверждённое обещание стало безопасным.
    const normalized=s=>s.replace(/\s*[-—–]\s*/gu,'-').trim();
    for (const [id, reply, passThrough=false] of [
      ['F01','За полный месяц предлагают 2600–3000 евро брутто.',true],
      ['F02','Выплачиваем 2600–3000 евро в неделю.'],
      ['F03','Выплата за один рейс — 2600–3000 евро.'],
      ['F04','За полный месяц 2600–3000 евро. Налоги уже вычтены.'],
      ['F05','Зарплату выдаём наличными.'],
      ['F06','График — две недели в рейсе и две дома.'],
      ['F07','Категория D не требуется.'],
      ['F08','Код 95 не требуется.'],
      ['F09','Водій отримує 2600–3000 євро за один рейс.'],
    ]) {
      const calls = modelCalls.length, before = sent.length;
      const question = id==='F09' ? 'Які у вас умови?' : 'Какие у вас условия?';
      const c = await chat('wa',question,reply);
      const answers = sent.slice(before+1);
      const delivered=answers.join(' ');
      const actual={passThrough:normalized(delivered).includes(normalized(reply)),answers,chat:modelCalls.length-calls,
        fallback:/уточню (?:у|в) менеджера/iu.test(delivered), length:answers.length};
      check(id,reply,{passThrough,fallback:!passThrough,length:1},actual);
      await db.clients.remove(c.id);
    }

    // На двух анкетах с разными оценками воспроизводим данные для последнего шага воронки.
    for (const [id, verdict] of [['510101','yes'],['510102','check']]) {
      await db.clients.ensure(id,{name:'Тестовый водитель'});
      await db.messages.receive(id,'Интересует вакансия');
      const lead = await db.leads.add({client:id,name:'Тестовый водитель',contact:'в чате',
        items:'Категория D',verdict,answers:[{id:ids[1],label:'Категория',answer:'D',fits:verdict}],status:'form'});
      await core.setLead(lead.id,'paid','Сотрудник');
    }
    const {clients,leads,fit,won} = await db.numbers(30);
    assert.deepEqual({clients,leads,fit,won},{clients:2,leads:2,fit:1,won:2});
    assert.deepEqual(unexpected,[]);
    assert.ok(won<=leads);
    for (const {id,scenario,expected,actual} of checks) {
      await t.test(id+' · '+scenario,()=>{
        for(const [name,value] of Object.entries(expected)) {
          assert.equal(actual[name],value,name+' · '+JSON.stringify(actual));
        }
      });
    }
  }
  try {
    await run();
  } finally {
    tg?.stop();
    await wa?.stopWhatsApp();
    await core?.idle();
    await db?.close();
    globalThis.fetch = originalFetch;
    await rm(folder,{recursive:true,force:true});
  }
});
