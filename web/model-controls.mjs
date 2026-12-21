const $=id=>document.getElementById(id);
export const modelById=(s,id)=>s?.models.find(m=>m.id===id);
export const selected=s=>modelById(s,$('lessonModel').value) || modelById(s,s?.model);
export const keyPresent=(s,m=selected(s))=>m?.provider==='deepseek'?s?.hasDeepseek:s?.hasOpen;
export const keyPanel=m=>m.provider==='deepseek'?'stepKey':'stepOpen';
export function signature(s,info) {
  const m=modelById(s,info?.model);
  if (!m) return '';
  const label=s.efforts[info.effort] || 'Авто';
  const reasoning=info.effort==='off'?label:'Рассуждения · '+label.toLocaleLowerCase('ru');
  return m.label+' · '+reasoning;
}

const number=new Intl.NumberFormat('ru-RU');
const price=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:10});
export function usageSummary(u) {
  if (!u?.calls) return;
  const row=[], details=[];
  const coverage=n=>n===u.calls ? '' : ' ('+n+' из '+u.calls+' запросов)';
  if (u.measured && u.prompt>0 && u.cached>=0 && u.cached<=u.prompt) {
    const ratio=100*u.cached/u.prompt;
    const percent=ratio>99.95 && ratio<100?'>99,9':ratio>0 && ratio<0.05?'<0,1':number.format(+ratio.toFixed(1));
    row.push('Кэш '+percent+'%'+coverage(u.measured));
    details.push('Из кэша прочитано '+number.format(u.cached)+' из '+number.format(u.prompt)+' входных токенов.');
  }
  if (u.priced && Number.isFinite(u.cost) && u.cost>=0) {
    row.push((u.cost>0 && u.cost<1e-10?'<$0,0000000001':'$'+price.format(u.cost))+coverage(u.priced));
    details.push('Сумма по данным API за вход и ответ, включая рассуждения.');
  }
  if (!row.length) return;
  if (u.calls>1) details.unshift('Всего ответов API при обработке — '+number.format(u.calls)+'.');
  return {label:row.join(' · '),detail:details.join(' ')};
}

function fill(model,effort,s,pick) {
  const m=modelById(s,pick.model) || modelById(s,s.model);
  if (!model.options.length) {
    for (const [id,label] of Object.entries(s.providers)) {
      const group=document.createElement('optgroup');
      group.label=label;
      for (const item of s.models.filter(m=>m.provider===id)) group.append(new Option(item.label,item.id));
      model.append(group);
    }
  }
  model.value=m.id;
  if (effort.dataset.model!==m.id) {
    effort.replaceChildren(...m.levels.map(key=>new Option(s.efforts[key],key)));
    effort.dataset.model=m.id;
  }
  effort.value=m.levels.includes(pick.effort)?pick.effort:'auto';
  const caps=m.voice?'Фото и голос до 2 мин.':m.vision?'Фото и текст.':'Только текст.';
  const hint=m.voice?'':' Уровень применяется, если его поддерживает модель.';
  return s.providers[m.provider]+' · '+caps+hint;
}

export function modelControls(state,redraw) {
  const model=$('lessonModel'), effort=$('lessonEffort'), work=$('workModel'), level=$('workEffort');
  const context=s=>['lesson',s.me.id,s.mode,s.chatId].join('.');
  const pick=()=>({model:model.value,effort:effort.value});
  function change() {
    const s=state();
    fill(model,effort,s,pick());
    try { sessionStorage.setItem(context(s),JSON.stringify(pick())); } catch {}
    redraw(s);
  }
  model.onchange=effort.onchange=change;
  function workHint(s,settings) {
    $('workHint').textContent=fill(work,level,s,settings);
    const hint=$('workHint');
    if (!keyPresent(s,modelById(s,work.value))) hint.textContent+=' Сначала добавьте ключ.';
    else if (!s.hasKey) hint.textContent='Ключ сохранён. Выберите модель и нажмите «Сохранить». '+hint.textContent;
  }
  work.onchange=level.onchange=()=>workHint(state(),{model:work.value,effort:level.value});
  let saved='';
  return {
    pick,
    draw(s) {
      // Предлагаем вариант с сохранённым ключом только в форме. Рабочий бот
      // и чаты сохраняют прежний выбор до явного подтверждения владельца.
      const suggested=!s.hasKey && s.models.find(m=>keyPresent(s,m));
      const revision=[s.me.id,s.model,s.effort,suggested?.id].join('/');
      const initial=suggested?{model:suggested.id,effort:'auto'}:s;
      workHint(s,revision!==saved?initial:{model:work.value,effort:level.value});
      saved=revision;
      $('openStatus').textContent=s.openVerified?'Ключ проверен':'Ключ сохранён. Проверка при первом сообщении.';
      for (const provider of ['openuncensored','deepseek']) {
        const value=usageSummary(s.llmUsage?.[provider]);
        const usage=$(provider+'Usage');
        usage.hidden=!value;
        usage.textContent=value?'В этой CRM · '+value.label:'';
        usage.title=value?.detail || '';
      }
      let choice;
      try { choice=JSON.parse(sessionStorage.getItem(context(s))); } catch {}
      const newChat=!s.hasOpen && !s.hasDeepseek && !s.feed.length;
      const initialChat=newChat?{model:s.models[0].id,effort:'auto'}:s;
      fill(model,effort,s,choice || initialChat);
      const active=selected(s), hint=$('modelHint');
      const shortNames = { 'deepseek-flash':'DeepSeek', 'deepseek-v4.1-flash-1214-uncensored':'DS 4.1',
        'muse-glimmer-1.5-30b-uncensored':'Muse 1.5', 'kimi-k3.1-pro-uncensored':'Kimi 3.1', 'glm-5.3-flash-uncensored':'GLM 5.3' };
      const shortLevels = {auto:'Авто',low:'Низк.',high:'Выс.',max:'Макс.',off:'Выкл.'};
      $('modelShort').textContent = shortNames[active.id] || active.label;
      $('levelShort').textContent = shortLevels[effort.value] || effort.value;
      model.title=s.providers[active.provider]+' · '+active.label;
      effort.title='Рассуждения · '+s.efforts[effort.value];
      const info=active.vision ? 'Фото можно вставить из буфера' : 'Для фото выберите DeepSeek';
      if (keyPresent(s)) hint.textContent=info+' · Файлы до 8 МБ';
      else if (!s.hasOpen && !s.hasDeepseek) hint.textContent='Подключите один из двух сервисов';
      else hint.textContent='Для ответа нужен ключ '+s.providers[active.provider];
      hint.classList.toggle('keyNeeded',!keyPresent(s) && (s.hasOpen || s.hasDeepseek));
    }
  };
}
