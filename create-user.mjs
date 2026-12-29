import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { normalizeEmail, validEmail, hashPassword, openDatabase } from './auth.mjs';

async function main() {
  const email = normalizeEmail(process.argv[2] ?? '');
  const name = (process.argv[3] ?? '').trim();
  if (!validEmail(email) || !name || name.length > 100) {
    throw new Error('Uso: npm run user:add -- email@empresa.com.br "Nome completo"');
  }

  const db = openDatabase();
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    throw new Error('Já existe um usuário com esse e-mail.');
  }

  let password;
  if (process.stdin.isTTY) {
    const hidden = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const input = createInterface({ input: process.stdin, output: hidden, terminal: true });
    try {
      process.stdout.write('Senha (mínimo de 12 caracteres): ');
      password = await input.question('');
      process.stdout.write('\nRepita a senha: ');
      const confirmation = await input.question('');
      process.stdout.write('\n');
      if (password !== confirmation) throw new Error('As senhas não coincidem.');
    } finally {
      input.close();
    }
  } else {
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of input) {
      password = line;
      break;
    }
  }

  if (!password || password.length < 12 || password.length > 128) {
    throw new Error('A senha deve ter entre 12 e 128 caracteres.');
  }

  const hash = await hashPassword(password);
  db.prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(name, email, hash, Math.floor(Date.now() / 1000));
  console.log('Usuário criado.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
