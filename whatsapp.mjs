// Одно подключение WhatsApp на CRM. В базе — настройки диалогов,
// секреты и профиль Chrome остаются локально. Нет маршрута «по умолчанию» в Telegram.
import { createHash, randomBytes } from 'node:crypto';
import { DbError, clients, inbox, messages, save, saveSecrets, secrets, state } from './store.mjs';
import { defaultModel, hasKey, providers } from './models.mjs';
import { demoReply } from './brain.mjs';
import { choice, checkedPolicy, routeProblem, waId, waLive, waOnline, waState } from './business.mjs';
import { forgetCandidate, forgetWaiting, protectiveRequest } from './business-inbox.mjs';
import { firstDelay, waitTyping, paceOn } from './pace.mjs';
import { createQueue } from './incoming.mjs';
import { inOrder, interruptReminder, out } from './core.mjs';
import { notifyWorker } from './telegram.mjs';
import { challenge, checkNumber, cloudConfig, cloudDownload, cloudEvents, cloudPeer, cloudSend, phone, signed } from './whatsapp-cloud.mjs';
import { removeProfile, webClient, webSession } from './whatsapp-web.mjs';

export const hookPath='/webhooks/whatsapp';
const hash = input=>createHash('sha256').update(input).digest('hex');
// В истории и в business_batch используются безопасные целые номера.
const numberOf = key=>parseInt(hash(key).slice(0,13),16);
const validPeer=(peer,w)=>typeof peer==='string' && (!w.pilot || peer===w.pilot) &&
  (w.mode==='cloud' ? cloudPeer(peer) : phone(peer) || /^[1-9]\d{5,19}@lid$/.test(peer));
let web=null, qr=null, generation=0, qrVersion=0;
function failure() { waLive.lastFailure=Date.now(); }
const clearQR=()=>{ qr=null; waLive.qr=0; qrVersion++; };
// Перенос в Supabase заменяет объект состояния. Номер подключения сохраняется.
const current=w=>w && w.id===state.whatsapp?.id && w.mode===state.whatsapp.mode && waLive.id===w.id;
const cloud=w=>w?.mode==='cloud' && w.id===secrets.whatsapp?.id ? secrets.whatsapp : null;
const offline=error=>{
  clearQR();
  Object.assign(waLive,{status:'offline',error});
  failure();
};

export function ownerSettings() {
  const w=state.whatsapp;
  return { ...waState(), code:w?.id, testPhone:w?.pilot || '',
    hooked:!!w?.hooked, qr:current(w)?waLive.qr:0,
    callback:state.domain?'https://'+state.domain+hookPath:hookPath };
}
export function qrImage(version) {
  return current(state.whatsapp) && version===String(waLive.qr) ? qr : null;
}
export async function downloadWhatsApp(key) {
  const w=state.whatsapp;
  if (!w || !waOnline() || !key.startsWith(w.id+'/')) throw new DbError('Вложение из другого подключения WhatsApp.');
  const id=key.slice(w.id.length+1);
  try {
    return w.mode==='cloud' ? await cloudDownload(cloud(w),id) : await web.download(id);
  } catch { throw new DbError('Вложение WhatsApp недоступно. Проверьте его на телефоне.'); }
}

