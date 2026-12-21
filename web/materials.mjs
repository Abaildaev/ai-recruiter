// Документы читаются в браузере. На сервер уходит только выбранный для обучения текст.
// Фото до отправки сообщения остаётся в браузере. Голос распознаётся сразу.
const MAX = 8 * 1024 * 1024;
const isPhoto = file => file?.type?.startsWith('image/');

export function clipboardPhoto(data) {
  for (const item of data?.items || []) {
    if (item.kind !== 'file' || !isPhoto(item)) continue;
    const file = item.getAsFile?.();
    if (file) return file;
  }
  return Array.from(data?.files || []).find(isPhoto);
}

async function readPhoto(file, signal) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type)) throw Error('Поддерживаются фото PNG, JPEG и WebP.');
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reader.onabort = () => reject(Error('Не удалось открыть фото.'));
    signal.addEventListener('abort', () => reader.abort(), { once: true });
    reader.readAsDataURL(file);
  });
  const preview = new Image();
  preview.src = url;
  try { await preview.decode(); } catch { throw Error('Повреждённое фото. Попробуйте другой файл.'); }
  return url;
}
const str = new TextDecoder();
const xml = (data) => {
  const source = str.decode(data);
  if (source.includes('<!DOCTYPE')) throw Error('Файл содержит неподдерживаемую разметку.');
  const tree = new DOMParser().parseFromString(source, 'application/xml');
  if (tree.querySelector('parsererror')) throw Error('Не удалось прочитать структуру файла.');
  return tree;
};
const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
const cellText = (node) => tags(node, 't').map((t) => t.textContent).join('');
async function office(buffer, ext) {
  const { unzipSync } = await import('/fflate.mjs');
  let bytes = 0;
  const docs = unzipSync(new Uint8Array(buffer), { filter: ({name,originalSize}) => {
    if (!/^(word\/document|xl\/(sharedStrings|worksheets\/sheet\d+))\.xml$/.test(name)) return false;
    bytes += originalSize;
    if (bytes > MAX * 2) throw Error('Слишком большой документ. Разделите его на части.');
    return true;
  } });
  if (ext === 'docx') {
    if (!docs['word/document.xml']) throw Error('Не удалось прочитать документ Word.');
    return tags(xml(docs['word/document.xml']), 'p').map(cellText).filter(Boolean).join('\n');
  }
  const strings = docs['xl/sharedStrings.xml'];
  const refs = strings ? tags(xml(strings), 'si').map(cellText) : [];
  return Object.keys(docs).filter((name) => name.includes('/worksheets/')).sort().map((name) =>
    tags(xml(docs[name]), 'row').map((row) => tags(row, 'c').map((cell) => {
      const value = tags(cell, 'v')[0]?.textContent ?? cellText(cell);
      return cell.getAttribute('t') === 's' ? refs[+value] || '' : value;
    }).join('\t')).join('\n')).join('\n\n');
}
async function pdf(buffer) {
  const lib = await import('/pdf.mjs');
  lib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  const task = lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useWorkerFetch: false });
  try {
    const doc = await task.promise;
    const rows = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const { items } = await page.getTextContent();
      rows.push(items.map((i) => (i.str || '') + (i.hasEOL ? '\n' : ' ')).join(''));
      page.cleanup();
      if (rows.join('\n').length > 250000) throw Error('Разделите большой PDF на части.');
    }
    return rows.join('\n');
  } finally { await task.destroy(); }
}

// MediaRecorder выдаёт WebM, MP4 или Ogg. Для ASR приводим их к моно PCM16, 16 кГц.
async function wav(buffer) {
  const ctx = new AudioContext();
  try {
    const audio = await ctx.decodeAudioData(buffer);
    if (audio.duration > 120) throw Error('Разделите запись на фрагменты до двух минут.');
    const render = new OfflineAudioContext(1, Math.ceil(audio.duration * 16000), 16000);
    const source = render.createBufferSource();
    source.buffer = audio;
    source.connect(render.destination);
    source.start();
    const samples = (await render.startRendering()).getChannelData(0);
    const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const put = (at, text) => [...text].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
    put(0, 'RIFF'); data.setUint32(4, data.byteLength - 8, true); put(8, 'WAVEfmt ');
    data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
    data.setUint32(24, 16000, true); data.setUint32(28, 32000, true);
    data.setUint16(32, 2, true); data.setUint16(34, 16, true);
    put(36, 'data'); data.setUint32(40, data.byteLength - 44, true);
    for (let i = 0; i < samples.length; i++) data.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), true);
    return new Blob([data.buffer], { type: 'audio/wav' });
  } finally { await ctx.close(); }
}

