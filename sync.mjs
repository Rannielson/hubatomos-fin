import { storeChatContractProfiles } from './official-contract.mjs';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './auth.mjs';
import { asaas, chatCustomers, gestaoCustomers } from './providers.mjs';
import { storeCustomerProfiles } from './customer-profile.mjs';
import {
  addSourceProduct, amountCents, currentPeriod, documentNumber, financialId,
  getDashboard, storePayment, timestamp, transaction,
} from './portfolio.mjs';

const chatStatuses = { active: 'active', trial: 'trial', cancelled: 'cancelled', suspended: 'suspended' };
const gestaoStatuses = { ativa: 'active', inativa: 'cancelled', suspensa: 'suspended' };
const nonnegative = (amount) => amount !== null && amount >= 0 ? amount : null;
const integer = (value, max) => Number.isInteger(value) && value >= 1 && value <= max ? value : null;

export function applySnapshot(db, { chat, gestao, payers, payments, environment, accountExternal, period }) {
  const time = timestamp();
  const account = financialId(environment, accountExternal);
  return transaction(db, () => {
    db.prepare('INSERT INTO financial_accounts VALUES (?,?,?) ON CONFLICT DO NOTHING').run(account,environment,accountExternal);
    const findCustomer = db.prepare('SELECT id FROM customers WHERE document=?');
    const oldSource = db.prepare('SELECT customer_id FROM customer_sources WHERE source=? AND source_account=? AND external_id=?');
    const addCustomer = db.prepare('INSERT INTO customers VALUES (?,?,?)');
    const writeSource = db.prepare(`
      INSERT INTO customer_sources VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(source,source_account,external_id) DO UPDATE SET
        customer_id=excluded.customer_id,display_name=excluded.display_name,
        source_status=excluded.source_status,billing_status=excluded.billing_status,synchronized_at=excluded.synchronized_at
    `);
    const canonical = (source, sourceAccount, id, document, name, createMissing) => {
      const existing = oldSource.get(source,sourceAccount,id)?.customer_id;
      if (existing) return existing;
      const doc = documentNumber(document);
      if (doc) {
        const matched = findCustomer.get(doc)?.id;
        if (matched) return matched;
      }
      if (!createMissing || !doc) return null;
      const customerId = randomUUID();
      addCustomer.run(customerId,name,doc);
      return customerId;
    };

    for (const row of chat) {
      const name = row.legal_name || row.name || 'Cliente ÁtomosChat';
      const id = canonical('atomos_chat','',row.id,row.document,name,true);
      const status = chatStatuses[row.status] ?? 'suspended';
      writeSource.run('atomos_chat','',row.id,id,name,status,row.billing_status ?? null,time);
      if (!id) continue;
      const product = addSourceProduct(db,'atomos_chat',row.id,id,'chat',status);
      db.prepare(`
        INSERT INTO product_terms (customer_product_id,plan_name,monthly_cents,setup_cents,due_day,term_months)
        VALUES (?,?,?,?,?,?) ON CONFLICT(customer_product_id) DO UPDATE SET
          plan_name=excluded.plan_name,monthly_cents=excluded.monthly_cents,setup_cents=excluded.setup_cents,
          due_day=excluded.due_day,term_months=excluded.term_months
        WHERE product_terms.approved=0
      `).run(product,row.plan?.name ?? null,nonnegative(amountCents(row.financial?.monthly_price)),
        nonnegative(amountCents(row.financial?.setup_price)),integer(row.financial?.due_day,31),integer(row.financial?.term_months,1200));
    }
    storeChatContractProfiles(db,chat);
    for (const row of gestao) {
      const id = oldSource.get('atomos_gestao','',row.id)?.customer_id ?? null;
      const status = gestaoStatuses[row.status] ?? 'suspended';
      writeSource.run('atomos_gestao','',row.id,id,row.nome,status,null,time);
      if (id) addSourceProduct(db,'atomos_gestao',row.id,id,'gestao',status);
    }

    const payerMap = new Map();
    for (const row of payers) {
      const name = row.name || 'Pagador Asaas';
      const id = canonical('asaas',account,row.id,row.cpfCnpj,name,!row.deleted);
      writeSource.run('asaas',account,row.id,id,name,row.deleted ? 'cancelled' : 'active',null,time);
      if (id) payerMap.set(row.id,id);
    }
    storeCustomerProfiles(db,'atomos_chat','',chat);
    storeCustomerProfiles(db,'atomos_gestao','',gestao);
    storeCustomerProfiles(db,'asaas',account,payers);
    for (const row of payments) {
      const id = storePayment(db,account,row,payerMap.get(row.customer));
      if (!id || !row.externalReference) continue;
      const attempt = db.prepare('SELECT * FROM issue_attempts WHERE reference=? AND financial_account_id=?').get(row.externalReference,account);
      if (!attempt || attempt.payer_id !== row.customer || row.billingType !== 'BOLETO') continue;
      const item = db.prepare('SELECT * FROM receivables WHERE id=?').get(attempt.receivable_id);
      if (item.customer_id !== db.prepare('SELECT customer_id FROM payments WHERE id=?').get(id)?.customer_id || item.amount_cents !== amountCents(row.value) || item.due_date !== row.dueDate || row.deleted) continue;
      db.prepare('INSERT INTO payment_items VALUES (?,?,?,NULL) ON CONFLICT DO NOTHING').run(id,item.customer_id,item.id);
      if (db.prepare('SELECT 1 FROM payment_items WHERE payment_id=? AND receivable_id=?').get(id,item.id)) {
        db.prepare("UPDATE issue_attempts SET state='done',updated_at=? WHERE receivable_id=?").run(time,item.id);
      }
    }

    for (const [source, scope] of [['atomos_chat',''],['atomos_gestao',''],['asaas',account]]) {
      db.prepare("UPDATE customer_sources SET source_status='unavailable' WHERE source=? AND source_account=? AND synchronized_at<>?")
        .run(source,scope,time);
      if (source !== 'asaas') {
        db.prepare(`
          UPDATE customer_products SET status='suspended' WHERE id IN (
            SELECT sp.customer_product_id FROM source_products sp JOIN customer_sources cs
              ON sp.source=cs.source AND sp.external_id=cs.external_id
            WHERE sp.source=? AND cs.source_status='unavailable'
          )
        `).run(source);
      }
      db.prepare(`
        INSERT INTO sync_runs VALUES (?,?,?) ON CONFLICT(source) DO UPDATE SET completed_at=excluded.completed_at,period=excluded.period
      `).run(scope || source,time,period);
    }
    return { chat:chat.length, gestao:gestao.length, payers:payers.length, payments:payments.length };
  });
}

