// Время всех этапов считается от одного входящего. Ночной перерыв,
// повтор запроса к модели и исходящие не должны сдвигать эту точку.
const HOUR=3_600_000;

export function daytimeAt(ms,{dayFrom,dayTo}) {
  const at=new Date(ms), hour=at.getHours();
  if (hour>=dayFrom && hour<dayTo) return ms;
  if (hour>=dayTo) at.setDate(at.getDate()+1);
  return at.setHours(dayFrom,0,0,0);
}

// Если ночью или за время простоя прошли несколько сроков, берём только
// последний. Между фактическими отправками оставляем хотя бы полшага.
export function nextSlot(settings,since,step,earliest,until=Infinity,previous=0) {
  const {nudges}=settings;
  if (!nudges[step]) return null;
  const gap=step ? (nudges[step].hours-nudges[step-1].hours)*HOUR : 0;
  const due=daytimeAt(Math.max(since+nudges[step].hours*HOUR,earliest,previous ? previous+gap/2 : 0),settings);
  if (due>=until) return null;
  while (nudges[step+1] && since+nudges[step+1].hours*HOUR<=due) step++;
  return {step,due};
}

// Прямая просьба работает и при недоступной модели.
export const reminderOptOut = text => String(text || '').split(/[.!;\n]+/u).some(part => {
  const s=part.trim().replace(/\s+/gu,' ');
  return /^(?:будь ласка,? )?(?:більше )?(?:не нагадуйте(?: мені)?|не треба нагадувати|вимкніть нагадування)(?:,? будь ласка)?$/iu.test(s)
    || /^(?:пожалуйста,? )?(?:больше )?(?:не напомина(?:й|йте)(?: мне)?(?: больше)?|не (?:надо|нужно) (?:мне )?напоминать|отключи(?:те|ть)? напоминания)(?:,? пожалуйста)?$/iu.test(s);
});

// Не полагаемся только на интерпретацию модели, особенно при коротком отказе.
export function noFollowUp(text) {
  const answer=text.trim().toLowerCase().replace(/\s+/gu,' ');
  return reminderOptOut(answer) || /(?:^|[\s,.!?])(?:не ?(?:интерес(?:но|ует)|актуально|ищу работу|рассматриваю)|уже (?:наш[её]л|нашла)(?: работу| место| вакансию| другую)?(?=[,.!]|$)|уже устроил[а-яё]*|передумал[аи]?|отказываюсь|не (?:пиши(?:те)?|беспоко(?:й|йте|ить)|звони(?:те)?|напомина(?:й|йте)|писать|звонить)|сам(?:а)? (?:напишу|позвоню|свяжусь))(?=$|[\s,.!?])/u.test(answer) ||
    /^(?:нет,? спасибо|отмен(?:и|ите) напоминание|(?:мне )?(?:это )?не (?:надо|нужно|хочу|подходит)|стоп)[.!\s]*$/u.test(answer);
}

export function followPurpose(hours) {
  switch (hours) {
    case 2: return 'Мягко вернись к теме, которая важна кандидату. Предложи помощь, без давления.';
    case 8: return 'Разбери конкретное сомнение кандидата, если оно осталось. Иначе подскажи одну полезную деталь из подтверждённых условий.';
    case 20: return 'Коротко предложи удобный следующий шаг. Если это последний контакт, спокойно оставь возможность вернуться.';
    default: return '';
  }
}
