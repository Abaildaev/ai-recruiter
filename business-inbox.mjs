// Входящие рабочего аккаунта. Личные чаты владельца с ботом и сообщения
// кандидатов обрабатываются разными маршрутами. Команд владельца здесь нет.
import { language } from './dialogue.mjs';
import { advertSource,binding, connected, choice, erasureRequested, workId, waId, isWhatsApp, authorized, consentPrompt, routeProblem } from './business.mjs';
import { reminderOptOut } from './followups.mjs';
import { hideDocuments } from './brain.mjs';
import { clients, inbox, messages, questions, reminders, save, state } from './store.mjs';
import { discardParts, inOrder, interruptReminder, silence, takeOver } from './core.mjs';

const pending = new Map(), prompting = new Map();
const remember = (id,part) => {
  if (!pending.has(id) && pending.size>=300) pending.delete(pending.keys().next().value);
  const parts=[...(pending.get(id)?.parts || []),part].slice(-6);
  const item={parts};
  pending.set(id,item);
  setTimeout(()=>{ if (pending.get(id)===item) pending.delete(id); },900000).unref();
};
export const forgetWaiting = wa => {
  for (const map of [pending,prompting]) {
    for (const key of map.keys()) if (wa===undefined || isWhatsApp(key)===wa) map.delete(key);
  }
};
export function forgetCandidate(id) { pending.delete(id); prompting.delete(id); }
// В неактивном профиле не обрабатываем отклики. Явные просьбы об остановке
// и перехвате всё равно должны отменять уже назначенные отправки.
export function protectiveRequest(text) {
  const action=choice(text,true);
  return ['stop','human'].includes(action) ? action : reminderOptOut(text) ? 'optout' : '';
}
const eraseTask='Кандидат просит удалить персональные данные. Проверьте запрос и выполните процедуру удаления.';
const handoffNotice=(response,erase)=>erase ? eraseTask : response==='stop' ? 'Согласие отозвано. Автоматические ответы отключены.' : 'Кандидат просит сотрудника. Диалог на паузе.';
const exactTime = t => Number.isSafeInteger(t) && t>0 && t*1000<=Date.now()+60_000;
const mediaOnly = p => p.kind ? [{kind:p.kind,id:p.id,mime:p.mime,name:p.name}] : [];
const manualText = part => part.text || part.caption || 'Вложение';

