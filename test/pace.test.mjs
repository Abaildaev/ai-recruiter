import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanParts, firstDelay, nextDelay, waitTyping, plainDashes } from '../pace.mjs';

test('короткий ответ уходит одним сообщением', () => {
  const text = 'Здравствуйте! Это короткий ответ.';
  assert.deepEqual(humanParts(text), [text]);
});

test('длинный ответ из двух предложений делится на две части', () => {
  const text = 'Ставка за полный месяц — 2600–3000 евро брутто, до вычетов, без привязки к километрам. '
    + 'Конкретная сумма указывается в письменном договоре, а выплата приходит банковским переводом до 10-го числа следующего месяца.';
  assert.ok(text.length >= 200 && text.length < 420);
  const parts = humanParts(text);
  assert.equal(parts.length, 2);
  assert.equal(parts.join(' '), text);
  for (const part of parts) assert.ok(part.length > 0);
});

test('очень длинный ответ делится на три части', () => {
  const text = 'Первое предложение про вакансию и условия оформления, график и базу в Познани. '
    + 'Второе предложение про ставку за полный месяц, вычеты и выплату до десятого числа. '
    + 'Третье предложение про требования: категория D, код 95 и действующая карта водителя. '
    + 'Четвёртое предложение про допуск к первой смене, который проверяет работодатель. '
    + 'Пятое предложение про официальное оформление и письменный договор до начала работы. '
    + 'Шестое предложение про то, что бот не обещает даты смены и передаёт вопрос менеджеру.';
  assert.ok(text.length >= 420);
  const parts = humanParts(text);
  assert.equal(parts.length, 3);
  assert.equal(parts.join(' '), text);
});

test('паузы растут с длиной и не выходят за пределы', () => {
  assert.equal(firstDelay(''), 3000);
  assert.equal(firstDelay('а'.repeat(500)), 10000);
  assert.ok(firstDelay('а'.repeat(100)) > 3000 && firstDelay('а'.repeat(100)) < 10000);
  assert.equal(nextDelay(''), 2000);
  assert.equal(nextDelay('а'.repeat(500)), 5000);
  assert.ok(nextDelay('а'.repeat(100)) > 2000 && nextDelay('а'.repeat(100)) < 5000);
});

test('во время паузы вызывается «печатает», ошибка статуса не мешает ответу', async () => {
  let pings = 0;
  await waitTyping(20, async () => { pings++; });
  assert.ok(pings >= 1);
  const began = Date.now();
  await waitTyping(40, () => { throw new Error('status failed'); });
  assert.ok(Date.now() - began >= 30);
});

test('длинные тире заменяются на обычный дефис', () => {
  assert.equal(plainDashes('Ставка — 2600–3000 евро, — сказал он.'), 'Ставка - 2600-3000 евро, - сказал он.');
  assert.equal(plainDashes('а точная ставка — в договоре'), 'а точная ставка - в договоре');
  assert.equal(plainDashes('Вилка 2600–3000 евро'), 'Вилка 2600-3000 евро');
  assert.equal(plainDashes('Обычный текст без тире'), 'Обычный текст без тире');
});
