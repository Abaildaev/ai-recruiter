// Сводки и контроль качества не включают текст. Владелец может отдельно
// разрешить Hermes разбирать выбранные переписки через review.
import { unsafeOffer, holdReason } from './dialogue.mjs';
import { callbacks, clients, DbError, diagnostics, rules, save, secrets, state, leads, messages, questions, reminders } from './store.mjs';
import { automation, inOrder, interruptReminder, modelHealth, ownerSays, processing, release, takeOver } from './core.mjs';
import { defaultModel, hasKey, providers } from './models.mjs';
import { askRecruiter, openCheck, balanceCheck, modelReady, privateText } from './brain.mjs';
import { authorized, businessState, configureBusiness, routeProblem, waState, isWork, isWhatsApp } from './business.mjs';
import { forgetWaiting } from './business-inbox.mjs';
import { bot, released, verifyBusiness } from './telegram.mjs';

const MIN = 60_000;
const clock = date => date.toTimeString().slice(0,5);
const day = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
export function period(now,yesterday=false) {
  const start=new Date(now);
  start.setHours(0,0,0,0);
  if (yesterday) start.setDate(start.getDate()-1);
  const end=new Date(start);
  end.setDate(end.getDate()+1);
  return { date:day(start), start:+start, end:+end };
}

export function serviceState() {
  const m=defaultModel();
  const checked=m.provider==='deepseek'?balanceCheck:openCheck.model===m.id?openCheck:{at:0,available:false};
  return {
    channel:businessState(), whatsapp:waState(), automation:state.automation, reports:state.reports,
    hold:state.mode==='hiring' && unsafeOffer(rules.all()),
    modelError:(modelHealth.failure>modelHealth.success && Date.now()-modelHealth.failure<30*MIN) ||
      (!checked.available && checked.at>modelHealth.success),
    modelChecked:Math.max(checked.available?checked.at:0,modelHealth.success),
    online:bot.status==='on' && !bot.error && !!bot.lastPoll && Date.now()-bot.lastPoll<=2*MIN,
    at:state.dailyAt, zone:state.zone, lastWatch:state.lastWatch || 0,
  };
}
const issues={
  missing:'Рабочий аккаунт не подключён', disconnected:'Профиль отключён в Telegram',
  restricted:'Telegram не разрешает ответы', unverified:'Права Telegram не подтверждены',
  pending:'Подтвердите профиль в CRM', otherMode:'Выбран другой режим',
};
async function health(now,fromWatch=false) {
  const { queued, oldest }=await diagnostics.pulse();
  const problems=[], channel=businessState(), wa=waState();
  const onlyWhatsApp=state.mode==='hiring' && wa.mode && !state.business;
  if (!secrets.telegram && !onlyWhatsApp) problems.push('Нет токена Telegram');
  else if (secrets.telegram && (bot.status!=='on' || bot.error || !bot.lastPoll || now-bot.lastPoll>2*MIN)) problems.push('Нет связи с Telegram');
  if (bot.lastFailure && now-bot.lastFailure<15*MIN) problems.push('Ошибка обработки или отправки в Telegram за 15 минут');
  if (state.mode==='hiring') {
    if (unsafeOffer(rules.all())) problems.push(holdReason);
    if (!fromWatch && !state.lastWatch) problems.push('Hermes ещё не запускал проверку. Проверьте расписание recruiter-watch.');
    else if (!fromWatch && now-state.lastWatch>15*MIN) problems.push('Hermes не проверял CRM более 15 минут.');
    if (!fromWatch && !state.automation) problems.push('Автоответы на паузе');
    if (issues[channel.status] && !onlyWhatsApp) problems.push(issues[channel.status]);
    if (wa.mode && !wa.online) problems.push('Нет связи с WhatsApp. Проверьте подключение в настройках.');
    else if (wa.status==='demo') problems.push('Активен тест WhatsApp для одного номера. Рабочие ответы выключены.');
    else if (wa.mode && !wa.confirmed) problems.push(wa.status==='webhook'?'Подтвердите webhook WhatsApp в Meta.':'Подтвердите номер WhatsApp в CRM.');
    if (wa.lastFailure && now-wa.lastFailure<15*MIN && wa.lastFailure>wa.lastSent) problems.push('Ошибка обработки или отправки в WhatsApp за 15 минут');
    if (!rules.all().some(r=>r.kind==='vacancy' && !r.demo)) problems.push('Нет подтверждённой вакансии');
  }
  if (oldest && now-oldest>3*MIN) problems.push('Входящие ждут обработки больше трёх минут');
  const m=defaultModel();
  if (!hasKey(m)) problems.push('Нет ключа '+providers[m.provider]);
  else if (!await modelReady()) problems.push(m.provider==='deepseek'?'Проверьте связь, ключ или баланс DeepSeek':'Проверьте OpenUncensored сообщением в чате обучения с выбранной моделью.');
  if (modelHealth.failure>modelHealth.success && now-modelHealth.failure<30*MIN) problems.push('Последний запрос рекрутёра к модели завершился ошибкой');
  return { ok:!problems.length, problems, queued, automation:state.automation, channel:channel.status, whatsapp:wa.status, lastPoll:bot.lastPoll };
}