async function send(person,text,manual=false,prompt=false) {
  const ids=[];
  for (const part of text.match(/[\s\S]{1,4000}/gu) || []) {
    const latest=await clients.get(person.id);
    const problem=routeProblem(latest,{manual,prompt});
    if (problem || latest.business.connection!==person.business?.connection ||
        latest.handoff!==person.handoff || latest.business.consent!==person.business.consent ||
        (!manual && person.automationEpoch!=null && person.automationEpoch!==state.automationEpoch)) {
      throw new DbError(problem || 'Управление чатом изменилось.');
    }
    const w=state.whatsapp, peer=latest.business.peer;
    if (!current(w) || w.id!==latest.business.connection || !validPeer(peer,w) ||
        (prompt && (latest.business.policy!==w.policy || person.business.policy!==w.policy))) throw new DbError('Проверьте номер и условия WhatsApp.');
    try {
      const key=w.mode==='cloud' ? await cloudSend(cloud(w),peer,part) : await web.send(peer,part);
      ids.push(numberOf(key));
      waLive.lastSent=Date.now();
    } catch (err) {
      failure();
      throw err instanceof DbError ? err : new DbError('Нет подтверждения отправки. Проверьте чат в WhatsApp.');
    }
  }
  return {businessIds:ids};
}
out.whatsapp=(person,m)=>{
  if (m.files?.length) throw new DbError('Для WhatsApp отправьте текст или ответьте с рабочего телефона.');
  return send(person,m.content,m.owner);
};
// Статус сессии WhatsApp Web не должен остановить более новый ответ того же собеседника.
const indicators=new WeakMap();
out.typingWa=async(person)=>{
  const w=state.whatsapp;
  if (!current(w) || w.mode!=='web' || !web || w.id!==person?.business?.connection || !w.confirmed) return;
  const started=web.typing(person.business.peer);
  indicators.set(person,started);
  await started;
};
out.stopTypingWa=async person=>{
  const started=indicators.get(person);
  indicators.delete(person);
  const stop=await started;
  await stop?.();
};
// Статус иногда приходит ещё до возврата HTTP-ответа и записи исходящего
// идентификатора в БД. Повторяем сверку после сохранения этого идентификатора.
const earlyFailures=new Map();
const failureKey=(connection,id,mid)=>JSON.stringify([connection,id,mid]);
const failedNotice=(person,mid)=>earlyFailures.get(failureKey(person.business.connection,person.id,mid))>Date.now();
function applyFailure(connection,id,mid) {
  return inOrder('wa-business',async()=>{
    const person=await messages.deliveryFailed(id,mid,connection);
    if (!person) return;
    forgetCandidate(id);
    interruptReminder(id);
    if (!person.business.revoked) await notifyWorker(person,'WhatsApp не доставил сообщение. Проверьте диалог и ответьте вручную.');
  });
}
out.waDelivered=async(person,ids)=>{
  const failed=ids.filter(mid=>failedNotice(person,mid));
  for (const mid of failed) await applyFailure(person.business.connection,person.id,mid);
  return !failed.length;
};
const queue=createQueue({
  order:'wa-business',channel:'whatsapp',validPeer,failure,failedNotice,notify:notifyWorker,
  part:m=>({from:m.message_id,...m.part,...(m.part.kind?{load:()=>downloadWhatsApp(m.part.id)}:{})}),
  load:downloadWhatsApp,
  async notice(person,text) {
    try {
      if (paceOn() && state.whatsapp?.mode==='web') {
        await waitTyping(firstDelay(text),()=>out.typingWa(person));
      }
      return await send(person,text,false,true);
    } finally { await out.stopTypingWa(person); }
  },
  // Пока модель думает над ответом, в WhatsApp видно «печатает».
  beginTyping:(person,guard)=>{
    const w=state.whatsapp;
    if (current(w) && w.mode==='web' && w.id===person.business?.connection) {
      return web?.typing(person.business.peer,guard);
    }
  }
});
out.waIncoming=id=>queue.pending.has(id);
export const hasPending=queue.busy;

function accept(update) {
  if (!update || queue.working.has(update.update_id)) return;
  queue.working.add(update.update_id);
  const event=update.business_message || update.edited_business_message || update.deleted_business_messages;
  return queue.handleBusiness(update,event);
}
export async function replayWhatsApp() {
  if (!waOnline() || state.whatsapp.demoUntil) return;
  for (const update of await inbox.all(true)) if (state.mode==='hiring' || update.safetyOnly) accept(update);
}

// Тест ограничен одним номером и 15 минутами. Согласие на демо действует только в памяти.
let trial;
function cancelTrial() {
  trial?.controller.abort();
  trial=null;
}
const demoReceipts=new Set();
const isDemo=w=>current(w) && !w.confirmed && w.demoUntil>Date.now() && phone(w.pilot) &&
  w.pilot!==w.account && waOnline() && state.mode==='hiring';
