#!/usr/bin/env node
// Команды настройки бота. Ими пользуется Hermes: владелец говорит голосом, Hermes вызывает нужную команду.
// Переписки, имён и телефонов здесь нет намеренно: у Hermes есть доступ к серверу, и слова посторонних людей не должны до него доходить.
// Сервер по этому ключу отдаёт только цифры, номера анкет и заявок. Остальное владелец видит на сайте и в самом боте.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { after, tagged } from './web/words.mjs';

const URL_ = `http://localhost:${process.env.PORT || 8770}`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [command = 'help', ...args] = process.argv.slice(2);
const text = args.join(' ').trim();
const rest = args.slice(1).join(' ').trim();

const HELP = `Бот умеет набирать сотрудников (hiring) и продавать (sales). Слово «клиент» ниже значит и кандидата, «заявка» — и анкету.

Команды:
  mode hiring|sales           чем занимается бот
  status                      всё ли работает
  secrets                     ввести ключи скрытно (только в терминале сервера, не в чате)
  link                        ссылка, чтобы стать владельцем в Telegram

  teach "текст"               научить: покажет, что понял, и номер предложения
  yes НОМЕР / no НОМЕР        запомнить или отменить предложение
  rules                       что бот знает: вакансии, вопросы анкеты, условия или товары
  remove-demo                 убрать выдуманный пример
  ask "текст"                 написать боту как клиент (проверка)
  ask-reset                   начать проверку заново
  fix НОМЕР "как надо"        исправить ответ из проверки

  numbers [ДНЕЙ]              клиенты, конверсия, откуда приходят (обычно 7, 30 или 90 дней)
  board                       заявки по этапам: номера, оценка или сумма
  move НОМЕР "ЭТАП"           перенести заявку, например: move 15 "Оплачена"
  amount НОМЕР СУММА          указать сумму заявки (для продаж)
  sources                     ссылки на бота для объявлений
  source-add "ГДЕ"            новая ссылка, например: source-add "Группа водителей"
  source-remove "ГДЕ"         удалить ссылку
  stages                      этапы заявок
  stage-add "ИМЯ" ВИД         новый этап. ВИД: open (в работе), won (оплачено или вышел на работу), lost (отказ)
  stage-rename "БЫЛО" "СТАЛО" переименовать этап
  stage-remove "ИМЯ"          удалить пустой этап

  users                       кто может войти на сайт
  invite owner|manager "ИМЯ"  одноразовая ссылка, чтобы создать вход на сайт
  reset НОМЕР                 ссылка для нового пароля
  user-remove НОМЕР           закрыть сотруднику доступ

  remind on 3 24 72|off           напоминать тем, кто замолчал: через 3 часа, сутки и трое суток
  photos on|off               смотреть ли боту присланные фото (они уходят в DeepSeek)
  zone Asia/Bishkek           часовой пояс
  currency "сом"              валюта (если не указать, берётся из цен)
  domain crm.example.com      адрес сайта в интернете

  supabase-sql                команда, которую нужно выполнить в Supabase
  supabase-join КОД [РЕГИОН]  подключить проект после этого; --theirs: взять данные, которые уже лежат в той базе
  service                     автозапуск на Linux-сервере`;

