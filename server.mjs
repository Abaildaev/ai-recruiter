// ИИ-рекрутёр и ИИ-продавец: запуск, сайт с CRM и команды для Hermes.
// CRM слушает только локальный адрес. Внешний HTTPS обслуживает обратный прокси.
import http from 'node:http';
import { isIPv4 } from 'node:net';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { lockDataDirectory } from './server-lock.mjs';

const envFile = fileURLToPath(new URL('./.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile); // ключи можно положить в файл .env рядом с программой

const store = await import('./store.mjs');
lockDataDirectory(store.DIR);
const {advertLink}=await import('./business.mjs');
const { clients, leads, messages, questions, rules, save, saveSecrets, secrets, stages, state, t, users } = store;
const { models, efforts, providers, defaultModel, currentModel, selectModel, hasKey, validGroqKey, withModel }=await import('./models.mjs');
const { asks, openCheck, groqCheck, checkKey, cleanSteps, copyOut, hear, VOICE_BYTES, currency, ModelError, PLAN_MAX } = await import('./brain.mjs');
const { ALL_KINDS, MODES } = await import('./mode.mjs');
const auth = await import('./auth.mjs');
const { demoDrivers, demoPeople } = await import('./demo.mjs');
const core = await import('./core.mjs');
const { desk, serviceState, review } = await import('./operations.mjs');
const { isWork, isWhatsApp } = await import('./business.mjs');
const whatsapp = await import('./whatsapp.mjs');
const { bot, connect, disconnect, download, released, replay, resume, stop, hasPending, verifyBusiness } = await import('./telegram.mjs');

const PORT = Number(process.env.PORT || 8770);
const LOCAL = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const TEST = 'test-web';
const FILES = { '/workspace.css': ['workspace.css', 'text/css'], '/': ['index.html', 'text/html'], '/app.css': ['app.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'], '/words.mjs': ['words.mjs', 'text/javascript'], '/lane.svg': ['lane.svg', 'image/svg+xml'] };
for (const [file, source] of Object.entries({
  'service.mjs': 'service.mjs',
  'whatsapp.mjs': 'whatsapp.mjs',
  'model-controls.mjs': 'model-controls.mjs',
  'schedule.mjs': 'schedule.mjs',
  'materials.mjs': 'materials.mjs',
  'conversations.mjs': 'conversations.mjs',
  'fflate.mjs': '../node_modules/fflate/esm/browser.js',
  'pdf.mjs': '../node_modules/pdfjs-dist/build/pdf.min.mjs',
  'pdf.worker.mjs': '../node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
})) FILES['/' + file] = [source, 'text/javascript'];
for (const part of ['cyrillic', 'cyrillic-ext', 'latin']) FILES[`/onest-${part}.woff2`] = [`onest-${part}.woff2`, 'font/woff2'];
const GUARD = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
};

// Команды Hermes приходят с этим ключом. Прочитать его может только тот, под кем запущена программа.
const KEY_FILE = path.join(store.DIR, 'cli.key');
if (!existsSync(KEY_FILE)) writeFileSync(KEY_FILE, randomBytes(32).toString('base64url'), { mode: 0o600 });
const CLI_KEY = Buffer.from(readFileSync(KEY_FILE, 'utf8').trim());
if (!CLI_KEY.length) throw new Error('Пустой ключ CLI. Проверьте права и файл cli.key.');
const isCli = (key) => { const given = Buffer.from(String(key || '')); return given.length === CLI_KEY.length && timingSafeEqual(given, CLI_KEY); };
let ready = false, problem = 'Запускаюсь…';

class UserError extends Error {}

function changeVoiceKey(key) {
  if (groqCheck.pending || core.busy() || hasPending() || whatsapp.hasPending()) throw new UserError('Дождитесь завершения текущего ответа.');
  const prev=secrets.groq;
  if (key) secrets.groq=key;
  else delete secrets.groq;
  try { saveSecrets(); }
  catch {
    if (prev) secrets.groq=prev;
    else delete secrets.groq;
    throw new UserError('Не удалось сохранить настройку Groq.');
  }
  groqCheck.status='';
}

// Тяжёлую часть страницы пересобираем, только когда в базе что-то поменялось.
let cached = { version: -1 };
const cleanFeed = (items) => items.map(m => ({
  ...m, changes: m.changes?.map(({ audience, ...change }) => change),
}));
async function saved() {
  const version = store.version();
  if (cached.version === version && cached.mode === state.mode) return cached.data;
  const test = await clients.get(TEST);
  const data = {
    testUsage:test ? await store.chatUsage('client',TEST) : null,
    version, badges: await store.badges(), users: await users.list(), catalog: new Map(), feeds: new Map(),
    // Новое значение и после перезапуска, когда числовая версия снова начинается с нуля.
    chatVersion: randomBytes(12).toString('base64url'),
    test: test ? (await messages.recent(TEST, 60)).map((m) => ({ ...m, content: core.showPhones(test, m.content) })) : [],
  };
  cached = { version, mode: state.mode, data };
  return data;
}
const siteUrl = (tail = '') => (state.domain ? `https://${state.domain}` : `http://localhost:${PORT}`) + tail;

// Общая сводка Hermes не содержит переписку. Для неё есть отдельный запрос review.
async function view(me, requestedChat, knownHistory) {
  const { version, badges, test, testUsage, users: staff, catalog, feeds, chatVersion } = await saved();
  const common = { ready, me, version, badges, shop: store.shopName(), currency: currency(), stages: stages.all(), mode: state.mode, asks: asks().length };
  if (me.role === 'manager') return common;
  // Список доступных диалогов и выбранный диалог проверяются раздельно для каждого владельца.
  let chatId = 'main', chats;
  if (me.role === 'owner') {
    if (!catalog.has(me.id)) catalog.set(me.id, await store.trainingChats.list(me.id));
    chats = catalog.get(me.id);
    chatId = chats.find(c => c.id === requestedChat)?.id ?? 'main';
  }
  // При опросе открытой вкладки не отправляем повторно десятки длинных документов.
  const chatRevision = chats && `${chatVersion}.${me.id}.${chatId}`;
  const same = chatRevision && chatRevision === knownHistory;
  if (!same && !feeds.has(chatId)) {
    if (feeds.size >= 4) feeds.delete(feeds.keys().next().value);
    const rows=cleanFeed(await store.feed.recent(80,true,null,chatId));
    if (core.retrySource(rows)) rows.at(-1).retryable=true;
    feeds.set(chatId,{rows,usage:await store.chatUsage('lesson',chatId)});
  }
  const feed = same ? undefined : feeds.get(chatId)?.rows;
  const showWhatsApp=me.role==='owner' && state.mode==='hiring';
  return {
    ...(chats ? { chats: same ? undefined : chats, chatId, chatRevision } : {}),
    ...common, kinds: { ...ALL_KINDS, ...store.M().kinds }, modes: Object.fromEntries(Object.entries(MODES).map(([id, m]) => [id, m.title])),
    whatsapp:showWhatsApp?whatsapp.ownerSettings():undefined, hermesReview:state.hermesReview===true,
    sources:state.sources.map(s=>({ ...s,link:advertLink(s.code,bot.username),linkUk:state.mode==='hiring'?advertLink(s.code,bot.username,'uk'):'',
      ...(showWhatsApp?{wa:advertLink(s.code,'','ru',true),waUk:advertLink(s.code,'','uk',true)}:{}) })),
    rules: rules.all(), own: Object.keys(store.M().kinds), test, feed: me.role === 'tool' ? feed.filter((m) => !m.client && !m.personal) : feed,
    users: staff, roles: auth.ROLES, spent: state.spent || 0, hasKey:hasKey(defaultModel()), site: siteUrl(),
    lessonUsage:me.role==='owner' ? feeds.get(chatId)?.usage : undefined,
    testUsage:me.role==='owner' ? testUsage : undefined,
    llmUsage:me.role==='owner' ? state.llmUsage : undefined,
    models,efforts,providers,model:defaultModel().id,effort:defaultModel().effort,
    hasGroq:validGroqKey(secrets.groq),
    groqNeedsKey:me.role==='owner' && !!secrets.groq && !validGroqKey(secrets.groq),
    groqStatus:me.role==='owner' && validGroqKey(secrets.groq) ? groqCheck.status : undefined,
    hasDeepseek:!!secrets.deepseek,hasOpen:!!secrets.openuncensored,openVerified:openCheck.available,
    settings: { remind: state.remind, nudges: state.nudges, dayFrom: state.dayFrom, dayTo: state.dayTo, zone: state.zone, currency: state.currency, photos: state.photos },
    service: { ...serviceState(), callbacks: state.mode==='hiring' ? (await store.callbacks.due()).length : 0 }, db: store.dbStatus(), bot: { ...bot, saved: Boolean(secrets.telegram) },
    owner: state.owner?.name || (state.owner ? 'подключён' : ''),
    link: bot.username ? `https://t.me/${bot.username}?start=${state.linkCode}` : '',
  };
}

const need = (value, message, max = 3000) => {
  const text = String(value ?? '').trim();
  if (!text) throw new UserError(message);
  return text.slice(0, max);
};
const number = (value, min, max, message) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new UserError(message);
  return n;
};
async function person(id) {
  const client = await clients.get(need(id, t`Не указан клиент.`, 64));
  if (!client) throw new UserError(t`Такого клиента нет.`);
  return client;
}