async function demoAnswer(w,{key,peer,part,mine,action='message',date,failed}) {
  if (!isDemo(w) || peer!==w.pilot || mine || failed || action!=='message' || !part?.text ||
      !Number.isSafeInteger(date) || date<w.started || date>Date.now()/1000+60) return;
  const receipt=hash(w.id+'/'+peer+'/'+key);
  if (demoReceipts.has(receipt)) return;
  demoReceipts.add(receipt);
  if (demoReceipts.size>512) demoReceipts.delete(demoReceipts.values().next().value);
  waLive.lastIn=Date.now();
  const until=w.demoUntil, session=web;
  const live=()=>isDemo(state.whatsapp) && state.whatsapp.id===w.id && state.whatsapp.demoUntil===until &&
    state.whatsapp.pilot===peer && session===web;
  const input=part.text.trim().toLowerCase();
  if (/^(стоп|stop|отмена)[.!]?$/u.test(input) || protectiveRequest(input)) {
    cancelTrial();
    w.demoUntil=0;
    await save();
    return;
  }
  const m=defaultModel();
  if (trial?.until!==until || trial?.id!==w.id || trial?.model!==m.id) {
    cancelTrial();
    trial={id:w.id,until,model:m.id,controller:new AbortController(),count:0};
  }
  const attempt=trial, signal=trial.controller.signal;
  const shown=trial.shown, accepted=trial.accepted;
  let text=/время|час/u.test(input) ? 'На сервере сейчас '+new Date().toISOString().slice(11,19)+' UTC. Связь работает.' :
    /провер|тест|связь/u.test(input) ? 'Вижу ваше сообщение. WhatsApp принимает и отправляет сообщения. Проверка прошла!' :
    'Привет! Я тестовый помощник. Напишите «Проверка» или «Время». Чтобы закончить тест, напишите «Стоп».';
  // Подтверждаем webhook сразу. Внутри одного теста ответы идут по порядку.
  void inOrder('wa-demo',async()=>{
    const current=()=>live() && !signal.aborted && defaultModel().id===m.id;
    if (!current()) return;
    let thinking;
    try {
      if (w.demoAI) {
        if (!shown) {
          text='Привет! Для проверки я передам тестовые вопросы в '+providers[m.provider]+' ('+m.label+'). База CRM не используется. Не указывайте личные данные. Если согласны, напишите «Согласен». Для завершения напишите «Стоп».';
        } else if (!accepted) {
          if (choice(input,false)!=='allow') return;
          attempt.accepted=true;
          text='Готов! Задайте любой тестовый вопрос. Каждый вопрос обрабатывается отдельно. До 8 ответов за тест.';
        } else if (attempt.count>=8) {
          text='Лимит теста исчерпан. Начните новый тест в CRM.';
        } else {
          attempt.count++;
          thinking=session?.typing(peer,current);
          try { text=await demoReply(part.text,{signal,current}); }
          catch { text='Связь с WhatsApp есть. Модель не ответила. Проверьте её настройки в CRM.'; }
        }
      }
      if (!current()) return;
      if (paceOn()) await waitTyping(firstDelay(text),()=>current() && session?.typing(peer));
      if (!current()) return;
      if (session) await session.send(peer,text);
      else await cloudSend(cloud(w),peer,text);
      attempt.shown=true;
      if (live()) waLive.lastSent=Date.now();
    } finally {
      const stop=await thinking;
      await stop?.();
      if (session && !live()) await session.stopTyping(peer);
    }
  }).catch(failure);
}
// Для обычных входящих запись в inbox происходит до подтверждения webhook.
async function receive(w,item,receivedAt=Date.now()) {
  if (!current(w) || (!w.confirmed && !isDemo(w))) return;
  const {peer,key,mine,date,action='message'}=item;
  if (!validPeer(peer,w) || peer===w.account || typeof key!=='string' || !key || key.length>600) return;
  if (!w.confirmed) return demoAnswer(w,item);
  const message_id=numberOf(key);
  if (item.failed) {
    failure();
    const id=waId(w.account,peer);
    if (earlyFailures.size>=4096) earlyFailures.delete(earlyFailures.keys().next().value);
    earlyFailures.set(failureKey(w.id,id,message_id),Date.now()+60_000);
    await applyFailure(w.id,id,message_id);
    return;
  }
  if (!Number.isSafeInteger(date) || date<w.started || date>Date.now()/1000+60) return;
  const part={...item.part};
  const safetyOnly=state.mode!=='hiring';
  if (safetyOnly && (mine || !protectiveRequest(part.text || part.caption))) return;
  if (part.kind) {
    if (typeof part.id!=='string' || !part.id || part.id.length>700) return;
    part.id=w.id+'/'+part.id;
  }
  const m={
    business_connection_id:w.id,chat:{id:peer,type:'private'},date,message_id,
    from:{id:mine?w.account:peer,first_name:mine?'':String(item.name || '').slice(0,150)},
    text:part.text,caption:part.caption,part
  };
  const event=action==='delete'?{deleted_business_messages:{...m,message_ids:[message_id]}}:
    action==='edit'?{edited_business_message:m}:{business_message:m};
  event.receivedAt=receivedAt;
  if (safetyOnly) event.safetyOnly=true;
  const receipt=hash(JSON.stringify([w.id,peer,!!mine,action,key,action==='edit'?part.text || part.caption:'']));
  const update=await inbox.putWhatsApp(receipt,event);
  if (!mine && update) waLive.lastIn=Date.now();
  if (current(w)) accept(update);
}

