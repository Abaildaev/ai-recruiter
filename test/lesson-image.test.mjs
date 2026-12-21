import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { writeFile, copyFile, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { clipboardPhoto } from '../web/materials.mjs';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const userPhotos = call => call.messages.filter(m => m.role === 'user' && Array.isArray(m.content)).map(m => m.content);

test('Вставка берёт картинку из items или files и пропускает обычный текст', () => {
  const file = new File(['fixture'], 'clip.png', { type: 'image/png' });
  const text = { kind: 'string', type: 'text/plain' };
  const picture = { kind: 'file', type: file.type, getAsFile: () => file };
  assert.equal(clipboardPhoto({ items: [text, picture] }), file);
  assert.equal(clipboardPhoto({ files: [file] }), file);
  assert.equal(clipboardPhoto({ items: [text] }), undefined);
  assert.equal(clipboardPhoto(null), undefined);
});

test('Фото в обучении передаётся модели вместе с вопросом и доступно только в своём чате', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const cwd = await mkdtemp(join(tmpdir(), 'crm-photo-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const name of await readdir(root)) if (name.endsWith('.mjs')) await copyFile(join(root,name),join(cwd,name));
  for (const dir of ['web','node_modules']) await symlink(join(root,dir),join(cwd,dir));

  const calls = [];
  let truncate=0;
  const model = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    const direct=body.model==='deepseek-flash';
    const key=direct?'offline-fixture':'ou-offline-fixture';
    if (req.url!==(direct?'/chat/completions':'/v1/chat/completions') || req.headers.authorization!=='Bearer '+key) {
      res.writeHead(401);
      return res.end();
    }
    if (truncate>0) {
      truncate--;
      // Даже валидную часть оборванного ответа нельзя выдавать за готовое предложение.
      const content=JSON.stringify({changes:[{op:'add',text:'Неверная запись'}],reply:'Обрыв'});
      return res.end(JSON.stringify({choices:[{finish_reason:'length',message:{content}}]}));
    }
    if (body.messages.at(-2)?.content?.startsWith?.('Длинный текст')) {
      const content=JSON.stringify({changes:[],reply:'Ответ '.repeat(790)+'Конец ответа.'});
      return res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content}}]}));
    }
    const reply = { reply: 'На фото видна точка.', changes: [{ op: 'delete', id: 1 }] };
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  }).listen(0,'127.0.0.1');
  await once(model, 'listening');
  t.after(() => model.close());
  const sock = createServer().listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port, base = 'http://127.0.0.1:' + port;
  await new Promise(resolve => sock.close(resolve));
  const env = { HOME: cwd, PORT: String(port), SELLER_DATA: join(cwd, 'data'), DEEPSEEK_API_KEY: 'offline-fixture',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port };
  // Запросы моделей и распознавания замыкаются на стенде. Сеть отключена.
  await writeFile(join(cwd,'offline.mjs'),[
    'const send=globalThis.fetch;',
    'globalThis.fetch=(url,init)=>{',
    "  if (url==='https://api.groq.com/openai/v1/audio/transcriptions' && init.headers.Authorization==='Bearer gsk_'+'v'.repeat(28) && init.body.get('file').name==='voice.wav') return Response.json({text:'Распознано без сети',duration:2});",
    "  const local=String(url).replace('https://api.openuncensored.com/',process.env.DEEPSEEK_BASE_URL+'/');",
    "  if (!local.startsWith(process.env.DEEPSEEK_BASE_URL+'/')) throw Error('Нет сети');",
    '  return send(local,init);',
    '};',
  ].join('\n'));
  const child = spawn(process.execPath, ['--import','./offline.mjs','server.mjs'], { cwd, env, stdio: 'ignore' });
  const closed = once(child, 'close');
  t.after(async () => { child.kill('SIGTERM'); await closed; });
  const api = (action, auth = {}, data) => fetch(base + '/api/' + action, {
    headers: { Origin: base, 'Content-Type':'application/json', ...auth },
    method: data ? 'POST' : 'GET', body: JSON.stringify(data),
  });
  for (let i = 0; i < 150; i++) {
    if (await api('state').then(r => r.status, () => 0) === 401) break;
    await wait(100);
  }
  const accept = async (url, login) => {
    const token = new URLSearchParams(new URL(url.trim()).hash.slice(1)).get('invite');
    const accepted = await api('accept', {}, { token, login, password: randomBytes(18).toString('hex') });
    assert.equal(accepted.status, 200);
    return { Cookie: accepted.headers.get('set-cookie').split(';')[0] };
  };
  const start = await promisify(execFile)(process.execPath, ['cli.mjs','start-link'], { cwd, env });
  const owner = await accept(start.stdout,'owner1');
  const cli = { 'x-seller-key': (await readFile(join(env.SELLER_DATA, 'cli.key'), 'utf8')).trim() };
  const request = async (action, body) => {
    const reply = await api(action, owner, body);
    const result = await reply.json();
    assert.equal(reply.status, 200, result.error);
    return result;
  };
  const other = await accept((await request('invite', { name: 'Второй', role: 'owner' })).result, 'owner2');
  const manager = await accept((await request('invite', { name: 'Менеджер', role: 'manager' })).result, 'staff3');
  const initial = await api('state', owner);
  const tag = initial.headers.get('etag');
  assert.equal(initial.status, 200);
  assert.ok(tag);
  assert.equal((await initial.json()).shop,'');
  const conditional = { 'If-None-Match': tag };
  const same = await api('state', {...owner, ...conditional});
  assert.equal(same.status, 304);
  assert.equal(same.headers.get('cache-control'), 'no-store');
  assert.equal(await same.text(), '');
  assert.equal((await api('state', conditional)).status, 401);
  const limited = await api('state', {...manager, ...conditional});
  assert.equal(limited.status, 200);
  assert.equal((await limited.json()).me.role, 'manager');
  const { chatId } = await request('chatNew', {});
  const changed = await api('state', {...owner, ...conditional});
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), tag);
  assert.ok((await changed.json()).chats.some(c=>c.id===chatId));
  const skin = await fetch(base+'/workspace.css');
  assert.equal(skin.status, 200);
  assert.match(skin.headers.get('content-type'), /^text\/css/);
  assert.ok((await skin.text()).includes('#teachForm'));
  const teach = data => request('teach', { chatId, ...data });
  for (const image of ['https://invalid.example/photo', 'data:image/svg+xml;base64,QQ==', png.replace('png','jpeg'), png+'!']) {
    assert.equal((await api('teach', owner, { chatId, text: 'Да', image })).status, 400);
  }
  assert.equal((await api('teach', cli, { image: png })).status, 400);
  assert.equal((await api('teach', manager, { image: png })).status, 403);
  assert.equal(calls.length, 0);

  const text = 'Что видно на снимке?';
  const result = await teach({ text, image: png });
  assert.equal(calls.length, 1);
  assert.deepEqual(userPhotos(calls[0]), [[{ type:'text', text }, { type:'image_url', image_url: { url: png } }]]);
  assert.ok(!JSON.stringify(result).includes(png));
  const [sent, answer] = result.feed;
  assert.equal(sent.text, text);
  assert.ok(sent.has_image && sent.material);
  assert.equal(answer.text, 'На фото видна точка.');
  assert.ok(!answer.proposal);
  const url = 'lesson-image?m=' + sent.id;
  const scoped = url + '&chat=' + chatId;
  assert.equal((await api(scoped)).status, 401);
  for (const user of [manager,cli]) assert.equal((await api(scoped,user)).status, 403);
  assert.equal((await api(scoped,other)).status, 400);
  assert.equal((await api(url,owner)).status, 404);
  const photo = await api(scoped,owner);
  assert.equal(photo.headers.get('content-type'),'image/png');
  assert.equal(photo.headers.get('cache-control'),'no-store');
  assert.equal(Buffer.from(await photo.arrayBuffer()).toString('base64'),png.split(',')[1]);
  const history = await request('history',{ chatId, before: answer.id, partial: true });
  assert.ok(history.result[0].has_image && !JSON.stringify(history).includes(png));

  const bare = await teach({ image: png });
  assert.equal(bare.feed.at(-2).text, '');
  assert.equal(userPhotos(calls.at(-1)).length, 1);
  await request('teach', { text:'Отдельный разговор' });
  assert.deepEqual(userPhotos(calls.at(-1)), []);
  await teach({ text:'А какого она цвета?' });
  assert.equal(userPhotos(calls.at(-1))[0][1].image_url.url, png);
  await teach({ text:'Продолжим' });
  assert.deepEqual(userPhotos(calls.at(-1)), []);

  await t.test('Владелец видит пять моделей, каждый ключ идёт только своему сервису',async()=>{
    assert.equal(result.models.length,5);
    const model='kimi-k3.1-pro-uncensored';
    assert.equal((await api('openKey',manager,{key:'ou-offline-fixture'})).status,403);
    assert.equal((await api('openKey',cli,{key:'ou-offline-fixture'})).status,403);
    assert.equal((await api('openKey',owner,{key:'sk-offline-fixture'})).status,400);
    assert.equal((await api('modelSettings',owner,{model,effort:'high'})).status,400);
    const prior=calls.length;
    for (const data of [{model:'other'},{model,effort:'unsafe'},{model,effort:'off'},{model}]) {
      assert.equal((await api('teach',owner,{chatId,text:'Вопрос',...data})).status,400);
    }
    const settings=await request('openKey',{key:'ou-offline-fixture'});
    const speech='gsk_'+'v'.repeat(28);
    const wav=auth=>fetch(base+'/api/material?model='+encodeURIComponent(settings.models[0].id),{
      method:'POST',headers:{Origin:base,'Content-Type':'audio/wav',...auth},body:Buffer.from('RIFF1234WAVE')
    });
    for (const role of [cli,manager]) {
      assert.equal((await api('groqKey',role,{key:speech})).status,403);
      assert.equal((await api('forgetGroqKey',role,{})).status,403);
      assert.equal((await wav(role)).status,403);
    }
    assert.equal((await api('key',owner,{key:speech})).status,400);
    for (const key of ['ou-incorrect-provider','gsk_short',speech+'\nmalformed',null]) {
      assert.equal((await api('groqKey',owner,{key})).status,400);
    }
    assert.equal((await wav(owner)).status,400);
    const enabled=await request('groqKey',{key:speech});
    assert.equal(enabled.hasGroq,true);
    assert.equal(enabled.model,settings.model);
    assert.equal(enabled.models.length,5);
    assert.ok(!JSON.stringify(enabled).includes(speech));
    assert.equal((await (await wav(owner)).json()).text,'Распознано без сети');
    assert.match((await request('state')).groqStatus,/успешно/);
    assert.equal((await request('forgetGroqKey',{})).hasGroq,false);
    assert.equal((await wav(owner)).status,400);
    assert.ok(!(await readFile(join(env.SELLER_DATA,'secrets.json'),'utf8')).includes(speech));
    assert.ok(!JSON.stringify(settings).includes('offline-fixture'));
    assert.equal((await api('teach',owner,{chatId,model,image:png})).status,400);
    assert.equal(calls.length,prior);
    for (const [i,m] of settings.models.entries()) {
      const effort=['low','high','max','auto','max'][i];
      const turn='test-turn-'+i;
      const data=await teach({text:'Помоги разобрать условия',model:m.id,effort,turn,...(i===0?{image:png}:{})});
      const body=calls.at(-1);
      assert.equal(body.model,m.id);
      assert.match(body.messages.at(-1).content,/Сейчас/);
      assert.equal(body.messages.at(-2).role,'user');
      assert.deepEqual(body.routing,m.provider==='deepseek' ? undefined : {strategy:'cost',allow_fallbacks:false});
      assert.equal(body.reasoning_effort,effort==='auto'?undefined:effort);
      assert.equal(body.thinking?.type,m.provider==='deepseek'?'enabled':undefined);
      assert.equal(userPhotos(body).length,i===0?1:0);
      assert.equal(data.model,'deepseek-flash');
      assert.deepEqual(data.feed.at(-1).inference,{model:m.id,effort,turn});
      assert.deepEqual(data.feed.at(-2).inference,{turn});
      assert.ok(!JSON.stringify(data).includes('offline-fixture'));
    }
    await request('modelSettings',{model,effort:'low'});
    const parallel=await Promise.all([teach({text:'Первый вопрос'}),request('teach',{text:'Второй вопрос',model:'deepseek-flash',effort:'off'})]);
    assert.equal(parallel[0].feed.at(-1).inference.model,model);
    assert.equal(parallel[1].feed.at(-1).inference.model,'deepseek-flash');
    await request('openKey',{key:'ou-different-fixture'});
    const n=calls.length;
    const failed=await teach({text:'Проверить ключ'});
    assert.equal(calls.length,n+1);
    assert.equal(calls.at(-1).model,model);
    assert.match(failed.feed.at(-1).text,/OpenUncensored/);
    assert.equal(failed.feed.at(-1).inference.model,undefined);
    await request('modelSettings',{model:'deepseek-flash',effort:'auto'});
    await request('forgetOpenKey',{});
  });
  await t.test('Два обрыва и повтор в своём чате не дублируют текст, запрос и записи',async()=>{
    await request('openKey',{key:'ou-offline-fixture'});
    const text='Длинный текст '.padEnd(19461,'я'), turn='long-lesson-01';
    const params={turn,model:'deepseek-v4.1-flash-1214-uncensored',effort:'high'};
    truncate=2;
    const start=calls.length, first=await teach({...params,text});
    const failed=first.feed.at(-1);
    assert.equal(failed.retryable,true);
    assert.equal(failed.proposal,null);
    assert.deepEqual(failed.inference,{...params,error:'length'});
    assert.equal(calls.at(-1).max_tokens,65536);
    const again={...params,retry:failed.id,chatId};
    for (const attempt of [{chatId:'main'},{turn:'another-turn'},{text:'подмена'},{material:true},{retry:1.25}])
      assert.equal((await api('teach',owner,{...again,...attempt})).status,400);
    assert.equal((await api('teach',other,again)).status,400);
    assert.equal((await api('teach',manager,again)).status,403);
    assert.equal(calls.length,start+1);
    const second=await teach(again);
    assert.equal(second.feed.at(-1).retryable,true);
    assert.equal(second.feed.at(-2).retryable,undefined);
    const final={...again,retry:second.feed.at(-1).id,effort:'max'};
    const replies=await Promise.all([api('teach',owner,final),api('teach',owner,final)]);
    assert.deepEqual(replies.map(r=>r.status).sort(),[200,400]);
    const ok=await replies.find(r=>r.ok).json();
    assert.equal(calls.length,start+3);
    assert.equal(calls.at(-1).max_tokens,131072);
    assert.equal(calls.at(-1).messages.filter(m=>m.content===text).length,1);
    assert.ok(!JSON.stringify(calls.at(-1).messages).includes('исчерпал лимит'));
    assert.equal(ok.feed.filter(m=>m.text===text).length,1);
    assert.equal(ok.feed.at(-1).inference.effort,'max');
    assert.ok(ok.feed.at(-1).text.length>4000 && ok.feed.at(-1).text.endsWith('Конец ответа.'));
    assert.ok(!ok.feed.some(m=>m.retryable));
    assert.ok(!ok.rules.some(m=>m.text==='Неверная запись'));
    assert.equal((await api('teach',owner,final)).status,400);
    assert.equal(calls.length,start+3);
    await request('forgetOpenKey',{});
  });
  await request('chatEdit', { id: chatId, archived: true });
  assert.equal((await api('teach',owner,{chatId,image:png})).status,400);
  assert.equal((await api(scoped,owner)).status,200);
});