async function extract(file, signal, model) {
  const ext = file.name?.split('.').at(-1).toLowerCase();
  if (['txt','md','csv'].includes(ext)) return file.text();
  if (['docx','xlsx'].includes(ext)) return office(await file.arrayBuffer(), ext);
  if (ext === 'pdf') return pdf(await file.arrayBuffer());
  let body = file;
  if (file.type.startsWith('audio/') || ['ogg','wav','m4a','mp3','webm'].includes(ext)) body = await wav(await file.arrayBuffer());
  else throw Error('Формат не поддерживается. Используйте TXT, DOCX, XLSX, PDF с текстом или фото.');
  const response = await fetch('/api/material?model='+encodeURIComponent(model), { method: 'POST', body, signal });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Не удалось распознать вложение.');
  return result.text;
}

export function materials($, setDraft, hasKey, setPhoto, choice) {
  let recorder, timer, request, cancelled, version = 0, busy = false;
  const mic = $('mic'), input = $('attachment'), add = $('attach'), status = $('mediaStatus');
  function note(text = '', problem = false) {
    status.hidden = !text;
    status.dataset.busy = String(busy);
    status.classList.toggle('error', problem);
    $('mediaMessage').textContent = text;
    $('cancelMedia').hidden = !text;
    $('cancelMedia').textContent = busy ? 'Отменить' : 'Закрыть';
    add.disabled = busy;
    mic.disabled = !choice()?.voice || !hasKey() || busy && !recorder;
    mic.classList.toggle('recording', Boolean(recorder));
    mic.setAttribute('aria-label', recorder ? 'Завершить запись' : 'Надиктовать сообщение');
    mic.title = mic.getAttribute('aria-label');
  }
  async function receive(file) {
    const task = ++version;
    busy = true;
    request = new AbortController();
    note(file.name || isPhoto(file) ? 'Читаю вложение…' : 'Распознаю речь…');
    try {
      if (!file.size || file.size > MAX) throw Error('Выберите непустой файл до 8 МБ.');
      if (isPhoto(file)) {
        const url = await readPhoto(file, request.signal);
        if (version !== task) return;
        busy = false;
        setPhoto(url);
        note();
        return;
      }
      const result = (await extract(file, request.signal, choice()?.id)).trim();
      if (version !== task) return;
      if (!result) throw Error('Текста нет. Если это скан, прикрепите снимок страницы.');
      busy = false;
      setDraft(result, file.name || 'Голосовая запись', !file.name);
      note();
    } catch (error) {
      if (task !== version) return;
      busy = false;
      note(error.name === 'EncodingError' ? 'Не удалось прочитать звук. Попробуйте WAV или запишите снова.' : error.message, true);
    }
  }
  function attach(file) {
    if (!file || busy || add.disabled || add.hidden || $('lesson').readOnly) return;
    const audio=file.type.startsWith('audio/') || /\.(ogg|wav|m4a|mp3|webm)$/i.test(file.name);
    if (audio && !choice()?.voice) return note('Для голоса подключите Groq в настройках или выберите оригинальный DeepSeek.',true);
    if (isPhoto(file) && !choice()?.vision) return note('Для фото выберите DeepSeek.',true);
    if (!hasKey() && (isPhoto(file) || audio)) return note('Сначала введите ключ выбранной модели в настройках.',true);
    receive(file);
  }
  add.onclick = () => input.click();
  input.onchange = () => {
    const [file] = input.files;
    input.value = '';
    attach(file);
  };
  $('teachForm').addEventListener('paste', event => {
    const photo = clipboardPhoto(event.clipboardData);
    if (!photo) return;
    event.preventDefault(); // В буфере вместе со снимком бывает текст или имя файла.
    attach(photo);
  });
  const stop = () => {
    clearInterval(timer);
    if (recorder?.state === 'recording') recorder.stop();
    recorder?.stream.getTracks().forEach((track) => track.stop());
    recorder = null;
  };
  const cancel = () => { version++; cancelled = true; request?.abort(); stop(); busy = false; note(); };
  $('cancelMedia').onclick = cancel;
  window.addEventListener('pagehide', cancel);
  mic.onclick = async () => {
    if (recorder) { stop(); note('Распознаю речь…'); return; }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return note('Для микрофона откройте сайт по HTTPS или на localhost. Можно прикрепить аудиофайл.', true);
    const task = ++version;
    busy = true; cancelled = false;
    note('Разрешите доступ к микрофону');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (task !== version) return stream.getTracks().forEach((t) => t.stop());
      const chunks = [], start = Date.now(), capture = recorder = new MediaRecorder(stream);
      capture.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      capture.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (task !== version || cancelled) return;
        clearInterval(timer); recorder = null;
        receive(new Blob(chunks, { type: capture.mimeType || 'audio/webm' }));
      };
      capture.start();
      const tick = () => {
        if (task !== version) return;
        const sec = Math.floor((Date.now() - start) / 1000);
        if (sec >= 119) { stop(); note('Распознаю речь…'); return; }
        note(`Идёт запись  ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2,'0')} / 2:00  ·  Нажмите ■ для завершения`);
      };
      timer = setInterval(tick, 500);
      tick();
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      if (task !== version) return;
      busy = false; recorder = null;
      note('Нет доступа к микрофону. Проверьте разрешение в браузере или прикрепите запись.', true);
    }
  };
  return cancel;
}
