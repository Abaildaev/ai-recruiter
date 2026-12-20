import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { webSession } from '../whatsapp-web.mjs';

class Device extends EventEmitter {
  constructor() {
    super();
    this.info = { wid: { user: '48123456789', server: 'c.us' } };
    this.available = 0;
    this.unavailable = 0;
    this.typingTo = '';
    this.pupPage = { evaluate: async (fn, arg) => { this.typingTo = arg; } };
  }
  async initialize() {}
  async sendPresenceAvailable() { this.available++; }
  async sendPresenceUnavailable() { this.unavailable++; }
  async getContactLidAndPhone() { return []; }
  async logout() {}
  async destroy() {}
  async getMessageById() { return null; }
  async sendMessage() { return { id: { id: 'm1' } }; }
}

const events = () => ({
  qr: () => {}, authenticated: () => {}, ready: async () => {},
  offline: () => {}, failure: () => {}, enabled: () => true, receive: async () => {},
});

test('WhatsApp Web не висит в онлайне постоянно: после подключения уходит в оффлайн', async () => {
  const device = new Device();
  const session = webSession(device, events());
  device.emit('ready');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(device.available, 0);
  assert.ok(device.unavailable >= 1);
  await session.close();
});

test('WhatsApp Web показывает «печатает» и включает онлайн на время ответа', async () => {
  const device = new Device();
  const session = webSession(device, events());
  await session.typing('48123456789');
  assert.equal(device.typingTo, '48123456789@c.us');
  assert.ok(device.available >= 1);
  await session.close();
});

test('После отправки сообщения WhatsApp снова уходит в оффлайн', async () => {
  const device = new Device();
  const session = webSession(device, events());
  await session.send('48123456789', 'Здравствуйте');
  assert.ok(device.unavailable >= 1);
  assert.equal(device.available, 0);
  await session.close();
});

test('Входящий LID остаётся адресом индикатора, даже когда номер известен',async()=>{
  const device=new Device();
  const calls=[];
  device.getContactLidAndPhone=async()=>[{pn:'48123456001@c.us'}];
  device.getChatById=async to=>({sendStateTyping:async()=>calls.push(to),clearState:async()=>calls.push('clear')});
  const incoming=Promise.withResolvers();
  const session=webSession(device,{...events(),receive:item=>incoming.resolve(item)});
  device.emit('message_create',{id:{id:'first'},type:'chat',from:'8822222222222@lid',body:'Привет'});
  const item=await incoming.promise;
  assert.equal(item.peer,'48123456001');
  const stop=await session.typing(item.peer,()=>true);
  assert.deepEqual(calls,['8822222222222@lid']);
  await stop();
  assert.equal(calls.at(-1),'clear');
  assert.equal(device.unavailable,1);
  await session.close();
});

test('При отмене и ошибке отправки онлайн снимается после последнего активного чата',async()=>{
  const device=new Device();
  const session=webSession(device,events());
  const stop=await session.typing('48123456011',()=>true);
  await session.typing('48123456012');
  await stop();
  assert.equal(device.unavailable,0);
  device.sendMessage=async()=>{throw Error('обрыв');};
  await assert.rejects(session.send('48123456012','Тест'),/подтверждения/);
  assert.equal(device.unavailable,1);
  await session.close();
});

test('Долгий ответ обновляет индикатор, перехват останавливает его',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  let allowed=true,shown=0;
  const device=new Device(), session=webSession(device,events());
  device.getChatById=async()=>({sendStateTyping:async()=>shown++});
  await session.typing('48123456001',()=>allowed);
  assert.equal(shown,1);
  const refresh=async()=>{ t.mock.timers.tick(4000); await new Promise(resolve=>setImmediate(resolve)); };
  await refresh(); await refresh();
  assert.equal(shown,3);
  allowed=false;
  await refresh(); await refresh();
  assert.equal(shown,3);
  assert.equal(device.unavailable,1);
  await session.close();
});
