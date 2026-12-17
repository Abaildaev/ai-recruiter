// Чем занимается бот. У каждого режима свои разделы базы знаний и этапы.
export const MODES = {
  hiring: {
    title: 'Пассажирские перевозки · Европа',
    kinds: { vacancy: 'Вакансия', perk: 'Чем привлекаем', ask: 'Анкета', rule: 'Условие', answer: 'Ответ', style: 'Стиль', follow: 'Напоминания' },
    stages: { new: 'Новый кандидат', interested: 'Заинтересован', form: 'Анкета заполнена', work: 'Собеседование',
      documents: 'Проверка документов', contract: 'Оформление', ready: 'Первая смена согласована', paid: 'Вышел на линию', lost: 'Отказ' },
  },
  sales: {
    title: 'Продажи',
    kinds: { product: 'Товар', rule: 'Правило', answer: 'Ответ', style: 'Стиль', follow: 'Напоминания' },
    stages: { new: 'Новая', work: 'В работе', paid: 'Оплачена', lost: 'Отказ' },
  },
};
// Подписи к записям из разных режимов. Сами данные хранятся раздельно.
export const ALL_KINDS = { ...MODES.sales.kinds, ...MODES.hiring.kinds };
