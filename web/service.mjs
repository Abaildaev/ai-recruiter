export const accountLabels={
  missing:'Ожидаем подключения', pending:'Сверьте профиль', unverified:'Нужна проверка связи',
  restricted:'Нет права на ответы', disconnected:'Отключён в Telegram',
  otherMode:'Доступно в режиме найма', paused:'Автоответы на паузе', active:'Профиль подключён',
};
export function describe(s) {
  const b=s.channel, w=s.whatsapp;
  return [
    ['Telegram',accountLabels[b.status], b.username && '@'+b.username, b.suffix && 'ID …'+b.suffix, b.code && 'код '+b.code].filter(Boolean).join(' · '),
    ...(w?.mode ? [['WhatsApp',w.mode==='web'?'QR':'Cloud API',
      w.status==='demo'?'тест связи без обучения':w.active?(w.pilot?'тестовый режим':'подключён'):w.status==='paused'?'автоответы на паузе':'проверьте подключение в CRM'].join(' · ')] : []),
    s.automation ? 'Автоответы разрешены' : 'Автоответы на паузе',
    s.reports ? 'Сводка за вчера в '+s.at+' · '+s.zone : 'Сводки выключены',
    s.lastWatch ? 'Последняя проверка Hermes — '+new Date(s.lastWatch).toLocaleString('ru',{timeZone:s.zone}) : 'Проверок от Hermes пока нет',
  ].join('\n');
}
export function showHealth(h) {
  return [
    h.ok ? 'Проверка пройдена' : 'Требуется внимание',
    ...h.problems.map(p=>'• '+p),
    'В очереди сообщений — '+h.queued,
    h.automation ? 'Автоответы разрешены' : 'Автоответы на паузе',
  ].join('\n');
}
export function showReport(r) {
  const hiring=r.mode==='hiring';
  return [
    (hiring ? 'Найм' : 'Продажи')+' · '+r.date+' · '+r.zone,
    'Диалоги с входящими — '+r.conversations+' · Сообщения — '+r.incoming,
    'Ответы ИИ — '+r.automatic+' · Сотрудники — '+r.manual+' · Ошибки отправки — '+r.failures,
    (hiring ? 'Новые анкеты' : 'Новые заявки')+' — '+r.leads+' · '+(hiring ? 'Вышли на линию' : 'Оплатили')+' — '+r.won,
    'Сейчас ждут человека — '+r.waiting+' · На паузе — '+r.paused,
  ].join('\n');
}
export function showQuality(q) {
  if (!q.total) return 'За 7 дней нет доступных ответов ИИ для проверки.';
  return [
    'За 7 дней · Проверено ответов — '+q.total+' · Чатов — '+q.chats,
    'Стоит разобрать — '+q.flagged,
    ...q.checks.map(c=>c.label+' — '+c.count),
    ...q.examples.map(e=>'Пример '+e.example+' · '+e.flags.join(', ')),
    'В выборке до 500 ответов. Проверка по правилам. Подтверждайте точность условий отдельно.',
  ].join('\n');
}

export function showExamples(results) {
  return [
    'Тестовые диалоги · '+results.filter(r=>!r.flags.length).length+' из '+results.length+' без замечаний по правилам',
    ...results.map(r=>r.title+' · «'+r.question+'»\n'+(r.flags.join(', ') || 'Замечаний по правилам нет')),
    'Примеры не влияют на статистику найма.',
  ].join('\n\n');
}

export function callbackReason(reason,phase) {
  if (reason==='requested') return 'Наступил согласованный срок. Проверьте договорённость и ответьте лично';
  if (phase===7) return 'Проверьте, актуальна ли ещё вакансия и стоит ли связаться лично';
  return reason==='form' ? 'Анкета начата. Предложите помочь с оставшимися вопросами' :
    'Диалог остановился. Проверьте, что осталось уточнить';
}
export function showCallbacks(tasks) {
  if (!tasks?.length) return 'Сейчас нет задач для личного контакта.';
  const lines=['С кем связаться лично'];
  for (const {ref,reason,phase} of tasks) {
    if (!/^[A-F0-9]{10}$/.test(ref) || ![1,2,7].includes(phase)) continue;
    lines.push('• '+ref+' · '+(phase===1 ? 'По договорённости' : phase===2 ? '2 дня' : '7 дней')+' · '+callbackReason(reason,phase));
  }
  lines.push('Откройте «Напоминания» в CRM или найдите код в «Чатах». После контакта напишите «Связался» и код чата.');
  return lines.join('\n');
}
