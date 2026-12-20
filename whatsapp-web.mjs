// Неофициальное связанное устройство. Контакты, группы и история не импортируются.
// Сессия браузера живёт только в выделенном локальном профиле внутри SELLER_DATA.
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DbError, DIR } from './store.mjs';
import { MAX_MEDIA, mediaPart, phone } from './whatsapp-cloud.mjs';

const chrome = () => [
  process.env.WHATSAPP_CHROME_PATH,process.env.PUPPETEER_EXECUTABLE_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome-stable','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/snap/bin/chromium',
  ...[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA]
    .filter(Boolean).map(root=>path.join(root,'Google','Chrome','Application','chrome.exe'))
].find(value=>value && existsSync(value));

function directory(id) {
  if (!/^wa-[a-f0-9]{32}$/.test(id)) throw new DbError('Неизвестная сессия WhatsApp.');
  return path.join(DIR,'whatsapp',id);
}
export const removeProfile = id => rm(directory(id),{recursive:true,force:true,maxRetries:3});

export async function webClient(id) {
  const executablePath=chrome();
  if (!executablePath) throw new DbError('Установите Chrome на компьютере с CRM или укажите WHATSAPP_CHROME_PATH и перезапустите CRM.');
  const {default:{Client,LocalAuth}}=await import('whatsapp-web.js');
  const dataPath=directory(id);
  await mkdir(dataPath,{recursive:true,mode:0o700});
  return new Client({
    authStrategy:new LocalAuth({dataPath}),webVersionCache:{type:'none'},
    deviceName:'CRM • Рекрутёр',qrMaxRetries:6,authTimeoutMs:60000,
    puppeteer:{headless:true,executablePath,handleSIGINT:false,handleSIGTERM:false,handleSIGHUP:false}
  });
}

const direct = jid=>/^[1-9]\d{5,19}@(c\.us|lid)$/.test(jid);
async function numberOf(client,jid) {
  if (!direct(jid)) return null;
  if (jid.endsWith('@lid')) {
    const [mapping]=await client.getContactLidAndPhone([jid]).catch(()=>[]);
    if (!mapping?.pn?.endsWith('@c.us')) return jid;
    jid=mapping.pn;
  }
  const number=jid.split('@')[0];
  return phone(number) ? number : null;
}
function webPart(m) {
  const text=String(m.body || '').trim().slice(0,6000);
  if (m.type==='chat') return text ? {text} : null;
  if (!m.hasMedia || !['ptt','audio','image','document','video'].includes(m.type)) return;
  const d=m.rawData || {};
  return mediaPart(m.type==='ptt'?'audio':m.type,{
    id:m.id._serialized,mime:d.mimetype || (m.type==='ptt'?'audio/ogg':m.type==='image'?'image/jpeg':''),
    seconds:m.duration,bytes:d.size,name:d.filename,caption:text
  });
}
export async function webEvent(client,m,action='message') {
  const jid=m.fromMe ? m.to : m.from;
  if (m.broadcast || m.isStatus || !direct(jid) || !m.id?.id) return;
  const part=action==='delete' ? {} : webPart(m) || (m.fromMe ? {text:'Ответ сотрудника в WhatsApp'} : null);
  if (!part) return;
  const peer=await numberOf(client,jid);
  if (!peer) return;
  return {peer,mine:m.fromMe===true,key:m.id.id,date:m.timestamp,name:m.rawData?.notifyName,part,action};
}

