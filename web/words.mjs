// Программа умеет два дела: набор сотрудников и продажи. Тексты написаны для продаж, здесь слова меняются под найм.
// Применять только к собственным фразам программы, не к сообщениям людей.
const ENDINGS = {
  продав: ['рекрутёр', { ец: '', ца: 'а', цу: 'у', цом: 'ом', це: 'е' }],
  покупател: ['кандидат', { ь: '', я: 'а', ю: 'у', ем: 'ом', и: 'ы', ей: 'ов', ям: 'ам', ями: 'ами', ях: 'ах' }],
  заяв: ['анкет', { ка: 'а', ки: 'ы', ку: 'у', ке: 'е', кой: 'ой', ок: '', кам: 'ам', ками: 'ами', ках: 'ах' }],
  магазин: ['компани', { '': 'я', а: 'и', у: 'и', ом: 'ей', е: 'и' }],
  товар: ['ваканси', { '': 'я', а: 'и', у: 'и', ом: 'ей', е: 'и', ы: 'и', ов: 'й', ам: 'ям', ами: 'ями', ах: 'ях' }],
  клиент: ['кандидат', null],
};
const FIND = new RegExp(`(?<![а-яё])(${Object.keys(ENDINGS).join('|')})([а-яё]*)`, 'giu');
export function words(text, mode) {
  if (mode !== 'hiring') return text;
  return text.replace(FIND, (found, stem, end) => {
    const [base, map] = ENDINGS[stem.toLowerCase()];
    const tail = map ? map[end.toLowerCase()] : end;
    if (tail === undefined) return found;
    return (/^[А-ЯЁ]/.test(stem) ? base[0].toUpperCase() + base.slice(1) : base) + tail;
  });
}
// «через 3 часа», «через 2 дня»
const plural = (n, one, few, many) => { const d = n % 100, e = n % 10; return d > 10 && d < 15 ? many : e === 1 ? one : e > 1 && e < 5 ? few : many; };
export const after = (hours) => { const days = hours / 24; return days >= 1 && Number.isInteger(days) ? `через ${days} ${plural(days, 'день', 'дня', 'дней')}` : `через ${hours} ${plural(hours, 'час', 'часа', 'часов')}`; };
// t`Клиент ${имя}` меняет слова только в самой фразе, а подставленное имя не трогает.
export const tagged = (mode) => (strings, ...values) => strings.map((s, i) => words(s, mode()) + (i < values.length ? values[i] : '')).join('');
