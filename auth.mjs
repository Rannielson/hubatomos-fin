import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { openPostgres } from './postgres.mjs';

const scryptAsync = promisify(scrypt);
const invalidUserHash = '0'.repeat(32) + ':' + '0'.repeat(128);
const digest = (value) => createHash('sha256').update(value).digest('hex');
const sessionDuration = 8 * 60 * 60;
const loginWindow = 15 * 60;
const now = () => Math.floor(Date.now() / 1000);

export function openDatabase() {
  process.umask(0o077);
  if (process.env.DATABASE_URL) return openPostgres(process.env.DATABASE_URL);
  const path = resolve(process.env.DATABASE_PATH ?? 'data/carteira.sqlite');
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  for (const file of ['001_auth.sql', '002_carteira.sql', '003_operacao.sql', '004_assinaturas.sql', '005_fila_fechamento.sql', '006_cadastro_pagador.sql', '007_eventos_asaas.sql', '008_pagador_por_produto.sql', '009_boletos_manuais.sql', '010_perfis_clientes.sql', '011_start_automatico.sql', '012_financeiro.sql', '013_atomossign.sql', '014_nfse.sql', '015_pagamentos_despesas.sql', '016_emails_cobranca.sql', '017_tipos_cobranca.sql', '018_nfse_manual.sql', '019_entrega_nfse.sql', '020_envio_boletos.sql', '021_regua_cobranca.sql', '022_datas_regua_cobranca.sql', '023_boleto_pix_links.sql', '024_payment_reconciliation.sql', '025_customer_asaas_situations.sql', '026_customer_financial_situations.sql', '027_ultimo_envio_boletos.sql', '028_abertura_email_boleto.sql']) {
    db.exec(readFileSync(new URL('./db/' + file, import.meta.url), 'utf8'));
  }
  return db;
}

export const normalizeEmail = (email) => email.trim().toLowerCase();
export const validEmail = (email) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return salt + ':' + key.toString('hex');
}

export async function checkPassword(password, storedHash) {
  const expected = storedHash || invalidUserHash;
  const actual = await hashPassword(password, expected.split(':')[0]);
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected)) && Boolean(storedHash);
}

export function takeLoginAttempt(db, email, ip) {
  const time = now();
  const emailScope = 'email:' + digest(email);
  const ipScope = 'ip:' + digest(ip);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM login_attempts WHERE reset_at <= ?').run(time);
    const lookup = db.prepare('SELECT count FROM login_attempts WHERE scope = ?');
    const allowed = (lookup.get(emailScope)?.count ?? 0) < 8 && (lookup.get(ipScope)?.count ?? 0) < 40;
    if (allowed) {
      const upsert = db.prepare(`
        INSERT INTO login_attempts (scope, count, reset_at) VALUES (?, 1, ?)
        ON CONFLICT(scope) DO UPDATE SET count = login_attempts.count + 1
      `);
      upsert.run(emailScope, time + loginWindow);
      upsert.run(ipScope, time + loginWindow);
    }
    db.exec('COMMIT');
    return allowed;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function clearEmailAttempts(db, email) {
  db.prepare('DELETE FROM login_attempts WHERE scope = ?').run('email:' + digest(email));
}

export function createSession(db, userId) {
  const token = randomBytes(32).toString('hex');
  const time = now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(time);
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), userId, time + sessionDuration);
  return token;
}

export function sessionUser(db, token) {
  if (!/^[a-f0-9]{64}$/.test(token ?? '')) return undefined;
  return db.prepare(`
    SELECT users.id, users.name, users.email
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires_at > ? AND users.active = 1
  `).get(digest(token), now());
}

export function revokeSession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token));
}

export function sessionCookie(name, secure, token = '') {
  const maxAge = token ? sessionDuration : 0;
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
