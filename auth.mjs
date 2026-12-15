// Вход на сайт: пароли, приглашения, сессии. Без приглашения завести вход нельзя, даже самый первый.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { invites, sessions, users } from './store.mjs';

const derive = promisify(scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const DAY = 86400000;
export const ROLES = { owner: 'Владелец', manager: 'Менеджер' };

export class AuthError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const print = (token) => createHash('sha256').update(String(token)).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

async function seal(password) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}$${(await derive(password, salt, 32, COST)).toString('base64')}`;
}
async function matches(password, sealed) {
  const [salt, hash] = sealed.split('$').map((part) => Buffer.from(part, 'base64'));
  return timingSafeEqual(await derive(password, salt, 32, COST), hash);
}
const nobody = seal(newToken()); // чтобы по времени ответа нельзя было узнать, есть ли такой логин

// Подбор пароля: 10 ошибок с одного адреса или 30 на один логин за 15 минут — пауза.
const misses = new Map();
function tooMany(key, limit) {
  const fresh = (misses.get(key) || []).filter((at) => Date.now() - at < 15 * 60000);
  if (fresh.length) misses.set(key, fresh); else misses.delete(key);
  return fresh.length >= limit;
}
const miss = (key) => { if (misses.size > 10000) misses.clear(); misses.set(key, [...(misses.get(key) || []), Date.now()]); };

// Недавние сессии помним минуту, чтобы не спрашивать базу при каждом обновлении страницы.
const seen = new Map();
export const forget = () => seen.clear();

async function open(person) {
  const token = newToken();
  await sessions.add(print(token), person.id, Date.now() + 30 * DAY);
  return token;
}

export async function login(name, password, address) {
  const login = String(name ?? '').trim().slice(0, 60), key = `login:${login.toLowerCase()}`, from = `from:${address}`;
  if (tooMany(from, 10) || tooMany(key, 30)) throw new AuthError('Слишком много попыток. Подождите 15 минут.', 429);
  // Засчитываем попытку заранее, иначе пачка одновременных запросов обойдёт ограничение.
  miss(from); miss(key);
  const person = login ? await users.byLogin(login) : null;
  const right = await matches(String(password ?? '').slice(0, 200), person?.password || await nobody);
  if (!person?.password || !right) throw new AuthError('Неверный логин или пароль.', 401);
  misses.delete(from); misses.delete(key);
  return open(person);
}

export async function whoIs(token) {
  if (!token) return null;
  const key = print(token), known = seen.get(key);
  if (known && Date.now() - known.at < 60000) return known.person;
  const session = await sessions.get(key), row = session && await users.get(session.person);
  if (!row) { seen.delete(key); return null; }
  const person = { id: row.id, name: row.name, role: row.role };
  if (seen.size > 1000) seen.clear();
  seen.set(key, { person, at: Date.now() });
  return person;
}
export async function logout(token) {
  if (token) await sessions.take(print(token));
  forget();
}

// Ссылка действует три дня и один раз. Ключ стоит после #, поэтому не попадает в журналы и превью мессенджеров.
async function link(person) {
  const token = newToken();
  await invites.clear(person);
  await invites.add(print(token), person, Date.now() + 3 * DAY);
  return `/#invite=${token}`;
}
export async function invite(name, role) {
  if (!Object.hasOwn(ROLES, role)) throw new AuthError('Роль: owner (владелец) или manager (менеджер).');
  if ((await users.list()).length >= 50) throw new AuthError('Уже 50 сотрудников. Удалите лишних.');
  return link((await users.add(name, role)).id);
}
export async function reset(id) {
  if (!await users.get(id)) throw new AuthError('Такого сотрудника нет.');
  return link(id);
}
export async function inviteInfo(token) {
  const found = await invites.get(print(token)), person = found && await users.get(found.person);
  if (!person) throw new AuthError('Ссылка уже использована или устарела. Попросите новую.');
  return { name: person.name, role: ROLES[person.role], login: person.login || '' };
}
export async function accept(token, name, password) {
  const info = await inviteInfo(token), login = info.login || String(name ?? '').trim(), secret = String(password ?? '');
  if (!/^[\p{L}\d._@+-]{3,60}$/u.test(login)) throw new AuthError('Логин: от 3 символов, буквы, цифры, точка, дефис. Можно почту.');
  if (secret.length < 10) throw new AuthError('Пароль: не меньше 10 символов.');
  if (secret.length > 200) throw new AuthError('Пароль слишком длинный.');
  if (secret.toLowerCase().startsWith(login.toLowerCase()) || /^(.)\1+$/.test(secret) || /^(0?123456789\d*|qwertyuiop.*|password.*)$/i.test(secret)) throw new AuthError('Такой пароль легко угадать. Придумайте другой.');
  const taken = await users.byLogin(login);
  const password_ = await seal(secret);
  const used = await invites.get(print(token));
  if (!used) throw new AuthError('Ссылка уже использована или устарела. Попросите новую.');
  if (taken && taken.id !== used.person) throw new AuthError('Такой логин уже занят.');
  if (!await invites.take(print(token))) throw new AuthError('Ссылка уже использована или устарела. Попросите новую.');
  const person = await users.update(used.person, { login, password: password_ });
  await sessions.clear(person.id); // после смены пароля старые входы закрываются
  forget();
  return open(person);
}
export async function removeUser(id) {
  const person = await users.get(id);
  if (!person) throw new AuthError('Такого сотрудника нет.');
  if (person.role === 'owner' && person.password && await users.owners() <= 1) throw new AuthError('Это единственный владелец. Сначала добавьте другого.');
  await users.remove(id);
  forget();
}
