import { AsyncLocalStorage } from 'node:async_hooks';
import { DbError, secrets } from './store.mjs';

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

// Выбор в чате действует только на этот запрос, включая все попытки и разбор фото.
export function withModel(body,fn) {
  const choice=body.model===undefined && body.effort===undefined ? defaultModel() :
    selectModel({model:body.model ?? defaultModel().id,effort:body.effort});
  const turn=typeof body.turn==='string' && /^[a-zA-Z0-9_-]{6,64}$/.test(body.turn) ? body.turn : undefined;
  return scope.run({choice,turn},fn);
}
export function reasoning(m,careful) {
  if (m.provider==='openuncensored') {
    return {effort:m.effort,body:m.effort==='auto'?{}:{reasoning_effort:m.effort}};
  }
  const effort=m.effort==='auto'?(careful?'low':'off'):m.effort;
  return {effort,body:effort==='off'?{thinking:{type:'disabled'}}:{thinking:{type:'enabled'},reasoning_effort:effort}};
}
export function recordAnswer(choice,effort) {
  const entry=scope.getStore();
  if (entry) entry.used={model:choice.id,effort};
}
export function inference(bot=false) {
  const entry=scope.getStore();
  if (!entry) return {};
  return {inference:{turn:entry.turn,...(bot?entry.used:{})}};
}