export async function webhook(req,res) {
  const receivedAt=Date.now();
  const reply=(code,body='')=>{
    res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(body);
  };
  const w=state.whatsapp, config=cloud(w);
  if (!config) return reply(404);
  if (req.method==='GET') {
    const code=challenge(new URL(req.url,'http://local').searchParams,config);
    if (!code) return reply(403);
    if (!w.hooked) { w.hooked=true; await save(); }
    return reply(200,code);
  }
  if (req.method!=='POST') return reply(405);
  if (Number(req.headers['content-length'])>2_000_000) return reply(413);
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    if ((size+=chunk.length)>2_000_000) return reply(413);
    chunks.push(chunk);
  }
  const raw=Buffer.concat(chunks);
  if (!signed(raw,req.headers['x-hub-signature-256'],config)) return reply(403);
  let body;
  try { body=JSON.parse(raw.toString('utf8')); } catch { return reply(400); }
  if (!current(w) || cloud(w)!==config) return reply(503);
  if (w.confirmed && !waOnline()) return reply(503);
  for (const event of cloudEvents(body,config)) {
    if (!w.hooked) { w.hooked=true; await save(); }
    await receive(w,event,receivedAt);
  }
  return reply(200,'OK');
}

async function startWeb(w,makeClient) {
  const epoch=++generation;
  const ours=()=>epoch===generation && current(w);
  const previous=web;
  web=null;
  clearQR();
  Object.assign(waLive,{status:'starting',error:''});
  await previous?.close();
  const fail=reason=>{
    if (!ours()) return;
    generation++;
    offline(reason);
    const old=web;
    web=null;
    old?.close().catch(failure);
  };
  try {
    const client=await makeClient(w.id);
    if (!ours()) return;
    web=webSession(client,{
      enabled:()=>ours() && waOnline() && (state.whatsapp.confirmed || isDemo(state.whatsapp)),
      async qr(code) {
        if (!ours()) return;
        const version=++qrVersion;
        const {default:QR}=await import('qrcode');
        const image=await QR.toBuffer(code,{width:340,margin:4});
        if (!ours() || version!==qrVersion) return;
        qr=image;
        Object.assign(waLive,{status:'qr',qr:version});
      },
      authenticated() {
        if (!ours()) return;
        clearQR();
        waLive.status='starting';
      },
      async ready(account) {
        if (!ours()) return;
        clearQR();
        const profile=state.whatsapp;
        if (!phone(account) || (profile.account && account!==profile.account)) {
          return fail('Номер не совпадает с выбранным. Отключите привязку и проверьте связанные устройства на телефоне.');
        }
        profile.account=account;
        await save();
        if (!ours()) return;
        Object.assign(waLive,{status:'ready',error:''});
        await replayWhatsApp();
      },
      receive:event=>ours() && receive(state.whatsapp,event),offline:fail,failure
    });
    const session=web;
    session.start().then(()=>{ if (!ours()) session.close().catch(failure); })
      .catch(()=>fail('Не удалось запустить WhatsApp Web. Проверьте Chrome и связь, затем повторите.'));
    const guard=setTimeout(()=>{
      if (ours() && !waOnline()) fail('Время входа истекло. Запросите новый QR-код.');
    },240000);
    guard.unref();
  } catch (err) {
    fail(err instanceof DbError?err.message:'Не удалось загрузить WhatsApp Web. Проверьте установку зависимостей.');
  }
}