class Stop extends Error {}
let mode = 'hiring'; // узнаём из ответа программы
const hiring = () => mode === 'hiring', t = tagged(() => mode);
function key() {
  try { return readFileSync(path.join(process.env.SELLER_DATA || path.join(HERE, 'data'), 'cli.key'), 'utf8').trim(); } catch { throw new Stop('Программа ещё ни разу не запускалась, или команда запущена под другим пользователем.'); }
}
async function request(action, body) {
  const headers = { 'Content-Type': 'application/json', 'x-seller-key': key() };
  let res;
  try {
    res = await fetch(`${URL_}/api/${action}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  } catch { throw new Stop('Программа не запущена. Запустите: node server.mjs'); }
  const data = await res.json();
  if (!res.ok) throw new Stop(data.error);
  if (data.mode) mode = data.mode;
  return data;
}
const must = (value, message) => { if (!value) throw new Stop(message); return value; };
const newest = (data, before) => data.feed.filter((m) => m.author === 'bot' && m.id > before);
async function withFeed(action, body) {
  const before = (await request('state')).feed.at(-1)?.id || 0;
  const items = newest(await request(action, body), before);
  return items.map((m) => (m.proposal && m.waiting ? `${m.text}\n[предложение ${m.proposal}: yes ${m.proposal} или no ${m.proposal}]` : m.text)).join('\n\n') || 'Готово.';
}

function hidden(label) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY) { reject(new Stop('Ключи вводятся только вручную, в терминале сервера.')); return; }
    process.stdout.write(`${label}: `);
    let value = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const onData = (part) => {
      for (const ch of part) {
        if (ch === '\u0003') { input.setRawMode(false); process.stdout.write('\n'); process.exit(1); }
        if (ch === '\r' || ch === '\n') {
          input.off('data', onData);
          input.setRawMode(false);
          input.pause();
          process.stdout.write('\n');
          resolve(value.trim());
          return;
        }
        if (ch === '\u007f') value = value.slice(0, -1); else if (ch >= ' ') value += ch;
      }
    };
    input.on('data', onData);
  });
}

const sum = (s, n) => { const value = n.toLocaleString('ru', { maximumFractionDigits: 2 }); return /^[$€£]$/.test(s.currency) ? `${s.currency}${value}` : `${value} ${s.currency}`; };
async function stageBy(name) {
  const { stages } = await request('state'), wanted = must(name, 'Назовите этап.').trim().toLowerCase();
  const found = stages.find((x) => x.name.toLowerCase() === wanted || x.id === wanted);
  return must(found, `Такого этапа нет. Есть: ${stages.map((x) => x.name).join(', ')}.`);
}
const FIT = { yes: 'подходит', check: 'нужно уточнить', no: 'не подходит' };
const LINK = 'Ссылка одноразовая, действует три дня. Отправьте её только этому человеку:';

const BOTH = 'Ничего не изменилось: данные бота есть и здесь, и в этой базе, объединить их нельзя.';
const plan = (s) => s.settings.nudges.map((x) => `${after(x.hours)}${x.about ? ` (${x.about})` : ''}`).join(', ');
const run = {
  help: () => HELP,
  async status() {
    const s = await request('state');
    return [
      `Занимается: ${s.modes[s.mode].toLowerCase()}`, t`Магазин: ${s.shop}`, `DeepSeek: ${s.hasKey ? 'подключён' : 'нужен ключ'}`,
      `Telegram: ${s.bot.username ? `@${s.bot.username}` : 'нужен токен'}${s.bot.error ? ` (${s.bot.error})` : ''}`,
      `Владелец в Telegram: ${s.owner || 'не подключён, см. link'}`, `База: ${s.db.kind === 'supabase' ? `Supabase, ${s.db.host}` : 'на этом компьютере'}`,
      `Записей: ${s.rules.length}${s.rules.some((r) => r.demo) ? ' (есть выдуманный пример)' : ''}. ${t`Клиентов: ${s.badges.clients}. Новых заявок: ${s.badges.fresh}`}. Ждут ответа: ${s.badges.waiting}`,
      `Сайт: ${s.site}${s.users.some((u) => u.active) ? '' : ' (входа ещё нет, см. invite)'}. Время: ${s.settings.zone}.${hiring() ? '' : ` Валюта: ${s.currency}`}`,
      `Напоминания: ${s.settings.remind ? plan(s) : 'выключены'}. DeepSeek потратил ≈ $${s.spent.toFixed(4)}`,
    ].join('\n');
  },
  async mode() {
    const s = await request('mode', { mode: must(text, 'Напишите hiring (набор сотрудников) или sales (продажи).') });
    return `Теперь бот занимается так: ${s.modes[s.mode].toLowerCase()}. Этапы: ${s.stages.map((x) => x.name).join(', ')}.`;
  },
  async secrets() {
    const s = await request('state');
    if (!s.hasKey) await request('key', { key: await hidden('Ключ DeepSeek (ввод не виден)') });
    if (!s.bot.saved) await request('token', { token: await hidden('Токен нового бота от @BotFather (ввод не виден)') });
    if (s.db.kind === 'local') {
      const url = await hidden('Строка Session pooler из Supabase (Enter — пропустить)');
      const password = url && (/:\[.*\]@/.test(url) || !/:\/\/[^/]*:[^/]*@/.test(url)) ? await hidden('Пароль от базы') : '';
      if (url && (await request('database', { url, password })).result === 'both') return `${BOTH} Чтобы выбрать, откройте «Настройки» на сайте.\n\n${await run.status()}`;
    }
    return run.status();
  },
  async link() {
    const s = await request('state');
    return must(s.link, 'Сначала нужен токен бота.') && `Откройте и нажмите «Старт». Ссылка одноразовая:\n${s.link}`;
  },
  teach: () => withFeed('teach', { text: must(text, 'Что запомнить?') }),
  yes: () => withFeed('decide', { id: Number(must(args[0], 'Нужен номер предложения.')), ok: true }),
  no: () => withFeed('decide', { id: Number(must(args[0], 'Нужен номер предложения.')), ok: false }),
  async rules() {
    const s = await request('state');
    return s.rules.map((r) => `${s.kinds[r.kind]}: ${r.text}`).join('\n') || 'Пока пусто.';
  },
  'remove-demo': async () => { await request('removeDemo', {}); return 'Выдуманный пример убран.'; },
  async ask() {
    const s = await request('test', { text: must(text, 'Что написать боту?') });
    const last = s.test.at(-1);
    return `${last.content}\n[ответ ${last.id}: исправить — fix ${last.id} "как надо"]`;
  },
  'ask-reset': async () => { await request('resetTest', {}); return 'Проверка начата заново.'; },
  fix: () => withFeed('fix', { id: Number(must(args[0], 'Нужен номер ответа.')), text: must(rest, 'Как надо было ответить?') }),
  async numbers() {
    const s = await request('numbers', { days: Number(args[0] || 30) }), r = s.result;
    const part = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
    const from = r.bySource.length > 1 || s.sources.length ? [`Откуда: ${r.bySource.map((x) => `${x.name} — написали ${x.clients}, ${hiring() ? `анкет ${x.leads}, подошли ${x.fit}, вышли` : `заявок ${x.leads}, оплатили`} ${x.won}`).join('; ') || 'пока никого'}`] : [];
    if (hiring()) return [
      `За ${r.days} дн. впервые написали: ${r.clients}`, `Заполнили анкету: ${r.leads} (${part(r.leads, r.clients)})`, `Подошли по требованиям: ${r.fit} (${part(r.fit, r.leads)} анкет)`,
      `Из них вышли на работу: ${r.won} (${part(r.won, r.clients)} от написавших). Всего за период вышли: ${r.sales}`,
      ...(r.misses.length ? [`Чаще всего не подходят: ${r.misses.map((m) => `${m.name} (${m.count})`).join(', ')}`] : []), ...from,
      `Период до этого: написали ${r.before.clients}, анкет ${r.before.leads}, вышли ${r.before.sales}`,
    ].join('\n');
    return [
      `За ${r.days} дн. впервые написали: ${r.clients}`, `Оставили заявку: ${r.leads} (${part(r.leads, r.clients)})`, `Оплатили: ${r.won} (${part(r.won, r.clients)} от написавших)`,
      `Продаж: ${r.sales}. Выручка: ${sum(s, r.revenue)}. Средний чек: ${r.average ? sum(s, r.average) : '—'}${r.unpriced ? `. Без суммы: ${r.unpriced}` : ''}`,
      `Период до этого: клиентов ${r.before.clients}, продаж ${r.before.sales}, выручка ${sum(s, r.before.revenue)}`, ...from,
    ].join('\n');
  },
  async board() {
    const s = await request('boardNumbers', {});
    return s.stages.map((stage) => {
      const own = s.result.leads.filter((l) => l.status === stage.id), total = s.result.totals.find((t) => t.status === stage.id);
      return `${stage.name}: ${total ? (hiring() ? total.count : `${total.count} на ${sum(s, total.sum)}`) : 'пусто'}${own.length ? `\n  ${own.slice(0, 30).map((l) => `№${l.id} ${hiring() ? FIT[l.verdict] || 'без оценки' : l.amount === null ? 'без суммы' : sum(s, l.amount)}`).join(', ')}` : ''}`;
    }).join('\n');
  },
  async move() {
    const stage = await stageBy(rest);
    await request('leadStage', { id: args[0], stage: stage.id });
    return t`Заявка №${args[0]}: ${stage.name}`;
  },
  async amount() {
    const s = await request('leadAmount', { id: must(args[0], 'Нужен номер заявки.'), amount: rest });
    return t`Заявка №${args[0]}: ${rest ? `${rest} ${s.currency}` : 'сумма убрана'}`;
  },
  stages: async () => (await request('state')).stages.map((x) => `${x.name} — ${{ open: 'в работе', won: hiring() ? 'вышел на работу' : 'деньги получены', lost: 'отказ' }[x.kind]}`).join('\n'),
  sources: async () => (await request('state')).sources.map((x) => `${x.name}: ${x.link || 'ссылка появится после подключения бота'}`).join('\n') || 'Ссылок пока нет. Добавьте: source-add "Группа водителей"',
  'source-add': async () => { await request('sourceAdd', { name: text }); return run.sources(); },
  'source-remove': async () => {
    const { sources } = await request('state'), found = must(sources.find((x) => x.name.toLowerCase() === text.toLowerCase()), 'Такой ссылки нет. Посмотрите: sources');
    await request('sourceRemove', { code: found.code });
    return run.sources();
  },
  'stage-add': async () => { await request('stageAdd', { name: args.slice(0, -1).join(' '), kind: args.at(-1) }); return run.stages(); },
  'stage-rename': async () => { await request('stageRename', { id: (await stageBy(args[0])).id, name: rest }); return run.stages(); },
  'stage-remove': async () => { await request('stageRemove', { id: (await stageBy(text)).id }); return run.stages(); },
  users: async () => (await request('state')).users.map((u) => `${u.id}. ${u.name} — ${u.role === 'owner' ? 'владелец' : 'менеджер'}${u.active ? '' : ', ещё не вошёл'}`).join('\n') || 'Входа ещё ни у кого нет. Создайте: invite owner "Имя"',
  invite: async () => `${LINK}\n${(await request('invite', { role: args[0], name: rest })).result}`,
  reset: async () => `${LINK}\n${(await request('resetPassword', { id: args[0] })).result}`,
  'user-remove': async () => { await request('removeUser', { id: args[0] }); return `Доступ закрыт.\n${await run.users()}`; },
  zone: async () => `Время: ${(await request('settings', { zone: must(text, 'Например: Asia/Bishkek') })).settings.zone}`,
  currency: async () => `Валюта: ${(await request('settings', { currency: text })).currency}`,
  async domain() {
    const s = await request('domain', { domain: text });
    if (!text) return 'Адрес убран. Сайт открывается только с самого сервера.';
    const name = new URL(s.site).hostname;
    return `Адрес сохранён: ${s.site}\nЕсли это адрес от хостинга, домен настраивать не нужно. Если домен свой, запись A для ${name} должна указывать на этот сервер. Затем добавьте в /etc/caddy/Caddyfile:\n\n${name} {\n\treverse_proxy localhost:${process.env.PORT || 8770}\n}\n\nи выполните: sudo systemctl reload caddy`;
  },
  async remind() {
    must(['on', 'off'].includes(args[0]), 'Напишите on или off.');
    const hours = args.slice(1).map(Number);
    const s = await request('plan', { on: args[0] === 'on', ...(hours.length ? { steps: hours.map((h) => ({ hours: h })) } : {}) });
    return s.settings.remind ? `Если человек замолчал, бот напомнит ${plan(s)}. Писать ли, он каждый раз решает по разговору.` : 'Напоминания выключены.';
  },
  async photos() {
    must(['on', 'off'].includes(args[0]), 'Напишите on или off.');
    const s = await request('settings', { photos: args[0] === 'on' });
    return s.settings.photos ? 'Бот смотрит присланные фото.' : 'Бот не смотрит фото, их видят только сотрудники.';
  },
  'supabase-sql': async () => (await request('databaseAccess', {})).result,
  async 'supabase-join'() {
    const [project, region, host] = args.filter((a) => a !== '--theirs');
    const s = await request('databaseJoin', { project: must(project, 'Нужен код проекта.'), region, host, theirs: args.includes('--theirs') });
    if (s.result === 'both') return `${BOTH} Спросите владельца. Взять данные из Supabase: повторите команду с --theirs, здешние останутся в папке программы. Взять здешние: подключите новый пустой проект.`;
    return s.result === 'found' ? 'Подключено. В этой базе уже были данные бота, использую их.' : 'Подключено. Все данные перенесены в Supabase.';
  },
  service() {
    must(process.platform === 'linux', 'Автозапуск настраивается на Linux-сервере.');
    const dir = path.join(homedir(), '.config/systemd/user');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'ai-seller.service'), `[Unit]
Description=AI seller and recruiter
After=network-online.target

[Service]
WorkingDirectory=${HERE}
ExecStart="${process.execPath}" server.mjs
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=default.target
`);
    return 'Файл автозапуска создан. Выполните по очереди:\nsystemctl --user daemon-reload\nsystemctl --user enable --now ai-seller\nsudo loginctl enable-linger $USER';
  },
};

try {
  if (!Object.hasOwn(run, command)) throw new Stop(`Нет такой команды: ${command}\n\n${HELP}`);
  console.log(await run[command]());
} catch (err) {
  if (!(err instanceof Stop)) throw err;
  console.error(err.message);
  process.exitCode = 1;
}
