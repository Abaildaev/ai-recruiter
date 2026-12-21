// Отдельный профиль браузера, временная база и ответы без API. Запускается по запросу.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, copyFile, readdir, symlink, rm } from 'node:fs/promises';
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
  await mkdir(env.SELLER_DATA,{mode:0o700});
  await writeFile(join(env.SELLER_DATA,'secrets.json'),JSON.stringify({groq:'legacy-wrong-format'}),{mode:0o600});
  await writeFile(join(cwd,'no-network.mjs'),`
    import { setTimeout as wait } from 'node:timers/promises';
    let truncate=true;
    globalThis.fetch = async (url,opts) => {
      const target = new URL(url);
      if (!['api.deepseek.com','api.openuncensored.com'].includes(target.hostname)) throw new Error('Offline');
      if (target.pathname.endsWith('balance')) return Response.json({is_available:true,balance_infos:[]});
      if (!target.pathname.endsWith('/chat/completions')) throw new Error('Offline');
      await wait(950);
      const {messages,routing}=JSON.parse(opts.body);
      if (target.hostname==='api.openuncensored.com' && (routing?.strategy!=='cost' || routing.allow_fallbacks!==false)) throw new Error('Routing');
      const usage={completion_tokens:86,completion_tokens_details:{reasoning_tokens:28},prompt_tokens:12000,prompt_tokens_details:{cached_tokens:9000,created_cache_tokens:3000},cost:0.00125};
      if (messages.at(-2)?.content==='Проба повтора' && truncate) {
        truncate=false;
        return Response.json({usage,choices:[{finish_reason:'length',message:{content:''}}]});
      }
      const image=messages.some(m=>m.role==='user' && Array.isArray(m.content) &&
        m.content.some(p=>p.type==='image_url' && p.image_url.url.startsWith('data:image/png;base64,')));
      const content=JSON.stringify({reply:image?'Получен PNG':'Контрольный ответ',changes:[]});
      return Response.json({usage,choices:[{finish_reason:'stop',message:{role:'assistant',content}}]});
    };
  `);
  // Два выхода по двум анкетам. У одной предварительная оценка ИИ не положительная.
  // Сохраняем запрос на удаление в формате старой версии, затем открываем базу сервером.
  await promisify(execFile)(process.execPath,['--input-type=module','-e',`
    import {open,close,setMode,clients,leads,messages,questions,ERASURE_TASK} from './store.mjs';
    import {workId} from './business.mjs';
    import {setLead} from './core.mjs';
    await open({pauseNew:true});
    try {
      await setMode('hiring');
      for (const [peer,verdict] of [[50201,'yes'],[50202,'check']]) {
        const id=workId(4700,peer);
        await clients.ensure(id,{name:'Тестовый водитель '+peer});
        await clients.update(id,{business:{account:4700,peer,connection:'offline',lastIn:Date.now(),revoked:Date.now()},paused:true});
        await messages.receive(id,'Интересует работа');
        const info={model:'deepseek-v4.1-flash-1214-uncensored',effort:'high',usage:{calls:1,measured:1,cached:960,prompt:1200,priced:1,cost:0.00173}};
        const response=await messages.add(id,'assistant','Какой график вам удобен?',false,'',[],null,info);
        await messages.update(response.id,{failed:false});
        const lead=await leads.add({client:id,name:'Водитель',contact:'в чате',items:'Категория D',
          verdict,answers:[{id:1,label:'Категория',answer:'D',fits:verdict}],status:'form'});
        await setLead(lead.id,'paid','Сотрудник');
        if (peer===50201) await questions.add(id,ERASURE_TASK);
      }
    } finally { await close(); }
  `],{cwd,env});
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
  assert.match(await page.$eval('#brand',e=>e.textContent),/рекрут[её]р/iu);
  assert.ok(!(await page.title()).includes('Пример'));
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
  assert.equal(await page.$eval('#mic',e=>e.disabled),true);
  await page.goto(base+'/#setup/voice');
  await visible('#stepGroq form input');
  assert.equal(await page.$eval('#stepGroq',x=>{const b=x.getBoundingClientRect();return b.top>=0 && b.bottom<=innerHeight;}),true);
  await visible('#groqNeedsKey');
  assert.equal((await state()).hasGroq,false);
  assert.ok(!JSON.stringify(await state()).includes('legacy-wrong-format'));
  await page.type('#stepGroq input','gsk_'+'a'.repeat(27));
  await page.click('#stepGroq form button');
  await visible('#stepGroq [data-do=forgetGroqKey]');
  assert.equal(await page.$eval('#groqNeedsKey',e=>e.hidden),true);
  assert.match(await page.$eval('#groqStatus',e=>e.textContent),/первом голосовом/);
  assert.equal((await state()).model,first);
  assert.equal(await page.$eval('#stepGroq input',e=>e.value),'');
  await page.click('#nav [data-tab=teach]');
  await visible('#mic');
  assert.ok(await page.$eval('#mic',e=>!e.disabled && /Groq/.test(e.title)));
  await page.goto(base+'/#setup/voice');
  await visible('#stepGroq [data-do=forgetGroqKey]');
  await page.reload({waitUntil:'domcontentloaded'});
  await visible('#stepGroq [data-do=forgetGroqKey]');
  assert.equal(await page.$eval('#stepGroq',x=>{const b=x.getBoundingClientRect();return b.top>=0 && b.bottom<=innerHeight;}),true);
  await page.click('#stepGroq [data-do=forgetGroqKey]');
  await visible('#stepGroq input');
  assert.equal((await state()).hasGroq,false);
  await page.click('#nav [data-tab=teach]');
  await visible('#lesson');
  assert.equal(await page.$eval('#mic',e=>e.disabled),true);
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
  await page.type('#lesson','Проба повтора');
  await page.keyboard.press('Enter');
  await visible('#feed .retryLesson');
  assert.equal(await page.$eval('#feed .modelUsage summary',x=>x.innerText.trim().split(' · Вход')[0]),'Кэш 75% · $0,00125');
  await page.waitForFunction(()=>!document.querySelector('#feed .retryLesson').disabled);
  assert.equal(requested,1);
  await page.type('#lesson','Новый черновик');
  await page.$eval('#feed .retryLesson',b=>{b.click();b.click();});
  await visible('#answering');
  await page.waitForFunction(()=>document.querySelector('#answering').hidden && !document.querySelector('#feed .retryLesson'));
  assert.equal(requested,2);
  assert.equal(await page.$eval('#openuncensoredUsage',x=>x.textContent.split(' · Вход')[0]),'В этой CRM · Кэш 75% · $0,0025');
  assert.match(await page.$eval('#lessonUsage summary',x=>x.textContent),/За чат · Кэш 75% · \$0,0025 · Вход 24.000 · Ответ 172/);
  assert.match(await page.$eval('#lessonUsage div',x=>x.textContent),/рассуждения — 56/);
  await page.click('#feed .modelUsage summary');
  assert.match(await page.$eval('#feed .modelUsage[open]',x=>x.innerText),/входных токенов/);
  assert.equal(await page.$eval('#lesson',x=>x.value),'Новый черновик');
  assert.equal(await page.$$eval('#feed .msg.mine',xs=>xs.filter(x=>x.innerText.includes('Проба повтора')).length),1);
  await page.$eval('#lesson',el=>{el.value='';el.dispatchEvent(new Event('input',{bubbles:true}));});
  requested=0;
  await page.type('#lesson','Прочитай снимок');
  assert.ok(await pastePhoto());
  await visible('#photoPreview');
  assert.equal(await page.$eval('#lesson',x=>x.value),'Прочитай снимок');
  await page.keyboard.press('Enter');
  await visible('#feed .pendingPhoto');
  // Картинка доступна в момент записи вопроса. Ответ может прийти
  // несколькими обновлениями позже на медленном сервере.
  await page.waitForFunction(()=>document.querySelector('#feed .lessonPhoto img')?.naturalWidth===72 &&
    document.querySelector('#answering').hidden && document.querySelector('#feed').innerText.includes('Получен PNG'));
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
  assert.match(await page.$eval('#lessonUsage summary',x=>x.textContent),/пока нет данных/);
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
  assert.equal(await page.$eval('#test .modelUsage summary',x=>x.innerText.trim().split(' · Вход')[0]),'Кэш 75% · $0,00125');
  assert.match(await page.$eval('#testUsage summary',x=>x.textContent),/За чат · Кэш 75% · \$0,00125 .*Ответ 86/);
  await page.setViewport({width:1366,height:870});
  await page.click('#nav [data-tab=overview]');
  await visible('#path .stages');
  const stages=await page.$$eval('#path .stages > div',cells=>cells.map(c=>c.textContent));
  assert.equal(stages.length,4);
  assert.match(stages[2],/50% от анкет/);
  assert.match(stages[3],/100% от анкет/);
  assert.ok(!stages.some(s=>s.includes('200%')));
  await page.click('#todayTasks button:first-child');
  await visible('#people button');
  await page.click('#people button');
  await visible('#person .head .waits button');
  assert.equal(await page.$eval('#person .modelUsage summary',x=>x.innerText.trim()),'Кэш 80% · $0,00173');
  assert.match(await page.$eval('#person .chatUsage summary',x=>x.textContent),/За чат · Кэш 80% · \$0,00173/);
  assert.match(await page.$eval('#person .head .waits',x=>x.textContent),/удалить персональные данные/);
  assert.equal((await state()).badges.waiting,1);
  await page.setViewport({width:360,height:680});
  await wait(160);
  assert.ok(await page.$eval('#person .head .waits button',x=>{
    const rect=x.getBoundingClientRect();
    return rect.left>=0 && rect.right<=innerWidth+1 && rect.bottom<innerHeight && rect.width>40;
  }));
  page.once('dialog',d=>d.dismiss());
  await page.click('#person .head .waits button');
  assert.equal((await state()).badges.waiting,1);
  page.once('dialog',d=>d.accept());
  await page.click('#person .head .waits button');
  await page.waitForSelector('#person .head .waits',{hidden:true});
  const updated=await state();
  assert.equal(updated.badges.waiting,0);
  assert.equal(updated.badges.clients,2,'Закрытие задачи не должно удалять карточку автоматически');
  await page.setViewport({width:1366,height:872});
  await page.goto(base+'/#follow');
  await visible('#wishExamples button');
  const countBefore=requested;
  assert.equal(await page.$$eval('#wishExamples button',xs=>xs.length),5);
  assert.match(await page.$eval('#wishPlan',x=>x.textContent),/2 ч, 8 ч, 20 ч|План выключен/);
  await page.click('#wishExamples button');
  await page.keyboard.down('Alt');
  await page.keyboard.press('Digit2');
  await page.keyboard.up('Alt');
  assert.match(await page.$eval('#followAsk',x=>x.value),/координатора\.\nНе предлагай созвон дважды/);
  await page.click('#wishUndo');
  assert.doesNotMatch(await page.$eval('#followAsk',x=>x.value),/созвон/);
  await page.keyboard.down('Control');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Control');
  await page.waitForFunction(()=>document.querySelector('#wishes').innerText.includes('координатора'));
  assert.equal(requested,countBefore);
  const rules=(await state()).rules.filter(r=>r.kind==='follow' && r.text.includes('координатора'));
  assert.equal(rules.length,1);
  assert.equal(await page.$eval('#followAsk',x=>x.value),'');
  await page.click('#wishExamples button');
  await page.click('#wishSave');
  assert.match(await page.$eval('#wishStatus',e=>e.textContent),/уже сохранено/);
  for (const width of [1366,768,390,320]) {
    await page.setViewport({width,height:785});
    await wait(80);
    assert.ok(await page.$eval('.wishPanel',x=>x.scrollWidth<=x.clientWidth+1 && x.getBoundingClientRect().right<=innerWidth+1),'Пожелания '+width);
  }
  await page.click('#wishHours');
  await visible('#stepSchedule');
  assert.deepEqual(errors,[]);
  console.log('OK · вход, первый ключ, отмена, выбор модели, вставка PNG, чаты, рассуждения, задержка, повторный Enter, черновики, сбой сети, 8 размеров экрана, тест кандидата, воронка и обработка запроса на удаление.');
} finally {
  if (browser) await browser.close();
  if (child) { child.kill('SIGTERM'); await closed; }
  await rm(cwd,{recursive:true,force:true});
}
