// Связь с Telegram. Владелец учит бота и ведёт клиентов, все остальные для бота — клиенты.
import { createQueue } from './incoming.mjs';
import { forgetWaiting } from './business-inbox.mjs';
import { binding, businessState, choice, invalidateBusiness, isWork, isWhatsApp, routeProblem, workId } from './business.mjs';
import { language } from './dialogue.mjs';
import { DbError, clients, inbox, leads, keepOut, messages, newLinkCode, questions, rules, save, secrets, shopName, stages, state, t, tgRefs } from './store.mjs';
import { copyOut, hear, money, VOICE_BYTES, VOICE_SECONDS } from './brain.mjs';
import * as core from './core.mjs';

const BASE = (process.env.TELEGRAM_BASE_URL || 'https://api.telegram.org').replace(/\/+$/, '');
const TEACH = '🎓 Учить', TEST = '🧪 Проверить', KNOW = '📋 Что я знаю', BACK = '🤖 Вернуть бота';
const LEADS = ['🛒 Заявки', '🗂 Анкеты'], leadsButton = () => LEADS[hiring() ? 1 : 0]; // старая клавиатура тоже должна работать
const hiring = () => state.mode === 'hiring';
const keyboard = () => ({ keyboard: [[{ text: TEACH }, { text: TEST }], [{ text: leadsButton() }, { text: KNOW }]], resize_keyboard: true });
const TALKING = { keyboard: [[{ text: BACK }]], resize_keyboard: true };
const help = () => t`Вы подключены как владелец. Учить меня можете только вы.

${TEACH}: пишите обычными словами. Например: ${hiring() ? '«Расспроси меня про пассажирские рейсы и составь черновик вакансии». Можно прислать описание вакансии целиком.' : '«Доставка бесплатная от $100» или «Часы подорожали до $95». Можно прислать прайс целиком.'} Я покажу, что понял, и запомню после вашего «да». Можно голосовым или фото. Не знаете, с чего начать, — напишите «расспроси меня», и я сам задам вопросы.

${TEST}: пишите мне как клиент. Если ответ плохой, нажмите «Исправить» и объясните, как надо.

${hiring() ? 'Если кандидат замолчал, я проверю, уместно ли напомнить о вакансии. Стандартный план — через 2, 8 и 20 часов. О личной связи через 2 и 7 дней сообщает Hermes при включённом расписании.' : 'Если покупатель замолчал, я проверю, уместно ли напомнить о заказе.'} Спросите «Кому напишешь?» или задайте свой план.

${leadsButton()}: открытые заявки. Если хотите сами поговорить с клиентом, нажмите «Отвечу сам».

Если клиент спросит то, чего я не знаю, я пришлю вопрос сюда.`;

