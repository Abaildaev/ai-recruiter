// Человеческий темп ответа в реальных чатах: короткая пауза с индикатором
// «печатает» и дробление длинного ответа на 2–3 сообщения.
// В тестовой «Проверке», демо-клиентах и автотестах не используется.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const PACE_OFF = process.env.CLIENT_PACE === 'off' || Boolean(process.env.NODE_TEST_CONTEXT);
export const paceOn = () => !PACE_OFF;

// Длинные тире — заметный признак машинного текста. В сообщениях бота
// заменяем их на обычный дефис: «2600-3000», «ставка - в договоре».
export const plainDashes = (text) => String(text ?? '')
  .replace(/(\d)\s*[—–]\s*(\d)/gu, '$1-$2')
  .replace(/[ \t]*[—–][ \t]*/gu, ' - ')
  .replace(/ {2,}/g, ' ');

// Длинный текст режем по границам предложений на 2 или 3 примерно равные части.
export function humanParts(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  if (s.length < 200) return [s];
  const sentences = s.split(/(?<=[.!?…])\s+/u).map((x) => x.trim()).filter(Boolean);
  const want = s.length >= 420 ? 3 : 2;
  if (sentences.length < want) return [s];
  const parts = [];
  let from = 0;
  for (let k = 1; k < want; k++) {
    const remaining = sentences.slice(from);
    const target = remaining.join(' ').length / (want - k + 1);
    const last = remaining.length - (want - k);
    let cut = 1, sum = 0, best = Infinity;
    for (let i = 0; i < last; i++) {
      sum += remaining[i].length + 1;
      if (Math.abs(sum - target) < best) { best = Math.abs(sum - target); cut = i + 1; }
    }
    parts.push(remaining.slice(0, cut).join(' '));
    from += cut;
  }
  parts.push(sentences.slice(from).join(' '));
  return parts.filter(Boolean);
}

// Пауза перед первым сообщением: 3–10 секунд, зависит от длины ответа.
export const firstDelay = (text) => Math.min(10000, Math.max(3000, Math.round(1800 + String(text || '').length * 24)));

// Пауза между частями одного ответа: 2–5 секунд.
export const nextDelay = (text) => Math.min(5000, Math.max(2000, Math.round(1500 + String(text || '').length * 16)));

// Пока идёт пауза, в чате должен гореть статус «печатает».
// Telegram сбрасывает его через ~5 секунд, поэтому обновляем каждые 4 секунды.
export async function waitTyping(ms, typing) {
  if (!typing) return sleep(ms);
  const ping = () => { try { Promise.resolve(typing()).catch(() => {}); } catch { /* статус не важен для отправки */ } };
  ping();
  const timer = setInterval(ping, 4000);
  try { await sleep(ms); } finally { clearInterval(timer); }
}
