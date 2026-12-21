// Привязывается ровно один рабочий профиль. Telegram и CRM проверяют право
// ответа независимо. Неизвестному подключению никогда не выдаём доступ автоматически.
import { createHash, randomBytes } from 'node:crypto';
import { consentProvider, defaultModel, hasKey, providers, voiceRoute } from './models.mjs';
import { DbError, rules, save, state } from './store.mjs';

const DAY = 86_400_000;
const fingerprint = value => createHash('sha256').update(value).digest('hex').slice(0,24);
export const workId = (account, peer) => 'biz-' + fingerprint(`${account}/${peer}`);
export const waId = (account, peer) => 'wa-' + fingerprint(`${account}/${peer}`);
export const isWhatsApp = id => String(id).startsWith('wa-');
export const isWork = id => String(id).startsWith('biz-') || isWhatsApp(id);
// После рестарта, смены базы или номера сохранённой настройки недостаточно.
export const waLive = { id:'', status:'off', error:'', lastFailure:0, lastIn:0, lastSent:0, qr:0 };
export const waOnline = () => !!state.whatsapp && waLive.id===state.whatsapp.id && waLive.status==='ready';
export function waState() {
  const w=state.whatsapp;
  if (!w) return {status:'off',active:false};
  const live=waLive.id===w.id, online=waOnline();
  const status=!online ? (live ? waLive.status : 'offline') :
    w.mode==='cloud' && !w.hooked ? 'webhook' : w.demoUntil>Date.now() && !w.confirmed && w.pilot && state.mode==='hiring' ? 'demo' : !w.confirmed ? 'pending' :
    !state.automation || state.mode!=='hiring' ? 'paused' : 'active';
  return {mode:w.mode,status,online,active:status==='active',confirmed:w.confirmed,demoUntil:w.demoUntil || 0,demoAI:!!w.demoAI,
    error:live ? waLive.error : '', lastIn:live ? waLive.lastIn : 0, lastSent:live ? waLive.lastSent : 0,
    lastFailure:live ? waLive.lastFailure : 0, pilot:!!w.pilot, suffix:w.account?.slice(-4)};
}
export const canReplyUntil = person => Number(person.business?.lastIn || 0) + DAY;
const positive = n => Number.isSafeInteger(n) && n > 0;

// После запуска не доверяем сохранённой копии прав до проверки у Telegram.
let verified = null;
export function invalidateBusiness() { verified = null; }
export function binding(botId, event, seq = null) {
  if (!positive(botId) || !positive(event?.user?.id) || typeof event.id !== 'string' || !event.id) return false;
  const prev = state.business, account = event.user.id;
  if (prev && (prev.account !== account || prev.botId !== botId)) return false;
  if (seq !== null && prev?.seq >= seq && Date.now()-(prev.lastEvent || prev.updated) < 7*DAY) return false;
  const rights = event.is_enabled === true && event.rights?.can_reply === true;
  const same = prev?.id === event.id;
  const confirmed = !!(same && rights && prev?.confirmed);
  const fresh = {
    id:event.id, botId, account, username:event.user.username || '',
    connected:event.is_enabled === true, rights, confirmed,
    policy:prev?.policy || '', code:same ? prev.code : randomBytes(5).toString('hex').toUpperCase(),
    started: confirmed ? prev.started : 0, seq:seq ?? prev?.seq ?? -1, updated:Date.now(),
    lastEvent:seq===null ? prev?.lastEvent || prev?.updated || 0 : Date.now(),
  };
  state.business = fresh;
  verified = fresh.id;
  return true;
}

export function businessState() {
  const b = state.business;
  if (!b) return { status:'missing', active:false };
  const status = !b.connected ? 'disconnected' : !b.rights ? 'restricted' : verified !== b.id ? 'unverified'
    : !b.confirmed ? 'pending' : state.mode !== 'hiring' ? 'otherMode' : !state.automation ? 'paused' : 'active';
  return { status, active: status==='active', code:b.code, username:b.username, suffix:String(b.account).slice(-4),
    policy:b.policy, confirmed:b.confirmed, connected:b.connected, rights:b.rights };
}

