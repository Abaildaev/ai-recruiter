// Решение об анкете хранится отдельно от согласия на обработку и запрета писать.
// Вопросы об условиях вакансии не отменяют предыдущий отказ.
const DECLINE = /(?:без (?:заповнення |заполнения )?анкет|не (?:заповнюйте|надсилайте|передавайте|передавай(?:те)?|отправляй(?:те)?|заводи(?:те)?|создавай(?:те)?|заполняй(?:те)?) (?:мою )?анкет|анкету не (?:заповнюватиму|заполняю|заполню)|(?:опрос|анкету)[^.!?]{0,22}не (?:буду|хочу|стану)|не (?:хочу|буду|стану|збираюся|собираюсь) (?:никак\p{L}* |ваш\p{L}* |эт\p{L}* |цю |эту )?анкет|(?:не просил\p{L}*|не даю согласия|отказываюсь|отмените|закройте|відмовляюся|скасуйте|закрийте)[^.!?]{0,55}анкет|(?:no|without|skip|don't (?:fill out|submit)) (?:the |my |an )?(?:application|form))/iu;
// «Анкету заполнять не надо» и «не нужно составлять анкету» могут
// следовать после всех ответов. Такой отказ имеет приоритет в этой реплике.
const declineFilling=/(?:^|[^\p{L}])(?:анкет[ауи]\s+(?:(?:пока|поки|больше|більше) )?(?:(?:заполнять|заполнить|составлять|отправлять|создавать|заповнювати|заповнити|створювати|надсилати|передавать|передавати) )?не (?:надо|нужно|нужн[аоы]|стоит|треба|потрібн[ао])|не (?:надо|нужно|стоит|треба|потрібно) (?:мне |мені )?(?:(?:заполнять|заполнить|составлять|отправлять|создавать|заповнювати|заповнити|створювати|надсилати|передавать|передавати) )?(?:мою )?анкет[уыи])(?=$|[^\p{L}])/iu;
const TALK = '(?:заполн|заповн|проход|отвеч|відповід|общ|говор|перепис|разговар|спілкува|с (?:ро)?ботом)';
const REFUSE = 'не (?:буду|хочу|стану|збираюся|собираюсь)';
const NO_FORM = new RegExp(REFUSE+'[^,.;!?\\n]*'+TALK+'|'+TALK+'[^,.;!?\\n]* '+REFUSE,'iu');
const RESUME = /(?<!не )(?<![\p{L}])(?:заповнімо|заповнимо|заповню|заполню|заполним|передумал[аи]?,? (?:заполн|давай)|давай(?:те)? (?:анкет|заполн|заповн|продолжим анкет)|(?:передайте|отправьте|надішліть) (?:мою )?анкет)/iu;
export function formChoice(text) {
  const t=text.replace(/[ \t]+/g,' ');
  if (DECLINE.test(t) || declineFilling.test(t) || t.split(/[,.;!?…\n]/).some(x=>NO_FORM.test(x) && /анкет|(?<!\p{L})(?:ро)?бот/iu.test(x))) return 'decline';
  if (RESUME.test(t) && !/(?:\?|не (?:надо|нужно|давайте|треба)|не (?:согласен|согласна|передавайте)|зачем |почему |(?:если|якщо|потом|позже|пізніше|завтра) )/iu.test(t)) return 'resume';
  return '';
}
export function refusedForm(history,client) {
  for(let i=history.length-1;i>=0;i--) {
    const m=history[i];
    if(m.role!=='user') continue;
    const decision=formChoice(m.content);
    if(decision) return decision==='decline';
  }
  return !!client?.no_form;
}

// Модель предлагает поля. Для каждого значения ищем подтверждение в одной
// реплике самого кандидата. Текст вакансии, вопросы бота и чужие имена не подходят.
const normalize=text=>text.toLowerCase().replaceAll('ё','е').replace(/\[телефон \d+\]/gu,' ')
  .replace(/[^\p{L}\d]+/gu,' ').trim();
const category=new Map([['б','b'],['в','b'],['с','c'],['д','d'],['дэ','d'],['де','de'],['се','ce']]);
const negative=/(?:^| )(?:не|нет|нету|без|ні|немає|нема|no|not|не маю)(?: |$)/u;
const conditional=/^(?:а |и |подскажите )?(?:если|якщо|нужн\p{L}*|требуется|потрібн\p{L}*|сколько|когда|кто|како\p{L}*|какие|можно|чи|яка|який|скільки|коли|у вас|у него|у нее|мой (?:брат|друг|муж)|моя (?:жена|сестра|подруга))(?: |$)/u;
const isShort=/^(?:нет|да|есть|был[аио]?|не было|имеется|не имеется|так|ні|є|немає)$/u;
const introduction=/^(?:я|меня зовут|мое имя|мене звати|моє ім я|зовут|це|это|my name is) (.+)$/u;
const words=text=>normalize(text).split(' ').filter(Boolean);
function namesField(text,field) {
  const stems=words(field).filter(w=>w.length>=4 && !/^(?:како|ваш|когда|есть|нужн)/u.test(w));
  return stems.some(w=>text.includes(w.slice(0,4)));
}
const credentialField=/(?:категор|права|посвідчен|удостоверен|код\s*95|карт[ауыі] (?:вод|тахо))/iu;
const notCurrent=/(?:^| )(?:получу|получим|получаю|получать|получение|открываю|открою|откроют|оформляю|оформлю|планирую|планую|собираюсь|сдаю|сдам|учусь|учиться|обучаюсь|будет|будут|буду|буде|будуть|ожидаю|жду|чекаю|отримаю|отримую|відкрию|відкривають|оформлятиму|складаю|складу|навчаюся|просрочен\p{L}*|закінчил\p{L}*|ист[её]к\p{L}*|аннулиров\p{L}*|лишили)(?: |$)/u;
const dateField=/(?:выход(?:а|ить)?(?: |$)|вый(?:ти|дете|дешь|дет)|приступ|начал[аоу]? (?:работ|смен)|вих[іо]д|вий(?:ти|дете|деш|де)|розпоча|почат[иок] (?:робот|змін))/iu;
const startIntent=/(?:^| )(?:вый(?:ду|ти)|выхожу|выход|вий(?:ду|ти)|виходжу|вихід|приступ\p{L}*|приступлю|(?:начать|начну|начинаю|розпочну|почну|почати) (?:работ|робот|смен|змін)\p{L}*|(?:готов[аыі]?|можу|могу) (?:работать|працювати|начать|почати|с |з |уже|вже|завтра|сегодня|сьогодні)\p{L}*)(?: |$)/u;
const otherEvent=/(?:отпуск|відпуст|каникул|лікарнян|больничн|уезжа|уеду|поїду|виїжджа|в (?:рейс|город)|(?:на |по )?(?:связь|зв язок|звон|созвон|дзвін|співбесід|собеседован)|позвон|напиш|передзвон|выходн|вихідн)/u;
function supports(s,answer,field) {
  if(negative.test(s.text)!==negative.test(answer)) return false;
  if (credentialField.test(field) && notCurrent.test(s.text)) return false;
  if (dateField.test(field)) {
    // Дата звонка, поездки или отпуска не задаёт первый рабочий день.
    const shortAnswer=s.tokens.length<=5 && (dateField.test(s.question) || s.list) && s.text===answer;
    if (otherEvent.test(s.text) || !startIntent.test(s.text) && !shortAnswer) return false;
  }
  if(isShort.test(answer) && !s.list && !namesField(s.text,field) && !namesField(s.question,field)) return false;
  // «У меня D» и «у меня нет D» дают разные ответы. Обычный предлог «в»
  // не считается категорией B. Буквенные сокращения допустимы в ответе о правах.
  if(/категор|категорі|права/iu.test(field) && /^(?:[abcdеe]|[bcd]e)$/u.test(answer)) {
    return s.tokens.some((t,i)=>t===answer || (!['в','с'].includes(t) || s.tokens.length===1 || /категор|права/u.test(s.tokens[i-1])) && category.get(t)===answer);
  }
  if((' '+s.text+' ').includes(' '+answer+' ')) return true;
  // Допускаем иной порядок слов («5 лет на автобусе»).
  const tokens=answer.split(' ');
  return tokens.length>=2 && tokens.every(w=>s.tokens.includes(w));
}
export function applicantEvidence(history) {
  const clauses=[];
  for(const [i,m] of history.entries()) {
    if(m.role!=='user') continue;
    const question=history[i-1]?.role==='assistant' ? normalize(history[i-1].content.split('?').at(-2) || '') : '';
    const items=m.content.split(/[,;!\n…]|(?<!\d)\.|\.(?!\d)|(?<=\?)\s+/u).filter(x=>x.trim());
    for(const item of items) {
      const text=normalize(item);
      if(!text || item.includes('?') || conditional.test(text) || /(?:^| )ли(?: |$)/u.test(text)) continue;
      clauses.push({text,tokens:text.split(' '),question,list:items.length>=4});
    }
  }
  return {
    named(name) {
      if(!/^[\p{L}][\p{L}'’ -]{0,99}$/u.test(name)) return false;
      const proposed=normalize(name);
      if(/^(?:привет|здравствуйте|спасибо|да|нет|водитель|добр[ыо]й день|добрий день)$/u.test(proposed)) return false;
      return clauses.some(({text})=>{
        const name=introduction.exec(text)?.[1];
        return text===proposed || name===proposed || name?.startsWith(proposed+' ');
      });
    },
    confirms(value,field) {
      const answer=normalize(String(value??''));
      return !!answer && clauses.some(s=>supports(s,answer,field));
    },
  };
}
