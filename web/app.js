import { canHear, modelControls, modelById, keyPanel, keyPresent, signature, selected, usageSummary } from '/model-controls.mjs';
import { whatsappPanel, waLabel } from '/whatsapp.mjs';
import { accountLabels, callbackReason, showHealth, showQuality, showReport, showExamples } from '/service.mjs';
import { conversationPanel } from '/conversations.mjs';
import { materials } from '/materials.mjs';
import { after, tagged, words } from '/words.mjs';
import { scheduleControls, zoneName } from '/schedule.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (text, onclick, cls = 'small') => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };
const svg = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const ICONS = {
  panel: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16',
  plus: 'M12 5v14M5 12h14',
  pin: 'M9 4h6M10 4l-1 7-3 3v1h12v-1l-3-3-1-7M12 15v6',
  find: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  back: 'M20 12H4m7-7-7 7 7 7',
  attach: 'M20 11.5 11 20.4a5.5 5.5 0 0 1-7.8-7.8l9.6-9.5a3.9 3.9 0 1 1 5.5 5.5L9 18a2.2 2.2 0 0 1-3.1-3.1L14.5 6',
  mic: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6',
  sendLesson: 'M12 20V4M5 11l7-7 7 7',
  arrow: 'M9 5l7 7-7 7',
  overview: 'M5 20v-7M12 20V4M19 20v-11', leads: 'M4 4h6v16H4zM14 4h6v10h-6z', clients: 'M4 5h16v11H10l-5 4v-4H4z',
  follow: 'M12 4a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 8v5l3.5 2', know: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11M9 8h6',
  teach: 'M4 5h16v10h-8l-4 4v-4H4zM8 10h8', more: 'M5 12h.01M12 12h.01M19 12h.01', setup: 'M4 8h8M18 8h2M4 16h2M12 16h8M15 5.5v5M9 13.5v5',
};
const icon = (name) => { const i = svg('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' }); i.append(svg('path', { d: ICONS[name] })); return i; };
const face = (name) => { const f = el('span', 'face', (name.replace(/^@/, '').match(/[\p{L}\d]/u)?.[0] || '?').toUpperCase()); f.ariaHidden = 'true'; return f; };
const clock = (ms) => new Date(ms).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
const date = (ms) => new Date(ms).toLocaleDateString('ru', { day: 'numeric', month: 'short' });
const today = (ms) => new Date(ms).toDateString() === new Date().toDateString();
const time = (ms) => new Date(ms).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const number = (n, digits = 2) => n.toLocaleString('ru', { maximumFractionDigits: digits });
const money = (n, digits) => (/^[$€£]$/.test(S.currency) ? `${S.currency}${number(n, digits)}` : `${number(n, digits)} ${S.currency}`);
const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '—');

const hiring = () => S?.mode === 'hiring';
const t = tagged(() => S?.mode);
const PAGES = { owner: { overview: 'Обзор', leads: 'Заявки', clients: 'Чаты', follow: 'Напоминания', know: 'База знаний', teach: 'Обучение', setup: 'Настройки' }, manager: { leads: 'Заявки', clients: 'Чаты' } };
let S = null; // общее состояние с сервера
let tab = '', mode = null, person = null, days = 30, only = 'all', invite = '';
const whatsapp=whatsappPanel({$,post,time});
const EXTRA = ['follow', 'know', 'setup']; // на телефоне лежат под кнопкой «Ещё»
const shown = {};
const schedule=scheduleControls($('settings'));
const failedLessons = new Map(), chatDrafts = new Map(), responding = new Set(), pendingLessons=new Map();
const modelPanel=modelControls(()=>S,drawStudio);
let selection = 0, opening = false;
const chatFromHash = () => location.hash.match(/^#teach\/([\w-]+)$/)?.[1];
const currentPage = () => location.hash.slice(1).split('/')[0];
const pageHash = name => name === 'teach' && S?.chatId ? `#teach/${S.chatId}` : `#${name}`;
const statePath = (chat, known = '') => chat
  ? `state?chat=${encodeURIComponent(chat)}` + (known ? `&known=${encodeURIComponent(known)}` : '')
  : 'state';
function rememberChat(s) {
  // В браузере остаётся только идентификатор. Сообщения и названия берём из БД.
  const key = `crm.training.${s.me.id}.${s.mode}`;
  try {
    sessionStorage.setItem(key,s.chatId);
    localStorage.setItem(key,s.chatId);
  } catch { /* В приватном режиме достаточно ссылки. */ }
}
function preferredChat(s) {
  const key = `crm.training.${s.me.id}.${s.mode}`;
  let id;
  try { id = sessionStorage.getItem(key) || localStorage.getItem(key); } catch {}
  return s.chats?.some(c => c.id === id && !c.archived) ? id : null;
}

// Постоянные надписи страницы написаны для продаж. Запоминаем их один раз и меняем слова вместе с режимом.
const fixed = [];
for (const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); walk.nextNode();) if (words(walk.currentNode.data, 'hiring') !== walk.currentNode.data) fixed.push([walk.currentNode, 'data', walk.currentNode.data]);
for (const e of document.querySelectorAll('[placeholder], [aria-label]')) for (const a of ['placeholder', 'ariaLabel']) if (e[a] && words(e[a], 'hiring') !== e[a]) fixed.push([e, a, e[a]]);
let worded = '';
function setWords() {
  if (worded === S.mode) return;
  worded = S.mode;
  for (const [node, key, text] of fixed) node[key] = words(text, S.mode);
  for (const key of Object.keys(shown)) delete shown[key];
  document.querySelectorAll('#nav [data-tab]').forEach((b) => { b.children[1].textContent = words(PAGES[S.me.role][b.dataset.tab], S.mode); });
  $('wonOption').textContent = hiring() ? 'Вышел на линию' : 'Деньги получены';
  $('knowAsk').placeholder = hiring() ? 'Скажите словами, что добавить или поменять: «Стаж теперь от 5 лет»' : 'Скажите словами, что добавить или поменять: «Доставка теперь $5»';
  $('followAsk').placeholder = hiring() ? 'Например, не повторяй вопрос про документы' : 'Например, не предлагай созвон дважды';
  $('lesson').placeholder = 'Напишите сообщение…';
  $('client').placeholder = hiring() ? 'Здравствуйте, ищу работу…' : 'Здравствуйте, …';
}

// ---------- Связь с программой ----------

class Outside extends Error {}
async function ask(path, body, options) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body === undefined ? (options || {}) : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('CRM не отвечает. Проверьте интернет или сервер.'); }
  if (options && res.status === 304) return null;
  if (options && res.ok) options.etag = res.headers.get('etag');
  const data = await res.json().catch(() => ({ error: 'Сервер ответил непонятно. Обновите страницу.' }));
  if (res.status === 401 && path !== 'login') throw Object.assign(new Outside(data.error), { empty: data.empty });
  if (!res.ok) throw new Error(data.error);
  return data;
}
function showError(text) { $('error').textContent = text; $('error').hidden = !text; }
async function post(action, body = {}) {
  showError('');
  try {
    const session = S, request = selection;
    let data = await ask(action, { ...body, expectedMode: session?.mode, chatId: session?.chatId });
    if (action === 'mode' && data.chats) {
      const wanted = preferredChat(data);
      if (wanted && wanted !== data.chatId) data = await ask(statePath(wanted));
    }
    if (!S || session.me.id !== S.me.id || session.mode !== S.mode && data.mode !== S.mode) return null;
    if (data.version >= S.version && !opening && request === selection && session.chatId === S.chatId) render(data);
    return data;
  } catch (err) {
    if (err instanceof Outside) showGate(err.empty); else showError(err.message);
    return null;
  }
}

// Перерисовываем блок, только если он изменился: так не сбиваются прокрутка и фокус.
function block(id, data, draw) {
  const key = JSON.stringify(data);
  if (shown[id] === key) return;
  shown[id] = key;
  const box = $(id);
  box.replaceChildren(...draw(data));
  if (box.classList.contains('log')) box.scrollTop = box.scrollHeight;
}

// ---------- Вход ----------

function gateError(text) { $('gateError').textContent = text; $('gateError').hidden = !text; }
function showGate(empty) {
  $('app').hidden = true;
  $('tip').hidden = true;
  if (!$('gate').hidden) return;
  if (S) clearWorkspace();
  S = null;
  $('gate').hidden = false;
  $('gateTitle').textContent = 'Вход';
  $('gateText').textContent = empty ? 'Вход ещё не создан. Попросите у Hermes ссылку для владельца или выполните на сервере: node cli.mjs invite owner "Ваше имя"' : '';
  $('gateSend').textContent = 'Войти';
  $('password').autocomplete = 'current-password';
  $('login').readOnly = false;
}
async function openInvite(token) {
  history.replaceState(null, '', '/'); // ссылка не должна остаться в адресной строке
  showGate();
  gateError('');
  $('password').value = '';
  try {
    const info = await ask('inviteInfo', { token });
    invite = token;
    $('gateTitle').textContent = `Здравствуйте, ${info.name}`;
    $('gateText').textContent = info.login ? 'Придумайте новый пароль: не меньше 10 символов.' : `Вы подключаетесь как ${info.role.toLowerCase()}. Придумайте логин и пароль, не меньше 10 символов.`;
    $('login').value = info.login;
    $('login').readOnly = Boolean(info.login);
    $('password').autocomplete = 'new-password';
    $('gateSend').textContent = 'Сохранить и войти';
  } catch (err) { gateError(err.message); }
}
$('gateForm').onsubmit = async (e) => {
  e.preventDefault();
  gateError('');
  $('gateSend').disabled = true;
  try {
    await ask(invite ? 'accept' : 'login', { token: invite, login: $('login').value, password: $('password').value });
    invite = '';
    $('gateForm').reset();
    $('password').type = 'password';
    await refresh();
  } catch (err) { gateError(err.message); }
  $('gateSend').disabled = false;
};
$('showPassword').onchange = () => { $('password').type = $('showPassword').checked ? 'text' : 'password'; };
$('logout').onclick = async () => { await ask('logout', {}).catch(() => {}); location.reload(); };

// ---------- Общее ----------

function chatMeter(meter,usage,id) {
  if (meter.dataset.chat!==id) meter.open=false;
  meter.dataset.chat=id;
  const value=usageSummary(usage);
  let title=meter.querySelector('summary');
  if (!title) { title=el('summary'); meter.append(title,el('div')); }
  const compact=value ? value.label : 'пока нет данных';
  title.textContent='За чат · '+compact;
  meter.lastElementChild.textContent=value
    ? value.detail+' Показаны сохранённые данные по этому чату за всё время. У ранних сообщений статистики может не быть.'
    : 'Когда модель передаст статистику, здесь появятся токены, данные о кэше и расходах. Стоимость прошлых ответов без статистики неизвестна.';
}
function showUsage(box,message) {
  if (S?.me.role!=='owner') return;
  const value=usageSummary(message.inference?.usage);
  if (!value) return;
  const line=el('details','modelUsage');
  line.append(el('summary','',value.label),el('div','',value.detail));
  box.append(line);
}