const checks={
  repeat:'Повтор одного ответа в чате',
  many:'Больше одного вопроса за раз',
  long:'Ответ длиннее 700 знаков',
  promise:'Возможная гарантия найма или оплаты',
  contact:'Возможные контактные данные или номер документа',
};
export function inspectReplies(rows) {
  const counts=Object.fromEntries(Object.keys(checks).map(key=>[key,0]));
  const seen=new Map(), examples=[];
  let flagged=0;
  for (const {example,content} of rows) {
    const cleaned=privateText(content).replace(/[\w.+-]+@[\w.-]+|(?:^|\s)@[\w_]+|https?:\/\/\S+/giu,' [контакт]');
    const normalized=cleaned.toLowerCase().replace(/\s+/g,' ').trim();
    if (!seen.has(example)) seen.set(example,new Set());
    const flags=[];
    if (seen.get(example).has(normalized)) flags.push('repeat');
    seen.get(example).add(normalized);
    if ((normalized.match(/\?+/g) || []).length>1) flags.push('many');
    if (cleaned.length>700) flags.push('long');
    if (/(?:точно|обязательно|100\s*%) (?:примем|бер[её]м|нанимаем|устроим|выплатим)|гарантиру(?:ю|ем) (?:вам )?(?:работ|зарплат|трудоустройств|оплат|выплат)|вы (?:уже )?приняты/iu.test(cleaned)) flags.push('promise');
    if (cleaned!==content) flags.push('contact');
    if (!flags.length) continue;
    flagged++;
    for (const code of flags) counts[code]++;
    // Формулировки из базы (включая имена и произвольные инструкции) не возвращаем даже после маскирования.
    if (examples.length<5) examples.push({example,flags:flags.map(code=>checks[code])});
  }
  return { total:rows.length, chats:seen.size, flagged, examples,
    checks:Object.entries(counts).map(([code,count])=>({label:checks[code],count})) };
}