export const bot = { username: '', status: 'off', error: '', id:0, secretary:false, lastPoll:0, lastFailure:0, lastSent:0 };
export const hasPending = () => pending.size>0 || working.size>0;
let generation = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, params = {}, timeout = 20000, token = secrets.telegram) {
  let data;
  try {
    const res = await fetch(`${BASE}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params), signal: AbortSignal.timeout(timeout),
    });
    data = await res.json();
  } catch { throw Object.assign(new Error('Нет связи с Telegram.'), { code: 0 }); } // адрес содержит токен, в журнал его не пишем
  if (!data.ok) throw Object.assign(new Error(`Telegram не принял запрос (${Number(data.error_code)||0}).`), { code: data.error_code, wait: data.parameters?.retry_after });
  return data.result;
}

// Связь оборвалась или Telegram занят: пробуем ещё. Остальные ошибки повтор не исправит.
async function firmly(method, params) {
  for (let attempt = 0; ; attempt++) {
    try { return await call(method, params); } catch (err) {
      if (attempt >= 2 || !(err.code === 0 || err.code === 429 || err.code >= 500)) throw err;
      await sleep(err.wait ? Math.min(err.wait, 60) * 1000 : 1000 * 3 ** attempt);
    }
  }
}
async function send(chat, text, markup) {
  const parts = text.match(/[\s\S]{1,4000}/g) || [];
  let sent;
  for (const [i, part] of parts.entries()) sent = await firmly('sendMessage', { chat_id: chat, text: part, ...(markup && i === parts.length - 1 ? { reply_markup: markup } : {}) });
  return sent;
}
const buttons = (...rows) => ({ inline_keyboard: rows.map((row) => row.map(([text, callback_data]) => ({ text, callback_data }))) });
const typing = (chat) => call('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {});

// ---------- Голосовые и фото ----------

const PICTURES = ['image/jpeg', 'image/png', 'image/webp'];
// Голосовые и фото бот понимает. Остальное (резюме, видео) он не открывает, но передаёт человеку.
function mediaOf(message) {
  const { voice, audio, photo, document, video, video_note: round, animation } = message, sound = voice || (audio?.mime_type === 'audio/ogg' ? audio : null);
  if (sound) return { kind: 'voice', id: sound.file_id, mime: 'audio/ogg', seconds: sound.duration || 0, bytes: sound.file_size || 0 };
  if (photo?.length) return { kind: 'photo', id: photo.at(-1).file_id, mime: 'image/jpeg' };
  if (PICTURES.includes(document?.mime_type) && (document.file_size || 0) < 15e6) return { kind: 'photo', id: document.file_id, mime: document.mime_type };
  const named = ({ file_id: id, mime_type: mime = '', file_name: name = '' }, kind) => ({ kind, id, mime, name: name.slice(0, 120) });
  if (animation) return named(animation, 'gif'); // у анимации заполнен и document, поэтому она раньше
  if (document) return named(document, 'file');
  if (video) return named(video, 'video');
  if (round) return named(round, 'round');
  if (audio) return named(audio, 'audio');
  return null;
}
const SEND = { voice: ['sendVoice', 'voice'], file: ['sendDocument', 'document'], video: ['sendVideo', 'video'], round: ['sendVideoNote', 'video_note'], audio: ['sendAudio', 'audio'], gif: ['sendAnimation', 'animation'] };
const readable = (media) => ['voice', 'photo'].includes(media.kind);
// Карточка контакта — это телефон, стикер — чаще всего «👍».
function textOf({ text, caption, contact, sticker, location, venue, poll, from }) {
  if (location) return `📎 геопозиция${venue ? ` (${[venue.title, venue.address].filter(Boolean).join(', ')})` : ''}: https://maps.google.com/?q=${location.latitude.toFixed(5)},${location.longitude.toFixed(5)}`; // точку пересылаем ссылкой на карту
  if (poll) return '📎 опрос';
  if (!contact) return (text ?? caption ?? sticker?.emoji ?? '').trim();
  const phone = `+${String(contact.phone_number).replace(/\D/g, '')}`;
  return contact.user_id === from.id ? `Мой телефон: ${phone}` : `Контакт: ${[contact.first_name, contact.last_name].filter(Boolean).join(' ')} ${phone}`;
}
export async function download(id) {
  const { file_path } = await call('getFile', { file_id: id });
  const res = await fetch(`${BASE}/file/bot${secrets.telegram}/${file_path}`, { signal: AbortSignal.timeout(60000) }).catch(() => null);
  if (!res?.ok) throw new Error('Telegram не отдал файл.'); // адрес содержит токен, в журнал его не пишем
  return Buffer.from(await res.arrayBuffer());
}
// Пересылаем по номеру файла: он уже лежит в Telegram.
async function sendFile(chat, { kind, id }, caption, post=firmly) {
  const words = caption && !['voice', 'round'].includes(kind) ? { caption: caption.slice(0, 1000) } : {};
  if (SEND[kind]) return post(SEND[kind][0], { chat_id: chat, [SEND[kind][1]]: id, ...words });
  return post('sendPhoto', { chat_id: chat, photo: id, ...words }).catch((err) => {
    if (err.code !== 400) throw err;
    return post('sendDocument', { chat_id: chat, document: id, ...words }); // фото, присланное файлом
  });
}

// ---------- Исходящие ----------

function markupFor(item) {
  const take = ['✋ Отвечу сам', `take:${item.client}`];
  if (item.proposal) return buttons([[item.changes?.every((c) => c.op === 'write') ? '✅ Отправить' : item.changes?.every((c) => c.op === 'quiet') ? '✅ Да' : '✅ Запомнить', `yes:${item.proposal}`], ['✖️ Не надо', `no:${item.proposal}`]]);
  if (item.question) return buttons([['💬 Ответить клиенту', `answer:${item.question}`]], [take]);
  if (item.lead) {
    const next = stages.all().filter((s) => s.id !== 'new').map((s) => [s.name, `lead:${item.lead}:${s.id}`]);
    return buttons(...Array.from({ length: Math.ceil(next.length / 3) }, (_, i) => next.slice(i * 3, i * 3 + 3)), [take]);
  }
  if (item.take) return buttons([take]);
  if (item.client) return buttons([[BACK, `free:${item.client}`]]);
  return undefined;
}

core.out.owner = async (item, files = []) => {
  if (!state.owner || bot.status !== 'on') return false;
  try {
    // Содержимое чатов и вложения WhatsApp не дублируем в Telegram.
    const wa=isWhatsApp(item.client);
    const text=wa ? 'WhatsApp · '+(await clients.get(item.client))?.ref+' · Откройте чат в CRM.' : item.text;
    const sent = await send(state.owner.id, text, markupFor(item));
    // Ответ на предложение — это разговор с ботом, а не сообщение человеку, о котором шла речь.
    if ((item.question || item.client) && !item.proposal) await tgRefs.add(sent.message_id, item);
    for (const file of wa ? [] : files) {
      const copy = await sendFile(state.owner.id, file);
      await tgRefs.add(copy.message_id, item); // ответить можно и на само фото
    }
    return true;
  } catch (err) { console.error('telegram, владелец:', err.message); return false; }
};

// Сообщение бизнеса никогда не отправляем как обычное личное сообщение бота.
// Сетевой тайм-аут неоднозначен. При нём не повторяем отправку вслепую.
async function businessSend(person,text,files=[],manual=false,prompt=false) {
  const ids=[];
  async function post(method,params) {
    const latest=await clients.get(person.id);
    const issue=routeProblem(latest,{manual,prompt});
    if (issue || (!manual && (person.handoff!==latest.handoff || person.business?.consent!==latest.business.consent ||
        (person.automationEpoch!=null && person.automationEpoch!==state.automationEpoch)))) {
      throw new DbError(issue || 'Управление диалогом изменилось.');
    }
    const b=latest.business;
    if (b.connection!==person.business?.connection || bot.id!==state.business?.botId || bot.status!=='on') throw new DbError('Подключение рабочего аккаунта изменилось.');
    if (prompt && (b.policy!==state.business.policy || person.business.policy!==state.business.policy)) throw new DbError('Условия обработки данных изменились.');
    const sent=await call(method,{...params,chat_id:b.peer,business_connection_id:b.connection});
    if (!Number.isSafeInteger(sent?.message_id) || sent.message_id<=0) throw new DbError('Telegram не подтвердил отправку сообщения.');
    ids.push(sent.message_id);
    bot.lastSent=Date.now();
    return sent;
  }
  try {
    if (files.length) {
      for (const f of files) await sendFile(person.business.peer,f,text,post);
    } else {
      for (const part of text.match(/[\s\S]{1,4000}/gu) || []) await post('sendMessage',{text:part,link_preview_options:{is_disabled:true}});
    }
    return {businessIds:ids};
  } catch(err) {
    if (!(err instanceof DbError)) bot.lastFailure=Date.now();
    throw err;
  }
}
core.out.ready = () => bot.status === 'on';
core.out.client = async (client, message) => {
  if (isWhatsApp(client.id)) throw new DbError('Выбран другой канал связи.');
  if (client.id === 'test-web' || client.id.startsWith('demo-')) return; // проверка и выдуманные клиенты
  if (client.id === 'test-tg') {
    if (!state.owner) return;
    await send(state.owner.id, (message.owner ? t`Клиент получил: ` : '') + message.content, message.owner ? undefined : buttons([['👎 Исправить', `fix:${message.id}`]]));
    return;
  }
  if (bot.status !== 'on') throw Object.assign(new Error('Бот Telegram не подключён.'), { code: 'off' });
  if (isWork(client.id)) return businessSend(client,message.content,message.files,message.owner);
  if (message.files?.length) {
    for (const file of message.files) await sendFile(client.id, file, file.kind === 'photo' ? message.content.replace(/^📷 ?/u, '') : message.content.split('\n').slice(1).join('\n'));
    return;
  }
  await send(client.id, message.content);
  bot.lastSent=Date.now();
};

// Статус «печатает» на время паузы перед ответом. В проверке и демо не нужен.
core.out.typingTg = async (client) => {
  if (!client || bot.status !== 'on' || /^(?:test-|demo-)/.test(client.id)) return;
  if (isWork(client.id)) {
    const b = (await clients.get(client.id))?.business;
    if (b?.peer && b?.connection) {
      await call('sendChatAction', { chat_id: b.peer, business_connection_id: b.connection, action: 'typing' }).catch(() => {});
    }
    return;
  }
  await typing(client.id);
};

// ---------- Входящие ----------

// Каждое входящее лежит в базе, пока не обработано до конца. Поэтому перезапуск, обрыв связи и сбой базы ничего не теряют.
export async function replay() {
  if (bot.status !== 'on') return;
  for (const update of await inbox.all()) accept(update);
}

async function setMode(changes) {
  Object.assign(state.owner, { answering: null, fixing: null, deciding: false }, changes);
  await save();
}

async function finishTalk(explicit=false) {
  const id = state.owner.talking;
  await setMode({ talking: null });
  if (!id) return '';
  if (!explicit && isWork(id)) return (await clients.get(id))?.paused ?
    'Рабочий чат остался на паузе. Верните ИИ в CRM или через Hermes. ' : '';
  try { await core.release(id); } catch (err) {
    if (err instanceof DbError) return 'Диалог остался у сотрудника. '+err.message+' ';
    throw err;
  }
  const client = await clients.get(id);
  if (isWork(id) && client && !client.business?.consent) return 'Диалог ждёт согласия кандидата. ';
  return client ? t`Клиенту ${core.who(client)} снова отвечаю я. ` : '';
}

// Бота вернули на сайте, а владелец ещё переписывается отсюда: сразу говорим ему об этом, иначе следующие его слова ушли бы человеку.
export async function released(id) {
  if (state.owner?.talking !== id) return;
  await setMode({ talking:null });
  await send(state.owner.id, t`Автоответы в чате возобновлены. То, что вы пишете здесь, клиенту больше не уходит.`, keyboard()).catch((err) => console.error('telegram, владелец:', err.message));
}

// Голосом или фото владелец может и учить бота, и ответить клиенту.
const albums = new Map(); // альбом приходит по одному фото: все его части уходят туда же, куда первая
async function ownerMedia(message, media, caption, update) {
  const { owner } = state, ref = await tgRefs.get(message.reply_to_message?.message_id), album = message.media_group_id;
  const asWords = media.kind === 'voice' ? '🎤 ' : media.kind === 'photo' ? `📷 ${caption}`.trim() : `📎 ${[media.name || 'файл', caption].filter(Boolean).join('\n')}`;
  const file = { kind: media.kind, id: media.id, mime: media.mime, ...(media.name ? { name: media.name } : {}) };
  if (album && albums.has(album)) { const to = albums.get(album); return core.ownerSays(to.client, asWords, 'tg', '', [file], to.question); }
  const talkingTo = ref?.question || ref?.client || owner.answering || owner.talking;
  if (album && talkingTo) {
    const question = !ref?.client && (ref?.question || owner.answering);
    const client = ref?.client || (question ? (await questions.get(question))?.client : owner.talking);
    if (client) { albums.set(album, { client, question }); setTimeout(() => albums.delete(album), 10 * 60000).unref(); }
  }
  if (!talkingTo && !owner.fixing && owner.mode === 'test' && !(owner.deciding && media.kind === 'voice')) {
    await clients.ensure('test-tg');
    return fromClient('test-tg', owner.id, { ...media, caption, load: () => download(media.id) }, update);
  }
  if (!talkingTo && !readable(media)) return send(owner.id, 'В Telegram я читаю текст и фото. Для PDF, Word и Excel откройте «Обучение» на сайте и нажмите скрепку.');
  typing(owner.id);
  if (media.kind === 'voice' && !talkingTo && (media.seconds > VOICE_SECONDS || media.bytes > VOICE_BYTES)) return send(owner.id, 'Голосовое длиннее двух минут не разобрать. Запишите частями.');
  let words = '';
  try {
    if (media.kind === 'voice' && !talkingTo) words = media.seconds > VOICE_SECONDS || media.bytes > VOICE_BYTES ? '' : await hear(await download(media.id));
    else if (!talkingTo) words = await copyOut(await download(media.id), media.mime, caption);
  } catch (err) {
    if (!talkingTo) return send(owner.id, `⚠️ ${err.message}`);
  }
  // Клиенту уходит само голосовое или фото, а в истории рядом лежит текст.
  if (talkingTo) return fromOwner(message, `${asWords}${words}`.trim(), update, [file]);
  if (!words) return send(owner.id, 'На фото не нашёл ничего, что можно запомнить.');
  const text = [caption, words].filter(Boolean).join('\n');
  if (media.kind === 'photo' && !owner.fixing) return core.reviewMaterial(text, 'tg');
  return fromOwner(message, text, update);
}

async function fromOwner(message, text, update, files = []) {
  const { owner } = state;
  if ([TEACH, TEST, KNOW, ...LEADS, BACK].includes(text)) {
    const returned = await finishTalk(text===BACK); // любая кнопка меню заканчивает личный разговор
    if (text === BACK) return send(owner.id, returned || 'Я и так на связи.', keyboard());
    if (text === TEACH) { await setMode({ mode: 'teach' }); return send(owner.id, `${returned}Слушаю. Что запомнить?`, keyboard()); }
    if (text === TEST) {
      await setMode({ mode: 'test' });
      await clients.remove('test-tg');
      return send(owner.id, t`${returned}Теперь вы клиент, разговор начат заново. Чтобы вернуться к обучению, нажмите «${TEACH}».`, keyboard());
    }
    if (text === KNOW) {
      const list = rules.all().map((r) => `• ${r.text}`).join('\n') || 'Пока ничего.';
      const name=shopName();
      const heading=name ? `${hiring() ? 'Компания' : 'Магазин'} «${name}». ` : '';
      return send(owner.id, t`${returned}${heading}Я знаю:\n${list}\n\nЧтобы изменить, просто напишите: «забудь про …» или «теперь …».`, keyboard());
    }
    const open = await leads.open();
    if (!open.length) return send(owner.id, t`${returned}Открытых заявок нет.`, keyboard());
    for (const l of open.reverse()) {
      await send(owner.id, `${stages.get(l.status)?.name} · ${new Date(l.at).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}\n${l.name} ${l.contact}\n${l.answers ? core.formText(l) : l.items}${l.amount ? `\n${money(l.amount)}` : ''}`, markupFor({ lead: l.id, client: l.client }));
    }
    if (open[0].total > open.length) await send(owner.id, t`Это последние ${open.length} из ${open[0].total}. Все остальные — на сайте, в разделе «Заявки».`);
    return undefined;
  }
  const ref = await tgRefs.get(message.reply_to_message?.message_id);
  if (ref && (owner.answering || owner.fixing)) await setMode({}); // ответил на само сообщение: кнопка больше не ждёт, иначе следующие слова ушли бы человеку
  if (ref?.question) return core.ownerAnswer(ref.question, text, 'tg', files);
  if (ref?.client) return core.ownerSays(ref.client, text, 'tg', '', files);
  if (owner.answering) {
    const id = owner.answering;
    await setMode({});
    return core.ownerAnswer(id, text, 'tg', files);
  }
  if (owner.fixing) {
    const id = owner.fixing;
    await core.fixAnswer(id, text, 'tg');
    return setMode({ deciding: true });
  }
  // «Да» после исправления относится к «Запомнить?», даже если идёт проверка бота.
  const deciding = owner.deciding && (core.agrees(text) || core.refuses(text));
  if (owner.deciding) await setMode({});
  if (deciding) return core.ownerMessage(text, 'tg');
  if (owner.talking) return core.ownerSays(owner.talking, text, 'tg', '', files);
  if (owner.mode === 'test') {
    await clients.ensure('test-tg');
    return fromClient('test-tg', owner.id, { text }, update);
  }
  typing(owner.id);
  return core.ownerMessage(text, 'tg');
}

async function onMessage(message, update) {
  const { id, first_name = '', last_name = '', username = '' } = message.from;
  const name = `${first_name} ${last_name}`.trim();
  const text = textOf(message);
  const start = text.match(/^\/start(?:\s+(\S+))?$/);

  // Кнопка Telegram «Управлять ботом» открывает личный чат с обычным ботом.
  const manage=start?.[1]?.match(/^bizChat(\d+)$/);
  if (manage && state.business?.account===id && state.business.confirmed) {
    const c=await clients.get(workId(id,Number(manage[1])));
    return send(id,c ? 'Код чата '+c.ref+'. '+(c.paused?'Отвечаете вы.':'Для перехвата ответьте с рабочего профиля.')+
      ' Управление доступно в CRM и личном чате Hermes.' : 'Чат пока не появился в CRM.');
  }
  if (start?.[1] && start[1] === state.linkCode) {
    state.owner = { id, name, mode: 'teach' };
    newLinkCode(); // ссылка одноразовая
    await save();
    return send(id, help(), keyboard());
  }
  const media = mediaOf(message), part = media ? { ...media, caption: message.caption?.trim() || '', load: () => download(media.id) } : { text };
  // Справка заканчивает личный разговор, как и любая кнопка меню. И если бота уже вернули без нас, слова владельца человеку не отправляем.
  if (state.owner?.id === id && (start || text === '/help' || (state.owner.talking && !(await clients.get(state.owner.talking))?.paused))) {
    const back = await finishTalk();
    if (back) await send(id, back, keyboard());
  }
  if (!text && !media) return state.owner?.id === id ? send(id, 'Я понимаю текст, голосовые и фото.') : undefined; // служебные сообщения Telegram
  if (state.owner?.id === id && media) return ownerMedia(message, media, part.caption, update);
  if (state.owner?.id === id) return start || text === '/help' ? send(id, help(), keyboard()) : fromOwner(message, text, update);

  // В найме бот обслуживает профиль и команды владельца. Вопросы водителей
  // принимаем только в рабочем чате, где есть процедура получения согласия.
  if (hiring()) {
    if (!state.automation || choice(text,false)==='stop') return;
    const channel=businessState();
    const url=channel.active && /^[a-z0-9_]{4,32}$/i.test(channel.username || '') ? 'https://t.me/'+channel.username : '';
    const uk=language(text,message.from.language_code==='uk'?'uk':'ru')==='uk';
    return send(id,url
      ? (uk?'Щоб обговорити вакансію, напишіть у робочий профіль ':'Чтобы обсудить вакансию, напишите в рабочий профиль ')+url
      : uk?'Цей бот не приймає анкети. Зверніться до роботодавця за контактом з оголошення.':'Этот бот не принимает анкеты. Обратитесь к работодателю по контакту из объявления.');
  }
  const client = await clients.ensure(String(id), { name, username });
  if (start?.[1] && !client.source && state.sources.some((s) => s.code === start[1])) await clients.update(client.id, { source: start[1] }); // пришёл по ссылке из объявления
  return start ? core.greet(String(id)).catch((err) => console.error('приветствие:', err.message)) : fromClient(String(id), id, part, update); // недоставленное приветствие бот пошлёт ещё раз сам
}

// Человек исправил сообщение. Бот его ещё не читал — просто берём новый текст, иначе показываем боту как исправление.
async function onEdit(message, update) {
  const { id } = message.from, text = textOf(message), key = String(id);
  if (!text || message.location) return undefined;
  if (state.owner?.id === id) return send(id, 'Исправленные сообщения я не перечитываю. Напишите, что поменять, новым сообщением.');
  if (hiring()) return;
  const part = pending.get(key)?.parts.find((p) => p.from === message.message_id);
  if (part) { part[part.kind ? 'caption' : 'text'] = text; return undefined; }
  const client = await clients.get(key), said = client ? (await messages.recent(key, 20)).filter((m) => m.role === 'user') : [];
  if (said.some((m) => `\n${core.showPhones(client, m.content).replace(/^✏️ /gmu, '')}\n`.includes(`\n${text}\n`))) return undefined; // слова те же, изменилось только оформление
  return client ? fromClient(key, id, { text: `✏️ ${text}` }, update) : undefined;
}

async function onButton(query) {
  const answer = (text) => call('answerCallbackQuery', { callback_query_id: query.id, text }).catch(() => {});
  if (!state.owner || query.from.id !== state.owner.id) return answer('Это может только владелец.');
  const [action, id, extra] = String(query.data).split(':');
  const me = state.owner.id, place = query.message && { chat_id: query.message.chat.id, message_id: query.message.message_id };

  if (action === 'lead') {
    const lead = await core.setLead(id, extra, state.owner.name);
    return answer(lead ? `Этап: ${stages.get(extra).name}` : t`Этой заявки или этапа уже нет.`);
  }
  await answer();
  if (action === 'yes' || action === 'no') {
    if (place) await call('editMessageReplyMarkup', place).catch(() => {});
    if (state.owner.deciding) await setMode({ answering: state.owner.answering, fixing: state.owner.fixing }); // решил кнопкой: следующее «да» уже не об этом
    return core.decide(id, action === 'yes', 'tg');
  }
  if (action === 'answer') {
    await setMode({ answering: Number(id) });
    return send(me, t`Напишите ответ, я передам его клиенту слово в слово.`);
  }
  if (action === 'fix') {
    await setMode({ fixing: Number(id) });
    return send(me, 'Как надо было ответить? Напишите или скажите своими словами.');
  }
  if (action === 'take') {
    const back = state.owner.talking && state.owner.talking !== id ? await finishTalk() : '';
    const client = await core.takeOver(id);
    if (!client) return send(me, 'Этого разговора уже нет.');
    await setMode({ talking: id });
    return send(me, back + t`Теперь с клиентом ${core.who(client)} говорите вы. Всё, что вы напишете, уйдёт ему слово в слово, а я молчу. Закончите — нажмите «${BACK}».`, TALKING);
  }
  if (action === 'free') {
    if (state.owner.talking === id) return send(me, await finishTalk(true), keyboard());
    try { await core.release(id); } catch (err) {
      if (err instanceof DbError) return send(me,err.message,keyboard());
      throw err;
    }
    return send(me, 'Хорошо, снова отвечаю я.', keyboard());
  }
  return undefined;
}

const workIO={
  get botId() { return bot.id; },
  part(m) {
    const media=mediaOf(m);
    return { from:m.message_id, ...(media ? { ...media,caption:m.caption?.trim() || '',load:()=>download(media.id) } : { text:textOf(m) }) };
  },
  load:download,
  order:'tg-business',
  typing:(person,chat)=>person ? call('sendChatAction',{chat_id:person.business.peer, business_connection_id:person.business.connection,action:'typing'}) : typing(chat),
  failure:err=>console.error('telegram:',err.message),
  async exhausted(chat) {
    if (chat==null) { bot.lastFailure=Date.now(); return; }
    await send(chat, chat === state.owner?.id ? '⚠️ Не получилось выполнить. Попробуйте ещё раз.' : 'Извините, у нас небольшие неполадки. Напишите, пожалуйста, ещё раз чуть позже.').catch(() => {});
  },
  testError(chat,err) {
    console.error('проверка:', err.message);
    send(chat, '⚠️ Не получилось ответить. Попробуйте ещё раз.').catch(() => {});
  },
  notice: (person,text)=>businessSend(person,text,[],false,true),
  notify(person,text) {
    if (state.owner && bot.status==='on') {
      const owner=state.owner.id;
      core.inOrder('tg-notify',()=>owner===state.owner?.id && send(owner,`Чат ${person.ref}. ${text}`))
        .catch(()=>{bot.lastFailure=Date.now();});
    }
  },
};

const queue=createQueue(workIO);
const {working,pending,fromClient,finish,failed,LATER}=queue;
core.out.incoming = id => pending.has(id);
export const notifyWorker = workIO.notify;
export function accept(update) {
  const id = update.update_id, message = update.message || update.edited_message, from = message?.from || update.callback_query?.from;
  if (working.has(id)) return;
  working.add(id);
  const event=update.business_message || update.edited_business_message || update.deleted_business_messages;
  if (update.business_connection || event || update.prepared) {
    return queue.handleBusiness(update,event);
  }
  const ours = from && !from.is_bot && (!message || message.chat?.type === 'private');
  const job = () => (update.message ? onMessage(message, update) : message ? onEdit(message, update) : onButton(update.callback_query));
  return (ours ? core.inOrder(`tg-${from.id}`, job) : Promise.resolve())
    .then((result) => (result === LATER ? undefined : finish([id])), (err) => failed([id], from.id, err));
}

async function poll(mine) {
  let pause = 1000;
  while (mine === generation) {
    try {
      const updates = await call('getUpdates', { offset: state.tgOffset, timeout: 50, allowed_updates: ['message','edited_message','callback_query','business_connection','business_message','edited_business_message','deleted_business_messages'] }, 65000);
      if (mine !== generation) return;
      Object.assign(bot, { status: 'on', error: '',lastPoll:Date.now() });
      pause = 1000;
      if (!updates.length) continue;
      // Пока сообщения не записаны, Telegram о них помнит: не вышло записать — получим их ещё раз.
      await inbox.put(updates, updates.at(-1).update_id + 1).catch(() => { throw new Error('База данных не отвечает. Сообщения пока ждут в Telegram.'); });
      updates.forEach(accept);
    } catch (err) {
      if (mine !== generation) return;
      if (err.code === 401) { Object.assign(bot, { status: 'off', error: 'Telegram не принял токен.' }); return; }
      bot.error = err.code === 409 ? 'Этот бот уже подключён к другой программе. Создайте для этого нового.' : err.message;
      await sleep(err.wait ? err.wait * 1000 : pause);
      pause = Math.min(pause * 2, 30000);
    }
  }
}

export async function connect(token) {
  const me = await call('getMe', {}, 20000, token).catch((err) => {
    throw new Error(err.code === 401 || err.code === 404 ? 'Telegram не принял токен. Скопируйте его из @BotFather целиком.' : err.message);
  });
  stop();
  if (secrets.telegram !== token) {
    if (secrets.telegram) {
      state.owner=null;
      state.business=null;
      newLinkCode();
    }
    secrets.telegram = token;
    keepOut('telegram', false);
    state.tgOffset = 0;
    await inbox.clear();
    await tgRefs.clear();
    await save();
  }
  Object.assign(bot, { id:me.id, secretary:!!me.can_connect_to_business,username:me.username,status:'on',error:'',lastPoll:Date.now() });
  await verifyBusiness();
  await replay(); // то, что не успели до перезапуска
  poll(++generation);
}

export async function verifyBusiness() {
  const b=state.business;
  if (!b || b.botId!==bot.id) return;
  const live=await call('getBusinessConnection',{business_connection_id:b.id}).catch(()=>null);
  if (state.business!==b) return;
  if (!live || live.id!==b.id || live.user?.id!==b.account) { invalidateBusiness(); return; }
  const changed=b.rights!==(live.is_enabled===true && live.rights?.can_reply===true) || b.connected!==live.is_enabled;
  if (binding(bot.id,live) && changed) await save();
}

// Перед остановкой: новое не берём, начатое доделываем. Остальное ждёт в базе.
export function stop() {
  generation++;
  invalidateBusiness(); forgetWaiting(false);
  queue.stop();
}

// При запуске программы: если сети ещё нет, пробуем снова.
export async function resume() {
  if (!secrets.telegram) return;
  const mine = generation;
  for (let pause = 2000; mine === generation; pause = Math.min(pause * 2, 60000)) {
    try { return await connect(secrets.telegram); } catch (err) {
      bot.error = err.message;
      if (/токен/.test(err.message)) return;
      await sleep(pause);
    }
  }
}
export async function disconnect() {
  stop();
  working.clear();
  await inbox.clear();
  delete secrets.telegram;
  keepOut('telegram', true);
  state.owner = null;
  state.business = null;
  newLinkCode();
  await save();
  Object.assign(bot, { id:0, username:'',status:'off',error:'',secretary:false,lastPoll:0 });
}
