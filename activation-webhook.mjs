import { randomBytes,timingSafeEqual } from 'node:crypto';
import { timestamp,transaction } from './portfolio.mjs';

export const activationPath = '/webhooks/atomoschat';
export const activationEvent = 'empresa.primeiro_canal_conectado';
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function webhookSettings(db) {
  return db.prepare('SELECT secret,last_test_at FROM activation_webhook_config WHERE id=1').get();
}

export function generateWebhook(db) {
  db.prepare('INSERT INTO activation_webhook_config (id,secret) VALUES (1,?) ON CONFLICT DO NOTHING')
    .run(randomBytes(32).toString('hex'));
}

export function retryActivation(db,id,account) {
  transaction(db,()=>{
    const event = db.prepare("SELECT id FROM activation_events WHERE id=? AND stage='pending'").get(id);
    if (!event) return;
    db.prepare(`
      INSERT INTO activation_start_jobs (event_id,financial_account_id,next_at) VALUES (?,?,?)
      ON CONFLICT(event_id) DO UPDATE SET next_at=excluded.next_at,attempts=0
      WHERE activation_start_jobs.financial_account_id=excluded.financial_account_id
        AND activation_start_jobs.batch_id IS NULL AND activation_start_jobs.lease IS NULL
    `).run(id,account,timestamp());
  });
}

export function recordActivation(db,body,account,receivedAt=timestamp()) {
  transaction(db,()=>{
    const [environment,...parts] = account.split(':');
    db.prepare('INSERT INTO financial_accounts VALUES (?,?,?) ON CONFLICT DO NOTHING')
      .run(account,environment,parts.join(':'));
    const saved = db.prepare(`
      INSERT INTO activation_events VALUES (?,?,?,?,'pending','Aguardando emissão automática.',?)
      ON CONFLICT DO NOTHING RETURNING id
    `).get(body.id,body.empresa_id,body.nome_empresa.trim(),body.ocorrido_em,receivedAt);
    if (saved) db.prepare('INSERT INTO activation_start_jobs (event_id,financial_account_id,next_at) VALUES (?,?,?)')
      .run(saved.id,account,receivedAt);
  });
}

export async function receiveActivation(req,res,{db,account,send}) {
  const receivedAt = timestamp();
  const reply = (code,body) => send(res,code,body,'text/plain; charset=utf-8');
  if (req.method!=='POST') return reply(405,'Método não permitido.');
  const provided = req.headers['x-webhook-token'];
  const expected = webhookSettings(db)?.secret;
  if (!expected || typeof provided!=='string' || !/^[a-f0-9]{64}$/.test(provided)
    || !timingSafeEqual(Buffer.from(expected),Buffer.from(provided))) return reply(401,'Token inválido.');
  if (req.headers['content-type']?.split(';')[0]!=='application/json') return reply(415,'Envie JSON.');
  const chunks=[];
  let size=0;
  for await(const chunk of req) {
    size+=chunk.length;
    if(size>32768) return reply(413,'Evento excede o tamanho permitido.');
    chunks.push(chunk);
  }
  let body;
  try {body=JSON.parse(Buffer.concat(chunks));} catch {return reply(400,'JSON inválido.');}
  if (!body || typeof body.evento!=='string' || body.evento!==req.headers['x-atomos-event']) return reply(400,'Evento inválido.');
  if (body.evento==='teste.ping' || body.teste===true) {
    db.prepare('UPDATE activation_webhook_config SET last_test_at=? WHERE id=1').run(timestamp());
    return reply(204,'');
  }
  if(body.evento!==activationEvent) return reply(204,'');
  if(typeof body.id!=='string' || !uuid.test(body.id) || typeof body.empresa_id!=='string' || !uuid.test(body.empresa_id)
    || typeof body.canal_id!=='string' || !uuid.test(body.canal_id) || typeof body.nome_empresa!=='string'
    || !body.nome_empresa.trim() || body.nome_empresa.length>240 || typeof body.ocorrido_em!=='string'
    || !Number.isFinite(Date.parse(body.ocorrido_em))) return reply(400,'Dados do primeiro canal inválidos.');
  recordActivation(db,body,account,receivedAt);
  return reply(204,'');
}