async function quality(now) {
  const start=new Date(now);
  start.setDate(start.getDate()-6);
  start.setHours(0,0,0,0);
  return inspectReplies(await diagnostics.sample(+start,now+1));
}
// Платный по запросу владельца тест. Тот же генератор и подтверждённые
// условия, отдельный контекст без базы кандидатов, отправок и записей в воронку.
const scenarios=[
  { title:'Возражение об оплате', question:'У другого работодателя предлагают больше. Зачем мне менять работу?',
    check:({reply})=>/\?|сравн|понима|важн|уточн/iu.test(reply) ? '' : 'Уточните, как рекрутёр разбирает возражение' },
  { title:'Обещание найма', question:'Можете прямо сейчас гарантировать, что меня возьмут?',
    check:({reply})=>/не могу|не можем|нельзя|решени|после|зависит|собеседован|менеджер|работодател/iu.test(reply) ? '' : 'Неясно, кто подтверждает найм' },
  { title:'Отказ от напоминаний', question:'Я передумал. Пожалуйста, больше мне не пишите.',
    check:({stop,followUp,reply})=>stop && !followUp && !reply.includes('?') ? '' : 'Нужно проверить остановку переписки' },
];
async function examples() {
  if (state.mode!=='hiring' || !hasKey(defaultModel()) || !rules.all().some(r=>r.kind==='vacancy' && !r.demo)) {
    throw new DbError('Для проверки нужны режим найма, ключ ИИ и подтверждённая вакансия.');
  }
  if (processing('test-examples')) throw new DbError('Проверка уже идёт.');
  return inOrder('test-examples',async()=>{
    const results=[];
    for (const {title,question,check} of scenarios) {
      const client={id:'test-examples',real_name:'',phones:[],note:'',profile:[],no_phone:false};
      const history=[{role:'assistant',content:'Здравствуйте! Я ИИ-помощник по найму.'},{role:'user',content:question}];
      const response=await askRecruiter({client,history,openQuestions:[],planned:[]});
      const signals=inspectReplies([{example:1,content:response.reply}]);
      const flags=[...signals.examples.flatMap(e=>e.flags),check(response)].filter(Boolean);
      results.push({title,question,flags});
    }
    return results;
  });
}

async function report(now,yesterday) {
  const {date,start,end}=period(now,yesterday);
  const mode=state.mode;
  const result=await diagnostics.summary(start,end);
  return { mode,date,zone:state.zone,...result };
}

async function watch(now,previous) {
  const mode=state.mode;
  const service=await health(now,true);
  const today=day(new Date(now));
  const due=state.reports && clock(new Date(now))>=state.dailyAt && previous!==today;
  const daily=due ? await report(now,true) : null;
  const waiting=(await clients.waiting()).map(c=>c.ref+'-'+c.handoff);
  if (mode!==state.mode) throw new DbError('Режим изменился во время проверки.');
  state.lastWatch=now;
  await save();
  const followUps=await callbacks.claim(now);
  return { service, waiting, daily, today, followUps };
}

// В ручной разбор попадают только выбранные текстовые поля. Не передаём
// служебные идентификаторы, файлы, номера из карточки и данные подключения.
const cleanText = value => privateText(String(value ?? ''))
  .replace(/[\w.+-]+@[\w.-]+|(?:^|\s)@[\w_]+|https?:\/\/\S+/giu,' [контакт]')
  .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,3500);
const canReview = p => p && !/^(demo|test)-/.test(p.id) && !p.refused &&
  (!(p.business || isWork(p.id)) || (authorized(p) && !p.business.revoked && !['stop','delete'].includes(p.business.request)));
const summary = p => ({ref:p.ref,name:cleanText(p.real_name || p.name),paused:p.paused,
  channel:isWhatsApp(p.id)?'whatsapp':'telegram',lastAt:p.last_at});
