// API Meta. Ключи передаются только graph.facebook.com и серверу медиа Meta.
// Тела запросов, временные ссылки и ответы с ошибками не попадают в журнал.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DbError } from './store.mjs';

const graph = 'https://graph.facebook.com/v27.0/';
export const phone = value => typeof value==='string' && /^[1-9]\d{5,15}$/.test(value);
const scopedId = value => typeof value==='string' && /^[A-Z]{2}\.[a-zA-Z0-9]{1,128}$/.test(value);
export const cloudPeer = value => phone(value) || scopedId(value);
const same = (a,b) => {
  const left=Buffer.from(a || ''), right=Buffer.from(b || '');
  return left.length>0 && left.length===right.length && timingSafeEqual(left,right);
};
export function challenge(params,config) {
  const value=params.get('hub.challenge');
  return params.get('hub.mode')==='subscribe' && same(params.get('hub.verify_token'),config.verify)
    && /^\d{1,128}$/.test(value || '') ? value : null;
}
export function signed(raw,header,config) {
  if (!config?.secret || !/^sha256=[a-f0-9]{64}$/.test(header || '')) return false;
  return same(header,'sha256='+createHmac('sha256',config.secret).update(raw).digest('hex'));
}
export function cloudConfig(body) {
  const clean = value => typeof value==='string' ? value.trim() : '';
  const config={phoneId:clean(body.phoneId),token:clean(body.token),secret:clean(body.secret),verify:clean(body.verify)};
  if (!/^\d{5,25}$/.test(config.phoneId)) throw new DbError('Укажите Phone Number ID из Meta, без пробелов.');
  if (!/^[\x21-\x7e]{16,4096}$/.test(config.token) || !/^[a-f0-9]{32}$/i.test(config.secret)) {
    throw new DbError('Проверьте токен доступа и App Secret приложения Meta.');
  }
  if (!/^[A-Za-z0-9._-]{16,128}$/.test(config.verify) || [config.token,config.secret].includes(config.verify)) {
    throw new DbError('Для проверки webhook задайте отдельную строку из 16–128 латинских букв, цифр или знаков . _ -');
  }
  return config;
}

async function request(config,url,body) {
  let response;
  try {
    response=await fetch(url,{
      method:body?'POST':'GET',redirect:'error',
      headers:{Authorization:'Bearer '+config.token,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)
    });
  } catch { throw new DbError(body?'Нет подтверждения отправки. Проверьте чат в WhatsApp.':'Не удалось связаться с Meta.'); }
  if (!response.ok) throw new DbError('Meta отклонила запрос (HTTP '+response.status+'). Проверьте ID номера, токен и права приложения.');
  return response;
}
async function api(config,tail,body) {
  const response=await request(config,graph+tail,body);
  try { return await response.json(); } catch { throw new DbError('Не удалось прочитать ответ WhatsApp.'); }
}
export async function checkNumber(config) {
  const data=await api(config,config.phoneId+'?fields=id,display_phone_number');
  const number=String(data?.display_phone_number || '').replace(/\D/g,'');
  if (data?.id!==config.phoneId || !phone(number)) throw new DbError('Meta не подтвердила рабочий номер.');
  return number;
}
export async function cloudSend(config,to,text) {
  if (!cloudPeer(to)) throw new DbError('Неверный адрес WhatsApp.');
  const sent=await api(config,config.phoneId+'/messages',{
    messaging_product:'whatsapp',recipient_type:'individual',...(phone(to)?{to}:{recipient:to}),
    type:'text',text:{body:text,preview_url:false}
  });
  const id=sent?.messages?.[0]?.id;
  if (!id || typeof id!=='string') throw new DbError('Нет подтверждения отправки. Проверьте чат WhatsApp.');
  return id;
}
export const MAX_MEDIA=16*1024*1024;
export async function cloudDownload(config,id) {
  if (!/^\d{1,30}$/.test(id)) throw new DbError('Неизвестное вложение WhatsApp.');
  const file=await api(config,id+'?phone_number_id='+config.phoneId);
  let url;
  try { url=new URL(file?.url); } catch {}
  if (!url || url.protocol!=='https:' || url.hostname!=='lookaside.fbsbx.com' || url.username || url.password || url.port ||
      Number(file.file_size)>MAX_MEDIA) throw new DbError('Вложение недоступно или больше 16 МБ.');
  const data=await request(config,url.href);
  const chunks=[];
  let size=0;
  for await (const chunk of data.body) {
    if ((size+=chunk.length)>MAX_MEDIA) throw new DbError('Вложение больше 16 МБ.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const list=value=>Array.isArray(value)?value:[];
export function mediaPart(type,media) {
  const mime=String(media.mime || '').split(';')[0].trim().toLowerCase();
  const kind=type==='audio' && mime==='audio/ogg' ? 'voice' :
    type==='image' && ['image/jpeg','image/png','image/webp'].includes(mime) ? 'photo' :
    type==='video' ? 'video' : type==='audio' ? 'audio' : 'file';
  return {kind,id:media.id,mime,bytes:Number(media.bytes)||0,seconds:Number(media.seconds)||0,
    name:String(media.name||'').slice(0,120),caption:String(media.caption||'').trim().slice(0,6000)};
}
function partOf(m) {
  const t=m.type, data=m[t];
  if (['image','audio','video','document'].includes(t) && /^\d{1,30}$/.test(data?.id)) {
    return mediaPart(t,{id:data.id,mime:data.mime_type,caption:data.caption,name:data.filename});
  }
  const text=t==='text'?data?.body : t==='button'?data?.text :
    t==='interactive'?(data?.button_reply?.title || data?.list_reply?.title) : '';
  if (typeof text==='string' && text.trim()) return {text:text.trim().slice(0,6000)};
}
// Только выбранный Phone Number ID. Статусы доставки и эхо от сотрудника
// никогда не становятся новыми сообщениями кандидата.
export function* cloudEvents(data,config) {
  if (data?.object!=='whatsapp_business_account') return;
  for (const entry of list(data.entry)) for (const change of list(entry?.changes)) {
    const v=change?.value, echo=change?.field==='smb_message_echoes';
    if ((!echo && change?.field!=='messages') || v?.messaging_product!=='whatsapp' ||
        v?.metadata?.phone_number_id!==config.phoneId) continue;
    for (const s of list(v.statuses)) if (s?.status==='failed' && s.id) {
      yield {failed:true,peer:s.recipient_id || s.recipient_user_id,key:s.id};
    }
    for (const m of list(echo?v.message_echoes:v.messages)) {
      // Владелец пользовательского имени может скрыть свой номер. В этом
      // случае reply адресуется полному BSUID, а не номеру или имени профиля.
      const peer=echo ? (m?.to || m?.to_user_id) : (m?.from || m?.from_user_id);
      if (!cloudPeer(peer) || !m.id || m.group_id || m.from_group_id) continue;
      const part=partOf(m) || (echo?{text:'Ответ сотрудника в WhatsApp'}:null);
      if (!part) continue;
      const name=echo?'':list(v.contacts).find(c=>c?.wa_id===peer || c?.user_id===peer)?.profile?.name;
      yield {peer,key:m.id,date:Number(m.timestamp),mine:echo,name,part};
    }
  }
}
