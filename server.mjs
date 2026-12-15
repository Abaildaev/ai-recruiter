// ИИ-рекрутёр и ИИ-продавец: запуск, сайт с CRM и команды для Hermes.
// Программа слушает только свой компьютер. В интернет её выводит Caddy: он добавляет https.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const envFile = fileURLToPath(new URL('./.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile); // ключи можно положить в файл .env рядом с программой

const store = await import('./store.mjs');
const { clients, leads, messages, questions, rules, save, saveSecrets, secrets, stages, state, t, users } = store;
const { asks, checkKey, cleanSteps, currency, ModelError, PLAN_MAX } = await import('./brain.mjs');
const { ALL_KINDS, MODES } = await import('./mode.mjs');
const auth = await import('./auth.mjs');
const { demoDrivers, demoPeople } = await import('./demo.mjs');
const core = await import('./core.mjs');
const { bot, connect, disconnect, download, replay, resume, stop } = await import('./telegram.mjs');

const PORT = Number(process.env.PORT || 8770);
const LOCAL = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const TEST = 'test-web';
const FILES = { '/': ['index.html', 'text/html'], '/app.css': ['app.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'], '/words.mjs': ['words.mjs', 'text/javascript'], '/lane.svg': ['lane.svg', 'image/svg+xml'] };
for (const part of ['cyrillic', 'cyrillic-ext', 'latin']) FILES[`/onest-${part}.woff2`] = [`onest-${part}.woff2`, 'font/woff2'];
const GUARD = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
};

// Команды Hermes приходят с этим ключом. Прочитать его может только тот, под кем запущена программа.
const KEY_FILE = path.join(store.DIR, 'cli.key');
if (!existsSync(KEY_FILE)) writeFileSync(KEY_FILE, randomBytes(32).toString('base64url'), { mode: 0o600 });
const CLI_KEY = Buffer.from(readFileSync(KEY_FILE, 'utf8').trim());
const isCli = (key) => { const given = Buffer.from(String(key || '')); return given.length === CLI_KEY.length && timingSafeEqual(given, CLI_KEY); };
let ready = false, problem = 'Запускаюсь…';

class UserError extends Error {}

// Тяжёлую часть страницы пересобираем, только когда в базе что-то поменялось.
let cached = { version: -1 };
async function saved() {
  const version = store.version();
  if (cached.version === version) return cached.data;
  const test = await clients.get(TEST);
  const data = {
    version, badges: await store.badges(), feed: await store.feed.recent(80), users: await users.list(),
    test: test ? (await messages.recent(TEST, 60)).map((m) => ({ ...m, content: core.showPhones(test, m.content) })) : [],
  };
  cached = { version, data };
  return data;
}
const siteUrl = (tail = '') => (state.domain ? `https://${state.domain}` : `http://localhost:${PORT}`) + tail;

