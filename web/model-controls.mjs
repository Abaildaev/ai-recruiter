const $=id=>document.getElementById(id);
export const modelById=(s,id)=>s?.models.find(m=>m.id===id);
export const selected=s=>modelById(s,$('lessonModel').value) || modelById(s,s?.model);
export const keyPresent=(s,m=selected(s))=>m?.provider==='deepseek'?s?.hasDeepseek:s?.hasOpen;
export const canHear=(s,m=selected(s))=>Boolean(m && (m.voice || m.provider==='openuncensored' && s.hasGroq));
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
  if (!(u?.calls || u?.voices)) return;
  const row=[], details=[];
  const coverage=n=>n===u.calls ? '' : ' ('+n+' из '+u.calls+' запросов)';
  // У старых сообщений входные токены известны только при наличии кэша.
  const input=u.inputs?u.input:u.prompt, inputs=u.inputs || u.measured;
  if (inputs && Number.isFinite(input)) details.push('Входные токены — '+number.format(input)+coverage(inputs)+'.');
  if (u.outputs) details.push('На ответ — '+number.format(u.output)+coverage(u.outputs)+'.');
  if (u.reasoned) details.push('Из них на рассуждения — '+number.format(u.reasoning)+coverage(u.reasoned)+'.');
  if (u.measured && u.prompt>0 && u.cached>=0 && u.cached<=u.prompt) {
    const ratio=100*u.cached/u.prompt;
    const percent=ratio>99.95 && ratio<100?'>99,9':ratio>0 && ratio<0.05?'<0,1':number.format(+ratio.toFixed(1));
    row.push('Кэш '+percent+'%'+coverage(u.measured));
    details.push('Из кэша прочитано '+number.format(u.cached)+' из '+number.format(u.prompt)+' входных токенов. Без кэша — '+number.format(u.prompt-u.cached)+'.');
  }
  if (u.calls && !u.measured) details.push('Данные о попаданиях в кэш не переданы.');
  const priced=u.priced && Number.isFinite(u.cost) && u.cost>=0;
  if (u.voices) {
    details.push('Голосовые — '+number.format(u.voices)+', длительность '+number.format(u.audioSecs)+' с. Оценка распознавания ≈ $'+price.format(u.voiceCost)+'.');
  }
  if (priced || u.voices) {
    const cost=(priced?u.cost:0)+(u.voiceCost||0), estimate=u.estimated || u.voices;
    row.push((estimate?'≈ ':'')+(cost>0 && cost<1e-10?'<$0,0000000001':'$'+price.format(cost))+(priced?coverage(u.priced):' за голос'));
    details.push(estimate?'Есть оценка по тарифу. Точная сумма доступна у провайдера.':'Сумма по данным API за вход и ответ, включая рассуждения.');
  }
  if (u.calls && !priced) details.push('Стоимость ответа модель не передала.');
  if (u.outputs || (!row.length && inputs)) {
    const counts=[];
    if (inputs) counts.push('Вход '+number.format(input));
    if (u.outputs) counts.push('Ответ '+number.format(u.output));
    row.push(counts.join(' · '));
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
  const caps=m.voice?'Фото и голос до 2 мин.':(m.vision?'Фото и текст.':'Только текст.')+
    (canHear(s,m)?' Голос до 2 мин. через Groq.':'');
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
      $('groqNeedsKey').hidden=!s.groqNeedsKey;
      $('groqStatus').textContent=s.groqStatus || 'Ключ сохранён. Проверка при первом голосовом.';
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
      const sound=active.voice?'Голос до 2 минут · DeepSeek':canHear(s,active)?'Голос до 2 минут · Groq':'Для голоса подключите Groq в настройках';
      $('mic').title=sound;
      if (keyPresent(s)) hint.textContent=info+' · Файлы до 8 МБ'+(!active.voice && canHear(s,active)?' · Голос через Groq':'');
      else if (!s.hasOpen && !s.hasDeepseek) hint.textContent='Подключите один из двух сервисов';
      else hint.textContent='Для ответа нужен ключ '+s.providers[active.provider];
      hint.classList.toggle('keyNeeded',!keyPresent(s) && (s.hasOpen || s.hasDeepseek));
    }
  };
}
