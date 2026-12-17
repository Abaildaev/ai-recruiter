// Выдуманные клиенты за последний месяц: показывают, как выглядит заполненная CRM. Удаляются одной кнопкой.
const HOUR = 3600000, DAY = 24 * HOUR;
// Замолчавшие: одним бот уже напомнил, кому-то писать не стал, кому-то напишет завтра.
function silence({ i, now, talk, at, about, words, reason, back }) {
  const sent = (step, when, why = 'молчит, возвращаться есть с чем') => { talk.push({ role: 'assistant', content: words[step % words.length], at: when }); return { kind: 'nudge', about, due: when, step, status: 'sent', why, done_at: when }; };
  const tomorrow = new Date(now + DAY); tomorrow.setHours(10 + (i % 5), (i * 13) % 60, 0, 0);
  // Пишет он только днём
  const daytime = (ms) => { const d = new Date(ms); if (d.getHours() >= 20) d.setDate(d.getDate() + 1); if (d.getHours() >= 20 || d.getHours() < 10) d.setHours(10, (i * 7) % 60, 0, 0); return d.getTime(); };
  const first = Math.min(daytime(at(180)), now - 2 * HOUR);
  if (i > 20) return [sent(0, first), { kind: 'nudge', about, due: tomorrow.getTime(), step: 1, status: 'waiting' }];
  if (i % 3 === 0) { talk.push({ role: 'user', content: i % 2 ? `Спасибо, уже ${reason}` : 'Спасибо, уже не актуально', at: at(30) }); return [{ kind: 'nudge', about, due: first, step: 0, status: 'skipped', why: reason, done_at: first }]; }
  const list = [sent(0, first)];
  if (i % 2) { list.push(sent(1, Math.min(now - HOUR, daytime(first + 21 * HOUR)))); return list; }
  talk.push({ role: 'user', content: back, at: Math.min(now - HOUR, first + 40 * 60000) });
  return list;
}
const NAMES = ['Айгуль', 'Марат', 'Ольга', 'Тимур', 'Дана', 'Игорь', 'Асель', 'Руслан', 'Елена', 'Бекзат', 'Нина', 'Азамат', 'Света', 'Данияр', 'Мария', 'Эрлан', 'Жанна', 'Павел', 'Камила', 'Артём', 'Лейла', 'Нурлан', 'Вера', 'Санжар', 'Алина', 'Кирилл', 'Мээрим', 'Олег'];
const GOODS = [
  { ask: 'Здравствуйте! Есть наушники для бега?', reply: 'Здравствуйте! Я ИИ-помощник магазина. Есть Air One за $49, чёрные и белые, до 30 часов с кейсом. Какой цвет вам ближе?', note: 'Ищет наушники для бега.', items: 'Наушники Air One, 1 шт', amount: 52 },
  { ask: 'Сколько стоят часы? Звонки принимают?', reply: 'Здравствуйте! Я ИИ-помощник магазина. Часы Fit 2 стоят $89 и принимают звонки, ещё считают шаги, пульс и сон. Рассказать про доставку?', note: 'Спрашивает про часы, важны звонки.', items: 'Часы Fit 2, 1 шт', amount: 92 },
  { ask: 'Добрый день, нужна колонка на дачу', reply: 'Здравствуйте! Я ИИ-помощник магазина. Для дачи подойдёт Boom Mini за $35: 10 часов работы и не боится брызг. Сейчас есть синяя. Подойдёт?', note: 'Нужна колонка на дачу.', items: 'Колонка Boom Mini, 2 шт', amount: 73 },
];

export function demoPeople(now = Date.now()) {
  // Простой повторяемый ряд чисел: пример всегда выглядит одинаково.
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  return NAMES.map((name, i) => {
    const morning = new Date(now - (29 - i * 1.07) * DAY);
    morning.setHours(9, 0, 0, 0);
    const came = Math.min(now - (28 - i) * HOUR, morning.getTime() + random() * 11 * HOUR); // пишут днём
    const at = (minutes) => Math.min(now - 1000, came + minutes * 60000);
    const good = GOODS[i % 3], phone = `+48 555 00 00 ${String(10 + i)}`;
    const talk = [{ role: 'user', content: good.ask, at: at(0) }, { role: 'assistant', content: good.reply, at: at(1) }];
    const person = { id: `demo-${i + 1}`, name, username: '', note: good.note, phones: '[]', created_at: came, messages: talk };
    const fate = ['buy', 'buy', 'quiet', 'buy', 'ask', 'buy', 'quiet'][i % 7];
    if (fate === 'buy') {
      talk.push({ role: 'user', content: `Беру. ${name}, [телефон 1]`, at: at(9) }, { role: 'assistant', content: 'Спасибо! Передал заявку менеджеру, он свяжется с вами для подтверждения.', at: at(10) });
      person.phones = JSON.stringify([phone]);
      const events = [{ stage: 'new', author: 'бот', at: at(10) }];
      let status = 'new', won_at = null;
      if (i < 24) { status = 'work'; events.push({ stage: 'work', author: 'Менеджер', at: at(120) }); }
      if (i < 24 && i !== 19 && i !== 21) {
        const closed = came + (1 + random() * 2) * DAY;
        if (i % 9 === 3) status = 'lost'; else { status = 'paid'; won_at = closed; }
        events.push({ stage: status, author: 'Менеджер', at: closed });
      }
      person.lead = { name, contact: phone, items: good.items, amount: good.amount, status, won_at, at: at(10), events };
    } else if (fate === 'ask') {
      talk.push({ role: 'user', content: 'А гарантия какая?', at: at(6) }, { role: 'assistant', content: 'Уточню у менеджера и сразу вам напишу.', at: at(7) });
      person.question = { text: 'Какая гарантия на товар?', at: at(7), open: now - came < 12 * DAY, alerted: true };
      if (!person.question.open) talk.push({ role: 'assistant', content: 'Гарантия 12 месяцев, меняем в магазине.', owner: true, author: 'Менеджер', at: at(40) });
    } else talk.push({ role: 'user', content: 'Спасибо, подумаю', at: at(5) }, { role: 'assistant', content: 'Конечно! Если появятся вопросы, пишите.', at: at(6) });
    if (fate === 'quiet') person.reminders = silence({ i, now, talk, at, about: 'помочь с выбором', words: ['Подсказать, чем модели отличаются? Вам важнее цена или время работы?', 'Доставка по городу занимает один день. Какой цвет вам ближе?'], reason: 'купил в другом месте', back: 'Да, расскажите про доставку' });
    person.last_at = talk.at(-1).at;
    return person;
  });
}

