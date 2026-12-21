// Один пример для каждого целого часа. Смещения, в том числе сезонные,
// вычисляем по правилам города. В CRM записывается исходный идентификатор IANA.
const places={
  'Europe/Warsaw':'Польша, Варшава',
  'Europe/Moscow':'Россия, Москва',
  'Europe/Kyiv':'Украина, Киев',
  'Europe/London':'Великобритания, Лондон',
  'Asia/Bishkek':'Кыргызстан, Бишкек',
  'Asia/Almaty':'Казахстан, Алматы',
  'America/New_York':'США, Нью-Йорк',
  'America/Vancouver':'Канада, Ванкувер',
  'Pacific/Niue':'Ниуэ, Алофи',
  'Pacific/Rarotonga':'Острова Кука, Аваруа',
  'Pacific/Gambier':'Французская Полинезия, Гамбье',
  'Pacific/Pitcairn':'Питкэрн, Адамстаун',
  'America/Hermosillo':'Мексика, Эрмосильо',
  'America/Costa_Rica':'Коста-Рика, Сан-Хосе',
  'America/Lima':'Перу, Лима',
  'America/Caracas':'Венесуэла, Каракас',
  'America/Argentina/Buenos_Aires':'Аргентина, Буэнос-Айрес',
  'America/Noronha':'Бразилия, Норонья',
  'Atlantic/Cape_Verde':'Кабо-Верде, Прая',
  'Atlantic/Reykjavik':'Исландия, Рейкьявик',
  'Africa/Lagos':'Нигерия, Лагос',
  'Africa/Johannesburg':'ЮАР, Йоханнесбург',
  'Asia/Dubai':'ОАЭ, Дубай',
  'Asia/Tashkent':'Узбекистан, Ташкент',
  'Asia/Bangkok':'Таиланд, Бангкок',
  'Asia/Shanghai':'Китай, Шанхай',
  'Asia/Tokyo':'Япония, Токио',
  'Australia/Brisbane':'Австралия, Брисбен',
  'Pacific/Guadalcanal':'Соломоновы Острова, Хониара',
  'Pacific/Fiji':'Фиджи, Сува',
  'Pacific/Tarawa':'Кирибати, Тарава',
};
const savedNames={
  'Europe/Berlin':'Германия, Берлин','Europe/Kiev':'Украина, Киев',
  'Europe/Minsk':'Беларусь, Минск','Europe/Paris':'Франция, Париж',
  'Asia/Kolkata':'Индия, Калькутта','Asia/Kathmandu':'Непал, Катманду',
  'Asia/Katmandu':'Непал, Катманду','Asia/Yekaterinburg':'Россия, Екатеринбург',
  'Asia/Dhaka':'Бангладеш, Дакка','Asia/Istanbul':'Турция, Стамбул',
  'Europe/Istanbul':'Турция, Стамбул','UTC':'Всемирное время'
};
export const zoneName=id=>places[id] || savedNames[id] || id.replaceAll('_',' ');
const formats=new Map();
function clock(id,date) {
  if (!formats.has(id)) formats.set(id,new Intl.DateTimeFormat('en-GB',{
    timeZone:id,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'
  }));
  const p=Object.fromEntries(formats.get(id).formatToParts(date).map(x=>[x.type,x.value]));
  const minutes=Date.UTC(+p.year,p.month-1,+p.day,+p.hour,+p.minute)/60000-Math.floor(date.getTime()/60000);
  const n=Math.abs(minutes);
  const offset='UTC'+(minutes<0?'−':'+')+String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
  return {id,name:zoneName(id),time:p.hour+':'+p.minute,offset,minutes};
}

export function zoneChoices(selected,date=new Date()) {
  const byHour=new Map();
  for (const id of [selected,...Object.keys(places)]) {
    if (!id) continue;
    let row;
    try { row=clock(id,date); }
    catch {
      // Например, старый браузер и более новая база часовых поясов на сервере.
      if (id!==selected) continue;
      row={id,name:zoneName(id),time:'',offset:'Сохранённый пояс',minutes:720};
    }
    // Ранее сохранённый пояс всегда остаётся в списке, даже с дробным смещением.
    const slot=(Math.round(row.minutes/60)+24)%24;
    if (!byHour.has(slot)) byHour.set(slot,row);
    if (byHour.size===24) break;
  }
  return [...byHour.values()].sort((a,b)=>a.minutes-b.minutes);
}

export function scheduleControls(form) {
  const {dayFrom,dayTo,zone}=form.elements;
  const toggle=form.querySelector('#allHours'), hours=form.querySelector('#hourRange');
  let prior=[10,20], minute=-1;
  function showZone() {
    const opt=zone.selectedOptions[0];
    if (!opt) return;
    form.querySelector('.zonePlace').textContent=opt.dataset.name;
    form.querySelector('.zoneClock').textContent=opt.dataset.clock;
    zone.title=zone.value;
  }
  function populate(id) {
    const now=new Date();
    minute=Math.floor(now.getTime()/60000);
    const rows=zoneChoices(id,now);
    // Не заменяем сам select. При смене минуты фокус и черновик остаются на месте.
    for (const [i,row] of rows.entries()) {
      const opt=zone.options[i] || zone.appendChild(new Option());
      const when=[row.time,row.offset].filter(Boolean).join(' · ');
      opt.value=row.id;
      opt.text=row.name+' · '+when;
      opt.dataset.name=row.name;
      opt.dataset.clock=when;
    }
    zone.length=rows.length;
    zone.value=id;
    showZone();
  }
  function tick() {
    if (document.hidden || !zone.value || !zone.getClientRects().length || minute===Math.floor(Date.now()/60000)) return;
    if (document.activeElement!==zone) return populate(zone.value);
    // Не меняем список под курсором, пока открыт выбор часового пояса.
    try {
      const row=clock(zone.value,new Date());
      form.querySelector('.zoneClock').textContent=row.time+' · '+row.offset;
    } catch { /* Пояс есть только на сервере. */ }
  }
  zone.onchange=showZone;
  zone.onblur=tick;
  zone.addEventListener('pointerdown',()=>{if (zone.value && minute!==Math.floor(Date.now()/60000)) populate(zone.value);});
  document.addEventListener('visibilitychange',tick);
  function range(all) {
    toggle.checked=all;
    hours.hidden=all;
    if (all) {
      dayFrom.value='0';
      dayTo.value='24';
    } else [dayFrom.value,dayTo.value]=prior;
  }
  toggle.onchange=()=>{
    if (toggle.checked && dayFrom.checkValidity() && dayTo.checkValidity() && +dayFrom.value<+dayTo.value &&
        !(dayFrom.value==='0' && dayTo.value==='24')) prior=[dayFrom.value,dayTo.value];
    range(toggle.checked);
  };
  return {
    tick,
    draw(settings) {
      const all=settings.dayFrom===0 && settings.dayTo===24;
      if (!all) prior=[settings.dayFrom,settings.dayTo];
      range(all);
      populate(settings.zone);
    }
  };
}
