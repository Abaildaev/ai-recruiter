// Отдельный профиль браузера, временная база и ответы без API. Запускается по запросу.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, copyFile, readdir, symlink, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const executablePath = [process.env.WHATSAPP_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome-stable','/usr/bin/google-chrome','/usr/bin/chromium'].find(x=>x && existsSync(x));
assert.ok(executablePath,'Укажите WHATSAPP_CHROME_PATH для теста.');
const root=fileURLToPath(new URL('../',import.meta.url));
const cwd=await mkdtemp(join(tmpdir(),'crm-browser-'));
let child, closed, browser;
try {
  for (const name of await readdir(root)) if (name.endsWith('.mjs')) await copyFile(join(root,name),join(cwd,name));
  for (const name of ['web','node_modules']) await symlink(join(root,name),join(cwd,name));
  const sock=createServer().listen(0,'127.0.0.1');
  await once(sock,'listening');
  const port=sock.address().port, base='http://127.0.0.1:'+port;
  await new Promise(resolve=>sock.close(resolve));
  const env={HOME:cwd,PORT:String(port),SELLER_DATA:join(cwd,'data')};
  await writeFile(join(cwd,'no-network.mjs'),`
    import { setTimeout as wait } from 'node:timers/promises';
    globalThis.fetch = async (url,opts) => {
      const target = new URL(url);
      if (!['api.deepseek.com','api.openuncensored.com'].includes(target.hostname)) throw new Error('Offline');
      if (target.pathname.endsWith('balance')) return Response.json({is_available:true,balance_infos:[]});
      if (!target.pathname.endsWith('/chat/completions')) throw new Error('Offline');
      await wait(950);
      const messages=JSON.parse(opts.body).messages;
      const image=messages.some(m=>m.role==='user' && Array.isArray(m.content) &&
        m.content.some(p=>p.type==='image_url' && p.image_url.url.startsWith('data:image/png;base64,')));
      const content=JSON.stringify({reply:image?'Получен PNG':'Контрольный ответ',changes:[]});
      return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content}}]});
    };
  `);
  child=spawn(process.execPath,['--import','./no-network.mjs','server.mjs'],{cwd,env,stdio:'ignore'});
  closed=once(child,'close');
  for (let i=0;i<200;i++) {
    if (await fetch(base+'/api/state').then(r=>r.status===401,()=>false)) break;
    await wait(100);
  }
  const { stdout }=await promisify(execFile)(process.execPath,['cli.mjs','start-link'],{cwd,env});
  const token = new URLSearchParams(new URL(stdout.trim()).hash.slice(1)).get('invite');
  const login='owner.fixture', password=randomBytes(18).toString('hex');
  const post=(name,body,cookie='')=>fetch(base+'/api/'+name,{method:'POST',headers:{origin:base,'content-type':'application/json',cookie},body:JSON.stringify(body)});
  const reg=await post('accept',{token,login,password});
  assert.equal(reg.status,200);
  const ownerCookie=reg.headers.get('set-cookie').split(';')[0];
  const state=async()=>(await fetch(base+'/api/state',{headers:{cookie:ownerCookie}})).json();
  browser=await puppeteer.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-sync','--no-first-run']});
  const page=await browser.newPage(), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:1366,height:890});
  page.setDefaultTimeout(12000);
  let requested=0, block=false;
  await page.setRequestInterception(true);
  page.on('request', r=>{
    if (r.url()===base+'/api/teach') {
      requested++;
      if (block) return r.abort('failed');
    }
    if (r.url().startsWith(base+'/') || /^(data|blob|about):/.test(r.url())) return r.continue();
    return r.abort();
  });
  await page.goto(base+'/#teach');
  const visible=selector=>page.waitForSelector(selector,{visible:true});
  await visible('#login');
  await page.type('#login',login);
  await page.type('#password',password);
  await page.click('#gateSend');
  await visible('#feed .starterActions button');
  assert.deepEqual(await page.$$eval('#feed .starterActions button',xs=>xs.map(x=>x.innerText)),['OpenUncensored','DeepSeek']);
  await page.click('#feed .starterActions button:last-child');
  await visible('#stepKey input');
  assert.equal(await page.evaluate(()=>document.activeElement.closest('.step')?.id),'stepKey');
  await page.click('#nav [data-tab=teach]');
  await page.click('#feed .starterActions button:first-child');
  await visible('#stepOpen input');
  assert.equal(await page.evaluate(()=>document.activeElement.closest('.step')?.id),'stepOpen');
  await page.type('#stepOpen input','ou-offline-fixture');
  await page.click('#stepOpen form button');
  const first='deepseek-v4.1-flash-1214-uncensored';
  await page.waitForFunction(id=>document.querySelector('#workModel').value===id && document.getElementById('workHint').textContent.includes('нажмите'),{},first);
  assert.equal((await state()).hasKey,false,'Сохранение ключа не должно переключать провайдера');
  page.once('dialog',d=>d.dismiss());
  await page.click('#modelSettings button');
  await page.waitForFunction(()=>!document.querySelector('#modelSettings button').disabled);
  assert.equal((await state()).model,'deepseek-flash');
  page.once('dialog',d=>d.accept());
  await page.click('#modelSettings button');
  await page.waitForFunction(()=>document.querySelector('#modelSettings button').textContent==='Сохранено');
  assert.equal((await state()).model,first);
  await page.click('#nav [data-tab=teach]');
  await visible('#lesson');
  assert.equal(await page.$eval('#lessonModel',x=>x.value),first);
  assert.equal(await page.$$eval('#lessonModel option',xs=>xs.length),5);
  // В некоторых приложениях буфер содержит и снимок, и текст. Передаём браузеру оба.
  const pastePhoto=()=>page.$eval('#lesson',async field=>{
    const canvas=document.createElement('canvas');
    canvas.width=72;
    canvas.height=40;
    canvas.getContext('2d').fillText('123',6,24);
    const file=new File([await new Promise(resolve=>canvas.toBlob(resolve))],'Буфер.png',{type:'image/png'});
    const data=new DataTransfer();
    data.setData('text/plain','Ненужная подпись из буфера');
    data.items.add(file);
    return !field.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true}));
  });
  await page.type('#lesson','Прочитай снимок');
  assert.ok(await pastePhoto());
  await visible('#photoPreview');
  assert.equal(await page.$eval('#lesson',x=>x.value),'Прочитай снимок');
  await page.keyboard.press('Enter');
  await visible('#feed .pendingPhoto');
  await page.waitForFunction(()=>document.querySelector('#feed .lessonPhoto img')?.naturalWidth===72);
  assert.ok(await page.$eval('#feed',x=>x.innerText.includes('Получен PNG') && !x.innerText.includes('Ненужная подпись')));
  assert.equal(requested,1);
  requested=0;
  await page.select('#lessonModel','kimi-k3.1-pro-uncensored');
  assert.ok(await pastePhoto());
  await visible('#mediaMessage');
  assert.match(await page.$eval('#mediaMessage',x=>x.textContent),/Для фото выберите DeepSeek/);
  assert.equal(await page.$eval('#photoPreview',x=>x.hidden),true);
  await page.click('#cancelMedia');
  await page.select('#lessonEffort','high');
  await page.type('#lesson','Вопрос о графике');
  await page.keyboard.press('Enter');
  await visible('#answering');
  assert.ok(await page.$eval('#feed',x=>x.innerText.includes('Вопрос о графике')));
  await page.type('#lesson','Черновик');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#answering').hidden);
  assert.equal(requested,1);
  assert.equal(await page.$eval('#lesson',x=>x.value),'Черновик');
  assert.match(await page.$$eval('#feed .modelCaption',xs=>xs.at(-1).textContent),/Kimi.*высокий/);
  assert.equal(await page.$eval('#feed',x=>x.innerText.split('Вопрос о графике').length-1),1);
  // Чужой чат не должен получить наш черновик.
  await page.click('#newThread');
  await page.waitForFunction(()=>!location.hash.endsWith('/main') && document.getElementById('lesson').value==='');
  await page.goBack();
  await page.waitForFunction(()=>document.getElementById('lesson').value==='Черновик');
  block=true;
  await page.click('#sendLesson');
  await visible('#error');
  await page.waitForFunction(()=>document.querySelector('#answering').hidden);
  assert.equal(await page.$eval('#lesson',x=>x.value),'Черновик');
  block=false;
  for (const width of [1440,1100,960,820,430,390,360,320]) {
    await page.setViewport({width,height:width<450?660:850});
    await wait(100);
    const fail=await page.evaluate(()=>{
      const targets=['#teachForm','#lessonModel','#lessonEffort','#sendLesson','.studioTop [data-view=try]'];
      return targets.filter(sel=>{
        const node=document.querySelector(sel),b=node.getBoundingClientRect();
        return b.width<15 || b.left<0 || b.right>innerWidth+1 || b.bottom>innerHeight+1;
      });
    });
    assert.deepEqual(fail,[],'Не поместилось при ширине '+width+' — '+fail.join(', '));
  }
  await page.click('#openThreads');
  await visible('#threadDrawer #threadSearch');
  await page.click('#threadClose');
  await page.click('button[data-view=try]');
  await page.type('#client','Проверка кандидата');
  await page.keyboard.press('Enter');
  await visible('#testWaiting');
  assert.match(await page.$eval('#test',x=>x.textContent),/Проверка кандидата/);
  await page.waitForFunction(()=>document.querySelector('#testWaiting').hidden);
  assert.equal(await page.$eval('#test',x=>x.innerText.split('Проверка кандидата').length-1),1);
  assert.deepEqual(errors,[]);
  console.log('OK · вход, первый ключ, отмена, выбор модели, вставка PNG, чаты, рассуждения, задержка, повторный Enter, черновики, сбой сети, 8 размеров экрана и тест кандидата.');
} finally {
  if (browser) await browser.close();
  if (child) { child.kill('SIGTERM'); await closed; }
  await rm(cwd,{recursive:true,force:true});
}
