// Логика бота: обучение, разговоры с людьми, анкеты и заявки, напоминания.
// Учить бота может только владелец: сообщения клиентов попадают сюда другой дорогой (clientMessage).
import { clients, feed, leads, messages, proposals, questions, reminders, rules, save, stages, state, t } from './store.mjs';
import { ALL_KINDS } from './mode.mjs';
import { askRecruiter, askReminder, askSeller, askTeacher, hear, judge, look, ModelError, money, verdictOf, VOICE_BYTES, VOICE_SECONDS } from './brain.mjs';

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

export function describe(changes) {
  const was = (id) => rules.get(id)?.text || '';
  return changes.map((c) => {
    if (c.op === 'add') return `➕ ${ALL_KINDS[c.kind]}: ${c.text}`;
    if (c.op === 'update') return `✏️ Было: ${was(c.id)}\n     Станет: ${c.text}`;
    if (c.op === 'delete') return `🗑 Забыть: ${was(c.id)}`;
    return t`🏪 Название магазина: ${c.text}`;
  }).join('\n');
}

const YES = /^(да|ага|ок|окей|верно|сохрани(ть)?|запомни|\+)[.!\s]*$/i;
const NO = /^(нет|отмена|не надо|не сохраняй)[.!\s]*$/i;

async function teach(text, { context, quiet, origin, client } = {}) {
  const waiting = await proposals.last();
  let answer;
  try {
    answer = await askTeacher(text, { context, pending: waiting && describe(waiting.changes) });
  } catch (err) {
    if (!(err instanceof ModelError)) throw err;
    return tellOwner(`⚠️ ${err.message}`, { origin });
  }
  if (!answer.changes.length) {
    return quiet ? undefined : tellOwner(answer.reply || 'Не понял, что запомнить. Скажите по-другому?', { origin });
  }
  if (answer.replaces && waiting) await proposals.remove(waiting.id);
  const proposal = await proposals.add(answer.changes, answer.next);
  return propose({ id: proposal, changes: answer.changes }, { origin, client, warning: answer.warning });
}
const propose = ({ id, changes }, { warning, ...refs }) => tellOwner(`Понял так:\n${describe(changes)}${warning ? `\n\n⚠️ ${warning}` : ''}\n\nЗапомнить?`, { proposal: id, changes, ...refs });

export function ownerMessage(text, origin) {
  return inOrder('owner', async () => {
    await ownerSaid(text);
    const waiting = await proposals.last();
    if (waiting && (YES.test(text) || NO.test(text))) {
      // «Да» относится к предложению, только если о нём и шла речь. Иначе это ответ на вопрос помощника.
      const said = (await feed.recent(40)).filter((m) => m.author === 'bot'), talk = said.filter((m) => m.proposal || !(m.question || m.lead || m.client)).at(-1);
      if (talk?.proposal === waiting.id) {
        if (talk === said.at(-1)) return decideNow(waiting.id, YES.test(text), origin);
        return propose(waiting, { origin }); // между ними пришло что-то ещё: переспросим, чтобы не сохранить случайно
      }
    }
    return teach(text, { origin });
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
    else if (rules.get(c.id)) await rules.update(c.id, c.text);
    else await rules.add('rule', c.text); // запись успели удалить
  }
  return tellOwner(`✅ Запомнил, уже отвечаю по-новому.\n${said}${proposal.next ? `\n\n${proposal.next}` : ''}`, { origin });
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
  // Одно напоминание замолчавшему, не чаще раза в неделю, и не тем, кто уже заказал или просил не писать.
  const often = client.nudged_at && Date.now() - client.nudged_at < 7 * DAY;
  if (state.remind && answer.followUp && !answer.remind && !planned.length && !answer.lead && !answer.complete && !active(lead) && !past && !client.silent && !often) {
    await reminders.add(client.id, 'nudge', answer.followUp, Date.now() + state.remindHours * HOUR);
  }
}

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

const reminded = new Map(); // кому и когда напомнили: двое сотрудников могли нажать кнопку разом
async function remind(reminder) {
  const client = await clients.get(reminder.client);
  const context = { client, ...await about(client.id) };
  let text = '';
  try {
    text = await askReminder(context, reminder);
  } catch (err) {
    if (!(err instanceof ModelError)) throw err;
    if (reminder.tries < 3) return reminders.update(reminder.id, { tries: reminder.tries + 1, due: Date.now() + 30 * MINUTE });
  }
  if (!text && reminder.kind === 'asked') text = `Вы просили напомнить: ${reminder.about}`;
  if (!text) return reminders.update(reminder.id, { status: 'failed' });
  await reminders.update(reminder.id, { status: 'sent' }); // сначала отметка, чтобы не отправить дважды
  reminded.set(client.id, Date.now());
  if (reminder.kind === 'nudge') await clients.update(client.id, { nudged_at: new Date() });
  return deliver(client, text);
}

// Кнопка «Напомнить». Что уже отправлено по расписанию, второй раз не уйдёт: выбираем, когда подошла очередь.
export const remindNow = (id) => inOrder(id, async () => {
  if (!isTest(id) && Date.now() - (reminded.get(id) || 0) < MINUTE) return undefined;
  const [waiting] = await reminders.waiting(id);
  return remind(waiting || await reminders.add(id, 'nudge', hiring() ? 'закончить анкету' : 'продолжить разговор и помочь с выбором', Date.now()));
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

let sweeping = false;
export async function sweep(now = Date.now()) {
  if (sweeping) return;
  sweeping = true;
  try {
    if (out.ready()) await catchUp(now);
    const hour = new Date(now).getHours();
    const daytime = hour >= state.dayFrom && hour < state.dayTo;
    for (const due of await reminders.due(now)) {
      if (due.kind === 'nudge' && !daytime) continue; // ночью первым не пишем
      await inOrder(due.client, async () => {
        const reminder = await reminders.get(due.id), client = await clients.get(due.client);
        if (reminder?.status !== 'waiting' || reminder.due > now) return; // уже ушло или его перенесли
        const late = now - reminder.due > (reminder.kind === 'asked' ? DAY : 3 * DAY); // компьютер был выключен
        if (client.blocked || late || (reminder.kind === 'nudge' && (client.paused || client.silent || !state.remind))) {
          await reminders.update(reminder.id, { status: 'cancelled' });
        } else if (client.paused) {
          await reminders.update(reminder.id, { status: 'sent' });
          await tellOwner(`⏰ ${who(client)} просил напомнить: ${reminder.about}. Разговор ведёте вы.`, { client: client.id });
        } else await remind(reminder);
      }).catch((err) => console.error('напоминание:', err.message));
    }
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
    reminders: await reminders.waiting(id),
    leads: await Promise.all((await leads.of(id)).map(async (l) => ({ ...l, history: await leads.history(l.id) }))),
  };
}
