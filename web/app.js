import { after, tagged, words } from '/words.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (text, onclick, cls = 'small') => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };
const svg = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const ICONS = {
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
const EXTRA = ['follow', 'teach', 'setup']; // на телефоне лежат под кнопкой «Ещё»
const shown = {};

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
  $('wonOption').textContent = hiring() ? 'Вышел на работу' : 'Деньги получены';
  $('knowAsk').placeholder = hiring() ? 'Скажите словами, что добавить или поменять: «Стаж теперь от 5 лет»' : 'Скажите словами, что добавить или поменять: «Доставка теперь $5»';
  $('followAsk').placeholder = `Скажите словами: «Дожимай пять раз», «По воскресеньям не пиши», «Напиши ${hiring() ? 'Мирбеку' : 'Анне'} завтра в 10»`;
  $('lesson').placeholder = hiring() ? 'Нужен водитель, стаж от…' : 'Запомни: …';
  $('client').placeholder = hiring() ? 'Здравствуйте, ищу работу…' : 'Здравствуйте, …';
}

// ---------- Связь с программой ----------

class Outside extends Error {}
async function ask(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('Программа продавца не отвечает. Проверьте интернет или сервер.'); }
  const data = await res.json().catch(() => ({ error: 'Сервер ответил непонятно. Обновите страницу.' }));
  if (res.status === 401 && path !== 'login') throw Object.assign(new Outside(data.error), { empty: data.empty });
  if (!res.ok) throw new Error(data.error);
  return data;
}
function showError(text) { $('error').textContent = text; $('error').hidden = !text; }
async function post(action, body = {}) {
  showError('');
  try {
    const data = await ask(action, body);
    render(data);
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

function openTab(name) {
  tab = name;
  $('nav').classList.remove('open');
  history.replaceState(null, '', `#${name}`);
  showError('');
  document.querySelectorAll('[data-page]').forEach((p) => { p.hidden = p.dataset.page !== name; });
  document.querySelectorAll('#nav [data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === name));
  $('more-nav')?.setAttribute('aria-current', EXTRA.includes(name));
  document.querySelectorAll(`[data-page="${name}"] .log`).forEach((l) => { l.scrollTop = l.scrollHeight; });
  return loadTab();
}
async function loadTab() {
  if (tab === 'overview') await loadReport();
  if (tab === 'leads') drawBoard((await post('board'))?.result);
  if (tab === 'follow') drawTurns((await post('followUps'))?.result);
  if (tab === 'clients') { await loadPeople(); if (person) await openPerson(person); }
}
const goTo = (client) => { person = client; return openTab('clients'); };

function setMode(next) {
  mode = next;
  $('mode').hidden = !next;
  if (next) { $('modeText').textContent = next.title; $('lesson').focus(); }
}

function render(s) {
  const first = !S;
  S = s;
  $('gate').hidden = true;
  $('app').hidden = false;
  const pages = PAGES[s.me.role];
  $('brand').textContent = s.shop === 'Пример' ? t`ИИ-продавец` : s.shop;
  $('job').textContent = s.shop !== 'Пример' ? t`ИИ-продавец` : s.mode === 'hiring' ? 'Набор сотрудников' : 'Продажи';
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
  $('demoNote').hidden = !s.badges.demo || s.me.role !== 'owner';
  if (s.me.role === 'owner') drawOwner(s);
  if (first) openTab(Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : Object.keys(pages)[0]);
}

// ---------- Обзор ----------

function drawStart(s) {
  const own = s.rules.length && !s.rules.some((r) => r.demo), nobody = !s.badges.clients;
  const steps = [
    [s.hasKey, 'Подключить DeepSeek', 'Без него бот не отвечает.', 'Подключить', 'setup'],
    [s.bot.saved, 'Подключить бота Telegram', t`Через него боту пишут клиенты.`, 'Подключить', 'setup'],
    [own, hiring() ? 'Записать свои вакансии и анкету' : 'Записать свои товары', 'Пока бот отвечает по выдуманному примеру.', 'Обучить', 'teach'],
    ...(hiring() ? [[s.rules.some((r) => r.kind === 'perk' && !r.demo), 'Рассказать, чем ваша работа лучше других', 'Этим бот будет заинтересовывать людей.', 'Обучить', 'teach']] : []),
  ];
  const done = steps.filter(([ok]) => ok).length, next = steps.find(([ok]) => !ok)?.[1];
  $('start').hidden = done === steps.length;
  block('start', [steps, s.mode], () => {
    const head = el('div', 'row'), meter = el('div', 'meter'), fill = el('i');
    fill.style.width = `${(done / steps.length) * 100}%`;
    meter.append(fill);
    head.append(el('h2', '', 'Запуск бота'), el('span', 'dim', `готово ${done} из ${steps.length}`), meter);
    const lines = el('div', 'lines');
    lines.append(...steps.map(([ok, name, why, label, page]) => {
      const line = el('div', `todo-line${ok ? ' done' : ''}`), text = el('div');
      text.append(el('b', '', name), ...(ok ? [] : [el('p', 'dim', why)]));
      line.append(el('span', 'mark', ok ? '✓' : ''), text, ...(ok ? [] : [button(label, () => openTab(page), name === next ? 'small primary' : 'small')]));
      return line;
    }));
    return [head, lines];
  });
  $('nobody').hidden = !nobody;
  $('report').hidden = $('period').hidden = nobody;
  block('nobody', [s.mode], () => {
    const text = el('div');
    text.append(el('h2', 'large', t`Здесь будет путь клиента`), el('p', 'dim', hiring() ? 'Сколько людей написали, заполнили анкету, подошли и вышли на работу. Пока никто не написал.' : 'Сколько людей написали, оставили заявку и оплатили. Пока никто не написал.'),
      button('Показать на примере', async () => { if (await post('addDemo')) loadTab(); }, 'primary'));
    return [el('div', 'road'), text];
  });
  block('todo', [s.badges, s.mode], ([b]) => [[b.waiting, 'Ждут ответа', () => { only = 'waiting'; openTab('clients'); }], [b.fresh, t`Новые заявки`, () => openTab('leads')]].filter(([n]) => n).map(([n, name, go]) => { const x = button(name, go, 'todo'); x.append(el('span', 'count', n)); return x; }));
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
  const stages = hiring() ? [['Написали', r.clients, old.clients], ['Заполнили анкету', r.leads, old.leads, 'от написавших'], ['Подошли', r.fit, old.fit, 'от анкет'], ['Вышли на работу', r.won, old.won, 'от подошедших']]
    : [['Написали', r.clients, old.clients], ['Оставили заявку', r.leads, old.leads, 'от написавших'], ['Оплатили', r.won, old.won, 'от заявок']];
  // Главная картинка: сколько людей доходит до каждого шага. Высота столбика — доля от всех написавших.
  block('path', [r, S.mode], () => {
    const top = el('div', 'stages'), wide = 100, gap = 34, high = 100, tall = (n) => (r.clients ? Math.max(n ? 3 : 1, (n / r.clients) * high) : 1);
    const road = svg('svg', { viewBox: `0 0 ${stages.length * wide} ${high}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    stages.forEach(([name, n, was, from], i) => {
      const cell = el('div'), note = el('p', 'note_'), x = i * wide, h = tall(n);
      if (from && r.clients) note.append(percent(n, stages[i - 1][1]), el('span', 'long', ` ${from}`), el('br'));
      note.append(el('span', 'long', versus(n, was, number)));
      cell.append(el('p', 'name', name), el('p', 'value', number(n)), note);
      top.append(cell);
      const last = i === stages.length - 1;
      road.append(svg('path', { class: last ? 'goal' : 'stage', d: `M${x} ${high}V${high - h}H${x + wide - (last ? 0 : gap)}V${high}z` }));
      if (!last) road.append(svg('path', { class: 'flow', d: `M${x + wide - gap} ${high}V${high - h}L${x + wide} ${high - tall(stages[i + 1][1])}V${high}z` }));
    });
    const extra = r.sales > r.won ? (hiring() ? ` Всего за это время на работу вышли ${number(r.sales)}, считая тех, кто написал раньше.` : ` Всего за это время оплат ${number(r.sales)}, считая тех, кто написал раньше.`) : '';
    return [top, road, el('p', 'sum-up', !r.clients ? 'За этот период никто не написал впервые.' : `${hiring() ? `Из 100 написавших на работу выходят ${share}.` : `Из 100 написавших покупают ${share}.`}${extra}`)];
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

async function moveLead(id, stage) { if (await post('leadStage', { id, stage })) await loadTab(); }
function stagePick(lead) {
  const pick = el('select');
  for (const s of S.stages) pick.add(new Option(s.name, s.id, false, s.id === lead.status));
  pick.setAttribute('aria-label', t`Этап заявки ${lead.id}`);
  pick.onchange = () => moveLead(lead.id, pick.value);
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
  block('board', [data, S.stages, S.currency, S.mode], () => S.stages.map((stage) => {
    const column = el('section', `column ${stage.kind}`), head = el('header'), total = data.totals.find((t) => t.status === stage.id);
    column.setAttribute('aria-label', stage.name);
    head.append(el('b', '', stage.name), el('span', 'dim', total ? `${total.count}${!hiring() && total.sum ? ` · ${money(total.sum)}` : ''}` : '0'));
    column.append(head, ...data.leads.filter((l) => l.status === stage.id).map(leadCard));
    if (!data.leads.length && stage.id === 'new') column.append(el('p', 'dim empty', t`Когда клиент оставит заявку, она появится здесь.`));
    column.ondragover = (e) => { if (dragged) { e.preventDefault(); column.classList.add('over'); } };
    column.ondragleave = (e) => { if (!column.contains(e.relatedTarget)) column.classList.remove('over'); };
    column.ondrop = (e) => { e.preventDefault(); column.classList.remove('over'); if (dragged && dragged.status !== stage.id) moveLead(dragged.id, stage.id); dragged = null; };
    return column;
  }));
}
let dragged = null;
function leadCard(lead) {
  const card = el('article', 'lead'), top = el('div', 'row dim'), bottom = el('div', 'row foot');
  card.draggable = true;
  card.ondragstart = (e) => { dragged = lead; e.dataTransfer.setData('text/plain', String(lead.id)); e.dataTransfer.effectAllowed = 'move'; card.classList.add('drag'); };
  card.ondragend = () => { dragged = null; card.classList.remove('drag'); };
  top.append(el('span', '', `№${lead.id}`), el('span', '', time(lead.at)));
  bottom.append(stagePick(lead), button('Чат', () => goTo(lead.client)));
  if (hiring()) {
    // На карточке только главное: кто, подходит ли и что не так. Вся анкета — в чате.
    const answers = lead.answers || [], trouble = answers.filter((a) => a.fits !== 'yes'), main = answers.slice(0, 2).filter((a) => a.fits === 'yes').map((a) => a.answer).join(' · ');
    card.append(top, el('b', 'what', lead.name || 'Без имени'), ...(main ? [el('p', '', main)] : []), el('p', 'dim', lead.contact), ...(lead.verdict ? [verdictTag(lead.verdict)] : []), ...trouble.map((a) => el('p', 'dim', `${a.label}: ${a.answer}`)), bottom);
    return card;
  }
  card.append(top, el('p', 'what', lead.items), el('p', 'dim', [lead.name, lead.contact].filter(Boolean).join(' · ')), amountField(lead), bottom);
  return card;
}
// Фото и голосовые открываются из Telegram. Не открылось — остаётся описание или расшифровка.
function fileView({ kind, name }, src) {
  if (!['voice', 'photo'].includes(kind)) return Object.assign(el('a', 'paper', name || { video: 'Видео', round: 'Видеосообщение', audio: 'Аудиозапись', gif: 'Анимация' }[kind] || 'Файл'), { href: src, download: name || '' });
  const gone = (node) => node.replaceWith(el('span', 'dim gone', kind === 'voice' ? 'Запись недоступна' : 'Фото недоступно'));
  if (kind === 'voice') {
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
const verdictTag = (v) => el('span', `tag ${v}`, `${MARK[v]} ${VERDICT[v]}`);
const formLine = (a) => { const line = el('div'); line.append(el('span', '', a.label), el('p', '', a.answer)); if (a.fits) { const mark = el('span', `tag ${a.fits}`, MARK[a.fits]); mark.title = mark.ariaLabel = VERDICT[a.fits]; mark.role = 'img'; line.append(mark); } if (a.why) line.append(el('span', 'why', a.why)); return line; };

// ---------- Чаты ----------

// Значки в истории стоят для модели, человеку понятнее слова
const plain = (text) => text.replace(/^🎤 /gm, 'Голосом: ').replace(/^📷 /gm, 'На фото: ');
const stageName = (id) => S.stages.find((s) => s.id === id)?.name || '';
async function loadPeople() {
  const list = (await post('clients', { search: $('search').value }))?.result;
  if (!list) return;
  block('filter', only, () => [['all', 'Все'], ['waiting', 'Ждут ответа'], ['paused', 'Отвечаем сами']].map(([id, name]) => { const b = button(name, () => { only = id; loadPeople(); }, ''); b.setAttribute('aria-pressed', only === id); return b; }));
  const some = list.filter((c) => only === 'all' || c[only]);
  block('people', [some, person, S.stages, S.mode, S.asks], () => some.length ? some.map((c) => {
    const name = c.real_name || c.name || (c.username ? `@${c.username}` : t`Клиент`), b = button('', () => openPerson(c.id), '');
    b.setAttribute('aria-current', c.id === person);
    const [tag, look] = c.waiting ? ['Ждёт ответа', 'check'] : c.paused ? ['Отвечаем сами', ''] : c.stage ? [`${stageName(c.stage)}${c.verdict ? `, ${VERDICT[c.verdict].toLowerCase()}` : ''}`, c.verdict || ''] : hiring() && S.asks ? [`Анкета ${Math.min(c.answered, S.asks)} из ${S.asks}`, ''] : [];
    b.append(face(name), el('b', '', name), el('span', 'dim', today(c.last_at) ? clock(c.last_at) : date(c.last_at)), el('span', 'dim last', plain(c.last_text || '')), ...(tag ? [el('span', `tag ${look}`, tag)] : []));
    return b;
  }) : [el('p', 'dim empty', $('search').value || only !== 'all' ? 'Никого не нашлось.' : 'Здесь появятся все, кто напишет боту в Telegram.')]);
}
async function openPerson(id) {
  const c = (await post('client', { id }))?.result;
  if (!c) { person = null; return; }
  person = id;
  drawPerson(c);
  $('split').classList.add('open');
  loadPeople();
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
  if (plans.length || last?.status !== 'skipped' || last.done_at < heard) return plans;
  const box = el('div');
  box.append(el('h3', '', 'Решил не напоминать'), el('p', '', last.why));
  return [box];
}
function drawPerson(c) {
  const key = JSON.stringify([c, S.stages, S.mode]);
  if (shown.person === key || $('person').contains(document.activeElement) && document.activeElement.matches('.amount')) return;
  const same = shown.who === c.id, draft = same ? $('say')?.value || '' : '', typing = same && document.activeElement === $('say');
  const opened = same && $('person').querySelector('details')?.open;
  shown.person = key;
  shown.who = c.id;
  const head = el('div', 'head'), name = el('div'), all = el('div');
  const back = button('← Все', () => { person = null; shown.person = ''; $('split').classList.remove('open'); loadPeople(); });
  back.id = 'back';
  name.append(el('h2', '', c.title), el('p', 'dim', c.blocked ? 'Закрыл чат с ботом, сообщения не дойдут' : c.paused ? 'Отвечаете вы, бот молчит' : 'Отвечает бот'));
  const tools = el('span', 'row push'), more = button(hiring() ? 'Анкета' : 'Заявка', () => { wide = !wide; all.classList.toggle('more', wide); more.setAttribute('aria-expanded', wide); });
  more.id = 'more';
  more.setAttribute('aria-expanded', wide);
  all.classList.toggle('more', wide);
  if (c.phones.length || c.note || c.leads.length || c.profile.length || c.waiting.length) tools.append(more);
  if (!c.silent && !c.blocked && !c.paused) tools.append(button('Напомнить', async (e) => { e.target.disabled = true; const r = await post('remindNow', { id: c.id }); e.target.disabled = false; if (r) drawPerson(r.result); }));
  tools.append(button(c.paused ? 'Вернуть бота' : 'Отвечу сам', async () => drawPerson((await post(c.paused ? 'free' : 'take', { id: c.id }))?.result || c), c.paused ? 'small primary' : 'small'));
  head.append(back, face(c.title), name, tools);

  const facts = el('div', 'facts'), fact = (label, text) => { const box = el('div'); box.append(el('h3', '', label), el('p', '', text)); return box; };
  facts.append(...c.waiting.map((q) => el('p', 'waits', `Ждёт ответа: ${q.text}`)),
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
    if (m.failed && Date.now() - m.at > 15000) box.append(el('span', 'undelivered', c.blocked ? 'Не доставлено: чат закрыт' : m.owner ? 'Не доставлено' : 'Не доставлено, бот попробует ещё раз'));
    log.append(box);
  }
  const form = el('form', 'composer'), input = el('textarea');
  Object.assign(input, { id: 'say', rows: 1, placeholder: c.waiting.length ? t`Ответ на вопрос клиента` : t`Написать клиенту от себя`, value: draft });
  input.setAttribute('aria-label', t`Сообщение клиенту`);
  form.append(input, el('button', 'primary', 'Отправить'));
  all.append(head, facts, log, form);
  $('person').replaceChildren(all);
  composer(form, input, async (text) => { const r = await post('say', { id: c.id, text }); if (r) drawPerson(r.result); return r; });
  log.scrollTop = log.scrollHeight;
  if (typing) { input.focus(); input.setSelectionRange(draft.length, draft.length); }
}

// ---------- Бот и настройки ----------

const GROUPS = { vacancy: 'Вакансии', perk: 'Чем привлекаем', ask: 'Анкета', product: 'Товары', rule: 'Условия', answer: 'Готовые ответы', style: 'Как говорит бот', follow: 'Кому напоминать' };
const HINTS = { vacancy: 'Кто нужен, доход, график, машина', perk: 'Конкретные выгоды: этим бот заинтересовывает', ask: 'Что бот узнаёт у кандидата и какие требования', product: 'Что продаёте, цены, наличие', rule: 'Выплаты, оформление, доставка, возврат', answer: 'Ответы на частые вопросы', style: 'Тон и манера', follow: 'Бот учитывает это, когда решает, писать ли первым' };
const order = Object.keys(GROUPS);
function drawOwner(s) {
  drawStart(s);
  for (const [id, on] of [['stepKey', s.hasKey], ['stepBot', s.bot.saved], ['stepDb', s.db.kind === 'supabase']]) {
    $(id).querySelectorAll('.on').forEach((e) => { e.hidden = !on; });
    $(id).querySelectorAll('.off').forEach((e) => { e.hidden = on; });
  }
  const live = s.bot.username && s.hasKey && !s.bot.error;
  $('botState').hidden = false;
  $('botState').classList.toggle('live', Boolean(live));
  $('botState').textContent = live ? `Бот на связи: @${s.bot.username}` : !s.hasKey ? 'Бот не отвечает: нет ключа DeepSeek' : !s.bot.saved ? 'Бот не подключён к Telegram' : s.bot.error ? 'Бот не отвечает: ошибка Telegram' : 'Бот подключается…';
  $('spent').textContent = `Подключён. Потрачено примерно $${s.spent.toFixed(4)}`;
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
    const zone = $('settings').elements.zone;
    if (!zone.options.length) for (const z of new Set([s.settings.zone, ...Intl.supportedValuesOf('timeZone')])) zone.add(new Option(z.replaceAll('_', ' '), z));
    if (![...zone.options].some((o) => o.value === s.settings.zone)) zone.add(new Option(s.settings.zone, s.settings.zone));
    shown.settings = JSON.stringify(s.settings);
    for (const [k, v] of Object.entries(s.settings)) { const f = $('settings').elements[k]; if (!f) continue; if (f.type === 'checkbox') f.checked = v; else f.value = v; }
  }
  $('settings').elements.currency.placeholder = s.currency;

  $('currencyField').hidden = hiring();
  block('modes', [s.mode, s.modes], () => Object.entries(s.modes).map(([id, name]) => { const b = button(name, async () => { if (id !== S.mode && await post('mode', { mode: id })) loadTab(); }, ''); b.setAttribute('aria-pressed', id === s.mode); return b; }));
  block('sources', s.sources, () => s.sources.map((x) => {
    const li = el('li'), name = el('div', 'text', x.name), copy = button('Скопировать ссылку', async () => { try { await navigator.clipboard.writeText(x.link); copy.textContent = 'Скопировано'; setTimeout(() => { copy.textContent = 'Скопировать ссылку'; }, 2000); } catch { getSelection().selectAllChildren(name.lastChild); } });
    name.append(el('p', 'dim', x.link || 'Ссылка появится после подключения Telegram.'));
    li.append(name, ...(x.link ? [copy] : []), sure('Удалить', () => post('sourceRemove', { code: x.code })));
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
    li.append(name, el('span', 'dim', { open: 'в работе', won: hiring() ? 'вышел на работу' : 'деньги получены', lost: 'отказ' }[stage.kind]));
    if (!['new', 'paid', 'lost'].includes(stage.id)) li.append(sure('Удалить', () => post('stageRemove', { id: stage.id })));
    return li;
  }));

  $('demoRules').hidden = !s.rules.some((r) => r.demo);
  block('feed', [s.feed, s.mode], ([feed]) => feed.length ? feed.map(feedItem) : [el('p', 'dim empty', `Например: ${hiring() ? '«Нужен водитель фуры, 130 000 сом», «Ремонт машины за наш счёт», «Берём со стажем от 3 лет» или текст вакансии целиком' : '«Доставка бесплатная от $100», «Часы подорожали до $95» или целый прайс-лист'}. Бот покажет, что понял, и запомнит после вашего «да». Не знаете, с чего начать, — нажмите «Расспроси меня»: он сам задаст вопросы и соберёт базу знаний.`)]);
  block('test', [s.test, s.mode], ([test]) => test.length ? test.map((m) => {
    const box = el('div', `msg${m.role === 'user' ? ' mine' : ''}`, plain(m.content));
    if (m.role === 'assistant' && !m.owner) {
      const row = el('div', 'row');
      row.append(button('Исправить', () => setMode({ action: 'fix', id: m.id, title: 'Объясните, как надо было ответить' })));
      box.append(row);
    }
    return box;
  }) : [el('p', 'dim empty', `${hiring() ? 'Напишите как водитель: «Ищу работу на фуре».' : 'Спросите про товар, доставку, скидку.'} Попробуйте и то, чего бот не знает: вопрос придёт в «Обучение».`)]);
  $('nudge').hidden = !s.test.length;
  drawKnow();
  drawFollow();
  drawAnswers();
}
// Сообщение из обучения: предложение с кнопками, вопрос от кандидата или просто ответ
function feedItem(m) {
  const box = el('div', `msg${m.author === 'owner' ? ' mine' : ''}`, m.text), row = el('div', 'row'), only = (op) => m.changes?.every((c) => c.op === op);
  if (m.waiting && m.proposal) row.append(button(only('write') ? 'Отправить' : only('quiet') ? 'Да' : 'Запомнить', () => post('decide', { id: m.proposal, ok: true }), 'small primary'), button('Не надо', () => post('decide', { id: m.proposal, ok: false })));
  if (m.waiting && m.question) row.append(button(t`Ответить клиенту`, () => { setMode({ action: 'answer', id: m.question, title: t`Ответ уйдёт клиенту слово в слово` }); if (tab !== 'teach') openTab('teach'); }, 'small primary'));
  if (m.client && m.author !== 'owner' && !m.client.startsWith('test')) row.append(button('Открыть чат', () => goTo(m.client)));
  if (row.childNodes.length) box.append(row);
  return box;
}

// Строка «скажите словами»: та же учёба, но ответ бота виден прямо здесь.
const bars = [...document.querySelectorAll('.ask')].map((form, i) => ({ form, box: form.nextElementSibling, id: `answer${i}`, since: 0 }));
for (const bar of bars) {
  bar.box.id = bar.id;
  composer(bar.form, bar.form.querySelector('textarea'), async (text) => {
    const before = S.feed.at(-1)?.id || 0, ok = await post('teach', { text });
    if (ok) { for (const other of bars) other.since = 0; bar.since = before; drawAnswers(); }
    return ok;
  });
}
function drawAnswers() {
  for (const bar of bars) {
    const last = bar.since ? S.feed.filter((m) => m.id > bar.since && m.author === 'bot' && !m.client && !m.lead).at(-1) : null;
    bar.box.hidden = !last;
    block(bar.id, last, () => (last ? [feedItem(last), button('Закрыть', () => { bar.since = 0; drawAnswers(); }, 'quiet')] : []));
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
const soonTime = (ms) => { const day = new Date(ms).toDateString(), soon = new Date(Date.now() + 86400000).toDateString(); return ms <= Date.now() ? 'сейчас' : `${today(ms) ? 'сегодня' : day === soon ? 'завтра' : date(ms)} ${clock(ms)}`; };
const turnName = (r) => (r.kind === 'asked' ? 'человек сам попросил' : r.kind === 'owner' || r.step < 0 ? 'по вашей просьбе' : `напоминание ${r.step + 1}`);
function drawFollow() {
  const { nudges, remind, dayFrom, dayTo } = S.settings;
  $('remindOn').checked = remind;
  $('remindText').textContent = remind ? 'Включены' : 'Выключены';
  $('plan').classList.toggle('off', !remind);
  block('plan', [nudges, draft, dayFrom, dayTo, S.mode], () => {
    const steps = draft || nudges, stops = el('div', 'stops'), change = (next) => { draft = next; drawFollow(); };
    const first = el('div', 'stop start_');
    first.append(el('b', '', 'Замолчал'), el('p', '', t`Клиент начал разговор и пропал`));
    stops.append(first, ...steps.map((step, i) => {
      const stop = el('div', 'stop'), when = el('div', 'when'), count = el('input'), unit = el('select'), theme = el('input', 'theme'), days = step.hours % 24 === 0, set = (row) => change(steps.map((x, n) => (n === i ? { ...x, ...row } : x)));
      Object.assign(count, { type: 'number', min: 1, max: days ? 30 : 720, value: days ? step.hours / 24 : step.hours });
      count.setAttribute('aria-label', `Напоминание ${i + 1}: через сколько`);
      const word = after(step.hours).split(' ').at(-1);
      unit.add(new Option(days ? 'часов' : word, 1, false, !days));
      unit.add(new Option(days ? word : 'дней', 24, false, days));
      unit.setAttribute('aria-label', 'Часы или дни');
      count.onchange = unit.onchange = () => set({ hours: Math.min(720, Math.max(1, Math.round(Number(count.value)) || 1) * Number(unit.value)) });
      Object.assign(theme, { value: step.about, maxLength: 200, placeholder: 'Повод бот найдёт сам', title: step.about });
      theme.setAttribute('aria-label', `Напоминание ${i + 1}: о чём`);
      theme.onchange = () => set({ about: theme.value.trim() });
      when.append('через', count, unit);
      stop.append(when, theme, ...(steps.length > 1 ? [button('Убрать', () => change(steps.filter((_, n) => n !== i)), 'quiet')] : []));
      return stop;
    }));
    const add = el('div', 'stop add');
    if (steps.length < 5) add.append(button('Ещё напоминание', () => change([...steps, { hours: Math.min(720, steps.at(-1).hours + (steps.at(-1).hours < 24 ? 24 - steps.at(-1).hours : 72)), about: '' }]), 'small'), el('p', '', 'До пяти, дальше бот не беспокоит'));
    else add.append(el('b', '', 'Всё'), el('p', '', 'Дальше бот не беспокоит'));
    stops.append(add);
    const foot = el('div', 'foot'), row = el('div', 'row');
    foot.append(el('p', 'how', t`Перед каждым сообщением бот перечитывает разговор и сам решает, писать ли. Промолчит, если человек отказался, просил не писать или уже оставил заявку. Назвали срок — подождёт его. Пишет с ${dayFrom} до ${dayTo} часов.`));
    if (draft) { row.append(button('Сохранить план', async () => { if (await post('plan', { on: true, steps: draft })) { draft = null; drawFollow(); loadTab(); } }, 'primary'), button('Отмена', () => change(null), '')); foot.append(row); }
    return [stops, foot];
  });
  block('wishes', [S.rules.filter((r) => r.kind === 'follow'), S.mode], ([list]) => (list.length ? list.map((r) => { const li = el('li'); li.append(el('span', 'text', r.text), sure('Удалить', () => post('removeRule', { id: r.id }), 'quiet')); return li; })
    : [el('li', 'dim', hiring() ? 'Пока нет. Например: «Таксистам напоминай чаще», «По воскресеньям не пиши».' : 'Пока нет. Например: «Если спрашивали про часы, напоминай чаще», «По воскресеньям не пиши».')]));
}
$('remindOn').onchange = async () => { await post('plan', { on: $('remindOn').checked }); drawFollow(); loadTab(); };
function drawTurns(data) {
  if (!data) return;
  const { soon, past, score } = data, none = (text) => [el('li', 'dim empty', text)];
  $('score').textContent = score.written ? `За 30 дней напомнил: ${score.written}, ответили: ${score.replied}` : '';
  const line = (at, r, text, tag, look, tools) => {
    const li = el('li'), name = el('div'), row = el('div', 'row'), open = button('Чат', () => goTo(r.client), 'quiet');
    name.append(el('b', '', r.title), ' ', el('span', `tag ${look}`, tag));
    row.append(open, ...tools);
    li.append(el('span', 'at', at), name, row, el('p', 'dim about', text));
    return li;
  };
  block('soon', [soon, S.settings.remind, S.mode], () => (soon.length ? soon.map((r) => line(soonTime(r.due), r, r.why ? `${r.about}. Отложил: ${r.why}` : r.about, turnName(r), '', [sure('Не писать', async () => { if (await post('remindCancel', { id: r.id })) loadTab(); }, 'quiet')]))
    : none(S.settings.remind ? 'Сейчас некому. Здесь появятся те, кто начал разговор и замолчал.' : 'Напоминания выключены.')));
  block('past', [past, S.mode], () => (past.length ? past.map((r) => line(`${today(r.done_at) ? 'сегодня' : date(r.done_at)} ${clock(r.done_at)}`, r, r.status === 'skipped' ? r.why : r.about, ...(r.status === 'skipped' ? ['Не стал писать', 'check'] : r.replied ? ['Есть ответ', 'yes'] : ['Пока молчит', '']), []))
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
  const submit = form.querySelector('button');
  const fit = () => { input.style.height = ''; input.style.height = `${input.scrollHeight + 2}px`; };
  input.oninput = fit;
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || submit.disabled) return;
    submit.disabled = true;
    submit.textContent = 'Минуту…';
    input.value = '';
    fit();
    if (!await send(text)) { input.value ||= text; fit(); }
    submit.disabled = false;
    submit.textContent = 'Отправить';
  };
}
composer($('teachForm'), $('lesson'), async (text) => {
  const now = mode, ok = await post(now?.action || 'teach', { id: now?.id, text });
  if (ok && mode === now) setMode(null);
  return ok;
});
composer($('testForm'), $('client'), (text) => post('test', { text }));

document.querySelectorAll('form[data-action]').forEach((form) => {
  form.onsubmit = async (e) => {
    e.preventDefault();
    const send = form.querySelector('button'), title = send.textContent, { action } = form.dataset;
    send.disabled = true;
    const body = Object.fromEntries(new FormData(form));
    if (form.id === 'settings') body.photos = form.elements.photos.checked;
    const done = await post(action, body);
    const both = action === 'database' && done?.result === 'both';
    if (action === 'database') $('dbBoth').hidden = !both;
    if (done && !both && form.id !== 'settings') form.reset();
    if (done && action === 'invite') showInvite(done.result);
    if (done && ['settings', 'domain'].includes(action)) { send.textContent = 'Сохранено'; setTimeout(() => { send.textContent = title; }, 2000); }
    send.disabled = false;
  };
});
document.querySelectorAll('[data-do]').forEach((b) => { b.onclick = async () => { b.disabled = true; if (await post(b.dataset.do)) await loadTab(); b.disabled = false; }; });
$('dbTheirs').onclick = async (e) => {
  const form = document.querySelector('form[data-action="database"]');
  e.target.disabled = true;
  if (await post('database', { ...Object.fromEntries(new FormData(form)), theirs: true })) { form.reset(); $('dbBoth').hidden = true; await loadTab(); }
  e.target.disabled = false;
};
$('dbStay').onclick = () => { $('dbBoth').hidden = true; document.querySelector('form[data-action="database"]').reset(); };
$('interview').onclick = async (e) => {
  setMode(null);
  e.target.disabled = true;
  await post('teach', { text: 'Расспроси меня и собери базу знаний.' });
  e.target.disabled = false;
};
$('nudge').onclick = async () => { $('nudge').disabled = true; await post('remindNow', { id: 'test-web' }); $('nudge').disabled = false; };
$('modeOff').onclick = () => setMode(null);
let typingTimer;
$('search').oninput = () => { clearTimeout(typingTimer); typingTimer = setTimeout(loadPeople, 300); };

// ---------- Обновление ----------

let lost = false;
async function refresh() {
  if (invite || document.hidden && S) return;
  try {
    const before = S?.version, s = await ask('state');
    if (lost) { lost = false; showError(''); }
    const known = Boolean(S);
    render(s);
    if (known && before !== s.version && !dragged) await loadTab();
  } catch (err) {
    if (err instanceof Outside) { showGate(err.empty); if (lost) { lost = false; gateError(''); } } else if (S) { lost = true; showError(err.message); } else { showGate(); gateError(err.message); lost = true; }
  }
}
addEventListener('hashchange', () => {
  const token = location.hash.match(/^#invite=([\w-]+)$/)?.[1], page = location.hash.slice(1);
  if (token) openInvite(token); else if (S && Object.hasOwn(PAGES[S.me.role], page) && page !== tab) openTab(page);
});
const token = location.hash.match(/^#invite=([\w-]+)$/)?.[1];
if (token) openInvite(token); else refresh();
setInterval(refresh, 2000);
