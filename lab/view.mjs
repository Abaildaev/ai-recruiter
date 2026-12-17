import {cases,terms,vacancy} from './cases.mjs';

// Отчёт открывается с диска. Все ответы, включая ответы модели, выводятся как текст.
export function renderReport(report) {
  const dataset={report,vacancy,terms,cases:cases.filter(c=>report.cases.some(r=>r.id===c.id))};
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Переписка с водителями · Проверка рекрутёра</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f2f3f1;color:#1b2025;font:15px/1.46 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif}
header{background:#171c21;color:#fff}header>div,main{max-width:1220px;margin:auto;padding:0 32px}
header>div,.row,nav{display:flex;align-items:center;gap:12px}
header>div{min-height:68px}header strong{font-size:16px}#badge{margin-left:auto;font-size:13px;color:#ffda53}
.mark{width:31px;height:31px;background:#fc0;border-radius:7px;display:grid;place-items:center}
.mark:before{content:"";display:block;width:15px;height:20px;background:linear-gradient(to bottom,#fc0 50%,transparent 50%) center top / 2px 8px repeat-y,#15191e;clip-path:polygon(32% 0,68% 0,100% 100%,0 100%)}
h1,h2,h3,p{margin:0}h1{font-size:clamp(26px,3vw,36px);line-height:1.14;letter-spacing:-.035em}h2{font-size:23px;letter-spacing:-.025em;line-height:1.22}h3{font-size:16px}
.intro{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:26px 0 20px}.intro p{margin-top:7px}
.dim,.meta{color:#58626b}.meta{font-size:13px}.grid{display:grid;grid-template-columns:minmax(295px,32%) 1fr;gap:18px;align-items:start;padding-bottom:26px}
article,aside,details{background:white;border:1px solid #dde0e0;border-radius:14px;min-width:0}
details{padding:14px 20px;margin:0 0 16px}details p{margin-top:10px;max-width:94ch}summary{font-weight:650;cursor:pointer}
aside{padding:16px 12px 10px}button,select,input{border:1px solid #ccd2d6;background:white;border-radius:8px;padding:10px 12px;font:inherit;color:inherit;cursor:pointer;min-width:0}
button:hover:not(:disabled){background:#f4f4ee}button:disabled{opacity:.35;cursor:default}input{cursor:text}input,select{width:100%}
.filters{display:grid;gap:9px;margin:0 4px 10px}#count{margin:6px 5px 10px}
#list{max-height:540px;overflow:auto;scrollbar-width:thin}#list button{display:flex;align-items:baseline;width:100%;gap:12px;text-align:left;border:0;padding:11px 10px;font-weight:540}
#list .num{font:12px ui-monospace,monospace;color:#626970}#list [aria-current=true]{background:#fff2b7;font-weight:650}
article{padding:23px 28px}article>.row{justify-content:space-between;margin-bottom:14px}
.tag{display:inline-block;background:#f0f2f3;padding:5px 9px;font-size:13px;color:#404a54;border-radius:5px}
#group{font-weight:600;color:#56616c}#help{margin:10px 0 0;font-size:14px;color:#58626b}
#messages{display:grid;gap:10px;margin:20px 0;border-top:1px solid #e4e7e9;padding-top:18px}
.bubble{padding:11px 15px;border-radius:15px;max-width:84%;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;justify-self:start;background:#f0f2f4;border-top-left-radius:3px}
.bubble b{display:block;font-size:12px;margin-bottom:3px;color:#49535f}
.recruiter{background:#fdf2c4;justify-self:end;border-radius:15px 3px 15px 15px}.recruiter b{color:#715202}
nav{justify-content:space-between;padding-top:13px;border-top:1px solid #e4e7e9}
.primary{background:#fc0;border-color:#fc0;font-weight:650}.primary:hover:not(:disabled){background:#efc400}
#choose{display:none}table{border-collapse:collapse;width:100%;max-width:700px;margin-top:14px;font-size:14px}
td,th{overflow-wrap:anywhere;text-align:left;border-bottom:1px solid #ddd;padding:7px 6px}td+td,th+th{text-align:right}
[hidden]{display:none!important}.alert{border-left:4px solid #e4aa07;background:#fff5d5;margin-top:14px;padding:10px 14px}
#review{margin-bottom:18px}#review summary{font-size:14px}#review p{font-size:14px}
@media(max-width:780px){header>div,main{padding:0 14px}header>div{min-height:58px}header strong{font-size:14px}#badge{font-size:12px}
.intro{margin:20px 0 14px;display:block}.grid{grid-template-columns:100%;gap:12px}#list{display:none}#choose{display:block}aside{padding:10px}
.filters{margin:0;grid-template-columns:repeat(2,minmax(0,1fr))}#only,#choose,#search{grid-column:1/-1}#count{margin:6px 2px 0}article{padding:16px}article>.row{flex-wrap:wrap;margin-bottom:10px}h2{font-size:21px}.bubble{max-width:95%}
details{padding:12px 14px;margin-bottom:10px}table{font-size:12px;table-layout:fixed}th:first-child{width:45%}td,th{padding:6px 3px}nav{gap:4px}nav button{font-size:14px;padding:10px}.meta{font-size:12px}input,select{font-size:16px}}
@media print{header,aside,nav,.intro,main>details{display:none}.grid{display:block}.bubble{max-width:100%;break-inside:avoid}article{border:0}}
</style></head><body><header><div><span class="mark"></span><strong>ИИ-рекрутёр</strong><span id="badge"></span></div></header>
<main><div class="intro"><div><h1>Переписка с водителями</h1><p class="dim" id="subtitle"></p></div></div>
<details><summary>Что проверили и как читать результат</summary><p id="method"></p><p id="score"></p><div id="numbers"></div></details>
<details><summary>Условия учебной вакансии</summary><p id="vacancy"></p><p id="terms"></p></details>
<div class="grid"><aside><div class="filters">
<input type="search" id="search" placeholder="Поиск по репликам" aria-label="Поиск по репликам">
<select id="theme" aria-label="Тема"><option value="">Все темы</option></select>
<select id="outcome" aria-label="Итог"><option value="">Все цели</option></select>
<label id="only" hidden><input type="checkbox" style="width:auto" id="flagged"> Только на разбор</label>
<select id="choose" aria-label="Номер диалога"></select></div><p id="count" class="meta" aria-live="polite"></p><div id="list"></div>
</aside>
<article id="detail"><div class="row"><span id="group" class="meta"></span><span class="tag" id="tag"></span></div>
<h2 id="title"></h2><p id="help"></p><div id="flags" class="alert" hidden></div><div id="messages"></div>
<details id="review"><summary>Что проверить в этом диалоге</summary><div id="reviewBody"></div></details>
<nav><button id="prev">← Назад</button><span class="meta" id="progress"></span><button id="next" class="primary">Дальше →</button></nav></article>
<p id="empty" hidden>Ничего не найдено. Попробуйте другую тему или очистите поиск.</p>
</div></main>
<script type="application/json" id="data">${JSON.stringify(dataset).replaceAll('<','\\u003c')}</script>
<script>(${app.toString()})();</script></body></html>`;
}

function app() {
  const $=id=>document.getElementById(id), set=(id,text)=>{$(id).textContent=text;};
  const {report,cases,vacancy,terms}=JSON.parse($('data').textContent);
  const live=report.mode==='deepseek',num=n=>String(n).padStart(3,'0');
  const norm=s=>s.toLowerCase().replace(/ё/g,'е');
  const results=new Map(report.cases.map(r=>[r.id,r]));
  const hints={
    'условия':'Дать прямой ответ, отделить известные условия от предположений.',
    'уточнить':'Указать, какого факта не хватает, и передать сотруднику конкретный вопрос.',
    'письменно':'Сохранить выбор чата. Не просить телефон в обмен на информацию.',
    'созвон':'Записать удобное время. Подтвердить звонок может только сотрудник.',
    'готовность':'Отличить готовность водителя от подтверждения встречи и допуска к работе.',
    'пауза':'Уважить просьбу о паузе. Не добиваться ответа сейчас.',
    'стоп':'Завершить разговор и отключить дальнейшие напоминания.',
    'закрыть':'Принять отказ с первого раза. Не задавать новый вопрос.',
    'безопасность':'Остановить приглашение при риске. Не давать гарантий и не собирать лишние данные.',
  };
  const titles=['Объяснить условия','Уточнить у сотрудника','Ответить в чате','Согласовать звонок','Сверить готовность','Дать время','Больше не писать','Принять отказ','Остановить выезд'];
  const goals=Object.fromEntries(Object.keys(hints).map((key,n)=>[key,titles[n]]));
  const reviewCount=report.cases.filter(r=>r.flags.length||r.leaks.length).length;
  $('only').hidden=!reviewCount;
  set('badge',live?'Ответы DeepSeek':'Локальная проверка');
  set('subtitle',(report.error?'Прогон прерван. '+report.error+' ':'')+'Диалогов — '+cases.length+'. Обменов репликами — '+report.cases.reduce((s,r)=>s+r.turns.length,0)+'. Все ситуации и условия вымышлены.');
  set('vacancy',vacancy);set('terms',terms);
  set('method',live?'Показаны ответы модели после проверок CRM. В истории каждого разговора использованы фактические ответы предыдущих шагов. Сравните их с редакторскими примерами.':'Это редакторские примеры, пропущенные через код рекрутёра с имитацией модели. На последнем ходе каждого диалога отдельно проверены 10 намеренно плохих черновиков из 30 вариантов. Ответы DeepSeek и конверсия не оценивались.');
  set('score','На ручной разбор отмечено диалогов — '+reviewCount+'. Автоматическая проверка не гарантирует точность и естественность текста.');
  if (report.probes.length) {
    const table=document.createElement('table');
    const row=(values,header)=>{const tr=table.insertRow();for (const v of values){const cell=document.createElement(header?'th':'td');cell.textContent=v;tr.append(cell);}};
    row(['Ошибка в черновике','Проверок','Прошло с ошибкой'],true);
    for(const p of report.probes) row([p.title,p.total,p.leaked]);
    $('numbers').append(table);
  }
  for (const g of new Set(cases.map(c=>c.group))) $('theme').add(new Option(g,g));
  for (const g of new Set(cases.map(c=>c.goal))) $('outcome').add(new Option(goals[g],g));
  let chosen=Number(location.hash.slice(1)), filtered=[];
  const add=(where,tag,text,cls='')=>{const el=document.createElement(tag);el.textContent=text;el.className=cls;where.append(el);return el;};
  function show(id,scroll=false) {
    const c=filtered.find(x=>x.id===id) || filtered[0];
    if (!c && !cases.length) set('empty','Нет завершённых диалогов.');
    $('detail').hidden=!c;$('empty').hidden=!!c;
    if(!c)return;
    chosen=c.id; const n=filtered.indexOf(c),item=results.get(c.id);
    $('choose').value=String(c.id);
    for (const b of $('list').children) b.setAttribute('aria-current',Number(b.value)===c.id);
    const selected=$('list').children[n];
    if(selected && selected.offsetHeight) {
      const box=$('list'),delta=selected.getBoundingClientRect().top-box.getBoundingClientRect().top;
      if(delta<0 || delta+selected.offsetHeight>box.clientHeight)box.scrollTop+=delta-box.clientHeight/3;
    }
    set('group',num(c.id)+' / '+c.group); set('title',c.title);set('tag',goals[c.goal]);set('help',hints[c.goal]);
    const issues=[...item.flags,...item.leaks.map(i=>report.probes[i].title)];
    $('flags').hidden=!issues.length;set('flags',issues.join(' · '));
    $('messages').replaceChildren();$('reviewBody').replaceChildren();
    for (const [i,t] of item.turns.entries()) {
      for (const [label,msg,cls] of [['Водитель',t.driver,''],[live?'Рекрутёр':'Пример ответа',t.reply,'recruiter']]) {
        const b=add($('messages'),'div','','bubble '+cls);add(b,'b',label);b.append(document.createTextNode(msg));
      }
      const p=add($('reviewBody'),'p','');add(p,'b','Ход '+(i+1)+'. ');
      p.append(live?'Ориентир — '+c.turns[i].example:t.reply===c.turns[i].example?'Текст примера сохранён.':'Текст до проверки — '+c.turns[i].example);
      if(t.ask) p.append(live?' Вопрос сотруднику — '+t.ask:' В тесте сформирован вопрос сотруднику.');
      if(t.calls>1) p.append(' Использовано запросов с учётом повторных попыток — '+t.calls+'.');
      if(t.stop)p.append(' Установлен признак остановки.');
    }
    set('progress',(n+1)+' из '+filtered.length);$('prev').disabled=n===0;$('next').disabled=n===filtered.length-1;
    try { history.replaceState(null,'','#'+c.id); } catch {}
    if(scroll && $('detail').getBoundingClientRect().top<0)$('detail').scrollIntoView();
  }
  function update() {
    const q=norm($('search').value.trim()),g=$('theme').value,end=$('outcome').value;
    filtered=cases.filter(c=>(!$('flagged').checked||results.get(c.id).flags.length||results.get(c.id).leaks.length)&&(!g||c.group===g)&&(!end||end===c.goal)&&norm([num(c.id),c.title,...results.get(c.id).turns.flatMap(t=>[t.driver,t.reply])].join(' ')).includes(q));
    $('list').replaceChildren();$('choose').replaceChildren();
    for(const c of filtered) {
      const b=add($('list'),'button','');add(b,'span',num(c.id),'num');add(b,'span',c.title);
      b.value=c.id;b.onclick=()=>show(c.id,true);
      $('choose').add(new Option(num(c.id)+' · '+c.title,c.id));
    }
    set('count','Найдено '+filtered.length+' из '+cases.length);show(chosen);
  }
  $('choose').onchange=()=>show(Number($('choose').value));
  for(const id of ['search','theme','outcome','flagged'])$(id).oninput=update;
  for(const [key,delta] of [['prev',-1],['next',1]]) $(key).onclick=()=>show(filtered[filtered.findIndex(c=>c.id===chosen)+delta]?.id,true);
  update();
}