// Менеджер получает только то, что нужно для заявок и чатов. Hermes — всё про настройку, но без слов клиентов и кандидатов.
async function view(me) {
  const { version, badges, feed, test, users: staff } = await saved();
  const common = { ready, me, version, badges, shop: state.shop, currency: currency(), stages: stages.all(), mode: state.mode, asks: asks().length };
  if (me.role === 'manager') return common;
  return {
    ...common, kinds: { ...ALL_KINDS, ...store.M().kinds }, modes: Object.fromEntries(Object.entries(MODES).map(([id, m]) => [id, m.title])), sources: state.sources.map((s) => ({ ...s, link: bot.username ? `https://t.me/${bot.username}?start=${s.code}` : '' })), rules: rules.all(), own: Object.keys(store.M().kinds), test, feed: me.role === 'tool' ? feed.filter((m) => !m.client && !m.personal) : feed,
    users: staff, roles: auth.ROLES, spent: state.spent || 0, hasKey: Boolean(secrets.deepseek), site: siteUrl(),
    settings: { remind: state.remind, nudges: state.nudges, dayFrom: state.dayFrom, dayTo: state.dayTo, zone: state.zone, currency: state.currency, photos: state.photos },
    db: store.dbStatus(), bot: { ...bot, saved: Boolean(secrets.telegram) },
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
  async key({ key }) {
    const clean = need(key, 'Вставьте ключ.');
    if (!/^[\x21-\x7e]+$/.test(clean)) throw new UserError('В ключе лишние символы. Скопируйте его ещё раз.');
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
  async database({ url, password, theirs }) { const result = await store.connectRemote(need(url, 'Вставьте строку подключения.'), String(password ?? ''), theirs === true); auth.forget(); return result; },
  databaseAccess: () => store.accessSql(),
  async databaseJoin({ project, region, host, theirs }) { const result = await store.joinProject(need(project, 'Нужен код проекта Supabase.', 40), String(region ?? '').trim(), String(host ?? '').trim(), theirs === true); auth.forget(); return result; },

  async teach({ text }, me) { await core.ownerMessage(need(text, 'Напишите, что запомнить.', 20000), 'web', me.role === 'tool'); },
  async decide({ id, ok }) { await core.decide(id, ok === true, 'web'); },
  async fix({ id, text }) {
    const wrong = await messages.get(Number(id) || 0);
    if (!wrong?.client.startsWith('test-')) throw new UserError('Исправить можно ответ из проверки.');
    await core.fixAnswer(wrong.id, need(text, 'Напишите, как надо.'), 'web');
  },
  async test({ text }) { await core.clientMessage(TEST, need(text, 'Напишите сообщение.')); },
  async resetTest() { await clients.remove(TEST); },
  async removeDemo() { await rules.removeDemo(); await store.demo.clear(); },

  numbers: ({ days }) => store.numbers(number(days ?? 30, 1, 366, 'Период: от 1 до 366 дней.')),
  // Доска без слов людей: только номера, этапы, оценка и суммы
  async boardNumbers() { return { totals: await leads.totals(), leads: (await leads.list()).map(({ id, status, amount, at, verdict }) => ({ id, status, amount, at, verdict })) }; },
  async mode({ mode }) {
    if (!Object.hasOwn(MODES, mode)) throw new UserError('Режим: hiring (набор сотрудников) или sales (продажи).');
    await store.setMode(mode);
  },
  // У каждого объявления своя ссылка на бота: видно, откуда приходят люди.
  async sourceAdd({ name }) {
    const clean = need(name, 'Где будет объявление?', 40);
    if (state.sources.length >= 50) throw new UserError('Уже 50 ссылок. Удалите лишние.');
    if (state.sources.some((s) => s.name.toLowerCase() === clean.toLowerCase())) throw new UserError('Такая ссылка уже есть.');
    state.sources = [...state.sources, { code: `s_${randomBytes(5).toString('hex')}`, name: clean }];
    await save();
  },
  async sourceRemove({ code }) { state.sources = state.sources.filter((s) => s.code !== code); await save(); },
  async stageAdd({ name, kind }) {
    if (!['open', 'won', 'lost'].includes(kind)) throw new UserError('Вид этапа: open (в работе), won (деньги получены или вышел на работу) или lost (отказ).');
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
    if (clean && !/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(clean)) throw new UserError('Адрес выглядит так: crm.example.com.');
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
    try { store.useZone(String(value.zone)); } catch { throw new UserError('Часовой пояс выглядит так: Asia/Bishkek.'); }
    Object.assign(state, next);
    await save();
  },
};

const work = {
  clients: ({ search }) => clients.list(String(search ?? '').slice(0, 100)),
  async client({ id }) { return core.card((await person(id)).id); },
  async say({ id, text }, me) {
    const client = await person(id), words = need(text, 'Напишите сообщение.'), open = await questions.open(client.id);
    const problem = await core.ownerSays(client.id, words, 'web', me.name);
    if (problem) throw new UserError(problem);
    if (open.length && me.role === 'owner' && !client.id.startsWith('demo-')) core.learnLater(open.at(-1), words); // учить бота может только владелец
    return core.card(client.id);
  },
  async take({ id }) { await core.takeOver((await person(id)).id); return core.card(String(id)); },
  async free({ id }) { await core.release((await person(id)).id); return core.card(String(id)); },
  async remindNow({ id }) {
    const client = await person(id);
    if (client.silent) throw new UserError(t`Клиент просил ему не писать.`);
    if (client.id.startsWith('demo-')) throw new UserError(t`Это выдуманный клиент, писать ему некуда.`);
    await core.remindNow(client.id).catch(() => { throw new UserError('Напоминание пока не ушло. Бот попробует отправить его ещё раз сам.'); });
    return core.card(client.id);
  },
  async remindCancel({ id }) { await core.cancelReminder(number(id, 1, 2 ** 31 - 1, 'Нет такого напоминания.')); },
  followUps: () => core.followUps(),
  async board() { return { totals: await leads.totals(), leads: await leads.list() }; },
};

const owner = {
  forgetKey() { delete secrets.deepseek; store.keepOut('deepseek', true); },
  forgetToken: () => disconnect(),
  async forgetDatabase() { await store.disconnectRemote(); auth.forget(); },
  async answer({ id, text }) { await core.ownerAnswer(id, need(text, 'Напишите ответ.'), 'web'); },
  async ruleAdd({ kind, text }) {
    if (!Object.hasOwn(ALL_KINDS, kind)) throw new UserError('Такого раздела нет.');
    await rules.add(kind, need(text, 'Напишите, что запомнить.', 1500));
  },
  async ruleSave({ id, text }) {
    if (!rules.get(id)) throw new UserError('Эту запись уже удалили.');
    await rules.update(Number(id), need(text, 'Запись не может быть пустой. Если она не нужна, удалите её.', 1500));
  },
  async removeRule({ id }) { await rules.remove(Number(id)); },
  async addDemo() { await store.demo.fill(state.mode === 'hiring' ? demoDrivers() : demoPeople()); },
  async clearDemo() { await store.demo.clear(); },
};

const both = {
  async leadStage({ id, stage }, me) { await core.setLead((await leadOf(id)).id, stageOf(stage).id, me.name); },
  async leadAmount({ id, amount }) {
    const lead = await leadOf(id), clean = String(amount ?? '').trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
    if (clean && !/^\d{1,10}(\.\d{1,2})?$/.test(clean)) throw new UserError('Сумма — это число, например 98 или 98,50.');
    await leads.update(lead.id, { amount: clean ? Number(clean) : null });
  },
};
const ACTIONS = { owner: { ...setup, ...work, ...owner, ...both }, manager: { ...work, ...both }, tool: { ...setup, ...both } };

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...GUARD, ...headers });
  res.end(JSON.stringify(data));
}
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 200000) throw new UserError('Слишком длинное сообщение.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') || {};
}