// То же самое для набора водителей
const DRIVERS = ['Василь','Андрій','Сергей','Олексій','Виктор','Ірина','Юрий','Павел','Іван','Микола','Андрей','Борис','Руслан','Ігор','Илья','Оксана','Олег','Петро','Степан','Денис','Володимир','Роман','Максим','Николай','Олена','Артём','Галина','Дмитро','Станислав','Богдан'];
export function demoDrivers(now = Date.now()) {
  let seed = 11;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  return DRIVERS.map((name, i) => {
    // Откликов то больше, то меньше, как после каждого нового объявления
    const day = Math.min(29, Math.max(0, 29 - i + [0, 1, 2, -1, 0, 1, -2][i % 7]));
    const morning = new Date(now - day * DAY);
    morning.setHours(9, 0, 0, 0);
    const came = Math.min(now - (30 - i) * 0.5 * HOUR, morning.getTime() + random() * 11 * HOUR);
    const at = (minutes) => Math.min(now - 1000, came + minutes * 60000);
    const uk=i%2===1, years=1+Math.floor(random()*12), route=i%3===1?'Трансфер':'Междугородний автобус';
    const fate = ['full','full','quiet','full','full','ask','full','quiet'][i%8];
    const city=['Прага','Львів','Берлин','Варшава','Краков','Відень'][i%6];
    const talk=[];
    const say=(role,ru,ua,min)=>talk.push({role,content:uk?ua:ru,at:at(min)});
    say('user','Здравствуйте! Интересуют пассажирские рейсы.','Вітаю! Цікавлять пасажирські рейси.',0);
    say('assistant','Здравствуйте! Я ИИ-помощник по найму. Какой у вас опыт?','Вітаю! Я ШІ-помічник із найму. Який у вас досвід?',1);
    say('user',`Пассажирские рейсы, ${years} г. за рулём автобуса.`,`Працюю на автобусі, досвід — ${years} р.`,3);
    say('assistant','Какой график вам подходит?','Який графік вам підходить?',4);
    const form=[
      ['Вакансия',route],['Категория прав','D'],['Опыт с пассажирами',`${years} г.`,years>=2,'меньше двух лет'],
      ['Город',city],['Возможность ночных смен',i%11===6?'Нет':'Да',i%11!==6,'нужен дневной график']
    ].map(([label,answer,fine=true,why=''],n)=>({id:-n-1,label,answer,fits:fine?'yes':'no',why:fine?'':why}));
    const person={id:`demo-${i+1}`,name,real_name:'',username:'',note:'Связь только в чате',phones:'[]',
      profile:JSON.stringify(fate==='ask'?[]:form.slice(0,2)),created_at:came,messages:talk,source:''};
    if(fate==='full') {
      say('user',`${name}, ${city}. Категория D, предпочтительно днём. Пишите здесь.`,`${name}, ${city}. Категорія D, бажано вдень. Пишіть тут.`,8);
      say('assistant','Передал анкету менеджеру. Продолжим в чате.','Передав анкету менеджеру. Продовжимо в чаті.',10);
      Object.assign(person,{real_name:name,profile:JSON.stringify(form)});
      const verdict=form.some(a=>a.fits==='no')?'no':'yes';
      const events=[{stage:'form',author:'бот',at:at(10)}];
      let status='form',won_at=null;
      if(i<26) {
        status=verdict==='no'?'lost':i<20 && i%4!==3?'paid':['work','documents','contract','ready'][i%4];
        if(status==='paid') won_at=Math.min(now-500,came+3*DAY);
        events.push({stage:status,author:'Менеджер',at:won_at||at(70)});
      }
      person.lead={name,contact:'Только в чате',items:form.map(a=>`${a.label}: ${a.answer}`).join('\n'),answers:JSON.stringify(form),verdict,status,won_at,at:at(10),events};
    } else if(fate==='ask') {
      say('user','Где принимают автобус перед сменой?','Де приймають автобус перед зміною?',7);
      say('assistant','Уточню место у диспетчера.','Уточню місце в диспетчера.',8);
      person.question={text:'Где начинается смена?',at:at(8),open:i>15,alerted:true};
    } else person.reminders=silence({i,now,talk,at,about:'График рейсов',words:uk?['Залишилися питання щодо графіка?','Можемо продовжити тут.']:['Остались вопросы о графике?','Можно продолжить здесь.'],reason:'пауза',back:'График'});
    person.last_at = talk.at(-1).at;
    return person;
  });
}
