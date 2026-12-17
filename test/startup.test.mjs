import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('Одна база на два порта. Повтор подключения, отказ дублю и восстановление после аварии',async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const cwd=await mkdtemp(join(tmpdir(),'crm-startup-'));
  const data=join(cwd,'data'), children=[];
  async function start(extra={}) {
    const socket=createServer().listen(0,'127.0.0.1');
    await once(socket,'listening');
    const port=socket.address().port;
    await new Promise(resolve=>socket.close(resolve));
    const child=spawn(process.execPath,['--import','./counter.mjs','server.mjs'],{
      cwd,env:{HOME:cwd,PORT:String(port),SELLER_DATA:data,...extra},stdio:['ignore','pipe','pipe']
    });
    const app={child,closed:once(child,'close'),log:'',url:'http://127.0.0.1:'+port+'/api/state'};
    children.push(app);
    for (const stream of [child.stdout,child.stderr]) stream.setEncoding('utf8').on('data',part=>{app.log+=part;});
    return app;
  }
  async function until(app,condition) {
    const deadline=Date.now()+60000;
    while (Date.now()<deadline) {
      if (await condition()) return;
      if (app.child.exitCode!==null || app.child.signalCode) break;
      await wait(100);
    }
    assert.fail(app.log || 'Нет ответа сервера.');
  }
  const status=app=>fetch(app.url,{signal:AbortSignal.timeout(1500)}).then(r=>r.status,()=>0);
  try {
    // Копируем только код. Нельзя загружать .env рабочей CRM.
    for (const f of await readdir(root)) if (f.endsWith('.mjs')) await copyFile(join(root,f),join(cwd,f));
    for (const f of ['web','node_modules']) await symlink(join(root,f),join(cwd,f));
    await writeFile(join(cwd,'counter.mjs'),`
      import { PGlite } from '@electric-sql/pglite';
      const create=PGlite.create.bind(PGlite);
      PGlite.create=(path,...args)=>{
        if(path===process.env.SELLER_DATA+'/db') console.log('open-local');
        return create(path,...args);
      };
    `);
    const first=await start({DATABASE_URL:'invalid-local-fixture'});
    await until(first,()=>first.log.split('база:').length>=3);
    assert.equal(first.log.match(/open-local/g)?.length,1);
    assert.equal(await status(first),503);
    const other=await start();
    await until(other,()=>other.child.exitCode!==null);
    await other.closed;
    assert.notEqual(other.child.exitCode,0);
    assert.match(other.log,/Второй сервер не запущен/);
    assert.doesNotMatch(other.log,/open-local/);

    first.child.kill('SIGKILL');
    await first.closed;
    const next=await start();
    await until(next,async()=>await status(next)===401);
    next.child.kill('SIGTERM');
    assert.equal((await next.closed)[0],0);
    assert.equal((await readdir(data)).some(f=>f.startsWith('.server')),false);
  } finally {
    for (const {child,closed} of children) {
      if (child.exitCode===null && !child.signalCode) child.kill('SIGKILL');
      await closed;
    }
    await rm(cwd,{recursive:true,force:true});
  }
});
