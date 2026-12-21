// У каждого канала своя очередь повторов и свой таймер объединения сообщений.
// Перехват и отзыв согласия проходят отдельно от очереди запросов к модели.
import { businessUpdate, forgetCandidate, handoffNotice } from './business-inbox.mjs';
import { needsVerification } from './business.mjs';
import { inbox, state } from './store.mjs';
import * as core from './core.mjs';

const WAIT = Number(process.env.CLIENT_WAIT_MS ?? 2000);

export function createQueue(io) {
  const LATER = Symbol('ответим позже');
  const working = new Set(), tries = new Map(); // номера входящих в работе и сколько раз не вышло
  async function finish(ids) {
    await inbox.done(ids).catch((err) => console.error('база:', err.message));
    for (const id of ids) { working.delete(id); tries.delete(id); }
  }
  async function failed(ids, chat, err) {
    io.failure?.(err);
    const n = (tries.get(ids[0]) || 0) + 1;
    for (const id of ids) { working.delete(id); tries.set(id, n); } // replay попробует ещё раз
    if (n < 5) return;
    await finish(ids);
    await io.exhausted?.(chat);
  }
  const pending = new Map();
  function fromClient(id, chat, part, { update_id: update, message }, person, fence={}) {
    core.interruptReminder(id);
    const epoch=fence.epoch ?? state.automationEpoch, handoff=fence.handoff ?? person?.handoff;
    const prior=pending.get(id), consent=person?.business?.consent;
    if (prior && (prior.epoch!==epoch || prior.handoff!==handoff || prior.consent!==consent)) {
      clearTimeout(prior.timer);
      prior.flush();
    }
    const wait = pending.get(id) || { parts: [], updates: [], epoch, handoff, consent };
    if (person && !pending.has(id)) wait.control={
      order:io.order,
      async handoff(latest,action,erase) {
        forgetCandidate(id);
        await workIO.remove(id,null,null,action==='human'?latest:null);
        await io.notify(latest,handoffNotice(action,erase));
      },
    };
    if (person && io.beginTyping && !pending.has(id)) {
      const subject={...person,handoff,automationEpoch:epoch};
      const started=io.beginTyping(person,()=>core.stillAssigned(subject));
      wait.release=()=>Promise.resolve(started).then(stop=>stop?.()).catch(()=>{});
    }
    if (person) wait.parts.push(...part.map(p=>({...p,source:update})));
    else wait.parts.push({ ...part, from: message?.message_id });
    wait.updates.push(update);
    clearTimeout(wait.timer);
    wait.flush = () => {
      pending.delete(id);
      if (person && io.typing) {
        core.stillAssigned({...person,handoff:wait.handoff,automationEpoch:wait.epoch})
          .then(ok=>ok && io.typing(person)).catch(()=>{});
      } else if (!person && state.automation) io.typing?.(null,chat);
      core.clientMessage(id, wait.parts, wait.updates, wait).then(() => finish(wait.updates), (err) => {
        if (id !== 'test-tg') return failed(wait.updates, chat, err);
        io.testError?.(chat,err);
        return finish(wait.updates);
      }).finally(()=>wait.release?.());
    };
    wait.timer=setTimeout(wait.flush,WAIT);
    pending.set(id, wait);
    return LATER;
  }

  const workIO={
    __proto__:io,
    processing: core.processing,
    async remove(id,ids,replacement,keep) {
      const wait=pending.get(id);
      if (!wait) return false;
      if (keep && !ids) {
        clearTimeout(wait.timer);
        pending.delete(id);
        wait.release?.();
        try { await core.keepPaused(keep,wait.parts,wait.updates); }
        catch (err) { await failed(wait.updates,null,err); throw err; }
        await finish(wait.updates);
        return true;
      }
      const match=p=>!ids || ids.includes(p.from);
      if (!wait.parts.some(match)) return false;
      const changed=[...new Set(wait.parts.filter(match).map(p=>p.source))];
      wait.parts=wait.parts.flatMap(p=>match(p) ? (replacement ? [{...replacement,source:p.source}] : []) : [p]);
      if (!wait.parts.length) {
        clearTimeout(wait.timer);
        pending.delete(id);
        wait.release?.();
        await finish(wait.updates);
      } else {
        for (const update of changed) await inbox.revise(update,wait.parts.filter(p=>p.source===update));
      }
      return true;
    },
    enqueue: (person,parts,update,fence)=>fromClient(person.id,null,parts,update,person,fence),
  };
  function handleBusiness(update,event) {
    const id=update.update_id;
    return core.inOrder(io.order,()=>{
        if (needsVerification(event?.business_connection_id || update.prepared?.connection)) {
          working.delete(id); // временная потеря связи. Событие остаётся в очереди
          return LATER;
        }
        return businessUpdate(update,workIO);
      })
        .then(async result=>{
          if (result===LATER) return;
          if (result?.send) await result.send();
          await finish([id]);
        }).catch(err=>failed([id],null,err));
  }
  function stop() {
    for (const wait of pending.values()) {
      clearTimeout(wait.timer);
      wait.release?.();
      for (const id of wait.updates) working.delete(id);
    }
    pending.clear();
  }
  return {working,pending,fromClient,finish,failed,LATER,handleBusiness,stop,
    busy:()=>pending.size>0 || working.size>0};
}