import { defaultModel } from './models.mjs';
export async function businessUpdate(update,io) {
  const seq=update.update_id;
  const wa=io.channel==='whatsapp', profile=wa ? state.whatsapp : state.business;
  if (update.prepared) {
    const job=update.prepared;
    if (wa!==isWhatsApp(job.id) || profile?.id!==job.connection || !connected(job.connection) || !job.parts?.length) return;
    const person=await clients.get(job.id);
    if (!authorized(person) || person.business.connection!==job.connection || job.consent!==person.business.consent) return;
    const parts=job.parts.map(p=>p.kind ? {...p,load:()=>io.load(p.id)} : p);
    return io.enqueue(person,parts,update,job);
  }
  if (!wa && update.business_connection) {
    if (binding(io.botId,update.business_connection,seq)) {
      if (!state.business.confirmed) forgetWaiting(false);
      await save();
    }
    return;
  }
  const deleted=update.deleted_business_messages, edit=update.edited_business_message;
  const m=deleted || edit || update.business_message;
  if (!m || !profile?.confirmed || m.business_connection_id!==profile.id || m.chat?.type!=='private' || m.sender_business_bot || m.is_from_offline) return;
  const {account,id:connection,started,policy}=profile;
  const peer=m.chat.id, from=m.from?.id;
  if (peer===account || (wa ? !io.validPeer(peer,profile) : !Number.isSafeInteger(peer) || peer<=0)) return;
  if (!deleted && (m.from?.is_bot || (from!==peer && from!==account) || !exactTime(m.date) ||
      m.date<started || !Number.isSafeInteger(m.message_id))) return;

  const id=wa ? waId(account,peer) : workId(account,peer);
  const incoming=m.text || m.caption || '';
  if (state.mode!=='hiring' || update.safetyOnly) {
    if (from!==peer || (!wa && profile.botId!==io.botId)) return;
    const action=protectiveRequest(incoming);
    if (!action) return;
    const erase=erasureRequested(incoming);
    const person=await clients.protectHiring({id,connection,account,peer,seq,messageId:m.message_id,date:m.date,edit:!!edit,action,erase});
    if (person) {
      forgetCandidate(id);
      if (action!=='optout') await io.notify(person,handoffNotice(action,erase));
    }
    return;
  }
  if (!connected(profile.id)) return;
  let found=await clients.get(id);
  const old=found?.business || {};
  if (wa ? old.lastUpdate===seq && old.connection===connection : old.lastUpdate>=seq && Date.now()-old.updated<7*86_400_000) return;
  const meta={...old,account,peer,connection,lastUpdate:seq,updated:Date.now()};
  if (old.connection && old.connection!==connection) {
    meta.consent=0;
    meta.prompted=0;
    meta.promptId=null;
    meta.request='';
    meta.lastIn=0;
    forgetCandidate(id);
  }
  const provider=defaultModel().provider;
  if ((old.provider || 'deepseek')!==provider) {
    meta.consent=0;
    meta.prompted=0;
    meta.promptId=null;
    forgetCandidate(id);
  }
  const response=from===peer ? choice(incoming,authorized(found) && old.connection===connection) : '';
  if (!edit && !deleted && from===peer) {
    if (!wa && old.lastMessage>=m.message_id && old.connection===connection) return;
    meta.lastMessage=m.message_id;
    meta.lastIn=Math.max(meta.lastIn || 0,Math.min(Date.now(),m.date*1000));
    meta.language=language(incoming,old.language || (m.from.language_code==='uk'?'uk':'ru'));
  }
  // У правки нет нового окна ответа. Однако просьба остановить обработку
  // действует сразу, в том числе пока исходный текст ещё ждёт очереди.
  if (edit && !found) return;
  if (response==='stop' || response==='human') {
    const person=found || await clients.ensure(id);
    forgetCandidate(id);
    if (edit) discardParts(id,[m.message_id]);
    await takeOver(id);
    meta.request=response;
    const erase=erasureRequested(incoming);
    if (response==='stop') {
      meta.consent=0;
      meta.revoked=Date.now();
    }
    if (edit) {
      await io.remove(id,[m.message_id],null);
      await messages.redact(id,[m.message_id]);
    }
    await io.remove(id,null,null,response==='human' ? person : null);
    if (erase && !(await questions.open(id)).some(q=>q.text===eraseTask)) await questions.add(id,eraseTask);
    await clients.update(id,{business:meta,last_at:new Date()});
    await io.notify(person,handoffNotice(response,erase));
    return;
  }
  const optOut=from===peer && reminderOptOut(incoming);
  if (optOut) {
    found ||= await clients.ensure(id);
    await silence(id);
  }
  if (deleted || edit) {
    if (!found) return;
    const ids=deleted ? deleted.message_ids : [m.message_id];
    if (!Array.isArray(ids) || !ids.every(Number.isSafeInteger)) return;
    discardParts(id,ids);
    const cached=pending.get(id);
    if (cached) cached.parts=cached.parts.flatMap(p=>!ids.includes(p.from) ? [p] : edit && !optOut ? [io.part(m)] : []);
    // Сначала убираем ещё не обработанные фрагменты. Изменение и удаление
    // не продлевают 24-часовое окно и не порождают второй автоответ.
    const queued=await io.remove(id,ids,edit ? io.part(m) : null);
    const changed=await messages.redact(id,ids);
    if (changed.length || (!queued && await io.processing(id))) {
      await takeOver(id);
      if (edit && authorized(found)) {
        const p=io.part(m);
        if (from===account) await messages.manual(id,manualText(p),m.message_id,mediaOnly(p));
        else await messages.receive(id,'✏️ '+hideDocuments(manualText(p)),mediaOnly(p),[],ids);
      }
      await io.notify(found,'Сообщение изменено или удалено. Проверьте чат вручную.');
    }
    await clients.update(id,{business:meta});
    return;
  }
  // Сообщение с рабочего телефона. Ставим паузу вне очереди модели, даже
  // когда в этом же чате уже готовится ответ. Эхо Bot API отсеяно выше.
  if (from===account) {
    if (wa && !found) return; // чужие исходящие с телефона не создают карточек
    forgetCandidate(id);
    meta.request='';
    if (!found) await clients.ensure(id);
    await takeOver(id);
    await clients.update(id,{business:meta});
    await io.remove(id,null,null,found);
    if (authorized(found)) {
      const p=io.part(m);
      await messages.manual(id,manualText(p),m.message_id,mediaOnly(p));
      await questions.closeAll(id);
    }
    return;
  }
  const person=found || await clients.ensure(id);
  const p=io.part(m);
  if (!p.kind && !p.text) return;
  const allowed=authorized(person) && old.connection===connection;
  interruptReminder(id);
  if (allowed) await reminders.endCycle(id,true);
  const lang=meta.language;
  if (!allowed) {
    // Не считать фразу согласием до подтверждения отправки условий провайдером.
    // WhatsApp не гарантирует порядок получения событий в пределах одной секунды.
    const shown=meta.prompted && Number.isSafeInteger(meta.promptId) && old.policy===policy;
    // Отклик и «Согласен» из одного webhook получены до отправки условий,
    // даже если вторую реплику очередь обрабатывает уже после отправки.
    if (response!=='allow' || !m.text || !shown || m.date<Math.floor(meta.prompted/1000) ||
        (wa && (update.receivedAt<=meta.prompted || (meta.revoked && m.date<=Math.floor(meta.revoked/1000))))) {
      const sendNotice=!person.paused && state.automation && !prompting.has(id) &&
        (!shown || Date.now()-meta.prompted>3_600_000);
      if (sendNotice) Object.assign(meta,{prompted:0,promptId:null,consent:0,policy,provider});
      const updated=await clients.update(id,{business:meta});
      if (!person.paused && state.automation && !routeProblem(updated,{prompt:true})) {
        if (!optOut && response!=='allow') remember(id,p);
        if (sendNotice) {
          const prompt=consentPrompt(lang,policy), token=Symbol();
          prompting.set(id,token);
          // Внешний запрос вне очереди входящих. Плохая связь в одном чате
          // не задерживает перехват на телефоне в другом.
          return {send:async()=>{
            try {
              let sent;
              try { sent=await io.notice(updated,prompt); }
              catch (err) { io.failure?.(err); }
              await inOrder(io.order,async()=>{
                if (prompting.get(id)!==token || !connected(connection)) return;
                const latest=await clients.get(id), current=latest?.business;
                if (current?.connection!==connection || current.provider!==provider || current.policy!==policy || latest.handoff!==updated.handoff ||
                    latest.paused || current.consent || current.revoked) return;
                const promptId=sent?.businessIds?.at(-1);
                if (Number.isSafeInteger(promptId) && !io.failedNotice?.(updated,promptId)) {
                  await clients.update(id,{business:{...current,prompted:Date.now(),promptId}});
                } else {
                  pending.delete(id);
                  await takeOver(id);
                  await clients.update(id,{business:{...current,prompted:0,promptId:null,request:'human'}});
                  await io.notify(latest,'Отправку условий подтвердить не удалось. Проверьте диалог вручную.');
                }
              });
            } finally { if (prompting.get(id)===token) prompting.delete(id); }
          }};
        }
      }
      return;
    }
    meta.consent=Date.now();
    meta.revoked=0;
    if (meta.request==='stop') meta.request='';
  }
  const parts=response==='allow' ? (pending.get(id)?.parts || []) : [p];
  const name=[m.from.first_name,m.from.last_name].filter(Boolean).join(' ').slice(0,150);
  // Отмечаем источник только после согласия и только для существующей ссылки.
  let source;
  for (const part of parts) {
    const code=advertSource(part.text);
    if (!code) continue;
    source ||= code;
    part.text=part.text.replace(/\s*\[s_[a-f0-9]{10}\]\s*$/u,'').trim() || (lang==='uk'?'Цікавить вакансія':'Интересует вакансия');
  }
  const prepared={epoch:state.automationEpoch,handoff:person.handoff};
  const updated=await inbox.prepare(seq,person,meta,name,m.from.username || '',parts,source);
  if (!updated) return;
  pending.delete(id);
  if (!parts.length) {
    if (!routeProblem(updated)) return {send:()=>io.notice(updated,lang==='uk'?'Дякую! Що хочете дізнатися про вакансію?':'Спасибо! Напишите, пожалуйста, что вы хотите узнать о вакансии.')};
    return;
  }
  return io.enqueue(updated,parts,update,prepared);
}
