import test from 'node:test';
import assert from 'node:assert/strict';
import {applicantEvidence,formChoice,refusedForm} from '../applicant.mjs';

const user=content=>({role:'user',content});
const bot=content=>({role:'assistant',content});
const field='Категория прав';

test('Данные вакансии и вопрос о требованиях не подтверждают квалификацию',()=>{
  for(const text of ['Какая зарплата?', 'Нужна категория D?', 'Если получу D, возьмете?', 'У меня нет D', 'Я без категории D', 'У мене немає категорії D', 'У него категория D']) {
    const source=applicantEvidence([bot('Я Иван. У нас нужен стаж на автобусе 5 лет и D.'),user(text)]);
    assert.equal(source.named('Иван'),false,text);
    assert.equal(source.confirms('D',field),false,text);
    assert.equal(source.confirms('5 лет на автобусе','Стаж'),false,text);
  }
  assert.equal(applicantEvidence([user('Меня зовут Иван, у меня D. Стаж 4 года.')]).confirms('5 лет','Стаж'),false);
  assert.equal(applicantEvidence([user('С понедельника')]).confirms('C',field),false);
});

test('Четыре ответа в одной реплике, представление и сокращения',()=>{
  const source=applicantEvidence([user('Я Иван, пассажирские рейсы на автобусе 5 лет, категория D, код 95 и карта есть, готов выйти завтра. Только в чате.')]);
  assert.ok(source.named('Иван'));
  assert.ok(source.confirms('5 лет на автобусе','Стаж'));
  assert.ok(source.confirms('D',field));
  assert.ok(source.confirms('Код 95 и карта есть','Код 95 и карта водителя'));
  assert.ok(source.confirms('Завтра','Дата выхода'));
  const uk=applicantEvidence([user('Мене звати Олег. У мене категорія Д, досвід 2 роки.')]);
  assert.ok(uk.named('Олег'));
  assert.ok(uk.confirms('D',field));
  assert.ok(uk.confirms('2 роки','Досвід'));
  assert.ok(applicantEvidence([user('Не было лишений')]).confirms('Не было','Лишение прав'));
});

test('Короткий ответ относится к заданному вопросу',()=>{
  const source=applicantEvidence([bot('Есть карта водителя?'),user('Да')]);
  assert.ok(source.confirms('Да','Карта водителя'));
  assert.equal(source.confirms('Да','Лишение прав'),false);
  assert.equal(source.confirms('Да','Стаж'),false);
});

test('Отказ остаётся в силе до явной просьбы вернуться к анкете',()=>{
  for(const text of ['Давайте без анкеты','Я вас не просил брать мои данные в анкету','Не хочу заповнювати анкету, яка зарплата?', 'Анкету не заповнюватиму', 'Не буду заполнять анкету']) {
    assert.equal(formChoice(text),'decline',text);
    assert.ok(refusedForm([user(text),bot('Хорошо.'),user('А если я заполню анкету?')]));
  }
  assert.equal(formChoice('Не хочу ошибиться в анкете'),'');
  assert.ok(refusedForm([user('А какая зарплата?')],{no_form:true}));
  assert.equal(refusedForm([user('Давайте заполним анкету.')],{no_form:true}),false);
  assert.equal(refusedForm([user('Давайте заповнимо анкету.')],{no_form:true}),false);
});

test('Упоминание будущего документа не подтверждает допуск к работе',()=>{
  for (const text of ['Категорию D получу только через месяц','Сейчас учусь на D','У меня будет D','Категорію Д відкрию навесні','Категория D просрочена']) {
    assert.equal(applicantEvidence([user(text)]).confirms('D',field),false,text);
  }
  for (const text of ['У меня уже есть D', 'Получил категорию D год назад', 'Категорія Д відкрита']) {
    assert.equal(applicantEvidence([user(text)]).confirms('D',field),true,text);
  }
  assert.equal(applicantEvidence([user('Код 95 оформлю позже')]).confirms('Код 95','Код 95'),false);
});

test('Рабочая смена отличается от отпуска, поездки и звонка',()=>{
  for (const text of ['Завтра уезжаю в отпуск','Завтра выйду на связь','Завтра перезвоню','Завтра піду у відпустку']) {
    assert.equal(applicantEvidence([bot('Когда выйдете на работу?'),user(text)]).confirms('Завтра','Дата выхода'),false,text);
  }
  assert.ok(applicantEvidence([bot('Когда сможете выйти?'),user('Завтра')]).confirms('Завтра','Дата выхода'));
  assert.ok(applicantEvidence([user('Можу вийти завтра')]).confirms('Завтра','Дата виходу'));
  assert.ok(applicantEvidence([user('Приступлю в понедельник')]).confirms('В понедельник','Дата выхода'));
});

test('Явный отказ в конце реплики отменяет сбор анкеты',()=>{
  for(const text of ['Я Иван. Анкету заполнять не надо.','Мне анкета не нужна','Не нужно передавать мою анкету',
    'Анкету заповнювати не треба','Мені анкета не потрібна','Не треба створювати анкету']) {
    assert.equal(formChoice(text),'decline',text);
  }
  for(const text of ['Не надо звонить, анкета уже есть','В анкете не нужно указывать домашний адрес']) {
    assert.equal(formChoice(text),'',text);
  }
});