// Согласие привязано к ссылке или к версии уведомления в самом чате.
// Непустой идентификатор нужен также доске анкет, задачам и отчётам.
const WHATSAPP_NOTICE = 'whatsapp:notice:v1';
export function checkedPolicy(policy, {allowInline=false}={}) {
  if (state.mode!=='hiring') throw new DbError('Выберите режим набора сотрудников.');
  if (!hasKey(defaultModel()) || !rules.all().some(r=>r.kind==='vacancy' && !r.demo)) {
    throw new DbError('Подключите '+providers[defaultModel().provider]+' и добавьте подтверждённую вакансию.');
  }
  if (allowInline && (policy==null || policy==='' || policy===WHATSAPP_NOTICE)) return WHATSAPP_NOTICE;
  let url;
  try { url=new URL(String(policy)); } catch {}
  if (!url || url.protocol!=='https:' || url.username || url.password || url.href.length>480) {
    throw new DbError('Укажите ссылку HTTPS на условия обработки данных, включая срок хранения и передачу выбранному сервису ИИ.');
  }
  return url.href;
}
export async function configureBusiness({action,code,policy}) {
  const b=state.business;
  if (!b || !code || code !== b.code) throw new DbError('Подключение изменилось. Сверьте рабочий аккаунт ещё раз.');
  if (action === 'forget') {
    state.business = null;
    invalidateBusiness();
  } else if (action === 'approve') {
    if (state.mode !== 'hiring') throw new DbError('Выберите режим набора сотрудников.');
    if (!b.rights || verified !== b.id) throw new DbError('В Telegram нужно разрешить ответы от рабочего аккаунта.');
    state.business = { ...b, policy:checkedPolicy(policy), confirmed:true, started:Math.floor(Date.now()/1000) };
  } else throw new DbError('Неизвестное действие с рабочим аккаунтом.');
  state.automationEpoch++;
  await save();
}

export function needsVerification(connection) {
  if (connection && connection===state.whatsapp?.id) return !waOnline() && state.mode==='hiring';
  const b=state.business;
  return Boolean(b?.confirmed && connection===b.id && verified!==b.id && state.mode==='hiring');
}
export function connected(id) {
  if (id && id===state.whatsapp?.id) return waOnline() && state.whatsapp.confirmed && state.mode==='hiring';
  const b=state.business;
  return !!(b && b.id===id && b.id===verified && b.connected && b.confirmed && b.rights && state.mode==='hiring');
}
export const authorized = person => {
  const profile=isWhatsApp(person?.id) ? state.whatsapp : state.business;
  return Boolean(profile && person?.business?.consent &&
    (person.business.provider || 'deepseek')===consentProvider() &&
    person.business.connection===profile.id && person.business.policy===profile.policy);
};
export function routeProblem(person, { manual=false, prompt=false, now=Date.now() }={}) {
  if (!person) return 'Диалог недоступен.';
  if (!manual && (!state.automation || person.paused)) return 'Автоответы приостановлены.';
  if (!isWork(person.id)) return '';
  const b=person.business, wa=isWhatsApp(person.id);
  const profile=wa ? state.whatsapp : state.business;
  if (!b || !profile || profile.id!==b.connection || !connected(b.connection) || profile.account!==b.account ||
      person.id!==(wa ? waId : workId)(b.account,b.peer) || (wa && profile.pilot && profile.pilot!==b.peer)) {
    return 'Рабочий аккаунт отключён или нет права отвечать.';
  }
  if (now >= canReplyUntil(person)) return wa ? 'Прошло 24 часа. Дождитесь нового сообщения в WhatsApp.' : 'Прошло 24 часа. Ответьте вручную в Telegram.';
  if (b.revoked || b.request==='stop') return 'Согласие отозвано. Дождитесь нового согласия кандидата.';
  if (!manual && !prompt && !authorized(person)) return 'Нет согласия на обработку данных через ИИ.';
  return '';
}