const stageOf = (id) => {
  const stage = stages.get(String(id));
  if (!stage) throw new UserError('Такого этапа нет.');
  return stage;
};
async function leadOf(id) {
  const lead = await leads.get(Number(id) || 0);
  if (!lead) throw new UserError(t`Такой заявки нет.`);
  return lead;
}

// Каждое действие может вернуть result, остальное страница берёт из общего состояния. me — кто его выполняет.
const setup = {
  desk,
  async key({ key }) {
    const clean = need(key, 'Вставьте ключ.');
    if (!/^[\x21-\x7e]+$/.test(clean)) throw new UserError('В ключе лишние символы. Скопируйте его ещё раз.');
    if (clean.startsWith('gsk_')) throw new UserError('Для ключа Groq есть отдельное поле «Голосовые» в настройках.');
    if (clean.startsWith('ou-')) throw new UserError('Этот ключ нужно вводить в разделе OpenUncensored.');
    await checkKey(clean);
    secrets.deepseek = clean;
    store.keepOut('deepseek', false);
  },
  async token({ token }) {
    const clean = need(token, 'Вставьте токен.');
    if (!/^\d+:[\w-]+$/.test(clean)) throw new UserError('Токен выглядит так: 123456789:ABC… Скопируйте его из @BotFather целиком.');
    await connect(clean).catch((err) => { throw new UserError(err.message); });
  },
  // both: данные есть и здесь, и в Supabase. Ничего не тронуто, нужен второй запрос с theirs: true.
  async database({ url, password, theirs, check }) {
    const result = await store.connectRemote(need(url, 'Вставьте строку подключения.'), String(password ?? ''), theirs === true, check === true);
    if (['copied', 'found'].includes(result)) auth.forget();
    return result;
  },
  databaseAccess: () => store.accessSql(),
  async databaseJoin({ project, region, host, theirs, check }) {
    const result = await store.joinProject(need(project, 'Нужен код проекта Supabase.', 40), String(region ?? '').trim(), String(host ?? '').trim(), theirs === true, check === true);
    if (['copied', 'found'].includes(result)) auth.forget();
    return result;
  },

  async teach({ text = '', material, image, retry }, me) {
    if (!hasKey()) throw new ModelError('nokey');
    if (retry!==undefined) {
      if (me.role!=='owner' || text!=='' || material!==undefined || image!==undefined || !Number.isSafeInteger(retry) || retry<1)
        throw new UserError('Повтор доступен владельцу из последней ошибки чата.');
      return core.retryLesson(retry);
    }
    if (String(text).length > 20000) throw new UserError('Отправьте текст частями до 20 000 символов.');
    if (image !== undefined) {
      if (me.role !== 'owner') throw new UserError('Фото в обучении доступны только владельцу.');
      if (!currentModel().vision) throw new UserError('Для фото выберите DeepSeek. Остальные модели принимают только текст.');
      lessonPhoto(image);
      return core.reviewMaterial(String(text ?? '').trim(), 'web', image);
    }
    const words = need(text, 'Напишите, что запомнить.', 20000);
    if (material === true) return core.reviewMaterial(words);
    await core.ownerMessage(words, 'web', me.role === 'tool');
  },
  async decide({ id, ok, edits }, me) { await core.decide(id, ok === true, 'web', me.role === 'owner' ? edits : undefined); },
  async fix({ id, text }) {
    const wrong = await messages.get(Number(id) || 0);
    if (!wrong?.client.startsWith('test-')) throw new UserError('Исправить можно ответ из проверки.');
    await core.fixAnswer(wrong.id, need(text, 'Напишите, как надо.'), 'web');
  },
  async test({ text }) { if (!hasKey()) throw new ModelError('nokey'); await core.clientMessage(TEST, need(text, 'Напишите сообщение.')); },
  async resetTest() { await clients.remove(TEST); },
  async removeDemo() { await rules.removeDemo(); await store.demo.clear(); },

  numbers: ({ days }) => store.numbers(number(days ?? 30, 1, 366, 'Период: от 1 до 366 дней.')),
  // Доска без слов людей: только номера, этапы, оценка и суммы
  async boardNumbers() {
    const {totals,leads}=await store.candidateBoard();
    return {totals,leads:leads.filter(l=>!l.pending).map(({id,status,amount,at,verdict})=>({id,status,amount,at,verdict}))};
  },
  async mode({ mode }) {
    if (!Object.hasOwn(MODES, mode)) throw new UserError('Режим: hiring (набор сотрудников) или sales (продажи).');
    if (core.busy() || hasPending() || whatsapp.hasPending()) throw new UserError('Дождитесь завершения текущего ответа.');
    if (mode !== state.mode) { await store.setMode(mode); core.modeChanged(); }
  },
  // У каждого объявления своя метка: видно, откуда приходят люди.
  async sourceAdd({ name }) {
    const clean = need(name, 'Где будет объявление?', 40);
    if (state.sources.length >= 50) throw new UserError('Уже 50 ссылок. Удалите лишние.');
    if (state.sources.some((s) => s.name.toLowerCase() === clean.toLowerCase())) throw new UserError('Такая ссылка уже есть.');
    state.sources = [...state.sources, { code: `s_${randomBytes(5).toString('hex')}`, name: clean }];
    await save();
  },
  async sourceRemove({ code }) { state.sources = state.sources.filter((s) => s.code !== code); await save(); },
  async stageAdd({ name, kind }) {
    if (!['open', 'won', 'lost'].includes(kind)) throw new UserError('Вид этапа: open (в работе), won (деньги получены или вышел на линию) или lost (отказ).');
    if (stages.all().length >= 10) throw new UserError('Больше десяти этапов не поместится.');
    await stages.add(need(name, 'Как назвать этап?', 30), kind);
  },
  async stageRename({ id, name }) { await stages.rename(stageOf(id).id, need(name, 'Как назвать этап?', 30)); },
  async stageRemove({ id }) {
    const stage = stageOf(id);
    if (stages.isBasic(stage.id)) throw new UserError('Этот этап нужен для отчёта. Его можно только переименовать.');
    if ((await leads.totals()).some((t) => t.status === stage.id)) throw new UserError(t`Сначала перенесите заявки с этого этапа.`);
    await stages.remove(stage.id);
  },

  async invite({ name, role }) { return siteUrl(await auth.invite(need(name, 'Как зовут сотрудника?', 60), String(role))); },
  async resetPassword({ id }) { return siteUrl(await auth.reset(Number(id) || 0)); },
  async removeUser({ id }, me) {
    if (me.id && Number(id) === me.id) throw new UserError('Себя удалить нельзя.');
    await auth.removeUser(Number(id) || 0);
  },
  async domain({ domain }) {
    const clean = String(domain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (clean && !isIPv4(clean) && !/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(clean)) throw new UserError('Укажите доменное имя или IPv4 без порта.');
    state.domain = clean;
    await save();
  },
  // План напоминаний: [{ hours, about }], часы — от последнего сообщения человека
  async plan({ on, steps }) {
    const clean = steps === undefined ? state.nudges : cleanSteps(steps);
    if (on !== false && (!clean.length || (Array.isArray(steps) && clean.length !== steps.length))) throw new UserError(`Напоминаний может быть от 1 до ${PLAN_MAX}, каждое — в своё время: от 1 часа до 30 дней.`);
    await core.setPlan({ on: on !== false, steps: clean });
  },
  async settings(body) {
    const value = { ...state, ...body };
    const next = {
      photos: value.photos === true,
      dayFrom: number(value.dayFrom, 0, 23, 'Начало дня: от 0 до 23.'), dayTo: number(value.dayTo, 1, 24, 'Конец дня: от 1 до 24.'),
      currency: String(value.currency ?? '').trim().slice(0, 8),
    };
    if (next.dayFrom >= next.dayTo) throw new UserError('Начало дня должно быть раньше конца.');
    try { store.useZone(String(value.zone)); } catch { throw new UserError('Часовой пояс выглядит так: Europe/Warsaw.'); }
    Object.assign(state, next);
    await save();
  },
};

const work = {
  clients: async ({ search, only, limit }) => {
    const list=await clients.list(String(search ?? '').slice(0, 100), String(only ?? ''), number(limit ?? 100, 1, 100000, 'Сколько людей показать?'));
    return {...list, people:list.people.map(c=>({...c,business:Boolean(c.business)}))};
  },
  async client({ id }) { return core.card((await person(id)).id); },
  async say({ id, text }, me) {
    const client = await person(id), words = need(text, 'Напишите сообщение.', 20000), open = await questions.open(client.id);
    const problem = await core.ownerSays(client.id, words, 'web', me.name);
    if (problem) throw new UserError(problem);
    if (open.length && me.role === 'owner' && !client.id.startsWith('demo-') && !isWork(client.id)) core.learnLater(open.at(-1), words); // учить бота может только владелец
    return core.card(client.id);
  },
  async take({ id }) { await core.takeOver((await person(id)).id); return core.card(String(id)); },
  async free({ id }) { await core.release((await person(id)).id); await released(String(id)); return core.card(String(id)); },
  async remindNow({ id }) {
    const client = await person(id);
    if (client.silent) throw new UserError(t`Клиент просил ему не писать.`);
    if (client.id.startsWith('demo-')) throw new UserError(t`Это выдуманный клиент, писать ему некуда.`);
    await core.remindNow(client.id).catch(() => { throw new UserError('Напоминание пока не ушло. Проверьте статус в чате.'); });
    return core.card(client.id);
  },
  async remindCancel({ id }) { await core.cancelReminder(number(id, 1, 2 ** 31 - 1, 'Нет такого напоминания.')); },
  async board() { return store.candidateBoard(); },
};

const owner = {
  async resolveErasure({id,question,confirmed},me) {
    const client=await person(id);
    if (confirmed!==true || !isWork(client.id)) throw new UserError('Подтвердите, что запрос выполнен по процедуре компании.');
    const task=number(question,1,Number.MAX_SAFE_INTEGER,'Сначала выберите запрос.');
    if (!await questions.resolveErasure(task,client.id,me.id)) throw new UserError('Запрос уже закрыт или недоступен.');
    return core.card(client.id);
  },
  openKey({key}) {
    const clean=need(key,'Вставьте ключ OpenUncensored.');
    if (!/^ou-[a-zA-Z0-9_.~-]{10,490}$/.test(clean)) throw new UserError('Проверьте ключ OpenUncensored. Он начинается с ou-.');
    secrets.openuncensored=clean;
    saveSecrets();
    Object.assign(openCheck,{at:0,available:false,model:''});
  },
  forgetOpenKey() {
    delete secrets.openuncensored;
    saveSecrets();
    Object.assign(openCheck,{at:0,available:false,model:''});
  },
  groqKey({key}) {
    if (typeof key!=='string' || !validGroqKey(key.trim())) throw new UserError('Проверьте ключ Groq. Он начинается с gsk_.');
    changeVoiceKey(key.trim());
  },
  forgetGroqKey() { changeVoiceKey(); },
  modelSettings({model,effort}) {
    const selected=selectModel({model,effort});
    if (!hasKey(selected)) throw new UserError('Сначала добавьте ключ '+providers[selected.provider]+'.');
    if (core.busy() || hasPending() || whatsapp.hasPending()) throw new UserError('Дождитесь завершения текущего ответа.');
    secrets.llm={model:selected.id,effort:selected.effort};
    saveSecrets();
    Object.assign(core.modelHealth,{failure:0,success:0,code:''});
  },
  async hermesAccess({on}) {
    if (typeof on!=='boolean') throw new UserError('Выберите доступ Hermes.');
    await store.atomic(async()=>{ state.hermesReview=on; await save(); });
  },
  whatsapp:body=>whatsapp.configureWhatsApp(body),
  followUps: () => core.followUps(),
  forgetKey() { delete secrets.deepseek; store.keepOut('deepseek', true); },
  forgetToken: () => disconnect(),
  async forgetDatabase() { await store.disconnectRemote(); auth.forget(); },
  async answer({ id, text }) { await core.ownerAnswer(id, need(text, 'Напишите ответ.', 20000), 'web'); },
  chatNew: (_, me) => store.trainingChats.create(me.id),
  async chatEdit({ id, title, archived, pinned }, me) {
    if (typeof id !== 'string') throw new UserError('Выберите диалог.');
    if ((archived !== undefined && typeof archived !== 'boolean') || (pinned !== undefined && typeof pinned !== 'boolean')) throw new UserError('Неверное действие с чатом.');
    const name = title === undefined ? undefined : need(title, 'Укажите название чата.', 90).replace(/\s+/g, ' ');
    return store.trainingChats.edit(me.id, id, { title: name, archived, pinned });
  },
  chatSearch: ({ query },me) => store.trainingChats.search(me.id,need(query,'Введите текст для поиска.',120)),
  async history({ before }) {
    return cleanFeed(await store.feed.recent(80, true, number(before, 1, Number.MAX_SAFE_INTEGER, 'Нужен номер сообщения.')));
  },
  async ruleAdd({ kind, text }) {
    if (!Object.hasOwn(store.M().kinds, kind)) throw new UserError('Такого раздела нет.');
    await rules.add(kind, need(text, 'Напишите, что запомнить.', 1500));
  },
  async ruleSave({ id, text }) {
    if (!rules.get(id)) throw new UserError('Эту запись уже удалили.');
    await rules.update(Number(id), need(text, 'Запись не может быть пустой. Если она не нужна, удалите её.', 1500));
  },
  async removeRule({ id }) { await rules.remove(Number(id)); },
  async addDemo() { await store.atomic(() => store.demo.fill(state.mode === 'hiring' ? demoDrivers() : demoPeople())); },
  async clearDemo() { await store.demo.clear(); },
};

const both = {
  async leadStage({ id, stage }, me) { await core.setLead((await leadOf(id)).id, stageOf(stage).id, me.name); },
  async leadAmount({ id, amount }) {
    const lead = await leadOf(id), clean = String(amount ?? '').trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
    if (clean && !/^\d{1,10}(\.\d{1,2})?$/.test(clean)) throw new UserError('Сумма — это число, например 98 или 98,50.');
    await leads.update(lead.id, { amount: clean ? Number(clean) : null, manual_amount: true });
  },
};
const ACTIONS = { owner: { ...setup, ...work, ...owner, ...both }, manager: { ...work, ...both },
  tool: { ...setup, ...both, review, knowledge:store.knowledge } };

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...GUARD, ...headers });
  res.end(JSON.stringify(data));
}
async function readJson(req, limit = 200000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > limit) throw new UserError('Слишком длинное сообщение.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') || {};
}