// message_create может сработать раньше, чем sendMessage вернёт идентификатор.
// Сравниваем именно ID. Одинаковый текст, отправленный сотрудником, ставит ИИ на паузу.
export function webSession(client,events) {
  const sent=new Set(), sending=new Set();
  const addresses=new Map(), active=new Map();
  let closed=false, chain=Promise.resolve(), presence=Promise.resolve();
  // Один аккаунт может отвечать сразу в нескольких чатах. Команды статуса
  // идут по порядку, а зависший вызов браузера не блокирует отправку.
  async function bounded(fn) {
    let timer;
    try {
      await Promise.race([Promise.resolve().then(fn),new Promise(resolve=>{ timer=setTimeout(resolve,1800); })]);
    } catch {} finally { clearTimeout(timer); }
  }
  function markPresence() {
    return presence=presence.then(()=>bounded(()=>active.size && !closed
      ? client.sendPresenceAvailable?.() : client.sendPresenceUnavailable?.()));
  }
  async function stopTyping(peer,entry=active.get(peer)) {
    if (active.get(peer)!==entry) return;
    active.delete(peer);
    clearInterval(entry?.timer);
    if (entry?.chat?.clearState) void bounded(()=>entry.chat.clearState());
    if (!active.size) await markPresence();
  }
  async function typing(peer,guard) {
    const to=addresses.get(peer) || (phone(peer) ? peer+'@c.us' : peer);
    if (closed || !direct(to)) return;
    const prev=active.get(peer);
    clearInterval(prev?.timer);
    const entry={chat:prev?.chat};
    active.set(peer,entry);
    const current=()=>!closed && active.get(peer)===entry;
    const stop=()=>current() && stopTyping(peer,entry);
    async function ping() {
      if (!current()) return;
      if (guard && !await Promise.resolve().then(guard).catch(()=>false)) return stop();
      if (!current()) return;
      if (!prev || guard) void markPresence();
      await bounded(async()=>{
        try {
          const chat=await client.getChatById?.(to);
          if (!current()) return;
          if (chat?.sendStateTyping) {
            entry.chat=chat;
            await chat.sendStateTyping();
            return;
          }
        } catch {}
        if (current()) await client.pupPage?.evaluate(chatId=>window.WWebJS.sendChatstate('typing',chatId),to);
      });
    }
    if (guard) entry.timer=setInterval(ping,4000).unref();
    await ping();
    return stop;
  }
  const on=(event,task)=>client.on(event,(...args)=>{
    if (!closed) Promise.resolve().then(()=>task(...args)).catch(()=>{ if (!closed) events.failure(); });
  });
  on('qr',events.qr);
  on('authenticated',events.authenticated);
  on('auth_failure',()=>events.offline('WhatsApp отклонил вход. Запросите новый QR-код.'));
  on('disconnected',()=>events.offline('WhatsApp Web отключён. Проверьте связанные устройства и подключитесь снова.'));
  on('ready',async()=>{
    const wid=client.info?.wid;
    const jid=wid?._serialized || (wid?.user+'@'+wid?.server);
    const account=await numberOf(client,jid);

    // Сразу уходим в оффлайн, чтобы аккаунт не висел «онлайн» круглосуточно.
    await markPresence();
    if (!closed) await events.ready(account);
  });
  function receive(message,action) {
    chain=chain.then(async()=>{
      if (closed || !events.enabled()) return;
      if (action==='message' && message.fromMe) {
        await Promise.allSettled([...sending]);
        if (sent.has(message.id?.id)) return;
      }
      const item=await webEvent(client,message,action);
      if (!item || closed) return;
      if (!item.mine && action==='message') {
        // Для LID телефон нужен для карточки, а статус уходит в исходный чат.
        addresses.set(item.peer,message.from);
        if (addresses.size>4096) addresses.delete(addresses.keys().next().value);
      }
      await events.receive(item);
    }).catch(()=>{ if (!closed) events.failure(); });
  }
  on('message_create',m=>receive(m,'message'));
  on('message_edit',(m,body)=>receive({...m,body},'edit'));
  on('message_revoke_everyone',(m,previous)=>receive(previous || m,'delete'));
  on('message_ack',async(m,ack)=>{
    if (ack!==-1 || !m.fromMe || !events.enabled()) return;
    const item=await webEvent(client,m);
    if (item) await events.receive({...item,failed:true});
  });
  return {
    start:()=>client.initialize(),
    async close(logout=false) {
      closed=true;
      for (const entry of active.values()) clearInterval(entry.timer);
      active.clear();
      await markPresence();
      const browser=client.pupBrowser;
      if (logout) await client.logout().catch(()=>{});
      await client.destroy().catch(()=>{});
      // whatsapp-web.js проверяет isConnected(), а в Puppeteer 26 осталось свойство connected.
      // Дожидаемся освобождения профиля Chrome перед повторным запросом QR-кода.
      if (browser?.connected) await browser.close().catch(()=>events.failure());
    },
    async send(peer,text) {
      const to=phone(peer) ? peer+'@c.us' : peer;
      if (closed || !direct(to)) throw new DbError('WhatsApp Web недоступен.');
      const entry=active.get(peer);
      const post=Promise.resolve().then(()=>client.sendMessage(to,text,{linkPreview:false,sendSeen:false})).then(m=>{
        const id=m?.id?.id;
        if (!id) throw new Error();
        sent.add(id);
        if (sent.size>4096) sent.delete(sent.values().next().value);
        return id;
      });
      let timer;
      const bounded=Promise.race([post,new Promise((_,reject)=>{ timer=setTimeout(reject,30000); })]);
      sending.add(bounded);
      try { return await bounded; }
      catch { throw new DbError('Нет подтверждения отправки. Проверьте чат WhatsApp на телефоне.'); }
      finally { clearTimeout(timer); sending.delete(bounded); if (entry===active.get(peer)) await stopTyping(peer); }
    },
    async download(id) {
      if (closed) throw new DbError('WhatsApp Web отключён.');
      const message=await client.getMessageById(id);
      if (!message?.hasMedia || message.rawData?.size>MAX_MEDIA) throw new DbError('Вложение недоступно или больше 16 МБ.');
      const media=await message.downloadMedia();
      if (!media?.data || media.data.length>Math.ceil(MAX_MEDIA/3)*4) throw new DbError('Вложение недоступно или больше 16 МБ.');
      return Buffer.from(media.data,'base64');
    },
    typing, stopTyping
  };
}