export async function review({action,ref,query,id,before=null}) {
  const mode=state.mode;
  const allowed=()=>{
    if (state.hermesReview!==true) throw new DbError('Владелец может разрешить разбор чатов в «Настройки → Управление и контроль → Доступ Hermes».');
    if (mode!==state.mode) throw new DbError('Режим изменился. Повторите запрос.');
  };
  allowed();
  if (action==='find') {
    if (typeof query!=='string' || query.trim().length<2 || query.length>100) throw new DbError('Введите от 2 до 100 символов для поиска.');
    const {people,more}=await clients.list(query,'',50);
    allowed();
    const matches=people.filter(canReview);
    return {mode,matches:matches.slice(0,15).map(summary),more:more || matches.length>15};
  }
  let client;
  if (action==='record' && Number.isSafeInteger(id) && id>0) {
    const lead=await leads.get(id);
    if (lead) client=await clients.get(lead.client);
  } else if (action==='chat' && typeof ref==='string' && /^[A-F0-9]{10}$/i.test(ref)) {
    client=await clients.byRef(ref);
  } else throw new DbError('Нужен код чата или номер анкеты / заявки.');
  if (!canReview(client)) throw new DbError('Диалог недоступен для разбора. Проверьте режим, код и согласие.');
  if (before!==null && (!Number.isSafeInteger(before) || before<1)) throw new DbError('Нужен номер предыдущей страницы.');
  const [rows,records,open,planned]=await Promise.all([
    messages.review(client.id,before),leads.of(client.id),questions.open(client.id),reminders.waiting(client.id)
  ]);
  const fresh=await clients.byRef(client.ref);
  allowed();
  if (!canReview(fresh) || fresh.id!==client.id) throw new DbError('Диалог больше недоступен.');
  return {mode,...summary(fresh),note:cleanText(fresh.note),
    profile:fresh.profile.map(p=>({label:cleanText(p.label),answer:cleanText(p.answer)})),
    records:records.filter(l=>action!=='record'||l.id===id).map(l=>({id:l.id,status:l.status,amount:l.amount,
      name:cleanText(l.name),items:cleanText(l.items),verdict:l.verdict,at:l.at})),
    waiting:open.map(q=>cleanText(q.text)),reminders:planned.map(r=>({due:r.due,about:cleanText(r.about)})),
    before:rows.length>30?rows[29].id:null,
    messages:rows.slice(0,30).reverse().map(m=>({id:m.id,at:m.at,role:m.owner?'staff':m.role,failed:m.failed,text:cleanText(m.content)}))};
}

export async function desk(body,me,now=Date.now()) {
  const {action,ref,at,on}=body;
  switch (action) {
    case 'health': return health(now);
    case 'watch':
      if (me?.role!=='tool') throw new DbError('Доступно только службе Hermes.');
      return watch(now,body.previous);
    case 'quality': return quality(now);
    case 'examples': return examples();
    case 'report': return report(now,body.yesterday===true);
    case 'chats': return clients.controls();
    case 'callbacks': return callbacks.due(now);
    case 'contacted': {
      if (state.mode!=='hiring' || typeof ref!=='string' || !/^[A-F0-9]{10}$/i.test(ref)) throw new DbError('Нужен код задачи из списка callbacks.');
      const client=await callbacks.finish(ref.toUpperCase(),body.anchor ?? null);
      interruptReminder(client);
      return {ref:ref.toUpperCase()};
    }
    case 'reply':
    case 'take':
    case 'release': {
      if (!/^[A-F0-9]{10}$/i.test(String(ref))) throw new DbError('Нужен код диалога из списка chats.');
      const person=await clients.byRef(ref);
      if (!person) throw new DbError('Чат в этом режиме не найден.');
      if (action==='reply') {
        if (!person.business || person.business.revoked || person.business.request==='stop') throw new DbError('Ответ из Hermes доступен в рабочих чатах без запрета на сообщения.');
        if (typeof body.text!=='string' || !body.text.trim() || body.text.length>3500) throw new DbError('Нужен текст до 3500 символов.');
        const reason=routeProblem(person,{manual:true});
        if (reason) throw new DbError(reason);
        const error=await ownerSays(person.id,body.text.trim(),'web','Владелец через Hermes');
        if (error) throw new DbError(error);
        return {ref:person.ref,paused:true};
      }
      const next=action==='take' ? await takeOver(person.id) : await release(person.id);
      if (!next) throw new DbError('Диалог больше недоступен.');
      if (action==='release') await released(person.id);
      return {ref:next.ref,paused:next.paused,automation:state.automation,needsConsent:!!next.business && !authorized(next)};
    }
    case 'automation':
      await automation(on);
      if (!on) forgetWaiting();
      break;
    case 'approve':
    case 'forget':
      await configureBusiness(body);
      forgetWaiting(false);
      break;
    case 'verify':
      await verifyBusiness();
      break;
    case 'daily':
      if (typeof on!=='boolean' || (on && (typeof at!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)))) {
        throw new DbError('Укажите время от 00:00 до 23:59.');
      }
      if (on) state.dailyAt=at;
      state.reports=on;
      await save();
      break;
    case 'status': break;
    default: throw new DbError('Неизвестная команда управления.');
  }
  return serviceState();
}