// Публичная ссылка открывает именно профиль. Метка остаётся в редактируемом
// тексте сообщения. Если кандидат её убрал, источник не угадываем.
export function advertLink(code,botName,lang="ru",wa=false) {
  if (wa && (state.mode!=='hiring' || !waState().active || state.whatsapp.pilot)) return '';
  if (state.mode!=='hiring') return botName?`https://t.me/${botName}?start=${code}`:'';
  const b=businessState();
  if ((!wa && (!b.active || !/^[a-z0-9_]{4,32}$/i.test(b.username||''))) || !/^s_[a-f0-9]{10}$/i.test(code) ||
    !hasKey(defaultModel()) || !rules.all().some(r=>r.kind==='vacancy'&&!r.demo)) return '';
  const msg=lang==='uk'?`Вітаю! Цікавить робота водієм на пасажирських рейсах. [${code}]`:`Здравствуйте! Интересует работа водителем на пассажирских рейсах. [${code}]`;
  const base=wa ? 'https://wa.me/'+state.whatsapp.account : 'https://t.me/'+b.username;
  return `${base}?text=${encodeURIComponent(msg)}`;
}
export function advertSource(text) {
  const code=String(text||'').match(/\[(s_[a-f0-9]{10})\]\s*$/u)?.[1];
  return code && state.sources.find(x=>x.code===code)?.code;
}
export function consentPrompt(lang='ru', policy=state.business?.policy) {
  const model=defaultModel(), provider=providers[model.provider], voice=voiceRoute(model);
  const media=lang==='uk'
    ? (voice==='deepseek'?'текст, голосові повідомлення та фото':model.vision?'текст та фото':'текст')
    : (voice==='deepseek'?'текст, голосовые и фото':model.vision?'текст и фото':'текст');
  const audio=voice!=='groq'?'':lang==='uk'
    ? ' Голосові повідомлення передамо в Groq для розшифрування, а текст — у '+provider+'.'
    : ' Голосовые передадим в Groq для расшифровки, а текст — в '+provider+'.';
  const link=policy?.startsWith('https://')
    ? (lang==='uk'?' Умови та строк зберігання — ':' Условия и срок хранения — ')+policy : '';
  if (lang==='uk') return `Вітаю! Я ШІ-помічник із найму. Щоб обговорити вакансію та заповнити анкету, ми збережемо листування в CRM і передамо ${media} в ${provider} для обробки.${audio}${link}

Якщо розмова перерветься, я можу нагадати про вакансію. Щоб вимкнути нагадування, напишіть «Не нагадуйте». Для згоди напишіть «Згоден» або «Згодна», для розмови з людиною — «Менеджер». Відкликати дозвіл можна словами «Відкликаю згоду».`;
  return `Здравствуйте! Я ИИ-помощник по найму. Чтобы обсудить вакансию и заполнить анкету, мы сохраним переписку в CRM и передадим ${media} в ${provider} для обработки.${audio}${link}

Если разговор прервётся, я могу напомнить о вакансии. Чтобы отключить напоминания, напишите «Не напоминайте». Если вы согласны, напишите «Согласен» или «Согласна». Чтобы поговорить с сотрудником, напишите «Менеджер». Отозвать разрешение можно фразой «Отзываю согласие».`;
}

// Командой может быть отдельная фраза в длинном сообщении. Не принимаем
// упоминание команды в цитате или вопрос «как отозвать согласие» за сам отзыв.
const instructions = text => String(text || '').toLowerCase()
  // Вставное «пожалуйста» не разрывает просьбу. Цитаты и вопросы о порядке действий
  // передаём человеку, не превращая заключённые в кавычки слова в команду.
  .replace(/«[^»]*»|“[^”]*”|"[^"]*"/gu, ' … ')
  .replace(/(?:^|[,\s]+)(?:пожалуйста|будь\s+ласка)(?=[,\s]|$)[,\s]*/gu,' ')
  .split(/[.!?;\n]+|,\s*|\s+(?:и|та|і)\s+(?=удали|видал|сотр|зітр)/u)
  .map(s => s.trim().replace(/\s+/gu,' ').replace(/^(?:я )?(?:прошу|требую|вимагаю)(?: вас)?[, ]+/u,''));
export const erasureRequested = text => instructions(text).some(s =>
  /^(?:удалите|удали|удалить|видаліть|видали|видалити|сотрите|зітріть) (?:все |усі |всі |всю |усю )?(?:мои |мої |мою )?(?:персональные |персональні )?(?:данные|дані|информацию обо мне|інформацію про мене)(?=$|[ ,])/u.test(s));

