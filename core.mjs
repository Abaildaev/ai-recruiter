// Логика бота: обучение, разговоры с людьми, анкеты и заявки, напоминания.
// Учить бота может только владелец: сообщения клиентов попадают сюда другой дорогой (clientMessage).
import { clients, feed, leads, messages, proposals, questions, reminders, rules, save, stages, state, t } from './store.mjs';
import { ALL_KINDS } from './mode.mjs';
import { askRecruiter, askReminder, askSeller, askTeacher, hear, judge, look, ModelError, money, planText, verdictOf, VOICE_BYTES, VOICE_SECONDS } from './brain.mjs';

// Telegram подключает сюда свою отправку сообщений.
export const out = { owner: async () => {}, client: async () => {}, ready: () => true };
export const VERDICT = { yes: 'подходит', check: 'нужно уточнить', no: 'не подходит' };
const MARK = { yes: '✅', check: '❓', no: '❌' };

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

// Сообщения одного собеседника обрабатываются по очереди, разных — одновременно.
const queues = new Map();
export function inOrder(key, job) {
  const run = (queues.get(key) || Promise.resolve()).then(job);
  const done = run.catch(() => {}).then(() => { if (queues.get(key) === done) queues.delete(key); });
  queues.set(key, done);
  return run;
}
export const idle = () => Promise.allSettled([...queues.values()]);

// ---------- Владелец ----------

const ownerSaid = (text, client) => feed.add({ author: 'owner', text, client });
async function tellOwner(text, { origin, files = [], ...refs } = {}) {
  const item = await feed.add({ author: 'bot', text, ...refs });
  if (origin !== 'web') await out.owner(item, files);
}

