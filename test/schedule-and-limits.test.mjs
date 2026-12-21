import test from 'node:test';
import assert from 'node:assert/strict';
import { zoneChoices } from '../web/schedule.mjs';
import { usageSummary } from '../web/model-controls.mjs';
import { addUsage, completionBudget, reasoning, selectModel } from '../models.mjs';
import { daytimeAt } from '../followups.mjs';

test('Кэш и стоимость берутся из ответа API. Создание кэша не считается чтением',()=>{
  const u=addUsage({},{
    cost:0.00383724,prompt_tokens:11140,
    prompt_tokens_details:{cached_tokens:0,created_cache_tokens:11136},
    content:'Личные данные',key:'не сохранять'
  });
  assert.deepEqual(u,{calls:1,inputs:1,input:11140,cached:0,measured:1,prompt:11140,cost:0.00383724,priced:1});
  assert.equal(usageSummary(u).label,'Кэш 0% · $0,00383724');
  assert.equal(usageSummary(addUsage({},{})),undefined);
  const next=addUsage(u,{cost:0,prompt_tokens:11140,prompt_cache_hit_tokens:11140});
  assert.equal(usageSummary(next).label,'Кэш 50% · $0,00383724');
  const partial=addUsage(next,{cost:0.00001});
  assert.equal(usageSummary(partial).label,'Кэш 50% (2 из 3 запросов) · $0,00384724');
  const onlyCost=addUsage({},{cost:0,prompt_tokens_details:{created_cache_tokens:3000}});
  assert.equal(usageSummary(onlyCost).label,'$0');
  assert.equal(usageSummary(addUsage(onlyCost,undefined)).label,'$0 (1 из 2 запросов)');
});

test('Учитываем выход и рассуждения раздельно, без удвоения. Данные провайдера приоритетнее оценки',()=>{
  const first=addUsage({},{prompt_tokens:2000,completion_tokens:130,completion_tokens_details:{reasoning_tokens:120},
    prompt_cache_hit_tokens:1600,cost:0.004},0.003);
  const u=addUsage(first,{prompt_tokens:200,completion_tokens:40},0.0002);
  assert.equal(u.cost,0.0042);
  assert.equal(u.estimated,1);
  assert.equal(u.inputs,2);
  assert.equal(u.output,170);
  assert.equal(u.reasoning,120);
  assert.equal(u.measured,1);
  assert.match(usageSummary(u).label,/Кэш 80% \(1 из 2 запросов\).*≈ .*0,0042.*Вход.*Ответ 170/);
  assert.match(usageSummary(u).detail,/рассуждения — 120/);
  assert.equal(usageSummary(addUsage({},{completion_tokens:90})).label,'Ответ 90');
  const legacy=usageSummary({calls:1,cached:32,prompt:130,measured:1});
  assert.match(legacy.detail,/токены — 130/);
  assert.doesNotMatch(legacy.label,/Ответ 0|\$0/);
});

test('Отсутствие телеметрии нельзя выдавать за бесплатный запрос или попадание в кэш',()=>{
  for (const invalid of [-1,'0',null,NaN,Infinity,undefined,{price:1},10**16]) {
    const u=addUsage({},{cost:invalid,prompt_tokens:100,prompt_cache_hit_tokens:invalid});
    assert.equal(usageSummary(u).label,'Вход 100');
    assert.match(usageSummary(u).detail,/Стоимость ответа модель не передала/);
  }
  assert.equal(usageSummary(addUsage({},{prompt_tokens:50,prompt_cache_hit_tokens:51})).label,'Вход 50');
  assert.equal(usageSummary(addUsage({},{prompt_tokens:500,prompt_tokens_details:{created_cache_tokens:500}})).label,'Вход 500');
  assert.equal(usageSummary(addUsage({},{prompt_tokens:30000,prompt_cache_hit_tokens:29999})).label,'Кэш >99,9%');
  assert.equal(usageSummary(addUsage({},{prompt_tokens:30000,prompt_cache_hit_tokens:1})).label,'Кэш <0,1%');
});

