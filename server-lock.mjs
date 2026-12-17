// Одна CRM на каталог данных этого компьютера, даже при разных портах.
// Публикуем сразу непустой каталог. На Linux и macOS rename не заменяет
// непустой каталог конкурента. После аварии удаляем только прежнюю метку.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function lockDataDirectory(data) {
  const lock = join(data, '.server.lock');
  const owner = process.pid + '-' + randomUUID();
  const staged = join(data, '.server-start-' + owner);
  mkdirSync(staged, {mode:0o700});
  try {
    writeFileSync(join(staged,owner), '', {flag:'wx',mode:0o600});
    for (;;) {
      try {
        renameSync(staged, lock);
        break;
      } catch (err) {
        if (!['EEXIST','ENOTEMPTY'].includes(err.code)) throw err;
      }
      try {
        const files = readdirSync(lock);
        if (!files.length) continue;
        const pid = files.length === 1 && /^([1-9]\d*)-[a-f0-9-]{36}$/.exec(files[0])?.[1];
        if (!pid) throw Error('Неизвестная блокировка CRM. Проверьте каталог ' + lock);
        try { process.kill(Number(pid), 0); }
        catch (err) {
          if (err.code !== 'ESRCH') throw err;
          // Даже если другой процесс уже занял каталог, его метка имеет другое имя.
          unlinkSync(join(lock,files[0]));
          continue;
        }
        throw Error('Папку данных CRM уже использует процесс ' + pid + '. Второй сервер не запущен.');
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
  } catch (err) {
    try { unlinkSync(join(staged,owner)); } catch {}
    try { rmdirSync(staged); } catch {}
    throw err;
  }
  process.once('exit', () => {
    try {
      unlinkSync(join(lock,owner));
      rmdirSync(lock);
    } catch {} // Метку после аварии проверит следующий запуск.
  });
}