export async function syncPortfolio(db, env = process.env) {
  const { ATOMOS_CHAT_TOKEN, ATOMOS_GESTAO_TOKEN, ASAAS_READ_TOKEN } = env;
  if (!ATOMOS_CHAT_TOKEN || !ATOMOS_GESTAO_TOKEN || !ASAAS_READ_TOKEN) {
    throw new Error('Configure ATOMOS_CHAT_TOKEN, ATOMOS_GESTAO_TOKEN e ASAAS_READ_TOKEN.');
  }
  const environment = env.ASAAS_ENVIRONMENT || 'production';
  const accountExternal = env.ASAAS_ACCOUNT_ID || 'principal';
  const client = asaas(ASAAS_READ_TOKEN,environment);
  const [chat,gestao,payers,payments] = await Promise.all([
    chatCustomers(ATOMOS_CHAT_TOKEN),gestaoCustomers(ATOMOS_GESTAO_TOKEN),client.customers(),client.payments({}),
  ]);
  const period = currentPeriod();
  const imported = applySnapshot(db,{chat,gestao,payers,payments,environment,accountExternal,period});
  return { imported,dashboard:getDashboard(db,period,financialId(environment,accountExternal)),period };
}

export async function syncCustomerProfiles(db,env=process.env) {
  const environment = env.ASAAS_ENVIRONMENT || 'production';
  const account = financialId(environment,env.ASAAS_ACCOUNT_ID || 'principal');
  const client = asaas(env.ASAAS_READ_TOKEN || env.ASAAS_WRITE_TOKEN,environment);
  const [chat,payers] = await Promise.all([chatCustomers(env.ATOMOS_CHAT_TOKEN),client.customers()]);
  return transaction(db,()=>({
    chat:storeCustomerProfiles(db,'atomos_chat','',chat),
    payers:storeCustomerProfiles(db,'asaas',account,payers),
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openDatabase();
  const sync = process.argv.includes('--perfis') ? syncCustomerProfiles : syncPortfolio;
  sync(db).then((result) => console.log(JSON.stringify(result,null,2))).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  }).finally(()=>db.close());
}