const PHOTO_LENGTH = Math.ceil(VOICE_BYTES / 3) * 4;
function photoType(data) {
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}
function lessonPhoto(url) {
  const prefix = typeof url === 'string' && /^data:(image\/(?:png|jpeg|webp));base64,/.exec(url);
  if (!prefix) throw new UserError('Прикрепите фото в формате PNG, JPEG или WebP.');
  const encoded = url.slice(prefix[0].length);
  if (encoded.length > PHOTO_LENGTH) throw new UserError('Размер фотографии превышает 8 МБ.');
  const data = Buffer.from(encoded, 'base64');
  if (!data.length || data.length > VOICE_BYTES || data.toString('base64') !== encoded || photoType(data) !== prefix[1]) {
    throw new UserError('Не удалось прочитать фото. Проверьте формат и размер файла.');
  }
  return { data, type: prefix[1] };
}

const SHOWN = ['image/jpeg', 'image/png', 'image/webp', 'audio/ogg'];
const cookie = (token, secure, age) => ({ 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}` });

async function route(req, res) {
  const { host, origin } = req.headers, online = Boolean(state.domain) && host === state.domain;
  if (!LOCAL.has(host) && !online) return sendJson(res, 403, { error: 'По этому адресу сайт не открывается.' });
  const page = req.url.split('?')[0];
  if (page===whatsapp.hookPath) {
    if (!ready) return sendJson(res,503,{ready:false});
    return whatsapp.webhook(req,res);
  }
  if (req.method === 'GET' && Object.hasOwn(FILES, page)) {
    const [file, type] = FILES[page];
    const text = await readFile(new URL(`./web/${file}`, import.meta.url));
    res.writeHead(200, { 'Content-Type': type.startsWith('text') ? `${type}; charset=utf-8` : type, ...GUARD, ...(type.startsWith('text') ? {} : { 'Cache-Control': 'max-age=86400' }) });
    return res.end(text);
  }
  const name = page.replace('/api/', '');
  const cli = LOCAL.has(host) && isCli(req.headers['x-seller-key']);
  // При повторном запуске установщик сначала проверяет, чья CRM заняла порт.
  const nonce=req.headers['x-seller-probe'];
  if (req.method==='GET' && LOCAL.has(host) && name==='instance' && /^[0-9a-f]{32}$/.test(nonce || '')) {
    return sendJson(res,200,{ready,proof:createHmac('sha256',CLI_KEY).update('install:'+nonce).digest('hex')});
  }
  if (!page.startsWith('/api/') || (req.method !== 'GET' && req.method !== 'POST')) return sendJson(res, 404, { error: 'Не найдено.' });
  if (req.method === 'POST') {
    if (name !== 'material' && !(req.headers['content-type'] || '').startsWith('application/json')) return sendJson(res, 415, { error: 'Нужен JSON.' });
    // Чужой сайт, открытый в том же браузере, не должен ничего сделать от имени сотрудника.
    if (!cli && origin !== `${online ? 'https' : 'http'}://${host}`) return sendJson(res, 403, { error: 'Запрос пришёл с чужого сайта.' });
  }
  if (!ready) return sendJson(res, 503, { ready, error: problem });

  const token = (req.headers.cookie || '').match(/(?:^|;\s*)sid=([\w-]{20,100})/)?.[1];
  if (req.method === 'POST' && !cli) {
    if (name === 'inviteInfo') return sendJson(res, 200, await auth.inviteInfo((await readJson(req)).token));
    if (name === 'login' || name === 'accept') {
      const body = await readJson(req);
      const address = online ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : 'local';
      const fresh = name === 'login' ? await auth.login(body.login, body.password, address) : await auth.accept(body.token, body.login, body.password);
      return sendJson(res, 200, { ok: true }, cookie(fresh, online, 30 * 86400));
    }
    if (name === 'logout') { await auth.logout(token); return sendJson(res, 200, { ok: true }, cookie('', online, 0)); }
  }
  const me = cli ? { id: 0, name: 'Hermes', role: 'tool' } : await auth.whoIs(token);
  if (!me) return sendJson(res, 401, { error: 'Войдите на сайт.', empty: !(await users.owners()) });
  if (req.method === 'GET' && name === 'lesson-image') {
    if (me.role !== 'owner') return sendJson(res, 403, { error: 'Доступно только владельцу.' });
    const params = new URL(req.url, 'http://local').searchParams;
    const id = number(params.get('m'), 1, Number.MAX_SAFE_INTEGER, 'Нужен номер сообщения.');
    const image = await store.trainingChats.run(me.id, params.get('chat') || 'main', () => store.feed.image(id));
    if (!image) return sendJson(res, 404, { error: 'Фото не найдено.' });
    const { data, type } = lessonPhoto(image);
    res.writeHead(200, { ...GUARD, 'Content-Type': type, 'Cross-Origin-Resource-Policy': 'same-origin' });
    return res.end(data);
  }
  if (req.method==='GET' && name==='whatsapp-qr') {
    if (me.role!=='owner') return sendJson(res,403,{error:'Доступно только владельцу.'});
    const png=whatsapp.qrImage(new URL(req.url,'http://local').searchParams.get('v'));
    if (!png || state.mode!=='hiring') return sendJson(res,404,{error:'QR-код уже обновился.'});
    res.writeHead(200,{...GUARD,'Content-Type':'image/png','Cross-Origin-Resource-Policy':'same-origin'});
    return res.end(png);
  }
  // Вложения отдаём только вошедшим сотрудникам, адрес с токеном наружу не показываем.
  if (req.method === 'POST' && name === 'material') {
    if (me.role !== 'owner') return sendJson(res, 403, { error: 'Распознавание доступно владельцу.' });
    const type = req.headers['content-type']?.split(';')[0];
    const supported = ['audio/wav', 'audio/ogg', 'image/jpeg', 'image/webp', 'image/png'];
    if (!supported.includes(type)) throw new UserError('Неподдерживаемый формат.');
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > VOICE_BYTES) throw new UserError('Размер вложения превышает 8 МБ.');
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    const tag = data.toString('ascii', 0, 4), sub = data.toString('ascii', 8, 12);
    const format = tag === 'RIFF' && sub === 'WAVE' ? 'audio/wav' : tag === 'OggS' ? 'audio/ogg' : photoType(data);
    if (format !== type) throw new UserError('Содержимое файла не соответствует его формату.');
    const model=new URL(req.url,'http://localhost').searchParams.get('model') || undefined;
    const text = await withModel({model},()=>type.startsWith('audio/') ? hear(data, type) : copyOut(data, type));
    return sendJson(res, 200, { text: need(text, 'Не удалось распознать текст.', 20000) });
  }
  if (req.method === 'GET' && name === 'file' && me.role !== 'tool') {
    const query = new URL(req.url, 'http://x').searchParams, message = await messages.get(Number(query.get('m')) || 0);
    const file = message?.files?.[Number(query.get('n')) || 0];
    if (!file) return sendJson(res, 404, { error: 'Не найдено.' });
    const data = isWhatsApp(message.client) ? await whatsapp.downloadWhatsApp(file.id) :
      await download(file.id).catch(() => { throw new UserError('Telegram не отдал файл. Больше 20 МБ он отдаёт только в самом приложении.'); });
    // Чужие документы браузер только скачивает и никогда не открывает как страницу сайта.
    const shown = ['voice', 'photo'].includes(file.kind) && SHOWN.includes(file.mime);
    res.writeHead(200, { ...GUARD, 'Cache-Control': 'private, max-age=600', ...(shown ? { 'Content-Type': file.mime }
      : { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name || 'файл')}` }) });
    return res.end(data);
  }
  if (req.method === 'GET') {
    if (name !== 'state') return sendJson(res, 404, { error: 'Не найдено.' });
    const params = new URL(req.url, 'http://localhost').searchParams;
    const snapshot = await view(me, params.get('chat'), params.get('known'));
    // Проверка сессии и прав всегда выполняется выше. Сравниваем и живые статусы каналов,
    // которые могут измениться, даже если в базе не было ни одной записи.
    const payload = JSON.stringify(snapshot);
    const etag = '"' + createHash('sha256').update(payload).digest('base64url') + '"';
    const same = req.headers['if-none-match'] === etag;
    res.writeHead(same ? 304 : 200, { ...GUARD, ETag: etag, 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(same ? undefined : payload);
  }

  const allowed = ACTIONS[me.role];
  if (!Object.hasOwn(allowed, name)) return sendJson(res, Object.hasOwn(ACTIONS.owner, name) ? 403 : 404, { error: Object.hasOwn(ACTIONS.owner, name) ? 'Это может только владелец.' : 'Не найдено.' });
  const body = await readJson(req, name === 'teach' && me.role === 'owner' ? PHOTO_LENGTH + 200000 : 200000);
  if (body?.expectedMode && body.expectedMode !== state.mode) throw new UserError('Режим изменился. Обновите страницу.');
  const chat = body.chatId ?? 'main';
  if (typeof chat !== 'string' || chat.length > 64 || (me.role !== 'owner' && chat !== 'main')) throw new UserError('Чат недоступен.');
  const execute = () => allowed[name](body, me);
  const act = me.role==='owner' && ['teach','fix','test'].includes(name) ? ()=>withModel(body,execute) : execute;
  const result = ['teach','decide','fix','history'].includes(name)
    ? await store.trainingChats.run(me.id,chat,act,{ writable: name !== 'history' })
    : await act();
  // Расходы и выбор модели в карточке доступны только владельцу.
  if (me.role==='owner' && Array.isArray(result?.messages) && result.id) {
    result.chatUsage=await store.chatUsage('client',result.id);
  }
  if (me.role!=='owner' && Array.isArray(result?.messages)) {
    result.messages=result.messages.map(({inference,...item})=>item);
  }
  if (cli && ['desk','knowledge','review'].includes(name)) return sendJson(res,200,{mode:state.mode,result});
  if (body.partial === true && ['history','chatSearch'].includes(name)) return sendJson(res, 200, { result });
  if (result === 'found' && !cli) return sendJson(res, 401, { error: 'Войдите под учётной записью из подключённой базы.' });
  const nextChat = name === 'chatNew' ? result : name === 'mode' || (name === 'chatEdit' && body.archived && body.id === chat) ? 'main' : chat;
  return sendJson(res, 200, { ...(await view(me,nextChat)), result });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    const known = err instanceof UserError || err instanceof ModelError || err instanceof store.DbError || err instanceof auth.AuthError || err instanceof SyntaxError;
    if (!known) console.error(err.message);
    if (!res.headersSent) sendJson(res, known ? err.status || 400 : 500, { error: !known ? 'Что-то сломалось. Подробности в журнале программы.' : err instanceof SyntaxError ? 'Запрос не разобрать.' : err.message });
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Сайт бота: http://localhost:${PORT}`));

// Ключи из .env берём только при первом запуске: дальше главнее то, что введено или убрано на странице.
if (!secrets.deepseek && process.env.DEEPSEEK_API_KEY && !secrets.out?.deepseek) { secrets.deepseek = process.env.DEEPSEEK_API_KEY.trim(); saveSecrets(); }
for (let pause = 2000, opened = false; !ready; pause = Math.min(pause * 2, 60000)) {
  try {
    // При ошибке подключения из .env повторяем только перенос. Открывать
    // второй экземпляр PGlite на тех же файлах нельзя даже внутри процесса.
    if (!opened) {
      await store.open({pauseNew:true});
      opened = true;
    }
    if (store.dbStatus().kind === 'local' && process.env.DATABASE_URL && !secrets.out?.database && await store.connectRemote(process.env.DATABASE_URL) === 'both') {
      console.error('база: данные бота есть и здесь, и в базе из DATABASE_URL. Работаю со здешними. Подключите базу в «Настройках», чтобы выбрать.');
    }
    ready = true;
  } catch (err) {
    problem = err instanceof store.DbError ? err.message : 'База данных не открылась.';
    console.error('база:', err.message);
    await new Promise((r) => setTimeout(r, pause));
  }
}
// TELEGRAM_BOT_TOKEN в окружении Hermes принадлежит управляющему боту.
const crmToken = process.env.SELLER_TELEGRAM_BOT_TOKEN ||
  (!(process.env.HERMES_HOME || process.env.TELEGRAM_ALLOWED_USERS) && process.env.TELEGRAM_BOT_TOKEN);
if (!secrets.telegram && crmToken && !secrets.out?.telegram) connect(crmToken.trim()).catch((err) => { bot.error = err.message; });
else resume().then(() => core.sweep()).catch((err) => console.error('после запуска:', err.message)); // сразу отвечаем тем, кому не успели
whatsapp.resumeWhatsApp().catch(()=>console.error('Не удалось запустить WhatsApp.'));

const often = (ms, job) => setInterval(() => job().catch((err) => console.error('по расписанию:', err.message)), ms);
often(Number(process.env.SWEEP_MS || 30000), () => core.sweep());
often(180000, verifyBusiness);
often(180000, whatsapp.checkWhatsApp);
often(30000, whatsapp.replayWhatsApp);
often(86400000, store.inbox.expireReceipts);
often(30000, replay); // то, что не обработалось из-за сбоя
often(60000, () => store.reload()); // записи могли поправить прямо в Supabase

// Новое не берём, начатое доделываем. Чего не успели, лежит в базе и продолжится после запуска.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  server.close();
  stop();
  await whatsapp.stopWhatsApp();
  await Promise.race([core.idle(), new Promise((r) => setTimeout(r, 8000))]);
  await save().catch(() => {});
  await store.close()?.catch(() => {});
  process.exit(0);
});
