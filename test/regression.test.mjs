// Запуск в seller через npm test
// Проверки описывают желаемое поведение. Ошибка утверждения показывает отклонение.
import test, { after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
const dir = await mkdtemp(join(tmpdir(), 'seller-audit-'));
process.env.SELLER_DATA = dir;
delete process.env.DEEPSEEK_DAILY_REQUESTS;
process.env.DEEPSEEK_BASE_URL = 'https://model.invalid';
process.env.TELEGRAM_BASE_URL = 'https://telegram.invalid';
const db = await import('../store.mjs');
const core = await import('../core.mjs');
const brain = await import('../brain.mjs');
const auth = await import('../auth.mjs');
const tg = await import('../telegram.mjs');
const { clients, messages, leads, questions, reminders, rules, state } = db;
const hour = 3600000;
const fixture = '+48 555 000 111';
const modelCalls = [], deliveries = [], notify = core.out.owner;
let respond;
await db.open();
assert.equal(db.dbStatus().kind, 'local');
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url) === 'https://model.invalid/user/balance') return Response.json({ is_available: true });
  assert.equal(String(url), 'https://model.invalid/chat/completions');
  const request = JSON.parse(opts.body);
  modelCalls.push(request);
  const mock = await respond(request);
  if (mock instanceof Response) return mock;
  return Response.json({ choices: [{ message: { content: JSON.stringify(mock) } }] });
};
beforeEach(async () => {
  await db.setMode('hiring');
  Object.assign(state, { dayFrom: 0, dayTo: 24, owner: null, remind: true, photos: true });
  db.secrets.deepseek = 'offline-fixture';
  tg.bot.status = 'off';
  modelCalls.length = deliveries.length = 0;
  respond = () => ({ reply: 'Спасибо за сообщение.' });
  Object.assign(core.out, {
    ready: () => false,
    owner: async () => {},
    client: async (client, message) => { deliveries.push({ client: client.id, text: message.content }); },
  });
});
afterEach(async () => {
  await core.idle();
  for (const rule of [...rules.all()]) await rules.remove(rule.id);
  for (const c of (await clients.list()).people) await clients.remove(c.id);
  for (const f of await db.feed.recent(100)) if (f.proposal && f.waiting) await db.proposals.remove(f.proposal);
});
after(async () => {
  globalThis.fetch = originalFetch;
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

test('C01 · Одноразовое приглашение, вход и завершение сессии', async () => {
  const token = (await auth.invite('Проверка', 'owner')).split('=')[1];
  const session = await auth.accept(token, 'owner.audit', 'Offline-audit.42');
  assert.equal((await auth.whoIs(session)).role, 'owner');
  await assert.rejects(auth.inviteInfo(token), auth.AuthError);
  await auth.logout(session);
  assert.equal(await auth.whoIs(session), null);
});

test('C02 · Обычный телефон скрыт от модели и доступен в карточке', async () => {
  await core.clientMessage('101', 'Телефон ' + fixture);
  assert.ok(modelCalls.length && !JSON.stringify(modelCalls).includes(fixture));
  assert.equal((await messages.recent('101', 2))[0].content, 'Телефон [телефон 1]');
  assert.equal((await core.card('101')).messages[0].content, 'Телефон ' + fixture);
});

test('C03 · Дубль входящего сохраняется один раз, запись в историю очищает inbox', async () => {
  const update = { update_id: 11, message: { text: 'Добрый день' } };
  await db.inbox.put([update, update], 12);
  assert.equal((await db.inbox.all()).length, 1);
  await clients.ensure('102');
  await messages.receive('102', update.message.text, [], [11]);
  assert.equal((await db.inbox.all()).length, 0);
  assert.equal((await messages.recent('102', 5)).length, 1);
});

test('C04 · Ответ при недоступной модели оставляет открытый вопрос менеджеру', async () => {
  respond = () => new Response(null, { status: 402 });
  await core.clientMessage('103', 'Когда собеседование?');
  assert.equal((await questions.open('103')).length, 1);
  assert.match(deliveries[0].text, /Передал ваш вопрос менеджеру/);
});

test('Проверка в браузере не отправляет сообщение или вопрос в мессенджеры', async () => {
  let alerts = 0;
  core.out.owner = async () => { alerts++; };
  respond = () => new Response(null, { status: 402 });
  await core.clientMessage('test-web', 'Вопрос внутри проверки');
  const [q] = await questions.open('test-web');
  assert.ok(q);
  assert.ok((await db.feed.recent(6)).some(m=>m.client==='test-web' && /только в «Проверке»/.test(m.text)));
  assert.equal((await messages.recent('test-web', 5)).at(-1).role,'assistant');
  await core.ownerAnswer(q.id,'Ответ для проверки','web');
  assert.equal(deliveries.length,0);
  assert.equal(alerts,0);
  await clients.remove('test-web');
});

test('C05 · Отказ от напоминаний отменяет запланированные сообщения бота', async () => {
  await clients.ensure('104');
  await reminders.add('104', 'asked', 'Встреча', Date.now() + hour);
  await reminders.add('104', 'nudge', 'Анкета', Date.now() + hour);
  respond = () => ({ reply: 'Хорошо, больше не пишу.', stop: true });
  await core.clientMessage('104', 'Больше мне не пишите');
  assert.equal((await clients.get('104')).silent, true);
  assert.equal((await reminders.waiting('104')).length, 0);
});

test('C06 · Заполненная анкета сохраняется, отрицательная оценка не закрывает её', async () => {
  for (const name of ['Вакансия', 'Категория прав', 'Стаж', 'Город', 'Лишение прав', 'Дата начала']) await rules.add('ask', name);
  const answers = ['Автобус', 'B', '1 год', 'Варшава', 'Не было', 'Сразу'];
  const profile = brain.asks().map((r, i) => ({ id: r.id, answer: answers[i] }));
  assert.equal(profile.length, answers.length);
  const items = profile.map((p, i) => ({ id: p.id, fits: i === 2 ? 'no' : 'yes' }));
  respond = (q) => q.messages.some(m=>typeof m.content==='string' && m.content.includes('Проверь, подходят ли ответы кандидата')) ? { items } : { reply: 'Спасибо.', name: 'Демо', profile };
  await core.clientMessage('105', 'Демо, ' + answers.join(', ') + ', ' + fixture);
  const lead = await leads.last('105', true);
  assert.deepEqual([lead.answers.length, lead.contact, lead.verdict, lead.status], [6, fixture, 'no', 'form']);
  assert.equal((await leads.history(lead.id)).length, 1);
});

test('C07 · После восстановления модели бот отвечает и закрывает вопрос о сбое', async () => {
  respond = () => new Response(null, { status: 402 });
  await core.clientMessage('106', 'Чем занимаетесь?');
  respond = () => ({ reply: 'Набираем водителей.' });
  core.out.ready = () => true;
  await core.sweep();
  assert.equal(deliveries.length, 2);
  assert.match(deliveries[1].text, /Набираем водителей/);
  assert.equal((await questions.open('106')).length, 0);
});

test('C08 · Бот уступает беседу менеджеру, который подключился во время генерации', async () => {
  respond = async () => {
    await core.takeOver('107');
    return { reply: 'Спасибо.' };
  };
  await core.clientMessage('107', 'Можно поговорить?');
  assert.equal((await clients.get('107')).paused, true);
  assert.equal(deliveries.length, 0);
});

test('C09 · Отложенная отправка последнего ответа после временной ошибки', async () => {
  await clients.ensure('108');
  const send = core.out.client;
  core.out.client = async () => { throw Object.assign(new Error('Временный сбой'), { code: 503 }); };
  await assert.rejects(core.greet('108'), { code: 503 });
  core.out.client = send;
  core.out.ready = () => true;
  await core.sweep();
  await core.sweep();
  assert.equal(deliveries.length, 1);
  assert.equal((await messages.recent('108', 1))[0].failed, false);
});

test('C10 · Явное давление и обещание трудоустройства исключаются из ответа', async () => {
  respond = () => ({ reply: 'Только сегодня! Вы уже приняты.' });
  await core.clientMessage('109', 'Есть вакансия?');
  assert.equal(deliveries.length, 1);
  assert.doesNotMatch(deliveries[0].text, /только сегодня|уже приняты/i);
});

test('D01 · Номер прав не остаётся в истории и тексте запроса', async () => {
  await core.clientMessage('110', 'Номер прав 12345678');
  const saved = (await messages.recent('110', 2))[0].content;
  assert.deepEqual([saved.includes('12345678'), JSON.stringify(modelCalls).includes('12345678')], [false, false]);
});

test('D02 · Подпись к фотографии проходит маскирование до распознавания', async () => {
  respond = (q) => q.messages.some(m=>Array.isArray(m.content)) ? { description: 'Лист бумаги' } : { reply: 'Спасибо.' };
  await core.clientMessage('111', [{ kind: 'photo', id: 'photo', mime: 'image/jpeg',
    caption: 'Мой телефон ' + fixture, load: async () => Buffer.from('fixture') }]);
  assert.ok(modelCalls.length > 0);
  assert.equal(JSON.stringify(modelCalls).includes(fixture), false);
});

test('D03 · Номер из ответа сотрудника не попадает в следующий запрос модели', async () => {
  await clients.ensure('112');
  await core.ownerSays('112', 'Ваш номер ' + fixture, 'web', 'Менеджер');
  await core.clientMessage('112', 'Да, верно');
  assert.ok(modelCalls.length > 0);
  assert.equal(JSON.stringify(modelCalls).includes(fixture), false);
});

test('D04 · Телефоны разных стран с одинаковым окончанием различаются', () => {
  const owner = { phones: [] };
  const text = fixture + ' и +998 555 000 111';
  assert.equal(core.showPhones(owner, core.hidePhones(owner, text)), text);
});

test('D05 · Отмена во время подготовки напоминания останавливает отправку', async () => {
  core.out.ready = () => true;
  await clients.ensure('120');
  const r = await reminders.add('120', 'nudge', 'Анкета', Date.now() - 1000);
  let cancelled;
  respond = async () => {
    await core.cancelReminder(r.id);
    cancelled = (await reminders.get(r.id)).status;
    return { decision: 'send', reply: 'Вам ещё интересно?' };
  };
  await core.sweep();
  assert.deepEqual([cancelled, (await reminders.get(r.id)).status, deliveries.length], ['cancelled', 'cancelled', 0]);
});

test('D06 · Недоставленное напоминание не засчитывается как отправленное', async () => {
  await clients.ensure('121');
  core.out.ready = () => true;
  core.out.client = async () => { throw Object.assign(new Error('Закрытый чат'), { code: 403 }); };
  respond = () => ({ reply: 'Вам ещё интересно?' });
  await core.remindNow('121').catch((err) => assert.equal(err.code, 403));
  const failed = (await messages.recent('121', 1))[0]?.failed;
  const { score } = await core.followUps();
  assert.deepEqual({ failed, written: score.written }, { failed: true, written: 0 });
});

test('D07 · Номер из незавершённой анкеты дойдёт владельцу после подключения Telegram', async () => {
  await clients.ensure('122');
  await messages.receive('122', 'Телефон [телефон 1]');
  await core.greet('122');
  await clients.update('122', { phones: [fixture], last_at: new Date(Date.now() - hour) });
  state.owner = { id: 1 };
  core.out.owner = notify;
  await core.sweep();
  const sent = [];
  core.out.owner = async (m) => sent.push(m);
  tg.bot.status = 'on';
  core.out.ready = () => true;
  await core.sweep();
  assert.equal(sent.filter((m) => m.text.includes(fixture)).length, 1);
});

async function inactive(id) {
  await clients.ensure(id);
  await messages.receive(id, 'Интересуют вакансии');
  await clients.update(id, { last_at: new Date(Date.now() - 2 * hour) });
}

test('D08 · Аудитория при подтверждении не расширяется без согласования', async () => {
  await inactive('130');
  respond = () => ({ changes: [{ op: 'write', group: 'unfinished', at: 'now', about: 'Новые смены' }] });
  await core.ownerMessage('Напиши всем, кто начал и замолчал, про новые смены', 'web');
  const proposed = await db.proposals.last();
  assert.equal(proposed.changes[0].count, 1);
  await inactive('131');
  await core.decide(proposed.id, true, 'web');
  assert.equal((await reminders.waiting('131')).length, 0);
});

test('D09 · После перехода на найм оплаченный заказ не становится выходом на работу', async () => {
  await db.setMode('sales');
  await clients.ensure('140');
  await messages.receive('140', 'Заказ');
  const deal = await leads.add({ client: '140', name: 'Демо', contact: '@offline', items: 'Часы', amount: 89 });
  await core.setLead(deal.id, 'paid', 'Менеджер');
  const sales = await db.numbers(7);
  assert.equal(sales.sales, 1);
  await db.setMode('hiring');
  const hiring = await db.numbers(7);
  assert.deepEqual([hiring.leads, hiring.won, hiring.sales, (await leads.list()).length], [0, 0, 0, 0]);
});

test('D10 · Обычный диалог с кандидатом исключает вымышленные условия из примера', async () => {
  const sample = await rules.add('vacancy', 'Вымышленная вакансия QA. Доход 887766.', true);
  await db.loadRules();
  assert.equal(rules.get(sample.id), undefined);
  await core.clientMessage('141', 'Сколько платят?');
  assert.ok(modelCalls.length);
  assert.equal(modelCalls.some((q) => q.messages[0].content.includes(sample.text)), false);
  await rules.removeDemo();
});

test('D11 · При исправлении суммы того же заказа CRM обновляет итог', async () => {
  await db.setMode('sales');
  await rules.add('product', 'Air One: $49.');
  await rules.add('rule', 'Доставка $3.');
  let total = 49;
  respond = () => ({ reply: 'Принято.', lead: { name: 'Демо', phone: '[телефон 1]', order: 'Air One', total },
    calc: total === 49 ? '49' : '49+3' });
  await core.clientMessage('142', 'Air One, самовывоз, ' + fixture);
  assert.equal((await leads.last('142', false)).amount, 49);
  total = 52;
  await core.clientMessage('142', 'Нужна доставка вместо самовывоза');
  assert.equal((await leads.last('142', false)).amount, 52);
  assert.equal(modelCalls.length,2,'Два сообщения с корректными суммами требуют ровно два запроса');
});

test('Два клиента используют одни инструкции, история и расход у каждого свои', async () => {
  await db.setMode('sales');
  const rule=await rules.add('product','Полка из дуба.');
  respond=async request=>{
    const user=request.messages.filter(x=>x.role==='user').at(-1).content;
    const cached=user.includes('Дуб')?401:12;
    await new Promise(resolve=>setTimeout(resolve,cached===401?25:1));
    return Response.json({usage:{prompt_tokens:512,prompt_cache_hit_tokens:cached,completion_tokens:11},
      choices:[{message:{content:JSON.stringify({reply:cached===401?'Что нужно для веранды?':'Что нужно для гостиной?'})}}]});
  };
  await Promise.all([core.clientMessage('851','Дуб для веранды'),core.clientMessage('852','Сосна для гостиной')]);
  const find=word=>modelCalls.find(r=>r.messages.some(m=>m.content===word)).messages;
  const a=find('Дуб для веранды'), b=find('Сосна для гостиной');
  assert.deepEqual(a[0],b[0]);
  assert.ok(a[0].content.length>1000);
  assert.doesNotMatch(a[0].content,/Сейчас |гостиной|веранды/);
  assert.ok(!JSON.stringify(a).includes('Сосна') && !JSON.stringify(b).includes('Дуб'));
  for (const [id,value] of [['851',401],['852',12]]) {
    const message=(await core.card(id)).messages.at(-1);
    assert.match(message.content,id==='851'?/веранды/:/гостиной/);
    assert.equal(message.inference.usage.cached,value);
    assert.equal(message.inference.usage.calls,1);
    assert.ok(message.inference.usage.cost>0);
    assert.equal(message.inference.usage.estimated,1);
    assert.deepEqual(await db.chatUsage('client',id),message.inference.usage);
  }
  await clients.update('851',{note:'Служебная пометка'});
  await core.clientMessage('851','Как забрать?');
  const next=modelCalls.at(-1).messages;
  assert.deepEqual(next.slice(0,2),a.slice(0,2));
  assert.equal(next[2].role,'assistant');
  assert.equal(next[3].role,'user');
  assert.match(next.at(-2).content,/Служебная пометка/);
  assert.ok(!JSON.stringify(next).includes('Сосна'));
  await rules.remove(rule.id);
  await rules.add('product','Светильник для улицы.');
  await core.clientMessage('852','А что сейчас есть?');
  const changed=modelCalls.at(-1).messages[0].content;
  assert.equal(changed.slice(0,1000),a[0].content.slice(0,1000));
  assert.ok(changed.includes('Светильник') && !changed.includes('Полка из дуба'));
});

test('Данные двух ответов модели складываются, клиент не получает служебных полей',async()=>{
  await db.setMode('sales');
  let n=0;
  respond=()=>Response.json({usage:{cost:0.01,prompt_tokens:500,prompt_cache_hit_tokens:100,completion_tokens:10},
    choices:[{message:{content:JSON.stringify({reply:++n===1?'Стоит $10500.':'Уточню у менеджера.'})}}]});
  await core.clientMessage('853','Сколько стоит?');
  const sent=(await core.card('853')).messages.at(-1);
  assert.equal(modelCalls.length,2);
  assert.deepEqual(sent.inference.usage,{calls:2,cached:200,prompt:1000,measured:2,cost:0.02,priced:2,inputs:2,input:1000,outputs:2,output:20});
  assert.ok(deliveries.every(m=>!/(?:Кэш|inference|cache|0\.02)/i.test(m.text)));
});

test('Ошибку лимита прошлой версии можно повторить только в конце того же диалога',()=>{
  const inference={turn:'lesson-123'};
  const question={author:'owner',inference};
  const error={author:'bot',inference,text:'⚠️ Модель исчерпала лимит ответа. Попробуйте более короткий запрос или снизьте уровень рассуждений.'};
  assert.equal(core.retrySource([question,error]),question);
  assert.equal(core.retrySource([question,error,{...error,text:'Готово'}]),undefined);
  assert.equal(core.retrySource([question,{...error,inference:{turn:'another'}}]),undefined);
});

test('D12 · При решении отложить с ошибочной датой бот не пишет немедленно', async () => {
  const client = await clients.ensure('143');
  respond = () => ({ decision: 'later', at: 'пятница', reply: 'Вам ещё интересно?' });
  const result = await brain.askReminder({ client, history: [] }, { kind: 'nudge', step: 0, about: 'Анкета' });
  assert.notEqual(result.decision, 'send');
});

test('D13 · Несуществующий день отклоняется', () => {
  const now = new Date(2027, 1, 1).getTime();
  assert.equal(brain.parseWhen('2027-02-30 11:00', now), 0);
});

test('D14 · Ответ из строки «Скажите словами» виден при пустой ленте', async () => {
  const part = app.slice(app.indexOf('for (const bar of bars) {'), app.indexOf('// ---------- База знаний'));
  const bar = { form: { querySelector() {} }, box: {}, since: 0 };
  const S = { feed: [] };
  let submit;
  runInNewContext(part, { bars: [bar], S, composer: (_, input, send) => { submit = send; },
    post: async () => { S.feed.push({ id: 1, author: 'owner' }, { id: 2, author: 'bot' }); return true; }, block() {} });
  await submit('Через сколько часов напишешь?');
  assert.equal(bar.box.hidden, false);
});

test('D15 · При быстром выборе двух чатов остаётся последний выбранный', async () => {
  const part = app.slice(app.indexOf('async function openPerson('), app.indexOf('let wide ='));
  const waiting = new Map(), drawn = [], shown = {};
  const open = runInNewContext('let person = null;\n' + part + '\nopenPerson', {
    shown, post: (_, body) => new Promise((resolve) => waiting.set(body.id, () => resolve({ result: body, version: body.id==='B' ? 2 : 1 }))),
    drawPerson: (c) => drawn.push(c.id), $: () => ({ classList: { add() {} } }), loadPeople() {},
  });
  const a = open('A'), b = open('B');
  waiting.get('B')();
  await b;
  waiting.get('A')();
  await a;
  assert.equal(drawn.at(-1), 'B');
  assert.equal(shown.personRevision,2);
});

test('D16 · Бот не передаёт кандидату окончательный отказ, сформулированный моделью', async () => {
  respond = () => ({ reply: 'Мы вам отказываем. Вы нам не подходите.' });
  await core.clientMessage('160', 'У меня небольшой стаж, есть шанс?');
  assert.equal(deliveries.some((d) => /вам отказываем|вы нам не подходите/i.test(d.text)), false);
});

test('D17 · Даже при повторной ошибке модели не остаётся одна верхняя граница дохода', async () => {
  await rules.add('vacancy', 'Водитель автобуса: доход 120 000–150 000 евро.');
  respond = () => ({ reply: 'Доход до 150 000 евро.' });
  await core.clientMessage('161', 'Сколько платят на автобусе?');
  const text = deliveries[0].text.replace(/\s/g, '');
  assert.equal(text.includes('150000') && !text.includes('120000'), false);
});

test('Без названия можно обучаться и отвечать. Старая заглушка скрыта, собственное имя сохраняется',async()=>{
  for (const mode of ['hiring','sales']) {
    await db.setMode(mode);
    const saved=state.shop;
    try {
      for(const name of ['',null,'Пример','  ']){
        state.shop=name;
        assert.equal(db.shopName(),'');
        assert.equal(brain.ofShop(),'');
        assert.doesNotMatch(core.greeting(),/Пример|«»|null|undefined/);
      }
      respond=()=>({reply:mode==='hiring'?'Какая вакансия открыта?':'Какие товары продаёте?'});
      await core.ownerMessage('Расспроси меня. Названия нет.', 'web');
      const first=modelCalls.at(-1).messages[0].content;
      assert.match(first,/Название компании или магазина необязательно/);
      assert.doesNotMatch(first,/как называется компания|название ещё не задано|без этого бот не сможет|«Пример»/i);
      state.shop='Маяк';
      assert.match(core.greeting(),/«Маяк»/);
      assert.equal(brain.ofShop(),' «Маяк»');
    } finally {state.shop=saved;}
  }
});

test('Учитель помнит предыдущий вопрос, предлагает несколько записей, применяет только выбранное', async () => {
  respond = () => ({ reply: 'Когда работает офис?' });
  await core.ownerMessage('Расспроси меня и собери базу знаний.', 'web');
  respond = () => ({ changes: [{ op: 'add', kind: 'rule', text: 'Приём до 18.' }, { op: 'add', kind: 'answer', text: 'По записи.' }] });
  await core.ownerMessage('Приём до 18. По записи.', 'web');
  assert.ok(modelCalls.at(-1).messages.some(m => m.role === 'assistant' && m.content.includes('Когда работает офис?')));
  assert.equal(rules.all().length, 0);
  const p = await db.proposals.last();
  assert.equal(p.changes.length, 2);
  await core.decide(p.id, true, 'web', ['Приём до 17.', null]);
  assert.deepEqual(rules.all().map(r => r.text), ['Приём до 17.']);
  await core.decide(p.id, true, 'web');
  assert.equal(rules.all().length, 1);
  await db.setMode('sales');
  assert.equal(rules.all().length, 0);
  assert.equal((await db.feed.lessons(40)).some(m => m.text.includes('Приём до 17.')), false);
  await db.setMode('hiring');
  assert.equal(rules.all()[0].text,'Приём до 17.');
});

test('Вложение не подтверждает старую карточку и не задаёт действий или удалений', async () => {
  const keep = await rules.add('answer', 'Не менять.');
  const prior = await db.proposals.add([{op:'add',kind:'rule',text:'Первая запись.'}]);
  respond = () => ({ changes: [
    {op:'delete',id:keep.id}, {op:'plan',on:false}, {op:'shop', text:'Чужое имя'},
    {op:'write',group:'unfinished',at:'now',about:'Тест'}, {op:'add',kind:'rule',text:'Офис открыт в будни.'}
  ] });
  await core.reviewMaterial('Да');
  const p = await db.proposals.last();
  assert.notEqual(p.id,prior);
  assert.deepEqual(p.changes.map(c => c.op),['add']);
  await core.decide(p.id,true,'web');
  assert.equal(rules.all().length,2);
  assert.ok(await db.proposals.get(prior));
  assert.equal(rules.get(keep.id).text,'Не менять.');
  assert.equal(state.remind,true);
  assert.equal(deliveries.length,0);
});

test('Старая карточка не перезаписывает более свежую правку владельца', async () => {
  const orig = await rules.add('rule','Офис до 18.');
  respond = () => ({ changes:[{op:'update',id:orig.id,text:'Офис до 20.'}] });
  await core.ownerMessage('Офис теперь работает до 20.', 'web');
  const p = await db.proposals.last();
  await rules.update(orig.id,'Офис до 21.');
  await core.decide(p.id,true,'web');
  assert.equal(rules.get(orig.id).text,'Офис до 21.');
});

test('В подключённом канале с пустой базой вопрос получает менеджер', async () => {
  const before = db.secrets.telegram;
  db.secrets.telegram = 'offline';
  try {
    await core.clientMessage('311','Подскажите условия');
    assert.equal(modelCalls.length,0);
    assert.equal((await questions.open('311')).length,1);
    assert.match(deliveries.at(-1).text,/нет подтверждённых условий/);
  } finally { db.secrets.telegram = before; }
});

test('Обучение хранит старые сообщения, отдаёт их страницами и передаёт больше 24 реплик в запросе', async () => {
  for (let i=1;i<=27;i++) await db.feed.add({author:i % 2 ? 'owner' : 'bot',text:'Контекст номер '+i});
  await db.feed.add({author:'owner',text:'Секретный материал',personal:true});
  const page = await db.feed.recent(8,true);
  const older = await db.feed.recent(8,true,page[0].id);
  assert.ok(older.at(-1).id < page[0].id);
  await core.ownerMessage('Какой у нас график?', 'web');
  const request = modelCalls.at(-1).messages;
  assert.equal(request.filter(m=>m.content.includes('Контекст номер')).length,27);
  assert.equal(request.some(m=>m.content.includes('Секретный материал')),false);
  assert.equal(request.filter(m=>m.content.includes('Какой у нас график?')).length,1);
});

test('Ошибка внутри транзакции откатывает все изменения правил', async () => {
  await assert.rejects(db.atomic(async () => {
    await rules.add('rule','Черновик.');
    throw Error('Откат');
  }),/Откат/);
  assert.equal(rules.all().length,0);
  await db.loadRules();
  assert.equal(rules.all().length,0);
});

test('Порог запросов к модели отслеживается отдельно от входящих сообщений', async () => {
  assert.equal(await db.requestLimit('limit-test',1,3000),'');
  assert.equal(await db.requestLimit('limit-test',1,3000),'person');
  await db.countModelCall();
  process.env.DEEPSEEK_DAILY_REQUESTS='1';
  try { assert.equal(await db.countModelCall(),false); }
  finally { delete process.env.DEEPSEEK_DAILY_REQUESTS; }
});

test('Диалоги сохраняют свои предложения, контекст и подтверждения, знания общие в пределах режима', async () => {
  const chats = db.trainingChats, a = await chats.create(11), b = await chats.create(11);
  const run = (id,job) => chats.run(11,id,job,{writable:true});
  respond = q => ({changes:[{op:'add',kind:'rule',text:q.messages.findLast(m=>m.role==='user').content}]});
  await run(a, () => core.ownerMessage('Офис работает по субботам.', 'web'));
  const p = await run(a, () => db.proposals.last());
  assert.ok(p);
  await run(b, () => core.ownerMessage('Перерыв в полдень.', 'web'));
  const p2 = await run(b, () => db.proposals.last());
  assert.notEqual(p.id,p2.id);
  assert.ok(!JSON.stringify(modelCalls.at(-1)).includes('по субботам'));
  assert.equal(await run(b, () => db.proposals.get(p.id)),undefined);
  await run(b, () => core.ownerMessage('да','web'));
  assert.deepEqual(rules.all().map(r=>r.text),['Перерыв в полдень.']);
  assert.equal((await run(a, () => db.proposals.last())).id,p.id);
  respond = () => ({reply:'Что уточнить?'});
  await run(a, () => core.ownerMessage('Что мы обсуждали?', 'web'));
  const sent = JSON.stringify(modelCalls.at(-1));
  assert.match(sent,/по субботам/);
  assert.match(sent,/Перерыв в полдень/);
  assert.equal((await run(a, () => db.feed.recent(80))).some(m=>m.text.includes('полдень')),false);
  assert.equal((await db.feed.recent(200)).some(m=>m.text.includes('по субботам')),false);
  await run(a, () => core.decide(p.id,true,'web'));
  assert.equal(rules.all().length,2);
});

test('Поиск, переименование, закрепление и архив чатов учитывают владельца и режим', async () => {
  const chats = db.trainingChats, id = await chats.create(21);
  await chats.run(21,id, () => db.feed.add({author:'owner',text:'Встреча в библиотеке'}));
  const get = async () => (await chats.list(21)).find(chat=>chat.id===id);
  assert.equal((await get()).title,'Встреча в библиотеке');
  assert.equal((await chats.search(21,'библиотеке'))[0].chat_id,id);
  assert.equal((await chats.search(21,'ВСТРЕЧА'))[0]?.chat_id,id);
  assert.equal((await chats.search(22,'библиотеке')).length,0);
  assert.ok(!(await chats.list(22)).some(c=>c.id===id));
  await assert.rejects(chats.run(22,id, () => db.feed.recent(1)),/не найден/);
  await assert.rejects(chats.edit(22,id,{title:'Нет'}),/не найден/);
  await chats.edit(21,id,{title:'График',pinned:true});
  assert.equal((await get()).title,'График');
  assert.equal((await get()).pinned,true);
  await chats.edit(21,id,{archived:true});
  await assert.rejects(chats.run(21,id,()=>true,{writable:true}),/из архива/);
  await db.setMode('sales');
  assert.equal(await get(),undefined);
  await assert.rejects(chats.run(21,id,()=>true),/не найден/);
  await db.setMode('hiring');
  await chats.edit(21,id,{archived:false});
  assert.equal((await chats.run(21,id,()=>db.feed.recent(10)))[0].text,'Встреча в библиотеке');
});

test('Две одновременные беседы не принимают чужие ответы даже при совпадающих предложениях', async () => {
  const chats = db.trainingChats, a = await chats.create(31), b = await chats.create(31);
  const run = (id,job) => chats.run(31,id,job);
  respond = () => ({changes:[{op:'add',kind:'rule',text:'До 18 часов.'}]});
  await Promise.all([run(a,()=>core.ownerMessage('Первое обсуждение','web')),run(b,()=>core.ownerMessage('Второе обсуждение','web'))]);
  const pa = await run(a, () => db.proposals.last()), pb = await run(b, () => db.proposals.last());
  assert.notEqual(pa.id,pb.id);
  await run(a,()=>core.decide(pa.id,true,'web'));
  assert.equal((await run(b, () => db.proposals.last())).id,pb.id);
  assert.deepEqual((await run(b,()=>db.feed.recent(20))).map(m=>m.author),['owner','bot']);
  assert.ok(!(await run(a,()=>db.feed.recent(20))).some(m=>m.text.includes('Второе')));
});

test('Длинный чат подбирает из своей истории ранние фрагменты, включая документы, и не теряет оригинал', async () => {
  const chats = db.trainingChats, id = await chats.create(41);
  await chats.run(41,id,async()=>{
    await db.feed.add({author:'owner',text:'История началась здесь.'});
    await db.feed.add({author:'bot',text:'Понял.'});
    await db.feed.add({author:'owner',text:'Старинный маркер сиреневый блокнот.',personal:true,material:true});
    for(let i=0;i<9;i++) await db.feed.add({author:'owner',text:'Реплика '+i+' '+'.'.repeat(14000)});
    await core.ownerMessage('Какого цвета был старинный блокнот?','web');
    const sent = JSON.stringify(modelCalls.at(-1));
    assert.match(sent,/сиреневый блокнот/);
    assert.match(sent,/История началась здесь/);
    assert.match(sent,/Реплика 8/);
    assert.ok(sent.length<130000);
    assert.equal((await db.feed.recent(100)).length,14);
    assert.equal((await db.feed.recent(100))[3].text.length,14010);
  });
});

test('Полный короткий диалог из нескольких страниц передаётся по порядку один раз и без обрезки реплики', async () => {
  const id = await db.trainingChats.create(52);
  await db.trainingChats.run(52,id,async()=>{
    const note = 'Подробное уточнение. '.repeat(180)+'Конец уточнения.';
    await db.atomic(async()=>{
      for (let i=1;i<=174;i++) await db.feed.add({author:i%2?'owner':'bot',text:'Ход '+i+'.'+(i===3?note:'')});
    });
    await core.ownerMessage('Вернёмся к расписанию.','web');
    const request = modelCalls.at(-1).messages;
    const turns = request.filter(m=>m.content.includes('Ход '));
    assert.deepEqual(turns.map(t=>Number(/Ход (\d+)/.exec(t.content)[1])),Array.from({length:174},(_,i)=>i+1));
    assert.ok(turns[2].content.includes('Конец уточнения.'));
    assert.equal(request.filter(m=>m.content.includes('Вернёмся к расписанию.')).length,1);
  });
});

test('Текст материала доступен внутри беседы на сайте. Новая беседа и команды CLI его не получают', async () => {
  const marker = 'Сиреневый конверт ждёт в офисе.';
  await core.reviewMaterial(marker,'web');
  await core.ownerMessage('Какого цвета конверт?', 'web');
  const web = modelCalls.at(-1).messages;
  assert.ok(web.some(m=>m.content.includes(marker) && m.content.includes('Материал для справки')));
  await core.ownerMessage('Что нужно уточнить?', 'web',true);
  assert.ok(!JSON.stringify(modelCalls.at(-1)).includes(marker));
  const id = await db.trainingChats.create(55);
  await db.trainingChats.run(55,id,()=>core.ownerMessage('Откроем вторую беседу.', 'web'));
  assert.ok(!JSON.stringify(modelCalls.at(-1)).includes(marker));
});
