// Проверка по запросу. Не открываем базу CRM, не выводим QR и не связываем номер.
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import QR from 'qrcode';

if (process.getuid?.()===0) {
  console.error('Запустите проверку от пользователя CRM.');
  process.exit(1);
}

async function check(client, webSession) {
  let finish;
  const result=new Promise(resolve=>{ finish=resolve; });
  const session=webSession(client,{
    qr:code=>finish({code}),
    ready:()=>finish({error:'Неожиданное подключение номера.'}),
    authenticated:()=>finish({error:'Неожиданная авторизация.'}),
    offline:()=>finish({error:'WhatsApp Web отключился.'}),
    failure:()=>finish({error:'Ошибка браузера.'}),
    enabled:()=>false
  });
  const timer=setTimeout(()=>finish({error:'WhatsApp Web не выдал QR за 80 секунд.'}),80000);
  try {
    session.start().catch(()=>finish({error:'Проверьте запуск Chrome и доступ к WhatsApp Web.'}));
    const {code,error}=await result;
    if (error) throw new Error(error);
    if (typeof code!=='string' || code.length<70) throw new Error('Некорректный QR.');
    const png=await QR.toBuffer(code,{width:340,margin:4});
    if (png.toString('hex',0,8)!=='89504e470d0a1a0a') throw new Error('Не получено изображение QR.');
  } finally {
    clearTimeout(timer);
    const browser=client.pupBrowser;
    await session.close(false);
    if (browser?.connected) {
      await browser.close();
      throw new Error('Браузер не освободил профиль после проверки.');
    }
  }
}

const data=await mkdtemp(join(tmpdir(),'crm-qr-check-'));
try {
  // store.mjs читает SELLER_DATA при первом импорте.
  process.env.SELLER_DATA=data;
  const {DIR}=await import('../store.mjs');
  if (DIR!==data) throw new Error('Не удалось изолировать тестовый профиль.');
  const {webClient,webSession}=await import('../whatsapp-web.mjs');
  const id='wa-'+randomBytes(16).toString('hex');
  for (let n=1;n<=2;n++) {
    const client=await webClient(id);
    await check(client,webSession);
    console.log('WhatsApp Web '+n+'/2 — QR получен, браузер закрыт.');
  }
} catch (e) {
  console.error('Проверка не пройдена.',e.message);
  process.exitCode=1;
} finally {
  await rm(data,{recursive:true,force:true,maxRetries:5});
}