async function verifyCloud(w) {
  const config=cloud(w);
  if (!config) return offline('Нет настроек Meta для этой базы. Подключите номер заново.');
  try {
    const number=await checkNumber(config);
    if (!current(w) || cloud(w)!==config) return;
    if (number!==w.account) return offline('В Meta изменился номер. Подключите его заново.');
    Object.assign(waLive,{status:'ready',error:''});
    await replayWhatsApp();
  } catch (err) {
    if (current(w) && cloud(w)===config) offline(err instanceof DbError?err.message:'Связь с Meta прервана.');
  }
}
export async function checkWhatsApp() {
  const w=state.whatsapp;
  if (current(w) && w.mode==='cloud') await verifyCloud(w);
}
function resetLive(id='') {
  clearQR();
  Object.assign(waLive,{id,status:id?'starting':'off',error:'',lastSent:0,lastIn:0,lastFailure:0});
}
export async function resumeWhatsApp(makeClient=webClient,retry=false) {
  const w=state.whatsapp;
  if (!w) return;
  resetLive(w.id);
  if (w.mode==='cloud') return verifyCloud(w);
  if (w.mode==='web' && (w.account || retry)) return startWeb(w,makeClient);
  offline('Запросите новый QR-код.');
}
export async function stopWhatsApp(logout=false) {
  cancelTrial();
  generation++;
  resetLive();
  forgetWaiting(true);
  queue.stop();
  const old=web;
  web=null;
  await old?.close(logout);
}

export function configureWhatsApp(body,makeClient=webClient) {
  return inOrder('wa-settings',async()=>{
    const w=state.whatsapp, action=body.action;
    if (state.mode!=='hiring') throw new DbError('WhatsApp доступен в режиме найма.');
    if (action==='cloud' || action==='web') {
      if (w) throw new DbError('Сначала отключите текущее подключение WhatsApp.');
      const id='wa-'+randomBytes(16).toString('hex');
      let account='';
      if (action==='cloud') {
        const config=cloudConfig(body);
        account=await checkNumber(config);
        secrets.whatsapp={...config,id};
        saveSecrets();
      }
      const next={id,mode:action,account,confirmed:false,policy:'',pilot:'',hooked:false,started:0};
      state.whatsapp=next;
      await save();
      resetLive(id);
      if (action==='web') return startWeb(next,makeClient);
      waLive.status='ready';
      return;
    }
    if (!w || body.code!==w.id) throw new DbError('Подключение изменилось. Обновите настройки.');
    if (action==='forget') {
      await stopWhatsApp(true);
      await inbox.clear(true);
      state.whatsapp=null;
      if (cloud(w)) { delete secrets.whatsapp; saveSecrets(); }
      await save();
      if (w.mode==='web') await removeProfile(w.id);
      return;
    }
    if (action==='retry') {
      if (w.mode==='cloud') {
        if (!current(w)) resetLive(w.id);
        return verifyCloud(w);
      }
      return resumeWhatsApp(makeClient,true);
    }
    if (action==='endDemo' && w.demoUntil) {
      cancelTrial();
      w.demoUntil=0;
      await web?.stopTyping(w.pilot);
      await save();
      return;
    }
    if (action!=='approve' || !waOnline() || (w.mode==='cloud' && !w.hooked)) {
      throw new DbError('Сначала проверьте подключение WhatsApp и настройку webhook для Cloud API.');
    }
    // Смена тестового номера не должна сбрасывать ранее сохранённую ссылку и согласия.
    const pilot=String(body.pilot || '').trim().replace(/[+ ()-]/g,'');
    if ((body.pilot && !phone(pilot)) || pilot===w.account) throw new DbError('Для теста введите другой номер с кодом страны.');
    if (body.demo===true) {
      if (!phone(pilot)) throw new DbError('Для проверки нужен один тестовый номер с кодом страны.');
      if (body.demoAI===true && !hasKey(defaultModel())) throw new DbError('Добавьте ключ выбранной модели или выберите тест связи без ключа.');
      if (queue.busy()) throw new DbError('Дождитесь завершения текущего ответа WhatsApp.');
      forgetWaiting(true);
      cancelTrial();
      Object.assign(w,{confirmed:false,demoAI:body.demoAI===true,pilot,started:Math.floor(Date.now()/1000),demoUntil:Date.now()+900000});
      await save();
      return;
    }
    const policy=checkedPolicy(body.policy ?? w.policy,{allowInline:true});
    if (!w.confirmed || w.pilot!==pilot || w.policy!==policy) {
      forgetWaiting(true);
      cancelTrial();
      Object.assign(w,{confirmed:true,demoAI:false,demoUntil:0,policy,pilot,started:Math.floor(Date.now()/1000)});
      await save();
    }
  });
}
