import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

test('HTTPS по IPv4 ограничен выбранным адресом и сохраняет защищённый вход', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const cwd = await mkdtemp(join(tmpdir(), 'crm-public-site-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // Только код и пустая временная БД. Рабочий .env не копируется.
  for (const f of await readdir(root)) {
    if (f.endsWith('.mjs')) await copyFile(join(root, f), join(cwd, f));
  }
  for (const f of ['web', 'node_modules']) await symlink(join(root, f), join(cwd, f));
  const sock = createServer().listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  await new Promise(resolve => sock.close(resolve));
  const env = { HOME: cwd, PORT: String(port), SELLER_DATA: join(cwd, 'data') };
  const child = spawn(process.execPath, ['server.mjs'], { cwd, env, stdio: 'ignore' });
  const closed = once(child, 'close');
  t.after(async () => { child.kill('SIGTERM'); await closed; });
  const cli = async (...args) => (await promisify(execFile)(process.execPath, ['cli.mjs', ...args], { cwd, env })).stdout.trim();
  const ip = '192.0.2.19';
  const access = (host, path = '/', body, origin = 'https://' + host) => new Promise((resolve, reject) => {
    const headers = { Host: host, Origin: origin, 'Content-Type': 'application/json' };
    const req = request({ hostname: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', headers }, res => {
      res.resume();
      resolve(res);
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  for (let n = 0; n < 150; n++) {
    const res = await access('127.0.0.1:' + port, '/api/state').catch(() => null);
    if (res?.statusCode === 401) break;
    await wait(100);
  }
  assert.equal((await access(ip)).statusCode, 403);
  await cli('domain', 'crm.example.org');
  assert.equal((await access('crm.example.org')).statusCode, 200);
  await cli('domain', 'https://' + ip + '/');
  for (const bad of ['192.0.2.333', '192.0.2.019', ip + ':8770']) {
    await assert.rejects(cli('domain', bad));
  }
  assert.equal((await access(ip)).statusCode, 200);
  assert.equal((await access('crm.example.org')).statusCode, 403);
  assert.equal((await access(ip, '/api/state')).statusCode, 401);
  const link = new URL(await cli('start-link'));
  assert.equal(link.origin, 'https://' + ip);
  const token = new URLSearchParams(link.hash.slice(1)).get('invite');
  const form = { token, login: 'owner-test', password: 'Fixture-only-23089' };
  assert.equal((await access(ip, '/api/accept', form, 'http://' + ip)).statusCode, 403);
  const accepted = await access(ip, '/api/accept', form);
  assert.equal(accepted.statusCode, 200);
  assert.match(accepted.headers['set-cookie'][0], /; Secure/);
});
