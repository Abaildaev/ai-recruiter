const labels={
  demo:'Тест связи включён',off:'Не подключён',starting:'Подключаемся…',qr:'Отсканируйте QR-код',offline:'Нет связи',
  webhook:'Ожидаем webhook',pending:'Подтвердите номер',paused:'Автоответы на паузе',active:'Подключён'
};
export const waLabel=w=>w?.active && w.pilot?'Тестовый режим':labels[w?.status] || labels.off;

export function whatsappPanel({$,post,time}) {
  let choice='cloud', current, revision='', busy=false;
  const buttons=['waStart','waEndDemo','waRetry','waForget','waConfirm','waCloud','waWeb'];
  function scope() {
    const test=$('waScope').value!=='all', demo=$('waScope').value.startsWith('demo');
    $('waDemoHint').hidden=$('waScope').value!=='demo';
    $('waAIHint').hidden=$('waScope').value!=='demoAI';
    $('waRealHint').hidden=demo;
    $('waConfirm').textContent=demo?(current?.status==='demo'?'Начать тест заново':'Запустить тест'):current?.confirmed?'Сохранить настройки':'Подтвердить номер';
    $('waPilotField').hidden=!test;
    $('waPilot').required=test;
    $('waPilot').disabled=!test;
  }
  function choose(mode) {
    choice=mode;
    const cloud=mode==='cloud';
    $('waCloud').setAttribute('aria-pressed',cloud);
    $('waWeb').setAttribute('aria-pressed',!cloud);
    $('waMeta').hidden=!cloud;
    $('waDevice').hidden=cloud;
    if (!cloud) $('waCloudForm').reset();
  }
  function reset() {
    current=null;
    revision='';
    $('waQR').removeAttribute('src');
    $('waCloudForm').reset();
    $('waApprove').reset();
    choose('cloud');
  }
  function draw(w) {
    $('stepWhatsApp').hidden=!w;
    if (!w) return reset();
    current=w;
    const connected=Boolean(w.mode), cloud=w.mode==='cloud', test=w.pilot;
    if (connected) choose(w.mode);
    $('waMethods').hidden=connected;
    $('waState').textContent=[connected && (cloud?'Cloud API':'WhatsApp Web'),w.suffix && '…'+w.suffix,waLabel(w)].filter(Boolean).join(' · ');
    $('waState').classList.toggle('ok',w.active || w.status==='demo');
    $('waError').textContent=w.error || (w.lastFailure>w.lastSent && w.lastFailure>Date.now()-900000?'Проверьте доставку последнего сообщения в WhatsApp.':'');
    $('waActivity').textContent=[w.lastIn && 'Входящее '+time(w.lastIn),w.lastSent && 'Отправлено '+time(w.lastSent)].filter(Boolean).join(' · ');
    $('waCloudForm').hidden=connected;
    $('waMetaIntro').hidden=connected;
    const url=w.callback;
    $('waCallback').textContent=url;
    $('waUrlHint').textContent=url.startsWith('https://') ? (w.hooked?'Адрес webhook подтверждён':'Адрес webhook для Meta') :
      'Добавьте домен CRM в настройках, чтобы получить полный адрес webhook.';
    $('waCopy').hidden=!url.startsWith('https://');
    $('waInstructions').hidden=!cloud;
    $('waStart').hidden=connected;
    $('waScan').hidden=!w.qr;
    const src='/api/whatsapp-qr?v='+w.qr;
    if (!w.qr) $('waQR').removeAttribute('src');
    else if ($('waQR').getAttribute('src')!==src) $('waQR').src=src;
    $('waDeviceHint').hidden=connected;
    $('waApprove').hidden=!w.online || (cloud && !w.hooked);
    $('waEndDemo').hidden=!(w.demoUntil>Date.now());
    const next=[w.code,w.testPhone,w.confirmed,w.demoUntil,w.demoAI].join('/');
    if (next!==revision) {
      revision=next;
      $('waScope').value=!w.confirmed?(w.demoAI?'demoAI':'demo'):test?'test':'all';
      $('waPilot').value=w.testPhone || '';
      scope();
    }
    $('waNext').hidden=(!w.confirmed && w.status!=='demo') || !w.online;
    $('waNext').textContent=w.status==='demo'?'Тест до '+time(w.demoUntil)+'. Напишите «Проверка» со второго номера. После теста подтвердите номер в нужном режиме ИИ.':w.status==='paused'?'Включите автоответы в разделе «Управление и контроль».':
      test?'Напишите с тестового номера и проверьте согласие и передачу диалога сотруднику.':
      'Кандидаты могут написать в WhatsApp. Ссылки для вакансий доступны в разделе объявлений.';
    $('waControls').hidden=!connected;
    $('waRetry').hidden=!cloud && w.status!=='offline';
    $('waRetry').textContent=cloud?'Проверить связь':'Подключиться снова';
  }
  async function act(action,data={}) {
    if (busy || !current) return;
    busy=true;
    const controls=[...buttons.map($),$('waCloudForm').querySelector('button')];
    controls.forEach(b=>{ b.disabled=true; });
    try { return await post('whatsapp',{action,code:current.code,...data}); }
    finally { busy=false; controls.forEach(b=>{ b.disabled=false; }); }
  }
  $('waScope').onchange=scope;
  $('waCloud').onclick=()=>choose('cloud');
  $('waWeb').onclick=()=>choose('web');
  $('waCloudForm').onsubmit=async e=>{
    e.preventDefault();
    const form=e.currentTarget;
    if (await act('cloud',Object.fromEntries(new FormData(form)))) form.reset();
  };
  $('waEndDemo').onclick=()=>act('endDemo');
  $('waStart').onclick=()=>act('web');
  $('waRetry').onclick=()=>act('retry');
  $('waCopy').onclick=async()=>{
    const url=$('waCallback').textContent;
    try {
      await navigator.clipboard.writeText(url);
      $('waCopy').textContent='Скопировано';
      setTimeout(()=>{ $('waCopy').textContent='Скопировать'; },2000);
    } catch { window.prompt('Адрес webhook',url); }
  };
  $('waApprove').onsubmit=async e=>{
    e.preventDefault();
    const test=$('waScope').value!=='all', demo=$('waScope').value.startsWith('demo'), pilot=$('waPilot').value.trim();
    if (test && !pilot) return;
    if (!test && !confirm('Разрешить CRM отвечать всем, кто напишет на номер WhatsApp …'+current.suffix+'?')) return;
    if (demo && current.confirmed && !confirm('Отключить рабочие ответы WhatsApp и начать тест? После теста нужно снова подтвердить номер.')) return;
    await act('approve',{pilot:test?pilot:'',demo,demoAI:$('waScope').value==='demoAI'});
  };
  $('waForget').onclick=async()=>{
    const detail=current.mode==='web'?'Локальная сессия будет удалена. Проверьте список связанных устройств на телефоне.':'Ключи будут удалены с этого сервера. Настройки в Meta останутся.';
    if (confirm('Отключить WhatsApp от CRM? '+detail) && await act('forget')) choose('cloud');
  };
  return {draw,reset};
}