function openTab(name, keepHash = false) {
  if (tab === 'teach' && name !== tab) {
    selection++; opening = false;
    cancelMedia(); preview.close(); conversations.close();
  }
  tab = name;
  window.scrollTo(0, 0);
  $('nav').classList.remove('open');
  if (!keepHash) history.replaceState(null, '', pageHash(name));
  showError('');
  document.querySelectorAll('[data-page]').forEach((p) => { p.hidden = p.dataset.page !== name; });
  document.querySelectorAll('#nav [data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === name));
  $('more-nav')?.setAttribute('aria-current', EXTRA.includes(name));
  document.querySelectorAll(`[data-page="${name}"] .log`).forEach((l) => { l.scrollTop = l.scrollHeight; });
  if (name==='setup') schedule.tick();
  if (name === 'teach') { busyLabel(); requestAnimationFrame(fitLesson); }
  return loadTab();
}
async function loadTab() {
  $('demoNote').hidden = !S.badges.demo || !['overview', 'clients', 'leads', 'follow'].includes(tab);
  if (tab === 'overview') await loadReport();
  if (tab === 'leads') drawBoard((await post('board'))?.result);
  if (tab === 'follow') drawTurns((await post('followUps'))?.result);
  if (tab === 'clients') { await loadPeople(); if (person) await openPerson(person,false); }
}
const goTo = (client) => { person = client; return openTab('clients'); };

function setMode(next) {
  if (next) {
    if (conversations.active()?.archived) {
      openTab('teach');
      studioView('talk');
      showError('Восстановите беседу из архива или начните новый чат для обучения.');
      return;
    }
    if (lesson.value.trim() || lesson.readOnly || responding.has(S.chatId) || material) {
      showError('В чате обучения уже есть черновик. Сначала завершите или очистите его.');
      return;
    }
    cancelMedia();
    openTab('teach');
    studioView('talk');
  }
  mode = next;
  $('interview').hidden = Boolean(next);
  $('attach').hidden = Boolean(next);
  $('mic').hidden = Boolean(next);
  $('mode').hidden = !next;
  if (next) { $('modeText').textContent = next.title; $('lesson').focus(); }
}

function render(s) {
  pollCache = null;
  const first = !S;
  // Вход мог смениться в соседней вкладке. Строим интерфейс заново с правами нового пользователя.
  if (S && (S.me.id !== s.me.id || S.me.role !== s.me.role)) {
    showGate();
    location.reload();
    return;
  }
  const reset = S && (S.mode !== s.mode || S.db?.kind !== s.db?.kind);
  if (reset) clearWorkspace();
  const changed = reset || S?.chatId !== s.chatId;
  if (changed && S?.chatId && !reset) {
    if (lesson.value || mode || material) chatDrafts.set(S.chatId, { text: lesson.value, material, mode });
    else chatDrafts.delete(S.chatId);
    cancelMedia(); preview.close(); $('review').close();
    for (const bar of bars) bar.since = null;
  }
  S = s;
  if (changed && s.chatId) {
    const draft = chatDrafts.get(s.chatId);
    lesson.value = draft?.text || '';
    setMaterial(draft?.material || null);
    setMode(null);
    if (draft?.mode) {
      mode = draft.mode;
      $('modeText').textContent = mode.title;
      $('mode').hidden = false;
      $('attach').hidden = $('mic').hidden = true;
    }
    rememberChat(s);
    requestAnimationFrame(fitLesson);
  }
  $('gate').hidden = true;
  $('app').hidden = false;
  const pages = PAGES[s.me.role];
  $('brand').textContent = s.shop || t`ИИ-продавец`;
  $('job').textContent = s.shop ? t`ИИ-продавец` : s.mode === 'hiring' ? 'Пассажирские рейсы' : 'Продажи';
  document.title = $('brand').textContent;
  $('meName').textContent = s.me.name;
  if (first) {
    for (const key of Object.keys(shown)) delete shown[key];
    person = null;
    $('nav').replaceChildren(...Object.entries(pages).map(([id, title]) => { const b = button('', () => openTab(id), EXTRA.includes(id) ? 'extra' : ''); b.dataset.tab = id; b.append(icon(id), el('span', '', words(title, s.mode)), el('span', 'count')); return b; }));
    if (s.me.role === 'owner') { const b = button('', () => b.setAttribute('aria-expanded', $('nav').classList.toggle('open')), ''); b.id = 'more-nav'; b.append(icon('more'), el('span', '', 'Ещё')); $('nav').append(b); }
  }
  setWords();
  for (const [id, count] of [['leads', s.badges.fresh], ['clients', s.badges.waiting]]) {
    const badge = document.querySelector(`[data-tab="${id}"] .count`);
    badge.textContent = count;
    badge.title = id === 'leads' ? t`Новые заявки` : 'Ждут ответа';
  }
  document.querySelectorAll('#nav .count').forEach((b) => { b.hidden = !Number(b.textContent); });
  $('demoNote').hidden = !s.badges.demo || !['overview', 'clients', 'leads', 'follow'].includes(tab);
  $('demoNote').querySelector('button').hidden = s.me.role !== 'owner';
  if (s.me.role === 'owner') drawOwner(s);
  if (first) {
    if (!openVoiceSettings()) openTab(Object.hasOwn(pages,currentPage()) ? currentPage() : Object.keys(pages)[0]);
  }
  else if (tab === 'teach' && changed && location.hash !== pageHash('teach')) history.replaceState(null,'',pageHash('teach'));
}

// ---------- Обзор ----------

function openVoiceSettings() {
  if (location.hash!=='#setup/voice' || S?.me.role!=='owner') return false;
  openTab('setup',true);
  document.querySelector('[data-jump="stepGroq"]').click();
  return true;
}
$('settingsNav').addEventListener('click',event=>{
  const button=event.target.closest('[data-jump]');
  if (!button) return;
  const target=$(button.dataset.jump);
  if (!target || target.hidden) return;
  const voice=target.id==='stepGroq';
  history.replaceState(null,'',voice?'#setup/voice':'#setup');
  target.scrollIntoView({block:voice?'center':'start'});
  for (const item of $('settingsNav').children) item.setAttribute('aria-current',String(item===button));
});
function setupStep(id) {
  openTab('setup');
  $(id).scrollIntoView({ block: 'center' });
  $(id).querySelector('input,select')?.focus({ preventScroll: true });
}
function overviewStatus(s,known) {
  const u=s.service,b=u.channel;
  const watch=u.lastWatch && Date.now()-u.lastWatch<=900000;
  const tg=u.online && b.confirmed && ['paused','active'].includes(b.status);
  const wa=u.whatsapp?.online && u.whatsapp.confirmed;
  const profile=tg || wa;
  const ai=s.hasKey && !u.modelError;
  const available=ai && known && (tg && b.active || wa && u.whatsapp.active);
  const title=!u.automation?'На паузе':available?'На связи':'Не готов';
  return {ai,available,watch,profile,tg,wa,title};
}
async function openStage(key) {
  await openTab('leads');
  const picker=$('boardStage');
  if([...picker.options].some(o=>o.value===key)) {
    picker.value=key;
    picker.dispatchEvent(new Event('change'));
  }
}
function drawStart(s) {
  const nobody = !s.badges.clients, known = s.rules.some((r) => r.kind === (hiring() ? 'vacancy' : 'product') && !r.demo);
  const u=s.service, b=u.channel, st=overviewStatus(s,known);
  const activeModel=modelById(s,s.model);
  const modelStep=s.hasKey?keyPanel(activeModel):s.hasDeepseek || s.hasOpen?'stepModel':'stepOpen';
  $('pulse').hidden=$('todayTasks').hidden=!hiring();
  $('todo').hidden=hiring();
  if(hiring()) {
    const indicators=[
      ['Рекрутёр',st.title,st.available,'autoControl'],
      [s.hasKey?s.providers[activeModel.provider]:'Модель ИИ',!s.hasKey?(modelStep==='stepModel'?'Выбрать модель':'Добавить ключ'):u.modelError?'Нужна проверка':u.modelChecked && Date.now()-u.modelChecked<=900000?'Подключён':'Ключ сохранён',st.ai,modelStep],
      ['Рабочий Telegram',st.tg?b.username?'@'+b.username:'Подтверждён':!s.bot.saved?'Не подключён':!u.online?'Нет связи':accountLabels[b.status],st.tg,s.bot.saved?'stepBusiness':'stepBot'],
      ['WhatsApp',waLabel(u.whatsapp),st.wa,'stepWhatsApp'],
      ['Hermes',st.watch?'Проверка в '+clock(u.lastWatch):u.lastWatch?'Проверка устарела':'Нет проверок',st.watch,'stepHermes']
    ];
    block('pulse',indicators,()=>indicators.map(([name,value,ok,id])=>{
      const x=button('',()=>setupStep(id),'signal');
      x.append(el('span','dim',name),el('strong',ok?'positive':'',value));
      x.title=name+' · '+value+' · Открыть настройки';
      return x;
    }));
    const tasks=[
      ['Ждут ответа',s.badges.waiting,()=>{ only='waiting'; many=PEOPLE; person=null; $('search').value=''; openTab('clients'); }],
      ['Новые анкеты',s.badges.fresh,()=>openStage(s.stages.some(t=>t.id==='form')?'form':'new')],
      ['Пора связаться',u.callbacks,async()=>{ await openTab('follow'); $('callbackPanel').scrollIntoView({block:'center'}); }],
      [s.stages.find(t=>t.id==='ready')?.name,s.badges.firstShift,()=>openStage('ready')]
    ].filter(([title])=>title);
    $('todayTasks').hidden=nobody && !u.callbacks && !s.badges.waiting;
    block('todayTasks',tasks,()=>tasks.map(([label,count,go])=>{
      const x=button('',go,'taskJump');x.append(el('b',count?'has':'',count||0),el('span','',label),icon('arrow'));return x;
    }));
  }
  const steps = [
    [hiring()?st.ai:s.hasKey, 'Подключить модель ИИ', 'Выберите OpenUncensored или DeepSeek и сохраните модель бота.', () => setupStep(modelStep)],
    [known, 'Собрать базу знаний в чате', 'Обсудите условия с помощником и подтвердите записи.', () => { openTab('teach'); studioView('talk'); }],
    [known && s.hasKey && s.test.some(m => m.role === 'assistant' && !m.owner && !m.failed), 'Проверить ответы', 'Попробуйте задать вопрос в тестовом чате.', () => { openTab('teach'); studioView('try'); }],
    [hiring()?st.profile:s.bot.saved, hiring()?'Подключить WhatsApp или Telegram':'Подключить Telegram', hiring()?'Выберите канал для откликов и подтвердите профиль.':'Сначала добавьте токен бота CRM.', () => setupStep(hiring()?s.bot.saved && !u.whatsapp?.mode?'stepBusiness':'stepWhatsApp':'stepBot')],
    ...(hiring()?[
      [st.watch && u.reports,'Проверить Hermes и сводки',st.watch?'Включите ежедневный отчёт владельцу.':'Нужен запуск проверки из Hermes.',()=>setupStep('stepHermes')],
      [u.automation && st.available,'Включить автоответы','Для начала ограничьте доступ тестовым чатом.',()=>setupStep('autoControl')]
    ]:[]),
  ];
  const done = steps.filter(([ok]) => ok).length, next = steps.findIndex(([ok]) => !ok);
  $('start').hidden = done === steps.length || s.badges.demo;
  block('start', [steps, s.mode,s.bot.saved], () => {
    const head = el('div', 'row'), meter = el('div', 'meter'), fill = el('i');
    fill.style.width = `${(done / steps.length) * 100}%`;
    meter.append(fill);
    head.append(el('h2', 'large', 'Подготовка к запуску'), el('span', 'dim', `${done} из ${steps.length}`), meter);
    const lines = el('div', 'lines');
    lines.append(...steps.map(([ok, name, why, go], i) => {
      const line = button('', go, `todo-line${ok ? ' done' : i === next ? ' current' : ''}`), text = el('div');
      text.append(el('b', '', name), el('p', 'dim', ok ? 'Готово' : why));
      line.append(el('span', 'mark', ok ? '✓' : String(i + 1)), text, icon('arrow'));
      return line;
    }));
    return [head, lines];
  });
  $('nobody').hidden = !nobody;
  $('report').hidden = $('period').hidden = nobody;
  block('nobody', [s.mode], () => {
    const text = el('div');
    text.append(el('h2', 'large', t`Здесь будет путь клиента`), el('p', 'dim', hiring() ? 'Сколько людей написали, заполнили анкету, подошли и вышли на линию. Пока никто не написал.' : 'Сколько людей написали, оставили заявку и оплатили. Пока никто не написал.'),
      button('Посмотреть демоотчёт', async () => { if (await post('addDemo')) loadTab(); }, 'primary'));
    return [el('div', 'road'), text];
  });
  block('todo', [s.badges, s.mode], ([b]) => [[b.waiting, 'Ждут ответа', () => { only = 'waiting'; many = PEOPLE; openTab('clients'); }], [b.fresh, t`Новые заявки`, () => openTab('leads')]].filter(([n]) => n).map(([n, name, go]) => { const x = button(name, go, 'todo'); x.append(el('span', 'count', n)); return x; }));
}

let asked = 0;
async function loadReport(dim) {
  const mine = ++asked;
  if (dim) $('report').classList.add('loading');
  const r = (await post('numbers', { days }))?.result;
  if (mine !== asked) return; // уже выбрали другой период
  $('report').classList.remove('loading');
  if (r) drawReport(r);
}
function drawReport(r) {
  block('period', days, () => [7, 30, 90].map((n) => { const b = button(`${n} дней`, () => { days = n; loadReport(true); }, ''); b.setAttribute('aria-pressed', n === days); return b; }));
  const versus = (now, was, show) => (!was ? `в прошлый период: ${show(0)}` : now === was ? 'как в прошлый период' : `${now > was ? '+' : '−'}${show(Math.abs(now - was))} к прошлому периоду`);
  const old = r.before, share = r.clients ? Math.round((r.won / r.clients) * 100) : 0;
  const stages = hiring() ? [['Написали', r.clients, old.clients], ['Заполнили анкету', r.leads, old.leads, 'от написавших'], ['Подошли', r.fit, old.fit, 'от анкет'], ['Вышли на линию', r.won, old.won, 'от анкет', r.leads]]
    : [['Написали', r.clients, old.clients], ['Оставили заявку', r.leads, old.leads, 'от написавших'], ['Оплатили', r.won, old.won, 'от заявок']];
  // Главная картинка: сколько людей доходит до каждого шага. Высота столбика — доля от всех написавших.
  block('path', [r, S.mode], () => {
    const top = el('div', 'stages'), wide = 100, gap = 34, high = 100, tall = (n) => (r.clients ? Math.max(n ? 3 : 1, (n / r.clients) * high) : 1);
    const road = svg('svg', { viewBox: `0 0 ${stages.length * wide} ${high}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    stages.forEach(([name, n, was, from, base], i) => {
      const cell = el('div'), note = el('p', 'note_'), x = i * wide, h = tall(n);
      if (from && r.clients) note.append(percent(n, base ?? stages[i - 1][1]), el('span', 'long', ` ${from}`), el('br'));
      note.append(el('span', 'long', versus(n, was, number)));
      cell.append(el('p', 'name', name), el('p', 'value', number(n)), note);
      top.append(cell);
      const last = i === stages.length - 1;
      road.append(svg('path', { class: last ? 'goal' : 'stage', d: `M${x} ${high}V${high - h}H${x + wide - (last ? 0 : gap)}V${high}z` }));
      if (!last) road.append(svg('path', { class: 'flow', d: `M${x + wide - gap} ${high}V${high - h}L${x + wide} ${high - tall(stages[i + 1][1])}V${high}z` }));
    });
    const extra = r.sales > r.won ? (hiring() ? ` Всего за это время на работу вышли ${number(r.sales)}, считая тех, кто написал раньше.` : ` Всего за это время оплат ${number(r.sales)}, считая тех, кто написал раньше.`) : '';
    return [top, road, el('p', 'sum-up', !r.clients ? 'За этот период никто не написал впервые.' : `${hiring() ? `Из 100 написавших на линию выходят ${share}.` : `Из 100 написавших покупают ${share}.`}${extra}`)];
  });
  block('tiles', [r, S.currency, S.mode], () => (hiring() ? [] : [
    ['Выручка', money(r.revenue), r.unpriced ? `Без суммы: ${r.unpriced}. Впишите её в заявках.` : versus(r.revenue, old.revenue, money)],
    ['Оплаты', number(r.sales), versus(r.sales, old.sales, number)],
    ['Средний чек', r.average ? money(r.average) : '—', 'По оплатам с указанной суммой'],
  ]).map(([name, value, note]) => { const tile = el('section', 'card tile'); tile.append(el('p', '', name), el('p', 'value', value), el('p', 'dim', note)); return tile; }));
  $('sourcesCard').hidden = !r.bySource.some((x) => x.name !== 'Без метки');
  block('bySource', [r.bySource, S.mode], () => {
    const line = (tag, cells) => { const tr = el('tr'); tr.append(...cells.map((c) => el(tag, '', c))); return tr; };
    return [line('th', hiring() ? ['Откуда', 'Написали', 'Анкеты', 'Подошли', 'Вышли'] : ['Откуда', 'Написали', 'Заявки', 'Оплатили']),
      ...r.bySource.map((x) => line('td', [x.name, x.clients, x.leads, ...(hiring() ? [x.fit] : []), x.won]))];
  });
  $('missesCard').hidden = !hiring() || !r.misses.length;
  block('misses', r.misses, () => r.misses.map((m) => { const li = el('li'), bar = el('i'); bar.style.width = `${(m.count / r.misses[0].count) * 100}%`; li.append(el('span', '', m.name), el('b', '', number(m.count)), bar); return li; }));
  drawChart(r);
}

// Больше месяца показываем по неделям, иначе столбики сливаются.
function group(r) {
  const day = (text) => { const [y, m, d] = text.split('-').map(Number); return date(new Date(y, m - 1, d)); };
  if (r.days <= 31) return r.byDay.map((d) => ({ ...d, label: day(d.day) }));
  const weeks = [];
  for (let end = r.byDay.length; end > 0; end -= 7) {
    const part = r.byDay.slice(Math.max(0, end - 7), end);
    const total = (key) => part.reduce((sum, d) => sum + d[key], 0);
    weeks.unshift({ label: `${day(part[0].day)} – ${day(part.at(-1).day)}`, short: day(part[0].day), revenue: total('revenue'), sales: total('sales'), clients: total('clients'), leads: total('leads'), won: total('won') });
  }
  return weeks;
}
let chartData = null;
function drawChart(r = chartData) {
  if (!r) return;
  chartData = r;
  const points = group(r), box = $('chart'), width = Math.max(260, box.clientWidth), height = 240, left = 44, bottom = 24, top = 22;
  // В продажах главное — деньги, в найме — сколько людей откликнулось.
  const value = hiring() ? (p) => p.clients : (p) => p.revenue, show_ = hiring() ? number : money;
  const note = hiring() ? (p) => `${p.label} · анкет: ${p.leads}` : (p) => `${p.label} · продаж: ${p.sales}`;
  $('chartTitle').textContent = `${hiring() ? 'Новые кандидаты' : 'Выручка'} ${r.days <= 31 ? 'по дням' : 'по неделям'}`;
  $('chartNote').textContent = hiring() ? 'Кто написал впервые.' : r.revenue ? 'По дате оплаты.' : 'За этот период оплат с суммой нет.';
  block('table', [points, S.currency, S.mode], () => {
    const head = el('tr');
    head.append(...(hiring() ? ['Когда', 'Написали', 'Анкеты', 'Вышли'] : ['Когда', 'Выручка', 'Продажи', 'Новые клиенты']).map((name) => el('th', '', name)));
    return [head, ...[...points].reverse().map((p) => { const tr = el('tr'); tr.append(...[p.label, ...(hiring() ? [number(p.clients), number(p.leads), number(p.won)] : [money(p.revenue), number(p.sales), number(p.clients)])].map((x) => el('td', '', x))); return tr; })];
  });
  const key = JSON.stringify([points, S.currency, width, S.mode]);
  if (shown.chart === key) return;
  shown.chart = key;
  const max = Math.max(...points.map(value)), rough = Math.max(hiring() ? 1 : 0, (max || (hiring() ? 3 : 100)) / 3), power = 10 ** Math.floor(Math.log10(rough));
  const step = (hiring() ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((n) => n * power).find((n) => n >= rough), limit = step * Math.max(1, Math.ceil((max || (hiring() ? 3 : 100)) / step));
  const y = (v) => top + (height - top - bottom) * (1 - v / limit), band = (width - left) / points.length, thick = Math.min(28, Math.max(2, band - 2));
  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', tabindex: 0, 'aria-label': `${$('chartTitle').textContent}. Всего ${show_(points.reduce((sum, p) => sum + value(p), 0))}. Стрелки влево и вправо показывают значения.` });
  const compact = (v) => (limit >= 10000 ? `${number(v / 1000, 1)} тыс` : number(v));
  for (let v = 0; v <= limit + step / 2; v += step) {
    const label = svg('text', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' });
    label.textContent = compact(v);
    root.append(svg('line', { class: 'grid', x1: left, x2: width, y1: y(v), y2: y(v) }), label);
  }
  const every = Math.ceil(points.length / Math.max(2, Math.floor((width - left) / 70)));
  const best = max ? points.findIndex((p) => value(p) === max) : -1;
  const bars = points.map((p, i) => {
    const x = left + band * i + (band - thick) / 2, h = y(0) - y(value(p)), round = Math.min(2, thick / 2, h);
    const bar = svg('path', { class: 'bar', d: h > 0 ? `M${x},${y(0)}V${y(0) - h + round}q0,${-round} ${round},${-round}h${thick - 2 * round}q${round},0 ${round},${round}V${y(0)}Z` : '' });
    root.append(bar);
    if ((points.length - 1 - i) % every === 0) {
      const last = i === points.length - 1, label = svg('text', { x: last ? width : left + band * (i + 0.5), y: height - 6, 'text-anchor': last ? 'end' : 'middle' });
      if (last || left + band * (i + 0.5) > left + 16) { label.textContent = p.short || p.label; root.append(label); }
    }
    if (i === best && max < limit) {
      const mid = left + band * (i + 0.5), anchor = mid > width - 40 ? 'end' : mid < left + 40 ? 'start' : 'middle';
      const label = svg('text', { x: anchor === 'end' ? width : anchor === 'start' ? left : mid, y: y(max) - 6, 'text-anchor': anchor });
      label.textContent = show_(max);
      root.append(label);
    }
    return bar;
  });
  let at = -1;
  const show = (i, x) => {
    if (at >= 0) bars[at].classList.remove('on');
    at = i;
    $('tip').hidden = i < 0;
    if (i < 0) return;
    bars[i].classList.add('on');
    const p = points[i], place = root.getBoundingClientRect();
    $('tip').replaceChildren(el('b', '', show_(value(p))), el('span', 'dim', note(p)));
    const centre = x ?? place.left + ((left + band * (i + 0.5)) / width) * place.width, size = $('tip').getBoundingClientRect();
    $('tip').style.left = `${Math.min(innerWidth - size.width - 8, Math.max(8, centre - size.width / 2))}px`;
    $('tip').style.top = `${Math.max(8, place.top + (y(value(p)) / height) * place.height - size.height - 10)}px`;
  };
  root.onpointermove = (e) => {
    const place = root.getBoundingClientRect(), x = ((e.clientX - place.left) / place.width) * width - left;
    show(x < 0 ? -1 : Math.min(points.length - 1, Math.floor(x / band)));
  };
  root.onpointerleave = () => show(-1);
  root.onblur = () => show(-1);
  root.onkeydown = (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    show(at < 0 ? points.length - 1 : Math.min(points.length - 1, Math.max(0, at + move)));
  };
  box.replaceChildren(root);
}
let resizing;
addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(() => { if (tab === 'overview') drawChart(); }, 150); });
addEventListener('scroll', () => { $('tip').hidden = true; }, { passive: true });

// ---------- Заявки ----------

async function moveLead(id, stage) {
  if (hiring() && ['ready','paid'].includes(stage) && !confirm(stage==='ready'?'Работодатель подтвердил оформление, допуск и время первой смены?':'Водитель действительно вышел на линию?')) return false;
  if (!await post('leadStage', { id, stage })) return false;
  await loadTab();
  return true;
}
function stagePick(lead) {
  const pick = el('select');
  for (const s of S.stages) pick.add(new Option(s.name, s.id, false, s.id === lead.status));
  pick.setAttribute('aria-label', t`Этап заявки ${lead.id}`);
  pick.onchange = async () => { if (!await moveLead(lead.id,pick.value)) pick.value=lead.status; };
  return pick;
}
function amountField(lead) {
  const wrap = el('label', 'sum', 'Сумма'), input = el('input', 'amount');
  Object.assign(input, { value: lead.amount ?? '', placeholder: '—', inputMode: 'decimal' });
  input.setAttribute('aria-label', `Сумма заявки ${lead.id}, ${S.currency}`);
  input.onchange = async () => { if (await post('leadAmount', { id: lead.id, amount: input.value })) { delete shown.board; await loadTab(); } else input.value = lead.amount ?? ''; };
  input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); };
  wrap.append(input);
  return wrap;
}
function drawBoard(data) {
  if (!data || $('board').contains(document.activeElement) && document.activeElement.matches('.amount')) return; // не мешаем вводить сумму
  const picker = $('boardStage');
  block('boardStage', [S.stages, data.totals], () => S.stages.map((stage) => new Option(`${stage.name} · ${data.totals.find(t => t.status === stage.id)?.count || 0}`, stage.id, false, picker.value === stage.id)));
  const highlight = () => [...$('board').children].forEach((c, i) => c.classList.toggle('current', i === picker.selectedIndex));
  picker.onchange = () => {
    highlight();
    const target=$('board').children[picker.selectedIndex];
    if(target && getComputedStyle($('board')).overflowX==='auto') $('board').scrollLeft=target.offsetLeft-$('board').children[0].offsetLeft;
  };
  block('board', [data, S.stages, S.currency, S.mode], () => S.stages.map((stage) => {
    const column = el('section', `column ${stage.kind}`), head = el('header'), total = data.totals.find((t) => t.status === stage.id);
    column.setAttribute('aria-label', stage.name);
    head.append(el('b', '', stage.name), el('span', 'dim', total ? `${total.count}${!hiring() && total.sum ? ` · ${money(total.sum)}` : ''}` : '0'));
    column.append(head, ...data.leads.filter((l) => l.status === stage.id).map(leadCard));
    if (!data.leads.length && stage.id === 'new') column.append(el('p', 'dim empty', hiring()?'Здесь появятся новые обращения водителей.':'Когда клиент оставит заявку, она появится здесь.'));
    column.ondragover = (e) => { if (dragged) { e.preventDefault(); column.classList.add('over'); } };
    column.ondragleave = (e) => { if (!column.contains(e.relatedTarget)) column.classList.remove('over'); };
    column.ondrop = (e) => { e.preventDefault(); column.classList.remove('over'); if (dragged && dragged.status !== stage.id) moveLead(dragged.id, stage.id); dragged = null; };
    return column;
  }));
  highlight();
}
let dragged = null;
function leadCard(lead) {
  const card = el('article', 'lead'), top = el('div', 'row dim'), bottom = el('div', 'row foot');
  if (lead.pending) {
    card.append(el('span','dim',time(lead.at)),button(lead.name || 'Водитель',()=>goTo(lead.client),'what openChat'),el('p','dim',lead.status==='new'?'Первое обращение':'Анкета в работе'),button('Открыть чат',()=>goTo(lead.client)));
    return card;
  }
  card.draggable = true;
  card.ondragstart = (e) => { dragged = lead; e.dataTransfer.setData('text/plain', String(lead.id)); e.dataTransfer.effectAllowed = 'move'; card.classList.add('drag'); };
  card.ondragend = () => { dragged = null; card.classList.remove('drag'); };
  top.append(el('span', '', `${lead.client.startsWith('demo-') ? 'Демо · ' : ''}№${lead.id}`), el('span', '', time(lead.at)));
  bottom.append(stagePick(lead), button('Чат', () => goTo(lead.client)));
  if (hiring()) {
    // На карточке только главное: кто, подходит ли и что не так. Вся анкета — в чате.
    const answers = lead.answers || [], trouble = answers.filter((a) => a.fits !== 'yes'), main = answers.slice(0, 2).filter((a) => a.fits === 'yes').map((a) => a.answer).join(' · ');
    card.append(top, button(lead.name || 'Без имени', () => goTo(lead.client), 'what openChat'), ...(main ? [el('p', '', main)] : []), el('p', 'dim', lead.contact), ...(lead.verdict ? [verdictTag(lead.verdict)] : []), ...trouble.map((a) => el('p', 'dim', `${a.label}: ${a.answer}`)), bottom);
    return card;
  }
  card.append(top, button(lead.items, () => goTo(lead.client), 'what openChat'), el('p', 'dim', [lead.name, lead.contact].filter(Boolean).join(' · ')), amountField(lead), bottom);
  return card;
}
// Фото и голосовые открываются из Telegram. Не открылось — остаётся описание или расшифровка.
function fileView({ kind, name }, src) {
  if (!['voice', 'photo'].includes(kind)) return Object.assign(el('a', 'paper', name || { video: 'Видео', round: 'Видеосообщение', audio: 'Аудиозапись', gif: 'Анимация' }[kind] || 'Файл'), { href: src, download: name || '' });
  const gone = (node) => node.replaceWith(el('span', 'dim gone', kind === 'voice' ? 'Запись недоступна' : 'Фото недоступно'));
  if (kind === 'voice') {
    const playing = [...document.querySelectorAll('#person audio')].find((a) => a.getAttribute('src') === src);
    if (playing) return playing; // пришло новое сообщение: запись переносим как есть, иначе она оборвётся
    const audio = Object.assign(el('audio', 'sound'), { controls: true, preload: 'none', src });
    audio.addEventListener('error', () => gone(audio), { once: true });
    return audio;
  }
  const link = Object.assign(el('a', 'photo'), { href: src, target: '_blank', rel: 'noopener' }), image = Object.assign(el('img'), { alt: 'Присланное фото', loading: 'lazy', src });
  image.addEventListener('error', () => gone(link), { once: true });
  link.append(image);
  return link;
}
const VERDICT = { yes: 'Подходит', check: 'Нужно уточнить', no: 'Не подходит' };
const MARK = { yes: '✓', check: '?', no: '✕' };
const verdictTag = (v) => el('span', `tag ${v}`, `Оценка ИИ · ${VERDICT[v]}`);
const formLine = (a) => { const line = el('div'); line.append(el('span', '', a.label), el('p', '', a.answer)); if (a.fits) { const mark = el('span', `tag ${a.fits}`, MARK[a.fits]); mark.title = mark.ariaLabel = VERDICT[a.fits]; mark.role = 'img'; line.append(mark); } if (a.why) line.append(el('span', 'why', a.why)); return line; };

// ---------- Чаты ----------

// Значки в истории стоят для модели, человеку понятнее слова
const plain = (text) => text.replace(/^🎤 /gm, 'Голосом: ').replace(/^📷 /gm, 'На фото: ');
const stageName = (id) => S.stages.find((s) => s.id === id)?.name || '';
const PEOPLE = 100; // сколько людей показываем сразу и добавляем по кнопке
let many = PEOPLE, peopleAsked = 0;
const findPeople = () => { many = PEOPLE; return loadPeople(); };
async function loadPeople() {
  const mine = ++peopleAsked, found = (await post('clients', { search: $('search').value, only, limit: many }))?.result;
  if (!found || mine !== peopleAsked) return; // уже ищут другое
  const { people: some, more } = found;
  block('filter', only, () => [['all', 'Все'], ['waiting', 'Ждут ответа'], ['paused', 'Отвечаем сами']].map(([id, name]) => { const b = button(name, () => { only = id; findPeople(); }, ''); b.setAttribute('aria-pressed', only === id); return b; }));
  block('people', [some, more, person, S.stages, S.mode, S.asks], () => some.length ? [...some.map((c) => {
    const name = c.real_name || c.name || (c.username ? `@${c.username}` : c.business ? 'Чат '+c.ref : t`Клиент`), b = button('', () => openPerson(c.id), '');
    b.setAttribute('aria-current', c.id === person);
    const [tag, look] = c.waiting ? ['Ждёт ответа', 'check'] : c.paused ? ['Отвечаем сами', ''] : c.stage ? [`${stageName(c.stage)}${c.verdict ? ` · ИИ — ${VERDICT[c.verdict].toLowerCase()}` : ''}`, c.verdict || ''] : hiring() && S.asks ? [`Анкета ${Math.min(c.answered, S.asks)} из ${S.asks}`, ''] : [];
    b.append(face(name), el('b', '', name), el('span', 'dim', today(c.last_at) ? clock(c.last_at) : date(c.last_at)), el('span', 'dim last', (c.id.startsWith('wa-') ? 'WhatsApp · ' : '')+plain(c.last_text || (c.id.startsWith('wa-') ? 'Рабочий чат' : c.business ? 'Рабочий Telegram' : ''))), ...(tag ? [el('span', `tag ${look}`, tag)] : []));
    return b;
  }), ...(more ? [button('Показать ещё', () => { many += PEOPLE; loadPeople(); }, 'more')] : [])] : [el('p', 'dim empty', $('search').value || only !== 'all' ? 'Никого не нашлось.' : hiring()?'Здесь появятся отклики из WhatsApp и Telegram.':'Здесь появятся все, кто напишет боту в Telegram.')]);
}
async function openPerson(id, refreshPeople=true) {
  person = id;
  const snapshot=await post('client',{id});
  const c=snapshot?.result;
  if (person !== id) return;
  if (!c) {
    person = null;
    $('split').classList.remove('open');
    $('person').replaceChildren();
    return;
  }
  $('split').classList.add('open');
  shown.personRevision=snapshot.version;
  shown.windowEnd=c.business && !c.business.manualProblem ? c.business.lastIn+86400000 : 0;
  drawPerson(c);
  if (refreshPeople) loadPeople();
}
let wide = false; // открыта ли анкета в узком окне
// Что бот собирается написать сам и почему решил промолчать
function nextTurn(c) {
  const heard = c.messages.filter((m) => m.role === 'user').at(-1)?.at || 0, [last] = c.reminded;
  const plans = c.reminders.map((r) => {
    const box = el('div', 'plan-next');
    box.append(el('h3', '', `Напишет сам ${soonTime(r.due)} · ${turnName(r)}`), el('p', '', r.about), ...(r.why ? [el('p', 'dim', `Отложил: ${r.why}`)] : []),
      sure('Не писать', async () => { if (await post('remindCancel', { id: r.id })) { shown.person = ''; await openPerson(c.id); } }, 'quiet'));
    return box;
  });
  if (plans.length || !['skipped','unknown'].includes(last?.status) || last.done_at < heard) return plans;
  const box = el('div');
  box.append(el('h3', '', last.status==='unknown' ? 'Проверьте доставку' : 'Решил не напоминать'), el('p', '', last.why));
  return [box];
}
function drawPerson(c) {
  if (!c || person !== c.id) return;
  const key = JSON.stringify([c, S.stages, S.mode]);
  if (shown.person === key || $('person').contains(document.activeElement) && document.activeElement.matches('.amount')) return;
  const same = shown.who === c.id, draft = same ? $('say')?.value || '' : '', typing = same && document.activeElement === $('say');
  const opened = same && $('person').querySelector('details:not(.chatUsage)')?.open;
  const cursor = typing ? [$('say').selectionStart, $('say').selectionEnd] : [0, 0], old = same && $('person').querySelector('.log');
  const reading = old && old.scrollHeight - old.scrollTop - old.clientHeight > 80 ? old.scrollTop : null; // человек листает старое: не сбиваем
  shown.person = key;
  shown.who = c.id;
  const head = el('div', 'head'), name = el('div'), all = el('div');
  const back = button('← Все', () => { person = null; shown.person = ''; $('split').classList.remove('open'); loadPeople(); });
  back.id = 'back';
  const biz=c.business, real=!/^(demo|test)-/.test(c.id);
  const status=c.blocked ? 'Чат закрыт' : c.paused ? 'Ведёте вы' : !c.automation ? 'Общая пауза' :
    biz && !biz.consent ? 'Ждём согласия на ИИ' : biz?.manualProblem ? 'Автоответы недоступны' : 'Отвечает ИИ';
  name.append(el('h2','',(real ? '' : 'Демо · ')+c.title),el('p','dim',status+(real ? ' · '+c.ref : '')));
  if (biz) {
    const info=biz.manualProblem || (biz.request==='human' && c.paused ? 'Кандидат просит сотрудника' :
      !biz.consent ? 'Нет согласия на ИИ' : 'Окно ответа до '+time(biz.lastIn+86400000));
    name.append(el('p','dim businessLine',(biz.channel==='whatsapp'?'WhatsApp · ':'Рабочий Telegram · ')+info));
  }
  const tools = el('span', 'row push'), more = button(hiring() ? 'Анкета' : 'Заявка', () => { wide = !wide; all.classList.toggle('more', wide); more.setAttribute('aria-expanded', wide); });
  more.id = 'more';
  more.setAttribute('aria-expanded', wide);
  all.classList.toggle('more', wide);
  if (c.phones.length || c.note || c.leads.length || c.profile.length || c.waiting.length) tools.append(more);
  if (real && c.automation && (!biz || biz.consent && !biz.manualProblem) && !c.silent && !c.blocked && !c.paused) tools.append(button('Напомнить сейчас', async (e) => { e.target.disabled = true; const r = await post('remindNow', { id: c.id }); e.target.disabled = false; if (r) drawPerson(r.result); }));
  const toggle=button(c.paused ? 'Вернуть ИИ' : 'Перехватить', async () => {
    toggle.disabled=true;
    const next=await post(c.paused ? 'free' : 'take', { id:c.id });
    toggle.disabled=false;
    if (next) drawPerson(next.result);
  }, c.paused ? 'small primary' : 'small');
  if (biz && !biz.consent && c.paused) {
    toggle.disabled=biz.revoked || biz.request==='human';
    toggle.textContent=biz.revoked ? 'Согласие отозвано' : 'Ждать согласия';
    toggle.title=biz.request==='human' ? 'Сначала ответьте кандидату' : 'После нового входящего кандидат сможет подтвердить согласие на ИИ';
  }
  const erasure=c.waiting.find(q=>q.kind==='erasure');
  if (erasure && c.paused) {
    toggle.disabled=true;
    toggle.title='Ожидается проверка запроса на удаление данных';
  }
  tools.append(toggle);
  head.append(back, face(c.title), name, tools);

  const facts = el('div', 'facts'), fact = (label, text) => { const box = el('div'); box.append(el('h3', '', label), el('p', '', text)); return box; };
  if (erasure) {
    const alert=el('div','waits',erasure.text);
    if (S.me.role==='owner') alert.append(button('Подтвердить выполнение',async()=>{
      if (!confirm('Вы уже выполнили запрос по процедуре компании? Кнопка только закроет задачу. Данные в CRM останутся без изменений.')) return;
      const result=await post('resolveErasure',{id:c.id,question:erasure.id,confirmed:true});
      if (result) drawPerson(result.result);
    },'small'));
    else alert.append(el('p','dim','Подтвердить выполнение может владелец CRM.'));
    head.append(alert);
  }
  facts.append(...c.waiting.filter(q=>q.kind!=='erasure').map((q) => el('p', 'waits', `Ждёт ответа: ${q.text}`)),
    ...(c.phones.length ? [fact('Телефон', c.phones.join(', '))] : []), ...(c.note ? [fact('Заметка бота', c.note)] : []),
    ...nextTurn(c), ...(c.silent ? [el('p', 'dim', 'Первым бот сюда не пишет: так попросили.')] : []));
  if (hiring() && !c.leads.length && c.profile.length) { const deal = el('div', 'deal'), form = el('div', 'form'); form.append(...c.profile.map(formLine)); deal.append(el('b', '', `Анкета: ${Math.min(c.profile.length, S.asks)} из ${S.asks}`), form); facts.append(deal); }
  facts.append(...c.leads.map((l, i) => {
    const deal = el('div', 'deal'), row = el('div', 'row'), past = el('details');
    row.append(stagePick(l), ...(hiring() ? l.verdict ? [verdictTag(l.verdict)] : [] : [amountField(l)]));
    past.open = i === 0 && opened;
    past.append(el('summary', '', 'История'), ...l.history.map((h) => el('p', 'dim', `${time(h.at)}: ${stageName(h.stage) || 'этап удалён'}${h.author ? `, ${h.author}` : ''}`)));
    if (l.answers?.length) { const form = el('div', 'form'); form.append(...l.answers.map(formLine)); deal.append(el('b', '', `Анкета №${l.id}`), row, form, past); } else deal.append(el('b', '', t`Заявка №${l.id}`), el('p', '', l.items), row, past);
    return deal;
  }));

  const log = el('div', 'log');
  let day = '';
  for (const m of c.messages) {
    const box = el('div', `msg${m.role === 'user' ? '' : m.owner ? ' mine' : ' mine bot'}`), now = today(m.at) ? 'Сегодня' : date(m.at);
    if (day !== now) log.append(el('p', 'day', day = now));
    if (m.role !== 'user') box.append(el('span', 'who', m.owner ? m.author || 'Владелец' : 'Бот'));
    (m.files || []).forEach((f, n) => box.append(fileView(f, `/api/file?m=${m.id}&n=${n}`)));
    box.append(m.files?.some((f) => !['voice', 'photo'].includes(f.kind)) ? m.content.split('\n').filter((line) => !line.startsWith('📎')).join('\n') : plain(m.content), el('span', 'at', clock(m.at)));
    if (m.role==='assistant' && !m.owner) showUsage(box,m);
    if (m.cancelled && m.failed) box.append(el('span','undelivered','Отправка отменена'));
    else if (m.failed && Date.now() - m.at > (biz ? 0 : 15000)) box.append(el('span', 'undelivered', c.blocked ? 'Не доставлено: чат закрыт' : biz ? 'Доставка не подтверждена. Проверьте '+(biz.channel==='whatsapp'?'WhatsApp':'Telegram') : m.owner || m.reminder_id ? 'Не доставлено' : 'Не доставлено, бот попробует ещё раз'));
    log.append(box);
  }
  const form = el('form', 'composer'), input = el('textarea');
  Object.assign(input, { id: 'say', rows: 1, placeholder: c.waiting.length ? t`Ответ на вопрос клиента` : t`Написать клиенту от себя`, value: draft });
  input.setAttribute('aria-label', t`Сообщение клиенту`);
  if (biz) {
    input.placeholder='Ваш ответ';
    if (biz.manualProblem) { input.disabled=true; input.placeholder=biz.channel==='whatsapp'?'Отправка недоступна':'Ответьте в Telegram'; }
    else if (!c.paused) input.placeholder='Ответить и перехватить';
  } else if (!c.paused && !c.blocked) input.title = 'После отправки бот продолжит отвечать. Для ручного ведения чата включите паузу.';
  form.append(input, el('button', 'primary', 'Отправить'));
  if (input.disabled) form.querySelector('button').disabled=true;
  if (S.me.role==='owner') {
    const meter=el('details','chatUsage');
    chatMeter(meter,c.chatUsage,c.id);
    meter.open=Boolean(same && $('person').querySelector('.chatUsage')?.open);
    head.append(meter);
  }
  all.append(head, facts, log, form);
  $('person').replaceChildren(all);
  composer(form, input, async (text) => { const r = await post('say', { id: c.id, text }); if (r) drawPerson(r.result); return r; });
  log.scrollTop = reading ?? log.scrollHeight;
  if (draft) input.oninput();
  if (typing) { input.focus(); input.setSelectionRange(...cursor); }
}

// ---------- Бот и настройки ----------

const GROUPS = { vacancy: 'Вакансии', perk: 'Преимущества', ask: 'Анкета', product: 'Товары', rule: 'Условия', answer: 'Готовые ответы', style: 'Как говорит бот', follow: 'Кому напоминать' };
const HINTS = { vacancy: 'Должность, оплата и график', perk: 'Что предлагает компания', ask: 'Вопросы и требования', product: 'Что продаёте, цены, наличие', rule: 'Правила и договорённости', answer: 'Ответы на частые вопросы', style: 'Тон и манера', follow: 'Когда можно написать первым' };
const order = Object.keys(GROUPS);
// На большом экране рядом с чатом видны знания или тест. На телефоне виден один раздел.
const narrow = matchMedia('(max-width: 1000px)');
function studioView(view) {
  const studio = $('studio');
  const old = studio.dataset.view;
  if (view === old && studio.dataset.narrow === String(narrow.matches)) return;
  studio.dataset.narrow = String(narrow.matches);
  if (narrow.matches && view !== 'talk') cancelMedia();
  studio.dataset.view = view;
  document.querySelectorAll('.switcher button').forEach((b) => {
    b.setAttribute('aria-pressed', b.dataset.view === view);
  });
  if (view === 'try' && old !== view) $('test').scrollTop = $('test').scrollHeight;
  if (view === 'talk' && old !== view && narrow.matches) jumpToLatest();
  requestAnimationFrame(fitLesson);
}
document.querySelectorAll('.switcher button').forEach((b) => { b.onclick = () => studioView(b.dataset.view); });
narrow.addEventListener('change', () => studioView($('studio').dataset.view));
function goKnow(kind) {
  $('knowSearch').value = '';
  drawKnow();
  openTab('know');
  if (kind) $('group-' + kind)?.scrollIntoView({ block: 'start' });
}
async function selectConversation(id, match, push = true) {
  const current = conversations.active();
  // Повторное нажатие плюса на пустой странице не создаёт стопку одинаковых чатов.
  if (!id && !opening && current?.id !== 'main' && current?.title === 'Новый чат' &&
      !current.last_id && !current.pinned && !current.archived && !responding.has(current.id) &&
      !lesson.value && !material && !mode && $('mediaStatus').dataset.busy !== 'true') {
    studioView('talk');
    lesson.focus();
    return;
  }
  const request = ++selection, session = S;
  opening = true;
  showError('');
  $('studio').classList.add('openingChat');
  try {
    const next = id ? await ask(statePath(id)) : await ask('chatNew', { expectedMode: session.mode });
    if (request !== selection || !S || session.me.id !== S.me.id || session.mode !== next.mode) return;
    if (id && next.chatId !== id) {
      history.replaceState(null,'',pageHash('teach'));
      throw Error('Этот чат недоступен в текущем режиме. Выберите другой.');
    }
    if (push && next.chatId !== session.chatId) history.pushState(null,'',`#teach/${next.chatId}`);
    opening = false;
    render(next);
    studioView('talk');
    fitLesson();
    if (match) await revealMessage(match,request);
    else if (!id) lesson.focus();
  } catch (err) {
    if (request !== selection) return;
    if (err instanceof Outside) showGate(err.empty); else showError(err.message);
  } finally {
    if (request === selection) opening = false;
    if (!opening) $('studio').classList.remove('openingChat');
  }
}
async function revealMessage(id,request) {
  const log = $('feed');
  let match;
  while (request === selection && !(match = log.querySelector(`[data-turn="${id}"]`))) {
    const earlier = log.querySelector('.earlier');
    if (!earlier || earlier.disabled) break;
    await earlier.onclick();
    if (earlier.isConnected) break;
  }
  if (match && request === selection) {
    match.scrollIntoView({ block: 'center' });
    match.classList.add('foundTurn');
    setTimeout(() => match.classList.remove('foundTurn'),3000);
  }
}
const conversations = conversationPanel({
  $,el,button,icon,today,date,clock,state: () => S,select: selectConversation,
  busy: id => responding.has(id),
  edit: (id,fields) => post('chatEdit',{id,...fields}),
  search: async query => (await post('chatSearch',{query,partial:true}))?.result,
});
// Сохраняем элементы истории, раскрытые сообщения и место чтения при новом ответе.
const logView = $('feed');
let timeline = { chat: null, ids: [], rows: new Map() };
const nearEnd = () => logView.scrollHeight - logView.clientHeight - logView.scrollTop < 72;
function updateJump() {
  $('jumpLatest').hidden = !logView.clientHeight || nearEnd();
}
function jumpToLatest() {
  logView.scrollTop = logView.scrollHeight;
  updateJump();
}
logView.addEventListener('scroll', updateJump, { passive: true });
$('jumpLatest').onclick = jumpToLatest;

function renderFeed(s, items, empty, emptyKey) {
  const chat = [s.me.id, s.mode, s.chatId, s.db?.kind].join('/');
  const changed = timeline.chat !== chat;
  const latest = items.at(-1);
  const outgoing = latest?.preview || (latest && latest.id === pendingLessons.get(s.chatId)?.id);
  const follow = changed || outgoing || nearEnd();
  const anchor = !follow && [...logView.children].find(n => n.dataset.turn && n.getBoundingClientRect().bottom > logView.getBoundingClientRect().top);
  const offset = anchor?.getBoundingClientRect?.().top;
  if (changed) {
    logView.replaceChildren();
    timeline = { chat, ids: [], rows: new Map() };
  }
  if (!items.length) {
    if (timeline.emptyKey !== emptyKey) {
      logView.replaceChildren(empty());
      timeline = { chat, ids: [], rows: new Map(), emptyKey };
    }
    updateJump();
    return;
  }
  if (timeline.emptyKey != null) logView.replaceChildren();
  const ids = items.map(m => String(m.id));
  const rows = new Map();
  const prior = timeline.rows;
  const overlap = ids.some(id => prior.has(id));
  // Удалять историю при прокрутке нельзя. Ранее загруженные страницы остаются
  // над текущими 80 сообщениями до смены диалога.
  if (prior.size && !overlap) logView.replaceChildren();
  const offsetInPrior = timeline.ids.indexOf(ids[0]);
  for (const [index, key] of timeline.ids.entries()) {
    if (ids.includes(key) || (items.length >= 80 && index < offsetInPrior)) continue;
    prior.get(key)?.node.remove();
  }
  const head = items.slice(0,80);
  if (head.length === 80 && !logView.children.length && Number.isSafeInteger(head[0].id)) {
    logView.append(earlierButton(head));
  }
  // Меняем только новые или обновлённые строки. В частности, статус предложения
  // может измениться без смены идентификатора самого сообщения.
  let next = null;
  for (let i=items.length-1; i>=0; i--) {
    const item = items[i], id = ids[i], key = JSON.stringify(item), prev = prior.get(id);
    let node = prev?.node;
    if (!node || prev.key !== key) {
      node = feedItem(item);
      if (prev?.node.parentNode === logView) prev.node.replaceWith(node);
    }
    if (node.parentNode !== logView || node.nextElementSibling !== next) logView.insertBefore(node,next);
    rows.set(id,{key,node});
    next = node;
  }
  timeline = {chat,ids,rows};
  if (follow) jumpToLatest();
  else {
    if (anchor?.isConnected) logView.scrollTop += anchor.getBoundingClientRect().top - offset;
    updateJump();
  }
}
function earlierButton(items) {
  const earlier = button('Показать предыдущие сообщения', async () => {
    earlier.disabled = true;
    const log = $('feed'), older = await post('history', { before: items[0].id, partial:true });
    earlier.disabled = false;
    if (!earlier.isConnected || !older) return;
    const bottom = log.scrollHeight - log.scrollTop;
    earlier.replaceWith(...historyPage(older.result));
    log.scrollTop = log.scrollHeight - bottom;
  }, 'quiet earlier');
  return earlier;
}
function historyPage(items) {
  const rows = items.map(feedItem);
  if (items.length === 80) rows.unshift(earlierButton(items));
  return rows;
}
function drawStudio(s) {
  studioView($('studio').dataset.view);
  conversations.render();
  modelPanel.draw(s);
  drawComposer();
  const ready=keyPresent(s), m=selected(s);
  const firstKey=!s.hasDeepseek && !s.hasOpen;
  const confirmModel=!firstKey && !s.hasKey && !ready;
  $('memory').textContent = firstKey ? 'OpenUncensored или DeepSeek' : s.providers[m.provider]+(ready?' · '+(s.chatId==='main'?'Общий с Hermes и Telegram':'Личный чат'):' · Нужен ключ API');
  $('memory').title = 'Вся переписка хранится в этом чате. В длинных беседах модель получает последние сообщения и подходящие фрагменты из истории.';
  $('interview').textContent = ready ? 'Расспроси меня' : confirmModel ? 'Выбрать модель' : 'Подключить';
  const feed = s.feed, archived = conversations.active()?.archived;
  const pending=pendingLessons.get(s.chatId);
  const sending=pending && !pending.repeat && !feed.some(item=>item.inference?.turn===pending.id);
  const visible = sending ? [...feed, pending] : feed;
  renderFeed(s, visible, () => {
    if (archived) return el('p','dim empty','В этом чате нет сообщений.');
    const hero = el('div','welcome');
    const actions = el('div','starterActions');
    const heading=ready ? 'Чему научим '+(hiring()?'рекрутёра?':'продавца?') : confirmModel?'Выберите модель':'Подключите модель';
    let description;
    if (firstKey) {
      description='Один ключ OpenUncensored открывает четыре модели. Можно также подключить DeepSeek напрямую.';
      actions.append(button('OpenUncensored',()=>setupStep('stepOpen')),button('DeepSeek',()=>setupStep('stepKey')));
    } else if (confirmModel) {
      description='Ключ уже сохранён. Выберите модель в настройках бота или у поля сообщения.';
      actions.append(button('Выбрать модель',()=>setupStep('stepModel')));
    } else {
      description=ready ? (hiring() ? 'Расскажите о вакансии или приложите условия работы.' : 'Опишите товар или приложите прайс-лист.') + ' Я предложу, что добавить в базу знаний.' : 'Добавьте ключ '+s.providers[m.provider]+' или выберите другую модель у поля сообщения.';
      actions.append(button(ready ? 'Начать с вопросов' : 'Подключить '+s.providers[m.provider], () => $('interview').click()),
        button('База знаний', () => goKnow(), 'quiet'));
    }
    hero.append(icon('teach'),el('h2','large',heading),el('p','dim',description));
    hero.append(actions);
    return hero;
  }, [ready, firstKey, confirmModel, m.id, archived].join('/'));
  const retry=$('feed').querySelector('.retryLesson');
  if (retry) retry.disabled=archived || responding.has(s.chatId);
  block('outline', [s.rules, s.own, s.mode, s.shop], () => {
    const head = el('div', 'outlineHead'), list = el('div', 'chapters');
    const filled = s.own.filter(k => s.rules.some(r => r.kind === k)).length;
    head.append(el('h2', 'large', 'База знаний'), el('p', 'dim', `Заполнено разделов · ${filled} из ${s.own.length}`));
    const meter = el('div', 'segments');
    for (let i = 0; i < s.own.length; i++) meter.append(el('i', i < filled ? 'filled' : ''));
    head.append(meter);
    for (const kind of order.filter(k => s.own.includes(k))) {
      const group = s.rules.filter(r => r.kind === kind), item = button('', () => goKnow(kind), 'chapter');
      const text = el('div');
      text.append(el('b', '', GROUPS[kind]), el('p', 'dim', group.at(-1)?.text || HINTS[kind]));
      item.append(el('span', group.length ? 'has' : '', group.length || '–'), text, icon('arrow'));
      list.append(item);
    }
    const footer = el('div', 'outlineFoot');
    footer.append(el('p', 'dim', 'В чатах используются только подтверждённые записи.'), button('Открыть базу знаний', () => goKnow(), 'small'));
    return [head, list, footer];
  });
}
let checkNumber=0;
function drawService(s) {
  whatsapp.draw(s.whatsapp);
  $('settingsNav').querySelector('[data-jump="stepWhatsApp"]').hidden = $('stepWhatsApp').hidden;
  const u=s.service, b=u.channel;
  $('stepBusiness').hidden=!hiring();
  $('legacyModes').hidden=hiring();
  $('passengerRole').hidden=!hiring();
  $('adHint').textContent=hiring()?'Ссылка открывает рабочий профиль и черновик сообщения. Источник учитывается, если водитель отправит сообщение с меткой и даст согласие.':'Ссылки открывают бота для покупателей.';
  $('serviceExamples').hidden=!hiring();
  $('profileState').textContent=accountLabels[b.status];
  $('profileState').classList.toggle('ok',b.active);
  $('profileHint').textContent=b.status==='missing' ?
    'В @BotFather включите Secretary Mode. В Telegram откройте «Настройки → Автоматизация чатов», выберите бота и разрешите ответы только в рабочих чатах.' :
    b.status==='pending' ? 'Сверьте профиль и укажите условия. Для старта нужны ключ ИИ и подтверждённая вакансия.' :
    b.status==='restricted' || b.status==='disconnected' ? 'Подключите бота в настройках Telegram и дайте право отвечать.' :
    b.status==='unverified' ? 'Проверка прав не прошла. До восстановления связи автоматические ответы остановлены.' :
    'CRM отвечает в течение 24 часов после сообщения кандидата. Для обработки сервисом ИИ сначала запрашивается согласие.';
  $('verifyProfile').hidden=!b.code;
  $('profileLabel').hidden=!b.code;
  $('profileLabel').textContent=b.code ? [b.username && '@'+b.username, 'ID …'+b.suffix, 'Код '+b.code].filter(Boolean).join(' · ') : '';
  $('profileActions').hidden=!b.code;
  $('profileForm').hidden=b.status!=='pending' && !b.confirmed;
  const profile=[b.code,b.policy].join('/');
  if (shown.bound!==profile) {
    shown.bound=profile;
    $('profilePolicy').value=b.policy || '';
  }
  $('profileApprove').textContent=b.confirmed ? 'Обновить условия' : 'Подтвердить аккаунт';
  $('autoState').textContent=u.automation ? 'Разрешены' : 'На паузе';
  $('autoState').classList.toggle('ok',u.automation);
  $('toggleAuto').textContent=u.automation ? 'Остановить автоответы' : 'Включить автоответы';
  $('toggleAuto').classList.toggle('primary',!u.automation);
  $('hermesReview').checked=s.hermesReview;
  $('hermesReviewState').textContent=s.hermesReview?'Разбор разрешён. Отключите переключатель, чтобы закрыть доступ.':'Разбор переписок выключен.';
  const settings=[u.at,u.zone,u.reports].join('/');
  if (shown.daily!==settings) {
    shown.daily=settings;
    $('dailyAt').value=u.at;
    $('dailyOn').checked=u.reports;
    $('dailyAt').disabled=!u.reports;
  }
  $('dailyHint').textContent=(u.reports ? 'Сводка запланирована на '+u.at : 'Сводка выключена')+' · '+u.zone;
  $('watchState').textContent=u.lastWatch ? (Date.now()-u.lastWatch>900000 ? 'Давно нет связи с Hermes. Последняя проверка ' : 'Последняя проверка Hermes ')+time(u.lastWatch) :
    'Hermes ещё не запускал проверку. Для доставки нужен скрипт recruiter-watch в расписании Hermes.';
}
const act=async (id,action,extra={})=>{
  const b=$(id);
  b.disabled=true;
  try { return await post('desk',{action,...extra}); } finally { b.disabled=false; }
};
$('verifyProfile').onclick=()=>act('verifyProfile','verify');
$('profileForm').onsubmit=async e=>{
  e.preventDefault();
  const code=S.service.channel.code;
  if (!confirm('Разрешить ответы с рабочего аккаунта? '+$('profileLabel').textContent)) return;
  await act('profileApprove','approve',{code,policy:$('profilePolicy').value.trim()});
};
$('profileForget').onclick=()=>{
  const code=S.service.channel.code;
  if (confirm('Отключить рабочий аккаунт в CRM? Чтобы закрыть доступ к сообщениям, удалите бота и в настройках Telegram.')) return act('profileForget','forget',{code});
};
$('toggleAuto').onclick=()=>act('toggleAuto','automation',{on:!S.service.automation});
$('hermesReview').onchange=async e=>{
  const input=e.target,on=input.checked;
  input.disabled=true;
  try { await post('hermesAccess',{on}); }
  finally { input.checked=!!S?.hermesReview; input.disabled=false; }
};
$('dailyOn').onchange=()=>{ $('dailyAt').disabled=!$('dailyOn').checked; };
$('dailyForm').onsubmit=async e=>{
  e.preventDefault();
  if (await act('dailySave','daily',{on:$('dailyOn').checked,at:$('dailyAt').value})) {
    $('dailyHint').textContent='Сохранено · '+$('dailyHint').textContent;
  }
};
for (const [id,action,display] of [['serviceHealth','health',showHealth],['serviceQuality','quality',showQuality],['serviceReport','report',showReport],['serviceExamples','examples',showExamples]]) {
  $(id).onclick=async()=>{
    if (action==='examples' && !confirm('Проверить три вымышленных диалога через выбранную модель? Запросы расходуют баланс. Сообщения людям не отправляются.')) return;
    const n=++checkNumber, box=$('serviceResult');
    box.hidden=false;
    box.textContent='Проверяю…';
    const data=await act(id,action);
    if (n!==checkNumber) return;
    box.classList.toggle('problem',!data || data.result.ok===false);
    box.textContent=data ? display(data.result) : 'Не удалось выполнить проверку.';
  };
}

function drawOwner(s) {
  drawService(s);
  drawStart(s);
  for (const [id, on] of [['stepKey', s.hasDeepseek], ['stepOpen',s.hasOpen], ['stepGroq',s.hasGroq], ['stepBot', s.bot.saved], ['stepDb', s.db.kind === 'supabase']]) {
    $(id).querySelectorAll('.on').forEach((e) => { e.hidden = !on; });
    $(id).querySelectorAll('.off').forEach((e) => { e.hidden = on; });
  }
  const setupDone = s.rules.some(r => r.kind === (hiring() ? 'vacancy' : 'product'));
  const current=overviewStatus(s,setupDone);
  const live = hiring() ? current.available : s.service.automation && s.bot.username && s.hasKey && !s.bot.error && setupDone;
  $('botState').hidden = false;
  $('botState').classList.toggle('live', Boolean(live));
  $('botState').textContent = !s.service.automation ? 'Автоответы на паузе' : live && s.service.channel.active ? 'Рабочий Telegram подключён' : live ? `Бот на связи: @${s.bot.username}` : !s.hasKey ? 'Бот не отвечает: нет ключа модели' : !s.bot.saved ? 'Бот не подключён к Telegram' : s.bot.error ? 'Бот не отвечает: ошибка Telegram' : !setupDone ? t`Нужны данные о товаре. Вопросы получит менеджер.` : 'Бот подключается…';
  if (hiring() && live && current.wa) $('botState').textContent=current.tg?'WhatsApp и Telegram на связи':s.whatsapp.pilot?'WhatsApp · тестовый режим':'WhatsApp подключён';
  if (hiring() && !live) $('botState').textContent=!s.service.automation?'Автоответы на паузе':!current.ai?'Проверьте модель ИИ':!setupDone?'Добавьте вакансию':s.whatsapp?.mode?'WhatsApp · '+waLabel(s.whatsapp):!s.bot.saved?'Подключите канал связи':!s.service.online?'Нет связи с Telegram':accountLabels[s.service.channel.status];
  if (s.whatsapp?.status==='demo') $('botState').textContent='WhatsApp · тест для одного номера до '+time(s.whatsapp.demoUntil);
  $('spent').textContent = `Подключён. Потрачено примерно $${s.spent.toFixed(4)}`;
  $('storageText').textContent = s.db.kind === 'supabase' ? 'Данные хранятся в Supabase.' : 'Локальная база работает. Supabase можно подключить позже через Hermes или здесь.';
  $('dbName').textContent = `Подключён ${s.db.host}`;
  $('botError').textContent = s.bot.error;
  $('botName').textContent = s.bot.username ? `Подключён @${s.bot.username}` : 'Подключаюсь…';
  $('siteNow').textContent = `Сейчас: ${s.site}`;
  block('ownerLine', [s.owner, s.link], ([owner, link]) => {
    if (owner) return [el('span', '', `Владелец: ${owner}. Можно учить бота прямо в Telegram.`)];
    if (!link) return [];
    const a = el('a', '', 'Стать владельцем в Telegram');
    Object.assign(a, { href: link, target: '_blank', rel: 'noopener' });
    return [a, el('span', 'dim', ' — откройте и нажмите «Старт». Ссылка одноразовая, никому её не отправляйте.')];
  });
  if (JSON.stringify(s.settings) !== shown.settings) {
    schedule.draw(s.settings);
    shown.settings = JSON.stringify(s.settings);
    $('settings').elements.photos.checked=s.settings.photos;
    $('settings').elements.currency.value=s.settings.currency;
  }
  $('settings').elements.currency.placeholder = s.currency;

  $('currencyField').hidden = hiring();
  block('modes', [s.mode, s.modes], () => Object.entries(s.modes).map(([id, name]) => { const b = button(name, async () => { if (id !== S.mode && await post('mode', { mode: id })) loadTab(); }, ''); b.setAttribute('aria-pressed', id === s.mode); return b; }));
  block('sources', [s.sources,s.mode,s.service.channel.username,s.service.channel.confirmed], () => s.sources.map((x) => {
    const li=el('li'), name=el('div','text',x.name);
    li.append(name);
    for (const [link,uk,wa] of [[x.link,x.linkUk,false],[x.wa,x.waUk,true]]) {
      if (!link) continue;
      const targets=uk?[['Русский',link],['Українська',uk]]:[['Скопировать ссылку',link]];
      const bar=el('div','row');
      for (const [label,href] of targets) {
        const copy=button(label,async()=>{
          try {
            await navigator.clipboard.writeText(href);
            copy.textContent='Скопировано';
            setTimeout(()=>{ copy.textContent=label; },2000);
          } catch { window.prompt('Скопируйте ссылку',href); }
        },'small');
        copy.title='Скопировать ссылку · '+label;
        bar.append(copy);
      }
      if (uk) name.append(el('p','dim',(wa?'WhatsApp · +'+new URL(link).pathname.slice(1):new URL(link).pathname.replace('/','@'))+' · Скопировать ссылку'));
      name.append(bar);
    }
    if (!x.link && !x.wa) name.append(el('p','dim',s.whatsapp?.pilot?'Ссылки WhatsApp появятся после выхода из тестового режима.':hiring()?s.service.channel.confirmed && !s.service.channel.username?'Укажите публичное имя рабочего профиля в Telegram и обновите права.':'Для публикации проверьте вакансию и включите рабочий профиль.':'Ссылка появится после подключения Telegram.'));
    li.append(sure('Удалить', () => post('sourceRemove', { code: x.code })));
    return li;
  }));
  block('users', [s.users, s.me.id], () => s.users.map((u) => {
    const li = el('li'), name = el('div', 'text', u.name);
    name.append(el('p', 'dim', `${s.roles[u.role]}, ${u.active ? `логин ${u.login}` : 'ещё не вошёл'}`));
    li.append(face(u.name), name, button('Новая ссылка', async () => showInvite((await post('resetPassword', { id: u.id }))?.result)));
    if (u.id !== s.me.id) li.append(sure('Удалить', () => post('removeUser', { id: u.id })));
    return li;
  }));
  block('stages', [s.stages, s.mode], () => s.stages.map((stage) => {
    const li = el('li'), name = el('input', 'text');
    Object.assign(name, { value: stage.name, maxLength: 30 });
    name.setAttribute('aria-label', `Название этапа ${stage.name}`);
    name.onchange = async () => { if (!await post('stageRename', { id: stage.id, name: name.value })) name.value = stage.name; };
    li.append(name, el('span', 'dim', { open: 'в работе', won: hiring() ? 'вышел на линию' : 'деньги получены', lost: 'отказ' }[stage.kind]));
    if (!['new', 'paid', 'lost','ready','form','interested'].includes(stage.id)) li.append(sure('Удалить', () => post('stageRemove', { id: stage.id })));
    return li;
  }));

  $('demoRules').hidden = !s.rules.some((r) => r.demo);
  chatMeter($('lessonUsage'),s.lessonUsage,s.chatId);
  chatMeter($('testUsage'),s.testUsage,'test-'+s.mode);
  drawStudio(s);
  drawTest(s);
  drawKnow();
  drawFollow();
  drawAnswers();
}
let pendingTest;
function drawTest(s) {
  const pending = pendingTest?.mode === s.mode && pendingTest?.user === s.me.id ? pendingTest : null;
  const received = pending && s.test.some(m => m.role==='user' && !pending.ids.has(m.id));
  const history = pending && !received ? [...s.test, {role:'user', content:pending.text}] : s.test;
  $('testWaiting').hidden = !pending;
  $('testWaiting').textContent = pending ? pending.label+' · Готовлю ответ…' : '';
  $('nudge').disabled = Boolean(pending);
  document.querySelector('[data-do="resetTest"]').disabled = Boolean(pending);
  block('test', [history, s.mode], ([test]) => test.length ? test.map((m) => {
    const box = el('div', `msg${m.role === 'user' ? ' mine' : ''}`, plain(m.content));
    if (m.role === 'assistant' && !m.owner) {
      if (m.inference?.model) box.prepend(el('div','modelCaption',signature(s,m.inference)));
      showUsage(box,m);
      const row = el('div', 'row');
      row.append(button('Исправить', () => setMode({ action: 'fix', id: m.id, title: 'Объясните, как надо было ответить' })));
      box.append(row);
    }
    return box;
  }) : [el('p', 'dim empty', `${hiring() ? 'Попробуйте «Какой график у водителей автобуса?» или «Які умови роботи?»' : 'Спросите про товар, доставку, скидку.'} Попробуйте и то, чего бот не знает: вопрос придёт в «Обучение».`)]);
  $('nudge').hidden = !s.test.length;
}
// Сообщение из обучения: предложение с кнопками, вопрос от кандидата или просто ответ
function feedItem(m) {
  const box = el('div', `msg${m.author === 'owner' ? ' mine' : ''}`, m.text), row = el('div', 'row'), only = (op) => m.changes?.every((c) => c.op === op);
  box.dataset.turn = m.id;
  if (m.preview) {
    const image=el('img','pendingPhoto');
    image.alt='Отправляемое фото';
    image.src=m.preview;
    box.prepend(image);
  }
  if (m.proposal && !m.waiting) {
    box.textContent = m.text.replace(/\n\n(Запомнить|Отправить|Верно)\?$/, '');
    box.append(el('div', 'closed', 'Предложение закрыто'));
  }
  if (m.has_image) {
    const link = el('a', 'photo lessonPhoto'), photo = el('img');
    link.href = '/api/lesson-image?' + new URLSearchParams({ chat: S.chatId, m: m.id });
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = 'Открыть фото в полном размере';
    photo.alt = 'Фото из чата';
    photo.loading = 'lazy';
    photo.onerror = () => link.textContent = 'Открыть фото';
    photo.src = link.href;
    link.append(photo);
    box.prepend(link);
  }
  if (m.retryable) {
    const retry=button('Повторить ответ',()=>retryLesson(m),'small retryLesson');
    retry.title='Отправить сохранённое сообщение выбранной модели ещё раз';
    box.append(retry);
  }
  if (m.author==='bot' && m.inference) {
    box.prepend(el('div','modelCaption',signature(S,m.inference) || 'CRM · служебное сообщение'));
    showUsage(box,m);
  }
  if (m.at) box.append(el('span', 'at', today(m.at) ? clock(m.at) : time(m.at)));
  if (m.author === 'bot' && m.text && navigator.clipboard?.writeText) {
    const copy = button('Копировать', async () => {
      try {
        await navigator.clipboard.writeText(m.text);
        copy.textContent = 'Скопировано';
        setTimeout(() => { copy.textContent = 'Копировать'; },1600);
      } catch { showError('Не удалось скопировать текст. Разрешите доступ к буферу обмена.'); }
    }, 'quiet copyAnswer');
    box.append(copy);
  }
  if (m.waiting && m.proposal) box.classList.add('proposed');
  if (m.waiting && m.proposal) row.append(button(m.changes?.some(c => c.op === 'write') ? 'Подтвердить отправку' : only('quiet') ? 'Да' : 'Запомнить', () => post('decide', { id: m.proposal, ok: true }), 'small primary'), button('Не надо', () => post('decide', { id: m.proposal, ok: false })));
  if (m.waiting && m.proposal && m.changes?.every(c => ['add', 'update', 'shop'].includes(c.op))) {
    row.append(button('Проверить и изменить', () => reviewProposal(m)));
  }
  if (m.waiting && m.question) row.append(button(m.client==='test-web' ? 'Ответить в проверке' : t`Ответить клиенту`, () => setMode({ action: 'answer', id: m.question, title: m.client?.startsWith('test-') ? 'Ответ в тестовый чат' : t`Ответ уйдёт клиенту слово в слово` }), 'small primary'));
  if (m.client && m.author !== 'owner' && !m.client.startsWith('test')) row.append(button('Открыть чат', () => goTo(m.client)));
  if (row.childNodes.length) box.append(row);
  return box;
}

// Можно исправить текст или сохранить только выбранные пункты, не отправляя их модели повторно.
function reviewProposal(m) {
  const review = $('review'), form = $('reviewForm'), save = $('reviewSave');
  const rows = m.changes.map(c => {
    const row = el('div', 'reviewRow'), title = el('label', 'check'), check = el('input'), input = el('textarea');
    const name = c.op === 'shop' ? 'Название' : GROUPS[c.kind] || 'Запись';
    Object.assign(check, { type: 'checkbox', checked: true });
    Object.assign(input, { value: c.text, rows: 2, maxLength: c.op === 'shop' ? 100 : 1500, required: true });
    input.setAttribute('aria-label', name);
    title.append(check, name);
    row.append(title);
    if (c.previous) row.append(el('p', 'dim', 'Сейчас в базе · ' + c.previous));
    row.append(input);
    check.onchange = () => { input.disabled = !check.checked; update(); };
    return { row, input, check };
  });
  const update = () => {
    const count = rows.filter(r => r.check.checked).length;
    save.disabled = !count;
    save.textContent = `Сохранить · ${count}`;
  };
  $('reviewRows').replaceChildren(...rows.map(r => r.row));
  $('reviewError').textContent = '';
  update();
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    const edits = rows.map(({ check, input }) => check.checked ? input.value : null);
    if (await post('decide', { id: m.proposal, ok: true, edits })) review.close();
    else $('reviewError').textContent = $('error').textContent;
    update();
  };
  review.showModal();
}
$('reviewCancel').onclick = () => $('review').close();
$('review').onclose = () => { $('reviewRows').replaceChildren(); $('reviewForm').onsubmit = null; };

// Строка «скажите словами»: та же учёба, но ответ бота виден прямо здесь.
const bars = [...document.querySelectorAll('.ask')].map((form, i) => ({ form, box: form.nextElementSibling, id: `answer${i}`, since: null }));
for (const bar of bars) {
  bar.box.id = bar.id;
  composer(bar.form, bar.form.querySelector('textarea'), async (text) => {
    const before = S.feed.at(-1)?.id || 0, chat = S.chatId, ok = await post('teach', { text });
    if (ok && S.chatId === chat) { for (const other of bars) other.since = null; bar.since = before; drawAnswers(); }
    return ok;
  });
}
function drawAnswers() {
  for (const bar of bars) {
    const last = bar.since != null ? S.feed.filter((m) => m.id > bar.since && m.author === 'bot' && !m.client && !m.lead).at(-1) : null;
    bar.box.hidden = !last;
    block(bar.id, last, () => (last ? [feedItem(last), button('Закрыть', () => { bar.since = null; drawAnswers(); }, 'quiet')] : []));
  }
}

// ---------- База знаний ----------

let editing = false; // пока человек правит запись, список под ним не перерисовываем
function editor(text, save, close) {
  const box = el('form', 'edit'), input = el('textarea'), row = el('div', 'row'), done = el('button', 'small primary', 'Сохранить');
  const fit = () => { input.style.height = ''; input.style.height = `${input.scrollHeight + 2}px`; }, leave = () => { editing = false; close(); };
  Object.assign(input, { value: text, rows: 2, maxLength: 1500, oninput: fit });
  input.setAttribute('aria-label', 'Запись');
  input.onkeydown = (e) => { if (e.key === 'Escape') leave(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) box.requestSubmit(); };
  row.append(done, button('Отмена', leave));
  box.append(input, row);
  box.onsubmit = async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return leave();
    done.disabled = true;
    const ok = await save(input.value.trim());
    done.disabled = false;
    if (ok) { editing = false; delete shown.rules; drawKnow(); }
    return undefined;
  };
  editing = true;
  requestAnimationFrame(() => { fit(); input.focus(); input.setSelectionRange(text.length, text.length); });
  return box;
}
function entry(r) {
  const line = el('div', 'entry'), text = el('div', 'text'), row = el('div', 'row'), [, head, rest] = (r.kind === 'ask' && r.text.match(/^([^:]{2,60}:)(.*)$/s)) || [];
  text.append(...(head ? [el('b', '', head), rest] : [r.text]), ...(r.demo ? [el('span', 'dim', ' (пример)')] : []));
  row.append(button('Изменить', () => { if (!editing) line.replaceWith(editor(r.text, (next) => post('ruleSave', { id: r.id, text: next }), () => { delete shown.rules; drawKnow(); })); }, 'quiet'), sure('Удалить', () => post('removeRule', { id: r.id }), 'quiet'));
  line.append(text, row);
  return line;
}
function drawKnow() {
  if (editing) return;
  const wanted = $('knowSearch').value.trim().toLowerCase(), all = S.rules, kinds = [...new Set([...S.own, ...all.map((r) => r.kind)])].sort((a, b) => order.indexOf(a) - order.indexOf(b)), name = (kind) => GROUPS[kind] || S.kinds[kind];
  block('knowNav', [kinds, all.map((r) => r.kind), S.mode], () => kinds.map((kind) => { const n = all.filter((r) => r.kind === kind).length, b = button(name(kind), () => document.getElementById(`group-${kind}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), n ? '' : 'none'); b.append(el('span', '', n)); return b; }));
  block('rules', [all, kinds, wanted, S.mode], () => {
    const groups = kinds.map((kind) => {
      const own = all.filter((r) => r.kind === kind && r.text.toLowerCase().includes(wanted)), box = el('section', 'group'), head = el('div', 'row');
      if (wanted && !own.length) return null;
      box.id = `group-${kind}`;
      const add = button('Добавить', () => { if (!editing) head.after(editor('', (text) => post('ruleAdd', { kind, text }), () => { delete shown.rules; drawKnow(); })); }, 'small push');
      head.append(el('h2', '', name(kind)), el('span', 'dim', words(HINTS[kind] || '', S.mode)), add);
      box.append(head, ...(own.length ? own.map(entry) : [el('p', 'dim blank', 'Пока пусто.')]));
      return box;
    }).filter(Boolean);
    return groups.length ? groups : [el('p', 'dim', 'Ничего не нашлось.')];
  });
}
$('knowSearch').oninput = () => drawKnow();

// ---------- Напоминания ----------

let draft = null; // план, который ещё не сохранили
const soonTime = (ms) => {
  if (ms<=Date.now()) return 'сейчас';
  const zone=S.settings?.zone;
  if (zone && zone!==Intl.DateTimeFormat().resolvedOptions().timeZone) {
    return new Intl.DateTimeFormat('ru',{timeZone:zone,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(ms);
  }
  const day=new Date(ms).toDateString(),soon=new Date(Date.now()+86400000).toDateString();
  return `${today(ms) ? 'сегодня' : day===soon ? 'завтра' : date(ms)} ${clock(ms)}`;
};
const turnName = (r) => (r.kind === 'asked' ? 'человек сам попросил' : r.kind === 'owner' || r.step < 0 ? 'по вашей просьбе' : `напоминание ${r.step + 1}`);
function wishExamples() {
  return [
    ['Ждёт ответа', hiring()?'Не напоминай тем, кто ждёт подтверждения от координатора.':'Не напоминай, пока клиент ждёт ответа менеджера.'],
    ['Звонок один раз', 'Не предлагай созвон дважды.'],
    ['Пятница и воскресенье', 'Не пиши в пятницу после 18:00 и по воскресеньям.'],
    [hiring()?'Без повтора о документах':'Без повтора о заказе', hiring()?'Не повторяй вопрос про документы.':'Не повторяй вопрос про заказ.'],
    ['После отказа', 'Если человек отказался, больше не напоминай.']
  ];
}
let previousWish;
function wishFeedback(text='') {
  $('wishStatus').textContent=text;
  $('wishStatus').hidden=!text;
}
function clearWishPreview() {
  previousWish=undefined;
  $('wishUndo').hidden=true;
  wishFeedback();
}
function addWishExample(i) {
  const field=$('followAsk');
  const text=wishExamples()[i]?.[1];
  if (field.readOnly || !text) return;
  if (field.value.includes(text)) { field.focus(); return; }
  const next=[field.value.trimEnd(),text].filter(Boolean).join('\n');
  if (next.length>field.maxLength) return wishFeedback('Сохраните текущий текст отдельно. Новое пожелание не поместится.');
  previousWish=field.value;
  field.value=next;
  $('wishUndo').hidden=false;
  wishFeedback();
  field.focus();
  field.setSelectionRange(next.length,next.length);
}
$('wishHours').onclick=()=>setupStep('stepSchedule');
$('wishUndo').onclick=()=>{
  if (previousWish===undefined) return;
  $('followAsk').value=previousWish;
  clearWishPreview();
  $('followAsk').focus();
};
$('followAsk').oninput=clearWishPreview;
$('followAsk').onkeydown=e=>{
  if (e.isComposing || e.repeat) return;
  if (e.key==='Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    $('wishForm').requestSubmit();
  } else if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-5]$/.test(e.code)) {
    e.preventDefault();
    addWishExample(Number(e.code.slice(-1))-1);
  }
};
$('wishForm').onsubmit=async e=>{
  e.preventDefault();
  const field=$('followAsk'),save=$('wishSave'),text=field.value.trim();
  if (save.disabled) return;
  if (!text) { field.focus(); return wishFeedback('Напишите пожелание или выберите пример выше.'); }
  if (S.rules.some(r=>r.kind==='follow' && r.text.trim()===text)) return wishFeedback('Такое пожелание уже сохранено.');
  save.disabled=field.readOnly=true;
  $('wishUndo').disabled=true;
  const owner=S.me.id, mode=S.mode;
  try {
    const ok=await post('ruleAdd',{kind:'follow',text});
    if (S?.me.id!==owner || S.mode!==mode) return;
    if (!ok) return wishFeedback('Не удалось сохранить. Текст остался в поле.');
    field.value='';
    clearWishPreview();
    wishFeedback('Сохранено. Никому ничего не отправлено.');
  } finally {
    save.disabled=field.readOnly=false;
    $('wishUndo').disabled=false;
  }
};
function drawWishes(nudges,remind) {
  const whom=hiring()?'кандидату':'клиенту';
  $('wishGuide').textContent='Если разговор прервался, ИИ учитывает ваши пожелания, когда решает, стоит ли напомнить о себе и что написать '+whom+'. Этот текст видите вы и ИИ. Пожелание не отправляется как сообщение.';
  const times=nudges.map(n=>n.hours+' ч').join(', ');
  $('wishPlan').textContent=(remind?'Сейчас по плану через '+times+' после последнего сообщения собеседника.':'План выключен. Сохранённые пожелания сами его не включают.')+
    ' Интервалы меняются в плане выше, разрешённые часы — в настройках. Пожелания помогают ИИ, но точную блокировку по дням недели не задают.';
  block('wishExamples',S.mode,()=>wishExamples().map(([label,text],index)=>{
    const b=button(label,()=>addWishExample(index),'small');
    b.title=text+' (Alt + '+(index+1)+')';
    b.setAttribute('aria-keyshortcuts','Alt+'+(index+1));
    return b;
  }));
}
function drawFollow() {
  const { nudges, remind, dayFrom, dayTo } = S.settings;
  drawWishes(nudges,remind);
  $('remindOn').checked = remind;
  $('remindText').textContent = remind ? 'План включён' : 'План выключен';
  $('callbackPanel').hidden=!hiring();
  if (hiring()) {
    const {lastWatch,automation}=S.service;
    const stale=!lastWatch || Date.now()-lastWatch>900000;
    $('callbackWatch').textContent=!automation ? 'Автоматизация на паузе' : !lastWatch ? 'Hermes ещё не запускал проверку' :
      stale ? 'Проверьте расписание Hermes' : 'Проверка Hermes · '+clock(lastWatch);
    $('callbackWatch').classList.toggle('warning',!automation || stale);
    $('callbackHint').textContent=remind ?
      'Если кандидат не вернулся, Hermes напомнит вам через 2 и 7 дней. После звонка нажмите «Связался», чтобы закрыть задачу.' :
      'План выключен. Здесь остаются отдельные договорённости с кандидатами.';
  }
  $('plan').classList.toggle('off', !remind);
  block('plan', [nudges, draft, dayFrom, dayTo, S.mode, S.settings.zone], () => {
    const steps = draft || nudges, stops = el('div', 'stops'), change = (next) => { draft = next; drawFollow(); };
    const first = el('div', 'stop start_');
    first.append(el('b', '', hiring() ? 'Начало отсчёта' : 'Замолчал'), el('p', '', hiring() ? 'Последнее сообщение кандидата' : 'Клиент начал разговор и пропал'));
    stops.append(first, ...steps.map((step, i) => {
      const stop = el('div', 'stop'), when = el('div', 'when'), count = el('input'), unit = el('select'), theme = el('input', 'theme'), days = step.hours % 24 === 0, set = (row) => change(steps.map((x, n) => (n === i ? { ...x, ...row } : x)));
      Object.assign(count, { type: 'number', min: 1, max: days ? 30 : 720, value: days ? step.hours / 24 : step.hours });
      count.setAttribute('aria-label', `Напоминание ${i + 1}: через сколько`);
      const word = after(step.hours).split(' ').at(-1);
      unit.add(new Option(days ? 'часов' : word, 1, false, !days));
      unit.add(new Option(days ? word : 'дней', 24, false, days));
      unit.setAttribute('aria-label', 'Часы или дни');
      count.onchange = unit.onchange = () => set({ hours: Math.min(720, Math.max(1, Math.round(Number(count.value)) || 1) * Number(unit.value)) });
      const purpose=hiring() && ({2:'Предложить помощь',8:'Разобрать сомнение',20:'Следующий шаг'})[step.hours] || 'Повод по переписке';
      Object.assign(theme, { value: step.about, maxLength: 200, placeholder: purpose, title: step.about || purpose });
      theme.setAttribute('aria-label', `Напоминание ${i + 1}: о чём`);
      theme.onchange = () => set({ about: theme.value.trim() });
      when.append('через', count, unit);
      stop.append(when, theme, ...(steps.length > 1 ? [button('Убрать', () => change(steps.filter((_, n) => n !== i)), 'quiet')] : []));
      return stop;
    }));
    const add = el('div', 'stop add');
    if (steps.length < 5) add.append(button('Ещё напоминание', () => change([...steps, { hours: Math.min(720, steps.at(-1).hours + (steps.at(-1).hours < 24 ? 24 - steps.at(-1).hours : 72)), about: '' }]), 'small'), el('p', '', hiring() ? `Не больше ${steps.length} за неделю` : 'До пяти, дальше бот не беспокоит'));
    else add.append(el('b', '', 'Всё'), el('p', '', 'Дальше бот не беспокоит'));
    stops.append(add);
    const foot = el('div', 'foot'), row = el('div', 'row');
    const allHours=dayFrom===0 && dayTo===24;
    const scheduleText=allHours?'круглосуточно':'с '+dayFrom+':00 до '+dayTo+':00';
    if (hiring()) {
      foot.append(el('p','how',`Напоминания ${scheduleText} (${zoneName(S.settings.zone)}).${allHours?'':' Пропущенные шаги объединяются в начале периода.'} В WhatsApp и рабочем Telegram через 24 часа после последнего входящего окно ответа закрывается.`));
      if (steps.some(x=>x.hours>=24)) foot.append(el('p','late','Шаги от 24 часов недоступны для рабочего аккаунта. Они сработают только в обычном боте.'));
    } else foot.append(el('p', 'how', t`Перед каждым сообщением бот перечитывает разговор и сам решает, писать ли. Промолчит, если человек отказался, просил не писать или уже оставил заявку. Назвали срок — подождёт его. Напоминает ${scheduleText}.`));
    if (draft) { row.append(button('Сохранить план', async () => { if (await post('plan', { on: true, steps: draft })) { draft = null; drawFollow(); loadTab(); } }, 'primary'), button('Отмена', () => change(null), '')); foot.append(row); }
    return hiring() ? [el('h2','','Сообщения кандидату'),stops,foot] : [stops, foot];
  });
  block('wishes', [S.rules.filter((r) => r.kind === 'follow'), S.mode], ([list]) => (list.length ? list.map((r) => { const li = el('li'); li.append(el('span', 'text', r.text), sure('Удалить', () => post('removeRule', { id: r.id }), 'quiet')); return li; })
    : [el('li', 'dim', 'Пока пусто. Можно оставить так и пользоваться обычным планом.')]));
}
$('remindOn').onchange = async () => {
  const on=$('remindOn').checked;
  if (!on && hiring() && !confirm('Остановить план? Запланированные сообщения и задачи на 2-й и 7-й день отменятся. Личные договорённости сохранятся.')) {
    $('remindOn').checked=true;
    return;
  }
  await post('plan',{on});
  drawFollow();
  loadTab();
};
function drawCallbacks(tasks) {
  if (!hiring()) return;
  const due=tasks.filter(r=>r.phase>0).length;
  $('callbackCount').textContent=due ? 'Пора связаться · '+due : tasks.length ? 'Запланировано · '+tasks.length : 'Нет открытых задач';
  $('callbackCount').classList.toggle('active',due>0);
  block('callbacks',[tasks,S.settings.zone],()=>{
    const zone=new Intl.DateTimeFormat('ru',{timeZone:S.settings.zone,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
    return tasks.map(r=>{
      const li=el('li'), who=el('div','task-name'), info=el('div','task-info'), tools=el('div','row');
      const exact=r.reason==='requested', stage=exact ? 'По договорённости' : r.phase===7 ? '7 дней' : '2 дня';
      const when=r.phase===7 ? r.finalAt : r.firstAt;
      const next=!exact && r.phase!==7 ? ' · повтор '+zone.format(r.finalAt) : '';
      const status=r.phase ? (r.notified===r.phase ? 'Передано Hermes' : 'Пора связаться') : 'Запланировано';
      who.append(el('b','',r.title),el('span','dim',r.ref));
      const label=el('b',r.phase ? 'due' : '',status+' · '+(!r.phase && !exact ? '2 и 7 дней' : stage));
      info.append(label,el('span','dim',zone.format(when)+next));
      if (r.phase) info.append(el('p','',callbackReason(r.reason,r.phase)));
      const close=sure('Связался',async()=>{
        if (await post('desk',{action:'contacted',ref:r.ref,anchor:r.anchor})) await loadTab();
      },'small');
      close.title='Закроет задачу и отменит оставшиеся автоматические сообщения. Кандидату ничего не отправится.';
      tools.append(button('Чат',()=>goTo(r.client),'quiet'),close);
      li.append(who,info,tools);
      return li;
    });
  });
}
function drawTurns(data) {
  if (!data) return;
  drawCallbacks(data.tasks || []);
  shown.turnsAt=Date.now();
  const { soon, past, score } = data, none = (text) => [el('li', 'dim empty', text)];
  $('score').textContent = score.written ? `За 30 дней напомнил: ${score.written}, ответили: ${score.replied}` : '';
  const line = (at, r, text, tag, look, tools) => {
    const li = el('li'), name = el('div'), row = el('div', 'row'), open = button('Чат', () => goTo(r.client), 'quiet');
    name.append(el('b', '', r.title), ' ', el('span', `tag ${look}`, tag));
    row.append(open, ...tools);
    li.append(el('span', 'at', at), name, row, el('p', 'dim about', text));
    return li;
  };
  block('soon', [soon, S.settings.remind, S.mode, S.settings.zone], () => (soon.length ? soon.map((r) => line(soonTime(r.due), r, r.why ? `${r.about}. Отложил: ${r.why}` : r.about, turnName(r), '', [sure(hiring() && r.kind==='nudge' && r.step>=0 ? 'Снять план' : 'Не писать', async () => { if (await post('remindCancel', { id: r.id })) loadTab(); }, 'quiet')]))
    : none(S.settings.remind ? 'Сейчас некому. Здесь появятся те, кто начал разговор и замолчал.' : 'Напоминания выключены.')));
  block('past', [past, S.mode], () => (past.length ? past.map((r) => line(`${today(r.done_at) ? 'сегодня' : date(r.done_at)} ${clock(r.done_at)}`, r, ['skipped','unknown'].includes(r.status) ? r.why : r.about, ...(r.status === 'unknown' ? ['Проверьте доставку', 'check'] : r.status === 'failed' ? ['Не доставлено', 'no'] : r.status === 'skipped' ? ['Не стал писать', 'check'] : r.replied ? ['Есть ответ', 'yes'] : ['Пока молчит', '']), []))
    : none('Пока ничего. Здесь видно, кому бот написал, кто ответил и кому он решил не писать.')));
}
// Удаление только со второго нажатия
function sure(text, job, cls) {
  const b = button(text, () => {
    if (b.textContent === text) { b.textContent = 'Точно?'; setTimeout(() => { b.textContent = text; }, 3000); } else job();
  }, cls);
  return b;
}
function showInvite(link) {
  if (!link) return;
  const [text, copy] = $('inviteLink').children;
  text.textContent = link;
  copy.textContent = 'Скопировать';
  copy.onclick = async () => { try { await navigator.clipboard.writeText(link); copy.textContent = 'Скопировано'; } catch { getSelection().selectAllChildren(text); } };
  $('inviteLink').hidden = false;
}

// ---------- Формы ----------

function composer(form, input, send) {
  const submit = form.querySelector('button:not([type=button])'), label = submit.textContent;
  const fit = () => { input.style.height = ''; input.style.height = `${input.scrollHeight + 2}px`; };
  input.oninput = fit;
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim(), at = S;
    if (!text || submit.disabled) return;
    submit.disabled = true;
    submit.textContent = 'Минуту…';
    input.value = '';
    fit();
    if (!await send(text) && S?.mode === at.mode && S.me.id === at.me.id) input.value ||= text;
    fit();
    submit.disabled = false;
    submit.textContent = label;
  };
}
composer($('testForm'), $('client'), async text => {
  const turn = { text, user:S.me.id, mode:S.mode, label:modelById(S,S.model).label,
    ids:new Set(S.test.map(m=>m.id)) };
  pendingTest = turn;
  drawTest(S);
  try {
    const done = await post('test', { text });
    if (done && S && done.version > S.version) await refresh();
    return done;
  } finally {
    if (pendingTest === turn) {
      pendingTest = null;
      if (S?.me.role === 'owner') drawTest(S);
    }
  }
});

document.querySelectorAll('form[data-action]').forEach((form) => {
  form.onsubmit = async (e) => {
    e.preventDefault();
    const send = form.querySelector('button:not([type=button])'), title = send.textContent, { action } = form.dataset;
    send.disabled = true;
    const body = Object.fromEntries(new FormData(form));
    if (form.id === 'settings') body.photos = form.elements.photos.checked;
    if (action==='modelSettings' && modelById(S,S.model).provider!==modelById(S,body.model).provider &&
      !confirm('Сменить сервис для рабочих чатов на '+S.providers[modelById(S,body.model).provider]+'? После согласия ему будут передаваться сообщения и контекст диалога.')) {
      send.disabled=false;
      return;
    }
    const done = await post(action, body);
    const both = action === 'database' && done?.result === 'both';
    if (action === 'database') { $('dbBoth').hidden = !both; $('dbResult').textContent = ''; }
    if (done && !both && form.id !== 'settings' && action!=='modelSettings') form.reset();
    if (done && action === 'invite') showInvite(done.result);
    if (done && ['openKey','key'].includes(action) && !done.hasKey && tab==='setup') setupStep('stepModel');
    if (done && ['settings', 'domain','modelSettings'].includes(action)) { send.textContent = 'Сохранено'; setTimeout(() => { send.textContent = title; }, 2000); }
    send.disabled = false;
  };
});
document.querySelectorAll('[data-do]').forEach((b) => { b.onclick = async () => { b.disabled = true; if (await post(b.dataset.do)) await loadTab(); b.disabled = false; }; });
$('dbCheck').onclick = async () => {
  const form = document.querySelector('form[data-action="database"]');
  $('dbCheck').disabled = true;
  $('dbResult').textContent = 'Проверяю доступ…';
  const res = await post('database', { ...Object.fromEntries(new FormData(form)), check: true });
  $('dbResult').textContent = res?.result === 'empty' ? 'Доступ есть. База пустая, можно переносить.' : res?.result === 'both' ? 'В базе уже есть данные CRM. Автоматический перенос остановлен.' : '';
  $('dbCheck').disabled = false;
};
document.querySelector('form[data-action="database"]').oninput = () => { $('dbBoth').hidden = true; $('dbResult').textContent = ''; };
$('dbTheirs').onclick = async (e) => {
  const form = document.querySelector('form[data-action="database"]');
  e.target.disabled = true;
  if (await post('database', { ...Object.fromEntries(new FormData(form)), theirs: true })) { form.reset(); $('dbBoth').hidden = true; await loadTab(); }
  e.target.disabled = false;
};
$('dbStay').onclick = () => { $('dbBoth').hidden = true; document.querySelector('form[data-action="database"]').reset(); };
$('interview').onclick = () => sendLesson('Расспроси меня и собери базу знаний.');
$('nudge').onclick = async () => { $('nudge').disabled = true; await post('remindNow', { id: 'test-web' }); $('nudge').disabled = false; };
$('modeOff').onclick = () => setMode(null);
let typingTimer;
$('search').oninput = () => { clearTimeout(typingTimer); typingTimer = setTimeout(findPeople, 300); };

// Предпросмотр отделён от отправки, а отправка от записи в базу.
let material = null;
for (const id of ['mic','attach','sendLesson']) $(id).append(icon(id));
function setMaterial(draft) {
  material = draft;
  $('sourceNote').hidden = !draft;
  const thumbnail = $('photoPreview');
  thumbnail.hidden = !draft?.image;
  if (draft?.image) thumbnail.src = draft.image;
  else thumbnail.removeAttribute('src');
  $('sourceLabel').textContent = draft?.image ? 'Фото прикреплено. Можно добавить вопрос.' : 'Из вложения · только факты для базы';
}
const preview = $('preview'), lesson = $('lesson'), extracted = $('materialText');
function fitLesson() {
  lesson.style.height = '';
  if (lesson.offsetWidth) lesson.style.height = `${lesson.scrollHeight + 2}px`;
}
let waitTicker;
function busyLabel() {
  const pending = S && pendingLessons.get(S.chatId);
  if (!pending || tab !== 'teach' || document.hidden) return;
  const secs = Math.floor((Date.now()-pending.at)/1000);
  const lead = pending.request ? signature(S,pending.request) + ' · Готовлю ответ' : 'Отправляю';
  $('answering').textContent = lead + (secs >= 3 ? ' · '+secs+' с' : '…');
}
function drawComposer() {
  const busy = responding.has(S.chatId), media = $('mediaStatus').dataset.busy === 'true';
  const archived = Boolean(conversations.active()?.archived);
  lesson.readOnly = archived;
  lesson.placeholder = busy ? 'Можно набрать следующее сообщение…' : 'Напишите сообщение…';
  $('answering').hidden = !busy;
  $('failedLesson').hidden = !failedLessons.has(S.chatId);
  clearInterval(waitTicker);
  if (busy) { busyLabel(); waitTicker = setInterval(busyLabel,1000); }
  $('lessonModel').disabled=$('lessonEffort').disabled=archived || media;
  $('sendLesson').disabled = busy || archived;
  $('sendLesson').title = busy ? 'Дождитесь ответа на предыдущее сообщение' : 'Отправить';
  $('discard').disabled = archived;
  $('interview').hidden = Boolean(mode);
  $('interview').disabled = archived || busy || media;
  $('attach').disabled = archived || media;
  $('mic').disabled = archived || !canHear(S) || !keyPresent(S) || (media && !$('mic').classList.contains('recording'));
}
function recoverDraft(draft) {
  if (draft.mode) setMode(draft.mode);
  lesson.value = draft.text;
  setMaterial(draft.material);
  fitLesson();
  lesson.focus({preventScroll:true});
}
$('restoreLesson').onclick = () => {
  const draft = failedLessons.get(S.chatId);
  if (!draft) return;
  if (responding.has(S.chatId) || mode || material || lesson.value.trim()) {
    return showError('Сначала отправьте или уберите текущий черновик.');
  }
  failedLessons.delete(S.chatId);
  recoverDraft(draft);
  drawComposer();
};
async function retryLesson(message) {
  const {chatId}=S;
  if (opening || lesson.readOnly || responding.has(chatId) || S.feed.at(-1)?.id!==message.id) return;
  if (!keyPresent(S)) return setupStep(keyPanel(selected(S)));
  const request=modelPanel.pick();
  const pending={id:message.inference.turn,request,at:Date.now(),repeat:true};
  responding.add(chatId);
  pendingLessons.set(chatId,pending);
  drawStudio(S);
  try {
    await post('teach',{retry:message.id,turn:pending.id,...request});
  } finally {
    if (pendingLessons.get(chatId)===pending) {
      responding.delete(chatId);
      pendingLessons.delete(chatId);
      if (S?.chatId===chatId) drawStudio(S);
      else if (S) refresh();
    }
  }
}

async function sendLesson(prompt) {
  const text = prompt || lesson.value.trim();
  if ((!text && !material?.image) || opening || lesson.readOnly || responding.has(S.chatId) || $('mediaStatus').dataset.busy === 'true') return;
  const choice=selected(S);
  if (!keyPresent(S) && !mode) {
    if (!S.hasKey && (S.hasOpen || S.hasDeepseek)) return setupStep('stepModel');
    return setupStep(keyPanel(choice));
  }
  if (material?.image && !choice.vision) return showError('Для фото выберите DeepSeek.');
  const now = mode, attached = material, { chatId, mode: scope, me } = S;
  if (now?.action === 'answer' && !S.feed.some(m => m.question === now.id && m.client?.startsWith('test-')) &&
      !confirm(t`Отправить сообщение клиенту?\n\n${text}`)) return;
  if (prompt && (mode || material || lesson.value.trim())) return showError('Завершите сообщение или начните новый чат для интервью.');
  const turn=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16)).join('-');
  const request=modelPanel.pick();
  const draft={text,material:attached,mode:now};
  const pending={id:turn,author:'owner',text,preview:attached?.image,at:Date.now(),request:now?.action==='answer'?null:request};
  responding.add(chatId);
  pendingLessons.set(chatId,pending);
  lesson.value='';
  setMaterial(null); setMode(null); fitLesson();
  drawStudio(S);
  if (!prompt) lesson.focus({preventScroll:true});
  const ok = await post(now?.action || 'teach', { id: now?.id, text, turn, ...request, material: Boolean(attached), image: !now ? attached?.image : undefined });
  if (!S || S.me.id !== me.id || S.mode !== scope || pendingLessons.get(chatId)!==pending) return;
  responding.delete(chatId);
  pendingLessons.delete(chatId);
  const saved=ok || (chatId===S.chatId && S.feed.some(m=>m.inference?.turn===turn));
  const current = chatId === S.chatId;
  const hasNext = current ? Boolean(lesson.value || mode || material) : chatDrafts.has(chatId);
  if (!saved) {
    // Никогда не затираем набранное, пока предыдущий запрос был в сети.
    if (hasNext) failedLessons.set(chatId,draft);
    else if (current) recoverDraft(draft);
    else chatDrafts.set(chatId,draft);
  }
  if (current && ok && S !== ok && !opening && ok.chatId===chatId && ok.version>=S.version) render(ok);
  else if (current) drawStudio(S);
  else {
    conversations.render();
    if (ok) refresh();
  }
}
lesson.oninput = fitLesson;
lesson.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!$('sendLesson').disabled) $('teachForm').requestSubmit();
  }
};
$('teachForm').onsubmit = e => { e.preventDefault(); sendLesson(); };
const countChars = () => {
  const n = extracted.value.trim().length + lesson.value.trim().length + (lesson.value.trim() ? 2 : 0);
  $('chars').textContent = `${number(n)} / 20 000`;
  $('useMaterial').disabled = !extracted.value.trim() || n > 20000;
  $('chars').classList.toggle('error', n > 20000);
};
const cancelMedia = materials($, (text, name, voice) => {
  if (mode || tab !== 'teach') return;
  if (material?.image && !voice) throw Error('Сначала отправьте или уберите фото.');
  extracted.value = text;
  $('fileName').textContent = name;
  $('previewTitle').textContent = voice ? 'Проверьте расшифровку' : 'Проверьте текст';
  preview.dataset.voice = String(voice);
  countChars();
  preview.showModal();
}, () => keyPresent(S), image => {
  if (mode || tab !== 'teach' || lesson.readOnly || opening) return;
  if (material) throw Error('Уже есть вложение. Сначала отправьте или уберите его.');
  setMaterial({ image });
  lesson.focus();
},()=>({...selected(S),voice:canHear(S)}));
extracted.oninput = countChars;
$('cancelPreview').onclick = () => preview.close();
preview.onclose = () => { extracted.value = ''; $('fileName').textContent = ''; };
$('previewForm').onsubmit = (event) => {
  event.preventDefault();
  if ($('useMaterial').disabled || mode || lesson.readOnly) return;
  if (preview.dataset.voice !== 'true' && !material) setMaterial({ before: lesson.value });
  lesson.value = [lesson.value.trim(), extracted.value.trim()].filter(Boolean).join('\n\n');
  preview.close();
  lesson.oninput();
  lesson.focus();
  lesson.setSelectionRange(lesson.value.length, lesson.value.length);
  lesson.scrollTop = lesson.scrollHeight;
};
$('discard').onclick = () => {
  if (!material?.image) lesson.value = material?.before || '';
  setMaterial(null);
  lesson.oninput();
  lesson.focus();
};
lesson.addEventListener('input', () => { if (!lesson.value.trim() && !material?.image) setMaterial(null); });
function clearWorkspace() {
  pendingTest = null;
  $('testWaiting').textContent = '';
  $('testWaiting').hidden = true;
  clearInterval(waitTicker);
  timeline = { chat:null, ids:[], rows:new Map() };
  pollCache = null;
  whatsapp.reset();
  checkNumber++;
  $('serviceResult').hidden=true;
  $('serviceResult').textContent=$('profilePolicy').value='';
  selection++; opening = false; failedLessons.clear(); chatDrafts.clear(); pendingLessons.clear(); responding.clear(); conversations.reset();
  cancelMedia(); preview.close(); $('review').close();
  setMaterial(null); setMode(null); studioView('talk');
  person = null; only = 'all'; editing = false; draft = null; dragged = null;
  peopleAsked++; asked++;
  for (const id of ['lesson','client','search','knowAsk','knowSearch','followAsk','followQuestion']) $(id).value = '';
  clearWishPreview();
  for (const id of ['person','people','feed','rules','outline','test','board','soon','past']) $(id).replaceChildren();
  $('split').classList.remove('open');
  for (const bar of bars) { bar.since = null; bar.box.replaceChildren(); }
  for (const key of Object.keys(shown)) delete shown[key];
}

// ---------- Обновление ----------

let lost = false;
let pollCache = null, polling = false, again = false;
async function refresh() {
  if (tab==='setup') schedule.tick();
  if (opening || invite || document.hidden && S) return;
  if (polling) { again = true; return; }
  polling = true;
  try {
    const before = S?.version, active = S?.chatId, request = selection;
    const linked = chatFromHash(), prior = S;
    const path = statePath(active || linked, prior?.chatRevision);
    const options = { signal: AbortSignal.timeout(15000) };
    if (pollCache && pollCache.state === prior && pollCache.path === path) options.headers = { 'If-None-Match': pollCache.tag };
    let s = await ask(path, undefined, options);
    // Отправка, переход к другой переписке или выход могли завершиться раньше этого опроса.
    if (opening || request !== selection || prior !== S) return;
    const unchanged = s === null;
    if (unchanged) s = prior;
    if (!unchanged && s.chatRevision && s.chatRevision === prior?.chatRevision && !s.feed) {
      s.chats = prior.chats;
      s.feed = prior.feed;
    }
    if (s?.chatRevision && s.chatRevision===prior?.chatRevision && s.lessonUsage===undefined) s.lessonUsage=prior.lessonUsage;
    if (s.chats && ((!S && !chatFromHash()) || (S && s.mode !== S.mode))) {
      const wanted = preferredChat(s);
      if (wanted && wanted !== s.chatId) { s = await ask(statePath(wanted)); options.etag = null; }
    }
    if (opening || request !== selection || prior !== S) return;
    if (lost) { lost = false; showError(''); }
    const known = Boolean(S);
    if (known && S.version !== before && s.version < S.version) return;
    if (!unchanged) {
      render(s);
      if (options.etag) pollCache = { state: s, path, tag: options.etag };
    }
    if (!known && linked && s.chats && s.chatId !== linked) showError('Чат по ссылке недоступен в текущем режиме. Открыт общий чат.');
    // В списке чатов и открытой карточке версии обновляются независимо.
    // Ответ соседнего запроса не должен скрыть перехват через телефон или Hermes.
    const staleChat=tab==='clients' && person && (shown.personRevision!==s.version ||
      (shown.windowEnd && Date.now()>=shown.windowEnd));
    const stalePlan=tab==='follow' && Date.now()-(shown.turnsAt || 0)>60000;
    if (S && known && (before!==s.version || staleChat || stalePlan) && !dragged) await loadTab();
  } catch (err) {
    if (err instanceof Outside) { showGate(err.empty); if (lost) { lost = false; gateError(''); } } else if (S) { lost = true; showError(err.message); } else { showGate(); gateError(err.message); lost = true; }
  } finally {
    polling = false;
    if (again) { again = false; queueMicrotask(refresh); }
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
addEventListener('online', refresh);
addEventListener('hashchange', () => {
  const token = location.hash.match(/^#invite=([\w-]+)$/)?.[1], page = currentPage();
  if (token) openInvite(token);
  else if (S && Object.hasOwn(PAGES[S.me.role],page)) {
    if (openVoiceSettings()) return;
    const chat = chatFromHash();
    if (page !== tab) openTab(page, Boolean(chat));
    if (page === 'teach' && chat && chat !== S.chatId) selectConversation(chat,null,false);
  }
});
const token = location.hash.match(/^#invite=([\w-]+)$/)?.[1];
if (token) openInvite(token); else refresh();
setInterval(refresh, 2000);