// Различаем отказ от передачи данных и обычное возражение к условиям работы.
// Решение о передаче текста модели должно быть принято до обращения к ней.
const revoked = s =>
  /^(?:я )?(?:передумал[аи]? и |передумав і |передумала і )?(?:отзываю|отозвать|відкликаю|відкликати) (?:(?:сво[её]|свою|данное|предоставленное|надану|дану|мною|мной|ранее|раньше|раніше) ){0,6}(?:согласие|згоду)(?=$|[ :—-])/u.test(s) ||
  /^(?:прекрати(?:те|ть)?|останови(?:те|ть)?|перестаньте|припини(?:ти)?|припиніть|зупиніть|зупинити) (?:любую |всю |подальшу |будь-яку |дальнейшую )?(?:обработку|обрабатывать|хранение|передачу|использование|сбор|обробку|обробляти|зберігання|використання|збір)(?=$| (?:моих |моїх |мои |мої )?(?:персональн\p{L}* )?(?:данн|дані|даних|информац|інформац))/u.test(s) ||
  /^(?:согласи[ея]|згод[иу])(?: на [^.!?]{1,60})? (?:я )?(?:не (?:даю|надаю)|отзываю|відкликаю)(?=$| )/u.test(s) ||
  /^(?:я )?(?:против|проти) (?:обработки|обробки|хранения|зберігання|передачи|передачі|использования|використання) (?:моих |моїх )?(?:персональных |персональних )?(?:данных|даних)/u.test(s) ||
  /^(?:мои |мої )?(?:персональные |персональні )?(?:данные|дані) (?:больше |більше )?не (?:храните|используйте|обрабатывайте|передавайте|зберігайте|обробляйте|використовуйте)/u.test(s) ||
  /^(?:больше |більше )?(?:со мной |зі мною |зі мною більше )?не (?:связываться|звязуватися|зв[’']язуватися|пишите|пишіть)(?=$| )/u.test(s) ||
  /^(?:я )?(?:больше |більше )?не хочу (?:больше |більше )?(?:получать|отримувати) (?:от вас |від вас )?(?:сообщени|повідомлен)/u.test(s) ||
  /^\/?(?:стоп|stop)(?=$|[ :—-])/u.test(s) ||
  /^(?:я )?(?:не (?:даю|надаю) (?:своего |своєї )?(?:согласия|согласие|згоди|згоду)|не разрешаю|не дозволяю|отказываюсь от обработки|відмовляюся від обробки)(?=$| )/u.test(s) ||
  /^(?:я )?не (?:соглас(?:ен|на)|згод(?:ен|ний|на))(?=$| (?:на |с |з |щоб |чтобы )(?:обработ|оброб|переда|хран|збер|использ|використ|сбор|збір|ии|ші|ai|бот|вы |ви ))/u.test(s) ||
  /^не (?:передавайте|обрабатывайте|обробляйте|храните|зберігайте|используйте|використовуйте|собирайте|збирайте) (?:мои |мої )?(?:персональные |персональні )?(?:данные|дані)(?=$| )/u.test(s) ||
  /^(?:больше |більше )?(?:мне |мені )?не (?:пиши(?:те)?|пишіть|писать|беспокой(?:те)?|турбуйте|связывайтесь со мной|зв[’']язуйтеся зі мною)(?=$| )/u.test(s) ||
  /^(?:прекратите|перестаньте|припиніть) (?:мне |мені )?(?:писать|писати|рассылку|розсилку|обработку|обробку)(?=$| )/u.test(s) ||
  /^(?:я )?не хочу (?:общаться с ботом|спілкуватися з ботом)(?=$| )/u.test(s);

const humanRequest = s =>
  /^(?:\/human|оператора?|менеджера?|людина|співробітник|жива людина|человек|сотрудник|живой человек|живой рекрут[её]р)(?: пожалуйста| будь ласка)?$/u.test(s) ||
  /(?:^| )(?<!не )(?:хочу|можна|покличте|з[’']єднайте|потріб(?:ен|на|но)|дайте|можно|позови|передай|соедини|переключи|нуж(?:ен|на|но)|пригласи).{0,42}(?:людин|співробітник|человек|менеджер|оператор|жив(?:ого|ым|им) рекрут[её]р|сотрудни[кц])/u.test(s);

export function choice(text, consented) {
  const x=String(text || '').toLowerCase().trim().replace(/[.!? ]+$/g,'').replace(/\s+/g,' ');
  const parts=instructions(text);
  // Сохраняем запятую в «не хочу, чтобы ...», иначе отрицание теряется при делении на фразы.
  const refusesProcessing=/(?:^|[.,!;?] )(?:я )?(?:больше |більше )?не хочу,? (?:чтобы |щоб )?(?:вы |ви )?(?:обрабат|оброб|хран|зберіга|переда|использ|використ|собир|збира)\p{L}* [^.!?]{0,36}(?:данн|дані|даних|информаци|інформаці)/u.test(x);
  if (refusesProcessing || erasureRequested(text) || parts.some(revoked) || /^(?:отозвать согласие|відкликати згоду)$/u.test(x) ||
      (!consented && /^(?:ні|відмовляюся|нет|отказываюсь)$/u.test(x))) return 'stop';
  // Вопрос о процедуре или цитату должен уточнить сотрудник.
  if (/(?:отозвать|отзываю) (?:сво[её] )?согласие|(?:відкликати|відкликаю) (?:свою )?згоду|(?:удали(?:те|ть)?|видалити|видаліть)(?:,? (?:пожалуйста|будь ласка),?)? (?:мои |мої )?(?:персональные |персональні )?(?:данные|дані)|(?:прекратить|припинити) (?:обработку|обробку) (?:моих |моїх )?(?:персональных |персональних )?(?:данных|даних)|(?:отозвать|відкликати|відкликаю|отзываю) [^.!?]{1,65}(?:согласие|згоду)/u.test(x)) return 'human';
  if (parts.some(humanRequest) || humanRequest(x)) return 'human';
  if (!consented && !String(text).includes('?') && /^(?:згоден|згодна|погоджуюсь|погоджуюся|даю згоду|так,?\s+згод(?:ен|на)|согласен|согласна|да,?\s+соглас(?:ен|на)|разрешаю)$/u.test(x)) return 'allow';
  return 'message';
}
