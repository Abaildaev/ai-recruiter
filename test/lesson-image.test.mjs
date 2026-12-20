import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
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
  const model = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));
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
  const child = spawn(process.execPath, ['server.mjs'], { cwd, env, stdio: 'ignore' });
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
    const accepted = await api('accept', {}, { token, login, password: 'Temporary-fixture-973' });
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
  const { chatId } = await request('chatNew', {});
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

  await request('chatEdit', { id: chatId, archived: true });
  assert.equal((await api('teach',owner,{chatId,image:png})).status,400);
  assert.equal((await api(scoped,owner)).status,200);
});
