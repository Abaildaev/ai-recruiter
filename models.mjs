import { AsyncLocalStorage } from 'node:async_hooks';
import { DbError, saveSoon, secrets, state } from './store.mjs';

const levels=['auto','low','high','max'];
export const models=[
  {id:'deepseek-v4.1-flash-1214-uncensored',label:'DeepSeek V4.1 Flash 1214',vision:true},
  {id:'kimi-k3.1-pro-uncensored',label:'Kimi K3.1 Pro'},
  {id:'muse-glimmer-1.5-30b-uncensored',label:'Muse Glimmer 1.5 30B'},
  {id:'glm-5.3-flash-uncensored',label:'GLM 5.3 Flash'},
  {id:'deepseek-flash',label:'DeepSeek Flash · оригинал',vision:true,voice:true},
].map(m=>({...m,provider:m.voice?'deepseek':'openuncensored',levels:m.voice?[...levels,'off']:levels}));
export const efforts={auto:'Авто',off:'Без рассуждений',low:'Низкий',high:'Высокий',max:'Максимальный'};
export const providers={openuncensored:'OpenUncensored',deepseek:'DeepSeek'};
const scope=new AsyncLocalStorage();

export function selectModel({model='deepseek-flash',effort='auto'}={}) {
  const m=models.find(m=>m.id===model);
  if (!m || !m.levels.includes(effort)) throw new DbError('Выберите модель и доступный уровень рассуждений.');
  return {...m,effort};
}
export const defaultModel=()=>selectModel(secrets.llm);
export const currentModel=()=>scope.getStore()?.choice || defaultModel();
export const hasKey=(m=currentModel())=>!!secrets[m.provider];
// Голос у прямого DeepSeek остаётся у него. Groq получает только звук
// для маршрута OpenUncensored, когда владелец CRM отдельно его включил.
export const validGroqKey=key=>typeof key==='string' && /^gsk_[a-zA-Z0-9_-]{20,480}$/.test(key);
export const voiceRoute=(m=currentModel())=>m.voice?'deepseek':
  m.provider==='openuncensored' && validGroqKey(secrets.groq)?'groq':'';
export const consentProvider=()=>voiceRoute(defaultModel())==='groq'?'openuncensored+groq':defaultModel().provider;

// Выбор в чате действует только на этот запрос, включая все попытки и разбор фото.
export function withModel(body,fn) {
  const choice=body.model===undefined && body.effort===undefined ? defaultModel() :
    selectModel({model:body.model ?? defaultModel().id,effort:body.effort});
  const turn=typeof body.turn==='string' && /^[a-zA-Z0-9_-]{6,64}$/.test(body.turn) ? body.turn : undefined;
  return scope.run({choice,turn},fn);
}
// Для прямого API DeepSeek сам задаёт длину ответа, когда max_tokens не указан.
// При маршрутизации 1214 через другой API явно передаём те же значения.
// https://api-docs.deepseek.com/api/create-chat-completion/
export function completionBudget(m,effort,requested) {
  if (m.provider==='deepseek' || m.id==='deepseek-v4.1-flash-1214-uncensored') {
    const tokens=effort==='off'?8192:effort==='max'?131072:65536;
    return {tokens,params:m.provider==='deepseek'?{}:{max_tokens:tokens}};
  }
  const tokens=Math.max(requested,effort==='max'?16000:effort==='high'?8000:4096);
  return {tokens,params:{max_tokens:tokens}};
}
export function reasoning(m) {
  if (m.provider==='openuncensored') {
    return {effort:m.effort,body:m.effort==='auto'?{}:{reasoning_effort:m.effort}};
  }
  if (m.effort==='auto') return {effort:'high',body:{}};
  const effort=m.effort;
  return {effort,body:effort==='off'?{thinking:{type:'disabled'}}:{thinking:{type:'enabled'},reasoning_effort:effort}};
}
// Сохраняем только счётчики из ответа API. Создание кэша не является чтением.
const tokens=n=>Number.isSafeInteger(n) && n>=0;
const dollars=n=>typeof n==='number' && Number.isFinite(n) && n>=0 && n<1e6;
export function addUsage(total={},data,estimate) {
  const hit=data?.prompt_tokens_details?.cached_tokens ?? data?.prompt_cache_hit_tokens;
  const next={...total,calls:(total.calls||0)+1};
  if (tokens(data?.prompt_tokens)) {
    next.inputs=(total.inputs||0)+1;
    next.input=(total.input||0)+data.prompt_tokens;
  }
  if (tokens(data?.completion_tokens)) {
    next.outputs=(total.outputs||0)+1;
    next.output=(total.output||0)+data.completion_tokens;
    const reasoning=data.completion_tokens_details?.reasoning_tokens ?? data.reasoning_tokens;
    if (tokens(reasoning) && reasoning<=data.completion_tokens) {
      next.reasoned=(total.reasoned||0)+1;
      next.reasoning=(total.reasoning||0)+reasoning;
    }
  }
  if (tokens(hit) && tokens(data?.prompt_tokens) && hit<=data.prompt_tokens) {
    next.measured=(total.measured||0)+1;
    next.prompt=(total.prompt||0)+data.prompt_tokens;
    next.cached=(total.cached||0)+hit;
  }
  const quoted=dollars(data?.cost);
  if (quoted || dollars(estimate)) {
    next.priced=(total.priced||0)+1;
    if (!quoted) next.estimated=(total.estimated||0)+1;
    next.cost=Number(((total.cost||0)+(quoted?data.cost:estimate)).toFixed(12));
  }
  return next;
}

// Одна строка отчёта на цикл ответа, включая разбор фото и исправления формата.
// Отдельные клиенты и параллельные чаты владельца не разделяют счётчики.
export function withClientUsage(client,fn) {
  const entry=scope.getStore();
  const lesson=client==='test-web' && entry?.choice ? {choice:entry.choice,turn:entry.turn} : {};
  return scope.run({...lesson,client},fn);
}
export function recordSpeech(seconds,billed,cost) {
  const entry=scope.getStore();
  if (!entry?.client || !Number.isFinite(seconds) || seconds<=0 || !dollars(cost)) return;
  const u=entry.usage ||= {};
  u.voices=(u.voices||0)+1;
  u.audioSecs=(u.audioSecs||0)+seconds;
  u.billedSecs=(u.billedSecs||0)+billed;
  u.voiceCost=Number(((u.voiceCost||0)+cost).toFixed(12));
}
export function recordUsage(model,usage,estimate) {
  const entry=scope.getStore();
  if (entry) entry.usage=addUsage(entry.usage,usage,estimate);
  state.llmUsage ||= {};
  state.llmUsage[model.provider]=addUsage(state.llmUsage[model.provider],usage,estimate);
  saveSoon();
}
export function recordAnswer(choice,effort,extra) {
  const entry=scope.getStore();
  if (entry) entry.used={model:choice.id,effort,...extra};
}
export function inference(bot=false,client) {
  const entry=scope.getStore();
  if (!entry || entry.client!==client) return {};
  const info=entry.turn ? {turn:entry.turn} : {};
  if (bot) {
    Object.assign(info,entry.used);
    const usage=entry.usage;
    if (usage?.inputs || usage?.outputs || usage?.priced || usage?.voices) info.usage=usage;
  }
  return !client || Object.keys(info).length ? {inference:info} : {};
}