test('В расписании 24 разных часа, Варшава и Алматы с правильным временем зимой и летом',()=>{
  for (const [date,poland] of [['2026-12-21T23:25:31Z','00:25'],['2026-06-21T23:25:31Z','01:25']]) {
    const rows=zoneChoices('Europe/Warsaw',new Date(date));
    assert.equal(rows.length,24);
    assert.equal(new Set(rows.map(r=>r.time)).size,24);
    assert.equal(new Set(rows.map(r=>r.name.split(',')[0])).size,24);
    assert.deepEqual(rows.map(r=>r.minutes),Array.from({length:24},(_,i)=>(i-11)*60));
    assert.equal(rows.find(x=>x.id==='Europe/Warsaw').time,poland);
    assert.equal(rows.find(x=>x.id==='Asia/Almaty').time,'04:25');
    assert.equal(rows.find(x=>x.id==='Asia/Bishkek').offset,'UTC+06:00');
    assert.ok(rows.every(r=>/[А-ЯЁ]/u.test(r.name) && /^UTC[+−]\d\d:00$/.test(r.offset)));
  }
});

test('Сохранённый пояс не меняется, в том числе при дробном смещении и за линией перемены дат',()=>{
  const date=new Date('2026-02-28T20:35:27Z');
  for (const [id,local,utc] of [['Asia/Kathmandu','02:20','UTC+05:45'],['Europe/Berlin','21:35','UTC+01:00'],
      ['Pacific/Kiritimati','10:35','UTC+14:00'],['America/St_Johns','17:05','UTC−03:30'],['UTC','20:35','UTC+00:00']]) {
    const list=zoneChoices(id,date);
    assert.equal(list.length,24);
    assert.equal(list.filter(x=>x.id===id).length,1);
    const item=list.find(r=>r.id===id);
    assert.equal(item.time,local);
    assert.equal(item.offset,utc);
  }
  const saved=zoneChoices('Future/Unknown',date);
  assert.equal(saved.length,24);
  assert.equal(saved.at(-1).id,'Future/Unknown');
});

test('В круглосуточном режиме напоминания не откладываются до утра, в дневном сдвигаются',()=>{
  const original=process.env.TZ;
  try {
    process.env.TZ='Europe/Warsaw';
    let count=0;
    for(const day of ['2026-12-21','2026-03-29','2026-10-25']){
      let ms=new Date(day+'T00:00:00').getTime();
      const end=new Date(ms);
      end.setDate(end.getDate()+1);
      for(;ms<end.getTime();ms+=60000){
        assert.equal(daytimeAt(ms,{dayFrom:0,dayTo:24}),ms);
        count++;
      }
      const night=new Date(day+'T03:00:00').getTime();
      assert.equal(daytimeAt(night,{dayFrom:10,dayTo:20}),new Date(day+'T10:00:00').getTime());
    }
    assert.equal(count,4320);
  } finally {if (original===undefined) delete process.env.TZ;else process.env.TZ=original;}
});

test('Лимиты DeepSeek для коротких ответов и обучения совпадают, у прямого API выбор за провайдером',()=>{
  for(const requested of [1200,6000,16000]) {
    for (const effort of ['off','auto','low','high','max']) {
      const direct=selectModel({model:'deepseek-flash',effort});
      const rule=reasoning(direct);
      const n=effort==='off'?8192:effort==='max'?131072:65536;
      assert.deepEqual(completionBudget(direct,rule.effort,requested),{tokens:n,params:{}});
      if (effort==='auto') assert.deepEqual(rule,{effort:'high',body:{}});
      if (effort==='off') {
        assert.deepEqual(rule.body,{thinking:{type:'disabled'}});
        continue;
      }
      const flash=selectModel({model:'deepseek-v4.1-flash-1214-uncensored',effort});
      assert.deepEqual(completionBudget(flash,effort,requested),{tokens:n,params:{max_tokens:n}});
    }
  }
  const other=selectModel({model:'kimi-k3.1-pro-uncensored',effort:'high'});
  assert.equal(completionBudget(other,'high',1200).tokens,8000);
  assert.equal(completionBudget(other,'high',16000).tokens,16000);
});