const moment = (at) => new Date(at).toLocaleString('ru', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const KNOWLEDGE = ['add', 'update', 'delete', 'shop'];
export function describe(changes) {
  const was = (id) => rules.get(id)?.text || '';
  return changes.map((c) => {
    if (c.op === 'add') return `➕ ${ALL_KINDS[c.kind]}: ${c.text}`;
    if (c.op === 'update') return `✏️ Было: ${was(c.id)}\n     Станет: ${c.text}`;
    if (c.op === 'delete') return `🗑 Забыть: ${was(c.id)}`;
    if (c.op === 'plan') return c.on ? `🔔 Кто замолчал, тем напомню ${planText(c.steps)}. Кому писать, а кому не стоит, решаю по разговору.` : '🔕 Сам первым не пишу: напоминания выключены.';
    if (c.op === 'write') return `✉️ ${c.group ? t`Написать тем, кто начал и замолчал: ${c.count} чел.` : `Написать: ${c.title}`}, ${c.at === 'now' ? 'сейчас' : moment(c.at)}\n     О чём: ${c.about}`;
    if (c.op === 'quiet') return `🔕 Больше не писать первым: ${c.title}`;
    return t`🏪 Название магазина: ${c.text}`;
  }).join('\n');
}

const YES = /^(да|ага|ок|окей|верно|давай|сделай|отправ(ь|ляй)|сохрани(ть)?|запомни|\+)[.!\s]*$/i;
const NO = /^(нет|отмена|не надо|не сохраняй)[.!\s]*$/i;

// Кого владелец имел в виду. Если людей с таким именем несколько, переспрашиваем: чужому человеку писать нельзя.
// byTool: просьба пришла через Hermes. Имён и переписки он не видит, поэтому отдельным людям через него не пишем.
async function sortOut(changes, byTool) {
  const ready = [], notes = [];
  let personal = false;
  for (const c of changes) {
    if (c.op === 'unclear') notes.push(c.text);
    else if (c.op === 'list') { personal ||= !byTool; notes.push(await soonText(byTool)); }
    else if (c.group) {
      const count = (await silentOnes()).length;
      if (count) ready.push({ ...c, count }); else notes.push('Сейчас нет никого, кто начал разговор и замолчал.');
    } else if (!['write', 'quiet'].includes(c.op)) ready.push(c);
    else if (byTool) notes.push('Написать отдельному человеку можно на сайте или в самом боте.');
    else {
      personal = true;
      const found = await clients.find(c.who), [person] = found;
      if (!found.length) notes.push(`Не нашёл, кто это: «${c.who}». Назовите имя, @ник или последние 4 цифры телефона.`);
      else if (found.length > 1) notes.push(`Таких несколько: ${found.slice(0, 5).map((p) => `${who(p)} (последнее сообщение ${new Date(p.last_at).toLocaleDateString('ru', { day: 'numeric', month: 'short' })})`).join(', ')}. Кто именно? Назовите @ник или последние 4 цифры телефона.`);
      else if (c.op === 'write' && person.silent) notes.push(`${who(person)}: этот человек просил ему не писать, поэтому сам не напишу.`);
      else ready.push({ ...c, client: person.id, title: who(person) });
    }
  }
  return { ready, notes: [...new Set(notes)].join('\n'), personal };
}

async function teach(text, { context, quiet, origin, client, byTool, said } = {}) {
  const waiting = await proposals.last();
  let answer;
  try {
    answer = await askTeacher(text, { context, pending: waiting && describe(waiting.changes) });
  } catch (err) {
    if (!(err instanceof ModelError)) throw err;
    return tellOwner(`⚠️ ${err.message}`, { origin });
  }
  // Владелец исправляет ответ или отвечает одному человеку: меняются только записи.
  const { ready: changes, notes, personal } = await sortOut(context ? answer.changes.filter((c) => KNOWLEDGE.includes(c.op)) : answer.changes, byTool);
  if (personal && said) await feed.hide(said.id);
  if (!changes.length) {
    return quiet ? undefined : tellOwner(notes || answer.reply || 'Не понял, что запомнить. Скажите по-другому?', { origin, personal });
  }
  if (answer.replaces && waiting) await proposals.remove(waiting.id);
  const proposal = await proposals.add(changes, answer.next);
  return propose({ id: proposal, changes }, { origin, client, personal, warning: [answer.warning, notes].filter(Boolean).join('\n') });
}
const propose = ({ id, changes }, { warning, ...refs }) => tellOwner(`Понял так:\n${describe(changes)}${warning ? `\n\n⚠️ ${warning}` : ''}\n\n${changes.every((c) => c.op === 'write') ? 'Отправить?' : changes.every((c) => c.op === 'quiet') ? 'Верно?' : 'Запомнить?'}`, { proposal: id, changes, ...refs });

export function ownerMessage(text, origin, byTool = false) {
  return inOrder('owner', async () => {
    const said = await ownerSaid(text), waiting = await proposals.last();
    if (waiting && (YES.test(text) || NO.test(text))) {
      // «Да» относится к предложению, только если о нём и шла речь. Иначе это ответ на вопрос помощника.
      const told = (await feed.recent(40)).filter((m) => m.author === 'bot'), talk = told.filter((m) => m.proposal || !(m.question || m.lead || m.client)).at(-1);
      if (talk?.proposal === waiting.id) {
        if (talk === told.at(-1)) return decideNow(waiting.id, YES.test(text), origin);
        return propose(waiting, { origin, personal: waiting.changes.some((c) => c.client) }); // между ними пришло что-то ещё: переспросим, чтобы не сохранить случайно
      }
    }
    return teach(text, { origin, byTool, said });
  });
}

async function decideNow(id, accept, origin) {
  const proposal = await proposals.get(id);
  if (!proposal) return tellOwner('Это предложение уже закрыто.', { origin });
  await proposals.remove(id);
  if (!accept) return tellOwner(`Хорошо, не запоминаю.${proposal.next ? ' Скажите, как правильно, или напишите «дальше».' : ''}`, { origin });
  const said = describe(proposal.changes); // до изменений: потом уже не узнать, что было
  for (const c of proposal.changes) {
    if (c.op === 'add') await rules.add(c.kind, c.text);
    else if (c.op === 'shop') { state.shop = c.text; await save(); }
    else if (c.op === 'delete') await rules.remove(c.id);
    else if (c.op === 'plan') await setPlan(c);
    else if (c.op === 'write') await writeLater(c);
    else if (c.op === 'quiet') await hush(c.client);
    else if (rules.get(c.id)) await rules.update(c.id, c.text);
    else await rules.add('rule', c.text); // запись успели удалить
  }
  return tellOwner(`✅ ${proposal.changes.some((c) => KNOWLEDGE.includes(c.op)) ? 'Запомнил, уже отвечаю по-новому.' : 'Готово.'}\n${said}${proposal.next ? `\n\n${proposal.next}` : ''}`, { origin, personal: proposal.changes.some((c) => c.client) });
}
export const decide = (id, accept, origin) => inOrder('owner', () => decideNow(Number(id), accept, origin));

// «Неправильно ответил, надо так»
export function fixAnswer(messageId, text, origin) {
  return inOrder('owner', async () => {
    const wrong = await messages.get(Number(messageId));
    await ownerSaid(`Исправление: ${text}`);
    if (!wrong) return teach(text, { origin });
    const asked = await messages.askedBefore(wrong.client, wrong.id);
    const context = t`Клиент написал: «${asked}». Продавец ответил: «${wrong.content}». Владелец объясняет, как надо было ответить. Предложи изменение записей, чтобы в следующий раз продавец ответил правильно.`;
    return teach(text, { context, origin });
  });
}

// Владелец или сотрудник пишет клиенту сам, слово в слово. Вернёт пустую строку или причину, почему не дошло.
export async function ownerSays(id, text, origin, author = '', files = []) {
  try {
    await inOrder(id, async () => {
      await deliver(await clients.get(id), text, true, author, files);
      await questions.closeAll(id); // вопрос закрыт, только когда ответ дошёл
    });
    return '';
  } catch (err) {
    if (err.code === undefined) console.error('ответ владельца:', err.message);
    const problem = err.code === 403 ? t`Сообщение не дошло: клиент закрыл чат с ботом.`
      : err.code === 'off' ? t`Сообщение не ушло: бот Telegram сейчас не подключён.` : t`Сообщение не дошло до клиента. Попробуйте ещё раз через минуту.`;
    await tellOwner(`⚠️ ${problem}`, { origin });
    return problem;
  }
}

// Владелец ответил на вопрос, которого бот не знал: предлагаем запомнить.
const learn = (question, text, origin) => teach(text, {
  context: t`Клиент спросил: «${question.text}». Сообщение владельца ниже — его ответ клиенту. Если ответ пригодится и другим клиентам, предложи запись. Если он касается только этого клиента, верни пустой changes.`,
  quiet: true, origin, client: question.client,
});
export const learnLater = (question, text) => inOrder('owner', () => learn(question, text, 'web')).catch((err) => console.error('обучение:', err.message));

export function ownerAnswer(questionId, text, origin, files = []) {
  return inOrder('owner', async () => {
    const question = await questions.get(Number(questionId));
    if (!question) return tellOwner('Этот разговор уже удалён.', { origin });
    await ownerSaid(text, question.client); // ответ одному человеку: в учёбу и в Hermes он не попадает
    if (await ownerSays(question.client, text, origin, '', files)) return undefined;
    await tellOwner(t`✅ Передал клиенту.`, { origin });
    const words = files.some((f) => !['voice', 'photo'].includes(f.kind)) ? '' : text.replace(/^[🎤📷] ?/u, '');
    return words ? learn(question, words, origin) : undefined;
  });
}

export async function takeOver(id) {
  await clients.update(id, { paused: true });
  await reminders.cancel(id, 'nudge');
  return clients.get(id);
}
export const release = (id) => clients.update(id, { paused: false });

export async function setLead(id, status, author = '') {
  const stage = stages.get(status), lead = stage && await leads.get(Number(id));
  if (!lead || lead.status === status) return lead;
  // Дата оплаты ставится один раз: «Оплачена» → «Отправлено» её не сдвигает, возврат в работу убирает.
  const paid = stage.kind === 'won' ? new Date(lead.won_at || Date.now()) : null;
  await leads.log(lead.id, status, author);
  return leads.update(lead.id, { status, won_at: paid });
}

// ---------- Клиенты ----------

const hiring = () => state.mode === 'hiring';
const isTest = (id) => String(id).startsWith('test');
export const who = (c) => (isTest(c.id) ? '🧪 Проверка' : [c.real_name || c.name, c.username && `@${c.username}`].filter(Boolean).join(' ') || t`Клиент`);

// Телефоны не уходят в DeepSeek: вместо них модель видит метку. Номера документов и карт не сохраняем вовсе.
const PAPER = /(?:инн|иин|пин|паспорт[а-яё]*|номер (?:карты|сч[её]та|прав|документа)|карт[аыу])[^а-яё\d]{0,4}$/i;
// «120 000-150 000» — это доход, а не телефон.
const isSums = (found) => {
  const sums = found.split('-').map((part) => part.replace(/ /g, ''));
  return sums.length === 2 && sums.every((n) => /^[1-9]\d{3,7}$/.test(n) && n % 100 === 0) && Number(sums[0]) < Number(sums[1]);
};
export function hidePhones(client, text) {
  return text.replace(/(?<![\d$€₽₸])\+?\d[\d () -]{7,18}\d(?!\d)/g, (found, at) => {
    const digits = found.replace(/\D/g, '');
    if (digits.length < 9 || isSums(found)) return found;
    if (digits.length > 15 || (!found.startsWith('+') && (digits.length > 13 || PAPER.test(text.slice(Math.max(0, at - 30), at))))) return '(номер документа скрыт)';
    let n = client.phones.findIndex((p) => p.replace(/\D/g, '') === digits);
    if (n < 0) n = client.phones.push(found.trim()) - 1;
    return `[телефон ${n + 1}]`;
  });
}
export const showPhones = (client, text) => text.replace(/\[телефон (\d+)\]/g, (tag, n) => client.phones[n - 1] || tag);

// Защита баланса от спама. Сверх нормы сообщения сохраняются, но модель их не читает.
const PER_CLIENT = 30, WINDOW = 10 * MINUTE, PER_PERSON = 100, PER_DAY = 3000;
const recent = new Map(), held = new Set(); // held: кому обещали вернуться через несколько минут
let today = { date: '' };
function overLimit(id) {
  if (isTest(id)) return '';
  const now = Date.now(), date = new Date().toDateString();
  if (today.date !== date) { today = { date, count: 0, people: new Map(), told: new Set() }; recent.clear(); }
  const times = (recent.get(id) || []).filter((at) => now - at < WINDOW), own = today.people.get(id) || 0;
  if (today.count >= PER_DAY) return 'all';
  if (own >= PER_PERSON) return 'person';
  if (times.length >= PER_CLIENT) return 'fast';
  recent.set(id, [...times, now]);
  today.people.set(id, own + 1);
  today.count++;
  return '';
}
async function hold(client, limit) {
  const once = (key) => !today.told.has(key) && Boolean(today.told.add(key));
  if (limit === 'fast') {
    held.add(client.id);
    if (once(`${client.id} ${Math.floor(Date.now() / WINDOW)}`)) await deliver(client, 'Вы пишете очень быстро, не успеваю. Вернусь к вам через несколько минут.');
    return;
  }
  if (limit === 'person' && once(`владелец ${client.id}`)) await tellOwner(t`⚠️ ${who(client)}: больше ${PER_PERSON} сообщений за день. До завтра бот ему не отвечает, чтобы не тратить баланс. Если нужно, ответьте сами.`, { client: client.id });
  if (limit === 'all' && once('владелец')) await tellOwner(t`⚠️ Сегодня бот уже ответил ${PER_DAY} раз. Это защита баланса DeepSeek: до завтра новые сообщения сохраняются, но отвечать на них нужно вам.`);
  if (once(client.id)) await deliver(client, 'Спасибо, сообщение сохранил. Его прочитает менеджер и ответит вам сам.');
}

// Сообщение сначала записано как недоставленное и получает отметку после отправки: так ни обрыв, ни перезапуск его не теряют.
async function deliver(client, text, owner = false, author = '', files = []) {
  const message = await messages.add(client.id, 'assistant', text, owner, author, files);
  return transmit(client, message);
}
async function transmit(client, message) {
  try {
    await out.client(client, { ...message, content: showPhones(client, message.content) });
  } catch (err) {
    if (err.code === 403 || (err.code === 400 && !message.owner)) await clients.update(client.id, { blocked: true }); // человек закрыл бота
    throw err;
  }
  await messages.update(message.id, { failed: false });
}

export const greeting = () => (hiring()
  ? `Здравствуйте! Я ИИ-помощник по найму компании «${state.shop}». Честно расскажу про доход, график и условия, а если понравится, передам вас менеджеру. Что для вас в новой работе важнее всего?`
  : `Здравствуйте! Я ИИ-помощник магазина «${state.shop}». Помогу выбрать и отвечу на вопросы. Что вас интересует?`);
export const greet = (id) => inOrder(id, async () => deliver(await clients.get(id), greeting()));

// Голосовое превращаем в текст, фото — в короткое описание. Дальше бот работает с ними как с обычным сообщением.
// part: { text } или { kind: 'voice' | 'photo', id, mime, seconds, bytes, caption, load }
const MAX_FILES = 5, NAMES = { video: 'видео', round: 'видеосообщение', audio: 'аудиозапись', gif: 'анимация' };
async function read(client, parts, blind) {
  let unclear = '', service = false, count = 0;
  const lines = await Promise.all(parts.map(async (part) => {
    if (!part.kind) return part.text;
    if (!['voice', 'photo'].includes(part.kind)) return `📎 ${part.name || NAMES[part.kind] || 'файл'}${part.caption ? `\n${part.caption}` : ''}`;
    if (blind) return `${part.kind === 'voice' ? '🎤 (голосовое, бот его не слушал)' : '📷 (фото, бот его не смотрел)'}${part.caption ? `\n${part.caption}` : ''}`;
    const sign = part.kind === 'voice' ? '🎤' : '📷', caption = part.caption ? `\n${part.caption}` : '', skip = ++count > MAX_FILES;
    if (part.kind === 'photo' && (!state.photos || client.paused || skip)) return `${sign} (фото, бот его не смотрел)${caption}`;
    if (part.kind === 'voice' && (skip || part.seconds > VOICE_SECONDS || part.bytes > VOICE_BYTES)) {
      unclear = 'Голосовые длиннее двух минут я не могу прослушать. Запишите, пожалуйста, покороче или напишите текстом.';
      return `${sign} (длинное голосовое, бот его не слушал)${caption}`;
    }
    try {
      const file = await part.load(), words = part.kind === 'voice' ? await hear(file) : await look(file, part.mime, part.caption);
      if (words) return `${sign} ${words}${caption}`;
    } catch (err) {
      if (err instanceof ModelError && err.code !== 'voice') service = true; // кончились деньги или нет связи: об этом узнает владелец
      else if (!(err instanceof ModelError)) console.error('файл от клиента:', err.message);
    }
    unclear ||= part.kind === 'voice' ? 'Не получилось разобрать голосовое. Напишите, пожалуйста, текстом.' : 'Не получилось открыть фото. Расскажите, пожалуйста, словами, что на нём.';
    return `${sign} (не удалось разобрать)${caption}`;
  }));
  const nothing = parts.every((p, i) => p.kind && !p.caption && /^\S+ \((?:не удалось|длинное)/u.test(lines[i]));
  return { raw: lines.join('\n'), files: parts.filter((p) => p.kind).map(({ kind, id, mime, name }) => ({ kind, id, mime, ...(name ? { name } : {}) })), unclear: nothing && !service ? unclear : '' };
}

// updates: номера входящих Telegram. Они вычёркиваются в тот же миг, когда сообщение записано в историю.
export function clientMessage(id, input, updates = []) {
  return inOrder(id, async () => {
    const client = await clients.get(id) || await clients.ensure(id);
    const limit = client.paused ? '' : overLimit(id); // когда разговор ведёт сотрудник, модель не тратится
    const { raw, files, unclear } = await read(client, typeof input === 'string' ? [{ text: input }] : input, Boolean(limit));
    const phones = client.phones.length, text = hidePhones(client, raw).slice(0, 6000); // номера ищем до того, как обрезать
    // Просил не писать, а через полдня пришёл сам: снова можно напоминать.
    const back = client.silent && !(await messages.recent(id, 5)).some((m) => Date.now() - m.at < 12 * HOUR);
    if (client.phones.length > phones || client.blocked || back) await clients.update(id, { phones: client.phones, blocked: false, silent: client.silent && !back });
    if (back) client.silent = false;
    await messages.receive(id, text, files, updates);
    await reminders.cancel(id, 'nudge'); // клиент вернулся сам
    if (client.paused) return toOwner(client, text, files);
    const papers = files.filter((f) => !['voice', 'photo'].includes(f.kind));
    if (papers.length && !isTest(id)) await tellOwner(`📎 ${who(client)}: ${showPhones(client, text)}`, { client: id, files: papers });
    await returned(client, text);
    if (limit) return hold(client, limit);
    if (unclear) return deliver(client, unclear);
    return answer(client, files);
  });
}
const toOwner = (client, text, files = []) => tellOwner(`💬 ${who(client)}\n${showPhones(client, text)}`, { client: client.id, files });

// Заказ из режима продаж — не анкета, и наоборот. lead — с чем работаем сейчас, past — закрытая анкета: человек вернулся.
const active = (lead) => Boolean(lead) && stages.get(lead.status)?.kind === 'open';
async function about(id) {
  const history = (await messages.recent(id, 30)).filter((m) => !m.failed), last = await leads.last(id, hiring()), closed = hiring() && last && !active(last);
  return { history, lead: closed ? undefined : last, past: closed ? last : undefined };
}

// Человек с закрытой анкетой написал снова: менеджер узнаёт об этом сразу, а не из случайно открытого чата.
async function returned(client, text) {
  if (isTest(client.id)) return;
  const { history, past } = await about(client.id);
  if (!past) return;
  const since = Math.max((await leads.history(past.id)).at(-1)?.at || past.at, Date.now() - DAY);
  if (history.slice(0, -1).some((m) => m.role === 'user' && m.at > since)) return;
  await tellOwner(`↩️ ${who(client)} снова пишет. Прошлая анкета: «${stages.get(past.status)?.name || 'закрыта'}».\n«${showPhones(client, text)}»`, { client: client.id });
}

async function answer(client, files = []) {
  const id = client.id, { history, lead, past } = await about(id), said = history.filter((m) => m.role === 'user').at(-1)?.content || '';
  const planned = (await reminders.waiting(id)).filter((r) => r.kind === 'asked'), openQuestions = (await questions.open(id)).map((q) => q.text);
  let result, problem = '';
  try {
    result = await (hiring() ? askRecruiter : askSeller)({ client, history, openQuestions, lead, past, planned });
  } catch (err) {
    if (!(err instanceof ModelError)) throw err;
    problem = err.message;
    result = { reply: 'Извините, сейчас не получается ответить. Передал ваш вопрос менеджеру.', ask: said };
  }
  if ((await clients.get(id)).paused) return toOwner(client, said, files); // пока бот думал, владелец взял разговор на себя

  let { reply } = result;
  if (!history.some((m) => m.role === 'assistant') && !/(^|[^а-яёa-z])(ии|жи|ai|бот)([^а-яёa-z]|$)/i.test(reply)) {
    reply = `Здравствуйте! Я ИИ-помощник ${hiring() ? 'по найму компании' : 'магазина'} «${state.shop}». ${reply.replace(/^(здравствуйте|добрый день|привет)[!,.\s]*/i, '')}`;
  }
  // Сначала записываем, потом отвечаем: если программа остановится посередине, анкета уже сохранена.
  if (result.note) await clients.update(id, { note: result.note });
  if (result.lead) await saveLead(client, result.lead, lead);
  if (result.profile) await clients.update(id, { profile: result.profile, real_name: result.name });
  const form = result.complete ? await saveForm(client, result, lead) : null;
  if (result.ask && !openQuestions.includes(result.ask)) await askOwner(client, result.ask, problem, files.filter((f) => ['voice', 'photo'].includes(f.kind)));
  await plan(client, result, lead, past, planned);
  await deliver(client, reply).catch((err) => console.error('отправка клиенту:', err.message));
  if (form) await checkForm(client, form.lead, { changed: form.changed, note: result.note }); // на оценку уходит время, человек её не ждёт
}

async function plan(client, answer, lead, past, planned) {
  if (answer.stop) {
    await reminders.cancel(client.id);
    await clients.update(client.id, { silent: true });
    return;
  }
  if (answer.remind?.at && !planned.some((r) => r.due === answer.remind.at)) {
    if (!answer.remind.also) await reminders.cancel(client.id); // перенёс: старое время больше не нужно
    await reminders.add(client.id, 'asked', answer.remind.about || 'вернуться к разговору', answer.remind.at);
    return;
  }
  // Замолчит — напомним по плану. Не тем, кто уже заказал, просил не писать или сам назвал время.
  const open = state.remind && answer.followUp && !answer.remind && !planned.length && !answer.lead && !answer.complete && !active(lead) && !past && !client.silent;
  if (!open || await tired(client.id)) return;
  const first = state.nudges[0].hours * HOUR, since = answer.followUp.at ? answer.followUp.at - first : Date.now(); // сказал «в рейсе до пятницы» — отсчёт с пятницы
  await reminders.add(client.id, 'nudge', answer.followUp.about, since + first, { since });
}
// За неделю одному человеку уходит не больше напоминаний, чем в плане, сколько бы раз он ни отвечал «подумаю».
const tired = async (id, now = Date.now(), extra = 0) => await reminders.sentSince(id, now - 7 * DAY) + extra >= state.nudges.length;

async function saveLead(client, { name, phone, items, amount }, before) {
  const real = showPhones(client, phone);
  const contact = client.phones.includes(real) ? real : client.username ? `@${client.username}` : '';
  if (!contact || !items) return;
  const full = showPhones(client, items), row = { name: name || client.name || '', contact, items: full, amount };
  const same = active(before);
  if (same && before.contact === contact && before.items === full) return;
  const lead = same ? await leads.update(before.id, row) : await leads.add({ client: client.id, ...row });
  if (!same) await leads.log(lead.id, 'new', 'бот');
  await reminders.cancel(client.id, 'nudge');
  await tellOwner(`🛒 ${same ? 'Заявка изменилась' : 'Новая заявка'}${isTest(client.id) ? ' (проверка)' : ''}\nИмя: ${row.name || 'не назвал'}\nСвязь: ${contact}\nЗаказ: ${full}${amount ? `\nСумма: ${money(amount)}` : ''}`, { lead: lead.id, client: client.id });
}

// Анкета собрана: сначала сохраняем, потом оцениваем по требованиям и передаём менеджеру. Решение остаётся за человеком.
async function saveForm(client, { profile, name }, before) {
  const contact = client.phones.slice(-3).join(', ') || (client.username ? `@${client.username}` : 'только через бота'); // новый номер не вытесняет прежний
  const answers = profile.map((p) => ({ ...p, answer: showPhones(client, p.answer) })), items = answers.map((a) => `${a.label}: ${a.answer}`).join('\n');
  const same = before?.items === items;
  if (same && before.name === name && before.contact === contact) return null;
  const row = { name, contact, ...(same ? {} : { items, answers, verdict: null }) };
  const lead = before ? await leads.update(before.id, row) : await leads.add({ client: client.id, ...row });
  if (!before) await leads.log(lead.id, 'new', 'бот');
  await reminders.cancel(client.id, 'nudge');
  return { lead, changed: Boolean(before) };
}
async function checkForm(client, lead, { changed = false, note = '' } = {}) {
  let { answers, verdict } = lead;
  if (!verdict && answers.length) {
    // В модель уходит анкета с метками вместо телефонов, сами номера подставляем после.
    const asked = answers.map(({ id, label, answer: text }) => ({ id, label, answer: hidePhones(client, text) }));
    const checked = await judge(asked).catch((err) => {
      if (!(err instanceof ModelError)) throw err;
      return asked.map((a) => ({ ...a, fits: 'check', why: 'не удалось сверить с требованиями' }));
    });
    answers = checked.map((a) => ({ ...a, answer: showPhones(client, a.answer) }));
    verdict = verdictOf(checked);
    await leads.update(lead.id, { answers, verdict });
  }
  await tellOwner(`📋 ${changed ? 'Анкета изменилась' : 'Новая анкета'}${isTest(client.id) ? ' (проверка)' : ''}\nИмя: ${lead.name}\nСвязь: ${lead.contact}${note || client.note ? `\n💡 ${showPhones(client, note || client.note)}` : ''}\n\n${formText({ answers, verdict })}`, { lead: lead.id, client: client.id });
}
export const formText = ({ answers, verdict }) => [
  ...(answers || []).map((a) => `${MARK[a.fits] || '•'} ${a.label}: ${a.answer}${a.why ? ` — ${a.why}` : ''}`),
  verdict && `\nПо требованиям: ${VERDICT[verdict]}. Решение за вами.`,
].filter(Boolean).join('\n');

async function askOwner(client, text, problem, files = []) {
  const question = await questions.add(client.id, text);
  await tellOwner(`${problem ? `⚠️ ${problem}\n` : ''}❓ ${who(client)}\n«${showPhones(client, text)}»\n\nОтветьте на это сообщение, и я передам ${t`клиенту`}.`, { question, client: client.id, files });
}

// ---------- Напоминания ----------

// План поменяли: тем, кому ещё не написали, считаем время заново.
export async function setPlan({ on, steps }) {
  state.remind = on;
  if (steps?.length) state.nudges = steps;
  await save();
  for (const r of on ? await reminders.nudges() : []) {
    if (r.step < 0) continue;
    const step = state.nudges[r.step];
    await (step ? reminders.update(r.id, r.since ? { due: r.since + step.hours * HOUR } : { since: r.due - step.hours * HOUR }) : reminders.cancel(r.client, 'nudge'));
  }
}
const silentOnes = () => clients.unfinished(Date.now() - 30 * DAY, Date.now() - HOUR);
async function writeLater({ group, client, at, about }) {
  const due = at === 'now' ? Date.now() : Math.max(at, Date.now());
  if (!group) return reminders.add(client, 'owner', about, due);
  for (const person of await silentOnes()) {
    await reminders.cancel(person.id, 'nudge');
    await reminders.add(person.id, 'nudge', about, due, { step: -1 }); // один раз, дальше план не продолжаем
  }
}
async function hush(id) {
  await reminders.cancel(id);
  await clients.update(id, { silent: true });
}
export const cancelReminder = async (id) => { const r = await reminders.get(id); if (r?.status === 'waiting') await reminders.update(r.id, { status: 'cancelled' }); };

// Первым бот пишет только днём: показываем время, когда сообщение уйдёт на самом деле.
function daylight({ kind, due }) {
  const at = new Date(Math.max(due, Date.now())), hour = at.getHours();
  if (kind !== 'nudge' || (hour >= state.dayFrom && hour < state.dayTo)) return due;
  if (hour >= state.dayTo) at.setDate(at.getDate() + 1);
  return at.setHours(state.dayFrom, 0, 0, 0);
}
const named = (r) => ({ ...r, due: daylight(r), title: who({ ...r, id: r.client }), about: showPhones(r, r.about), why: showPhones(r, r.why) });
export async function followUps() {
  const [soon, past, score] = await Promise.all([reminders.soon(), reminders.past(), reminders.score(Date.now() - 30 * DAY)]);
  const tidy = ({ id, client, title, kind, about, due, step, why, status, done_at, replied }) => ({ id, client, title, kind, about, due, step, why, status, done_at, replied });
  return { soon: soon.filter((r) => state.remind || r.kind !== 'nudge' || r.step < 0).map((r) => tidy(named(r))), past: past.map((r) => tidy(named(r))), score };
}
async function soonText(byTool) {
  const { soon } = await followUps();
  if (!soon.length) return state.remind ? 'Пока никому писать не собираюсь.' : 'Напоминания выключены, сам никому не пишу.';
  if (byTool) return `Собираюсь написать: ${soon.length} чел. Ближайшее — ${moment(soon[0].due)}. Имена видны на сайте, в «Напоминаниях».`;
  return `Собираюсь написать:\n${soon.slice(0, 15).map((r) => `• ${moment(r.due)} — ${r.title}: ${r.about}`).join('\n')}${soon.length > 15 ? `\nИ ещё ${soon.length - 15}.` : ''}\nПеред отправкой ещё раз посмотрю на разговор: если писать не стоит, не напишу.`;
}

const reminded = new Map(); // кому и когда напомнили: двое сотрудников могли нажать кнопку разом
async function remind(reminder, { force = false, now = Date.now() } = {}) {
  const client = await clients.get(reminder.client), nudge = reminder.kind === 'nudge', series = nudge && reminder.step >= 0;
  const context = { client, ...await about(client.id) };
  const last = series && state.nudges.length > 1 && (reminder.step >= state.nudges.length - 1 || await tired(client.id, now, 1));
  let result = { decision: 'send', reply: '' };
  try {
    result = await askReminder(context, reminder, { force, last, now });
  } catch (err) {
    if (!(err instanceof ModelError)) throw err;
    if (reminder.tries < 3) return reminders.update(reminder.id, { tries: reminder.tries + 1, due: now + 30 * MINUTE });
  }
  if (nudge && !force && (await clients.get(client.id)).paused) return reminders.update(reminder.id, { status: 'cancelled' }); // пока бот думал, разговор взял человек
  // Человек сам назвал срок: ждём его. Откладываем не больше трёх раз, чтобы не ходить по кругу.
  if (result.decision === 'later' && reminder.moved < 3) return reminders.update(reminder.id, { due: result.at, since: result.at - (series ? (state.nudges[reminder.step]?.hours || 0) * HOUR : 0), moved: reminder.moved + 1, why: result.why });
  if (result.decision !== 'send') return reminders.update(reminder.id, { status: 'skipped', why: result.why || 'просил написать позже', done_at: now });
  let text = result.reply;
  if (!text && reminder.kind === 'asked') text = `Вы просили напомнить: ${reminder.about}`;
  if (!text && reminder.kind === 'owner') await tellOwner(`⚠️ Не получилось составить сообщение для ${who(client)}: ${reminder.about}. Напишите, пожалуйста, сами.`, { client: client.id });
  await reminders.update(reminder.id, { status: text ? 'sent' : 'failed', why: result.why || '', done_at: now }); // сначала отметка, чтобы не отправить дважды
  if (series && !last) await nextStep(reminder, now);
  if (!text) return undefined;
  reminded.set(client.id, Date.now());
  if (nudge) await clients.update(client.id, { nudged_at: new Date() });
  else await spread(client, context, reminder, now);
  return deliver(client, text);
}
// Следующее по плану. Если это ушло с опозданием (ждали утра), то и следующее не идёт сразу за ним.
async function nextStep({ client, step, about: reason, since, due }, now) {
  const from = state.nudges[step], next = state.nudges[step + 1];
  if (!state.remind || !next) return;
  const start = since || due - (from?.hours || 0) * HOUR, gap = (next.hours - (from?.hours || 0)) * HOUR;
  await reminders.add(client, 'nudge', reason, Math.max(start + next.hours * HOUR, now + gap / 2), { step: step + 1, since: start });
}
// Написали по просьбе: два сообщения в один день не шлём, а если и на это не ответят, один раз вернёмся по плану.
async function spread(client, { lead, past }, reminder, now) {
  const [waiting] = (await reminders.waiting(client.id)).filter((r) => r.kind === 'nudge');
  if (waiting) { if (waiting.due < now + 20 * HOUR) await reminders.update(waiting.id, { due: now + 20 * HOUR }); return; }
  if (reminder.kind !== 'asked' || !state.remind || client.silent || active(lead) || past || await tired(client.id, now)) return;
  const step = state.nudges.length - 1;
  await reminders.add(client.id, 'nudge', reminder.about, now + Math.max(20, state.nudges[step].hours) * HOUR, { step, since: now });
}

// Кнопка «Напомнить». Что уже отправлено по расписанию, второй раз не уйдёт: выбираем, когда подошла очередь.
export const remindNow = (id) => inOrder(id, async () => {
  if (!isTest(id) && Date.now() - (reminded.get(id) || 0) < MINUTE) return undefined;
  const waiting = await reminders.waiting(id), next = waiting.find((r) => r.kind === 'nudge') || waiting[0];
  return remind(next || await reminders.add(id, 'nudge', hiring() ? 'закончить анкету' : 'продолжить разговор и помочь с выбором', Date.now(), { step: -1 }), { force: true });
});

// Что осталось после сбоя, перезапуска или защиты от спама: ответить, дослать, дооценить.
const broken = new Map();
async function catchUp(now) {
  const each = async (list, key, job) => {
    const free = list.filter((x) => !queues.has(key(x))); // с остальными бот занят прямо сейчас
    for (let i = 0; i < free.length; i += 10) await Promise.all(free.slice(i, i + 10).map((x) => inOrder(key(x), () => job(x)).catch((err) => console.error('после сбоя:', err.message))));
  };
  const people = new Set([...(await messages.unanswered(now - 12 * HOUR)).map((m) => m.client), ...held]);
  await each([...people], (id) => id, async (id) => {
    const client = await clients.get(id), [last] = await messages.recent(id, 1);
    if (!client || client.paused || client.blocked || (last?.role !== 'user' && !held.has(id))) return void held.delete(id);
    if (overLimit(id)) return;
    held.delete(id);
    try {
      await answer(client);
      broken.delete(id);
    } catch (err) {
      broken.set(id, (broken.get(id) || 0) + 1);
      if (broken.get(id) < 3) throw err;
      broken.delete(id);
      await tellOwner(t`⚠️ Не получилось ответить: ${who(client)}. Напишите ему сами.`, { client: id });
      await deliver(client, 'Извините, у нас небольшие неполадки. Менеджер прочитает сообщение и ответит вам сам.');
    }
  });
  await each(await messages.unsent(now - 6 * HOUR), (m) => m.client, async ({ id, client }) => {
    const [last] = await messages.recent(client, 1);
    if (last?.id === id && last.failed) await transmit(await clients.get(client), last);
  });
  await each(await leads.unjudged(), (l) => l.client, async ({ id, client }) => {
    const lead = await leads.get(id);
    if (lead && !lead.verdict) await checkForm(await clients.get(client), lead);
  });
}

async function onTime(id, now) {
  const reminder = await reminders.get(id), client = reminder && await clients.get(reminder.client), { kind, about: reason } = reminder || {};
  if (reminder?.status !== 'waiting' || reminder.due > now) return undefined; // уже ушло или его перенесли
  const cancel = () => reminders.update(reminder.id, { status: 'cancelled' });
  if (kind === 'owner') {
    const problem = client.blocked ? t`клиент закрыл чат с ботом` : client.silent ? 'этот человек просил ему не писать' : now - reminder.due > DAY ? 'бот был выключен в назначенное время' : '';
    if (!problem) return remind(reminder, { now });
    await cancel();
    return tellOwner(`⚠️ Не написал: ${who(client)}. Причина: ${problem}.\nПоручение было: ${reason}`, { client: client.id });
  }
  if (client.blocked || (kind === 'asked' && now - reminder.due > DAY) || (kind === 'nudge' && (client.paused || client.silent))) return cancel();
  if (!client.paused) return remind(reminder, { now });
  await reminders.update(reminder.id, { status: 'sent', done_at: now });
  return tellOwner(`⏰ ${who(client)} просил напомнить: ${reason}. Разговор ведёте вы.`, { client: client.id });
}

let sweeping = false;
export async function sweep(now = Date.now()) {
  if (sweeping) return;
  sweeping = true;
  try {
    if (out.ready()) await catchUp(now);
    const hour = new Date(now).getHours();
    const daytime = hour >= state.dayFrom && hour < state.dayTo;
    await reminders.expire(now - 3 * DAY); // компьютер был выключен: старое уже не к месту
    const due = await reminders.due(now, daytime, state.remind); // ночью первым не пишем
    for (let i = 0; i < due.length; i += 10) await Promise.all(due.slice(i, i + 10).map((r) => inOrder(r.client, () => onTime(r.id, now)).catch((err) => console.error('напоминание:', err.message))));
    if (!daytime) return;
    for (const q of await questions.stale(now - 30 * MINUTE)) {
      await questions.alerted(q.id);
      const client = await clients.get(q.client);
      await tellOwner(`⏰ ${who(client)} всё ещё ждёт ответа:\n«${showPhones(client, q.text)}»`, { question: q.id, client: client.id });
    }
    for (const l of await leads.stale(now - 2 * HOUR)) {
      await leads.update(l.id, { alerted: true });
      await tellOwner(t`⏰ Заявка ждёт больше двух часов\n${l.name} ${l.contact}\n${l.verdict ? `По требованиям: ${VERDICT[l.verdict]}` : l.items}`, { lead: l.id, client: l.client });
    }
  } finally { sweeping = false; }
}

export async function card(id) {
  const client = await clients.get(id);
  if (!client) return null;
  return {
    ...client, title: who(client), waiting: (await questions.open(id)).map((q) => ({ id: q.id, text: showPhones(client, q.text) })),
    messages: (await messages.recent(id, 100)).map((m) => ({ ...m, content: showPhones(client, m.content) })),
    reminders: (await reminders.waiting(id)).filter((r) => state.remind || r.kind !== 'nudge' || r.step < 0).map((r) => ({ ...r, due: daylight(r), about: showPhones(client, r.about), why: showPhones(client, r.why) })), reminded: (await reminders.decided(id)).map((r) => ({ ...r, why: showPhones(client, r.why) })),
    leads: await Promise.all((await leads.of(id)).map(async (l) => ({ ...l, history: await leads.history(l.id) }))),
  };
}
