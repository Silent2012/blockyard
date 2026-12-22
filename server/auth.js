import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJson, writeJson, UserError } from './util.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'blockyard';
const MAX_AGE = 30 * 24 * 3600;

const digest = (t) => crypto.createHash('sha256').update(t).digest('hex');

export class Auth {
  constructor(root) {
    this.file = path.join(root, 'auth.json');
    this.fails = new Map();
  }

  async load() {
    this.data = await readJson(this.file, { sessions: {} });
  }

  get ready() {
    return Boolean(this.data.hash);
  }

  async setup(password) {
    if (this.ready) throw new UserError('A password is already set.', 409);
    if (typeof password !== 'string' || password.length < 8) throw new UserError('Use at least 8 characters.');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = (await scrypt(password, salt, 64)).toString('hex');
    if (this.ready) throw new UserError('A password is already set.', 409);
    Object.assign(this.data, { salt, hash });
    return this.newSession();
  }

  async login(password, ip) {
    const f = this.fails.get(ip);
    if (f && f.count >= 5 && Date.now() < f.until) throw new UserError('Too many tries. Wait a minute.', 429);
    if (!this.ready) throw new UserError('Set a password first.');
    // Count the try before the slow hash so parallel guesses are limited too.
    this.fails.set(ip, { count: (f && Date.now() < f.until ? f.count : 0) + 1, until: Date.now() + 60_000 });
    const got = await scrypt(String(password ?? ''), this.data.salt, 64);
    if (!crypto.timingSafeEqual(got, Buffer.from(this.data.hash, 'hex'))) throw new UserError('Wrong password.', 401);
    this.fails.delete(ip);
    return this.newSession();
  }

  async newSession() {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    for (const [k, exp] of Object.entries(this.data.sessions)) if (exp < now) delete this.data.sessions[k];
    this.data.sessions[digest(token)] = now + MAX_AGE * 1000;
    await writeJson(this.file, this.data);
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE}`;
  }

  token(req) {
    return new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1];
  }

  check(req) {
    const t = this.token(req);
    return Boolean(t && this.data.sessions[digest(t)] > Date.now());
  }

  async logout(req) {
    const t = this.token(req);
    if (t) delete this.data.sessions[digest(t)];
    await writeJson(this.file, this.data);
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }
}

/** Other CasaOS apps share this host's cookies scope, so check the Origin as well. */
export function sameOrigin(req) {
  const { origin } = req.headers;
  if (!origin) return true;
  try {
    const { host } = new URL(origin);
    return host === req.headers.host || host === req.headers['x-forwarded-host'];
  } catch {
    return false;
  }
}