const SHOWN = ['image/jpeg', 'image/png', 'image/webp', 'audio/ogg'];
const cookie = (token, secure, age) => ({ 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}` });

async function route(req, res) {
  const { host, origin } = req.headers, online = Boolean(state.domain) && host === state.domain;
  if (!LOCAL.has(host) && !online) return sendJson(res, 403, { error: 'По этому адресу сайт не открывается.' });
  const page = req.url.split('?')[0];
  if (req.method === 'GET' && Object.hasOwn(FILES, page)) {
    const [file, type] = FILES[page];
    const text = await readFile(new URL(`./web/${file}`, import.meta.url));
    res.writeHead(200, { 'Content-Type': type.startsWith('text') ? `${type}; charset=utf-8` : type, ...GUARD, ...(type.startsWith('text') ? {} : { 'Cache-Control': 'max-age=86400' }) });
    return res.end(text);
  }
  const name = page.replace('/api/', '');
  const cli = isCli(req.headers['x-seller-key']);
  if (!page.startsWith('/api/') || (req.method !== 'GET' && req.method !== 'POST')) return sendJson(res, 404, { error: 'Не найдено.' });
  if (req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return sendJson(res, 415, { error: 'Нужен JSON.' });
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
  // Голосовые и фото лежат в Telegram. Отдаём их только вошедшим сотрудникам, адрес с токеном наружу не показываем.
  if (req.method === 'GET' && name === 'file' && me.role !== 'tool') {
    const query = new URL(req.url, 'http://x').searchParams, message = await messages.get(Number(query.get('m')) || 0);
    const file = message?.files?.[Number(query.get('n')) || 0];
    if (!file) return sendJson(res, 404, { error: 'Не найдено.' });
    const data = await download(file.id).catch(() => { throw new UserError('Telegram не отдал файл. Больше 20 МБ он отдаёт только в самом приложении.'); });
    // Чужие документы браузер только скачивает и никогда не открывает как страницу сайта.
    const shown = ['voice', 'photo'].includes(file.kind) && SHOWN.includes(file.mime);
    res.writeHead(200, { ...GUARD, 'Cache-Control': 'private, max-age=600', ...(shown ? { 'Content-Type': file.mime }
      : { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name || 'файл')}` }) });
    return res.end(data);
  }
  if (req.method === 'GET') return name === 'state' ? sendJson(res, 200, await view(me)) : sendJson(res, 404, { error: 'Не найдено.' });

  const allowed = ACTIONS[me.role];
  if (!Object.hasOwn(allowed, name)) return sendJson(res, Object.hasOwn(ACTIONS.owner, name) ? 403 : 404, { error: Object.hasOwn(ACTIONS.owner, name) ? 'Это может только владелец.' : 'Не найдено.' });
  const result = await allowed[name](await readJson(req), me);
  return sendJson(res, 200, { ...(await view(me)), result });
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
for (let pause = 2000; !ready; pause = Math.min(pause * 2, 60000)) {
  try {
    await store.open();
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
if (!secrets.telegram && process.env.TELEGRAM_BOT_TOKEN && !secrets.out?.telegram) connect(process.env.TELEGRAM_BOT_TOKEN.trim()).catch((err) => { bot.error = err.message; });
else resume().then(() => core.sweep()).catch((err) => console.error('после запуска:', err.message)); // сразу отвечаем тем, кому не успели

const often = (ms, job) => setInterval(() => job().catch((err) => console.error('по расписанию:', err.message)), ms);
often(Number(process.env.SWEEP_MS || 30000), () => core.sweep());
often(30000, replay); // то, что не обработалось из-за сбоя
often(60000, () => store.reload()); // записи могли поправить прямо в Supabase

// Новое не берём, начатое доделываем. Чего не успели, лежит в базе и продолжится после запуска.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  server.close();
  stop();
  await Promise.race([core.idle(), new Promise((r) => setTimeout(r, 8000))]);
  await save().catch(() => {});
  await store.close()?.catch(() => {});
  process.exit(0);
});
