import { randomUUID } from 'node:crypto';
import { registrationCheck, registrationFields, registrationOrigin, saveAsaasRegistration } from './asaas-client.mjs';
import { payerFor } from './closing.mjs';
import { queueClosingBatch } from './closing-queue.mjs';
import { lookupContractAddress } from './contract-address.mjs';
import { editCustomer, profileBoletoFields, stageProfileBoleto } from './customer-ops.mjs';
import { storeCustomerProfiles } from './customer-profile.mjs';
import { amountCents, digits, localDate, timestamp, today, transaction } from './portfolio.mjs';
import { chatCustomers, ProviderError } from './providers.mjs';

const source = 'atomos_chat';
const automationEmail = 'start-webhook@atomoshub.invalid';
const leaseTime = 5*60_000;
class ActivationReview extends Error {}

function activationProduct(db,tenantId) {
  return db.prepare(`
    SELECT cp.*,c.document,pt.monthly_cents,pt.setup_cents,pt.due_day,pt.plan_name,pt.approved
    FROM source_products sp JOIN customer_products cp ON cp.id=sp.customer_product_id
    JOIN customers c ON c.id=cp.customer_id LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id
    WHERE sp.source=? AND sp.external_id=?
  `).get(source,tenantId);
}

export function startDueDate(receivedAt) {
  const date = new Date(localDate(new Date(receivedAt))+'T00:00:00Z');
  date.setUTCDate(date.getUTCDate()+5);
  return date.toISOString().slice(0,10);
}

function assertBillable(db,product) {
  if (product.status!=='active') throw new ActivationReview('O produto precisa estar ativo para emitir o Start.');
  const allowed = db.prepare('SELECT allows_billing FROM customer_effective_situations WHERE customer_id=?').get(product.customer_id);
  if (!allowed?.allows_billing) throw new ActivationReview('Revise a situação do cliente antes de emitir o Start.');
}

function sourceTerms(raw,product) {
  const { financial } = raw;
  const cents = value => value==null || String(value).trim()==='' ? null : amountCents(Number(value));
  const monthly = cents(financial?.monthly_price);
  const setup = cents(financial?.setup_price);
  const due = Number(financial?.due_day);
  if (!(monthly!==null && monthly>=0 && setup>0 && Number.isInteger(due) && due>=1 && due<=31)) {
    throw new ActivationReview('Preencha mensalidade, valor do Start e dia de vencimento no ÁtomosChat.');
  }
  const mismatch = [[product?.monthly_cents,monthly],[product?.setup_cents,setup],[product?.due_day,due]]
    .some(([local,origin])=>local!=null && local!==origin);
  if (mismatch) throw new ActivationReview('As condições na Carteira divergem do ÁtomosChat. Revise o valor do Start.');
  return {monthly:(monthly/100).toFixed(2),setup:(setup/100).toFixed(2),due,
    plan:product?.plan_name || String(raw.plan?.name ?? '').slice(0,100)};
}

async function completeAddress(row,document,demo) {
  const address = row.address ?? {};
  const cep = digits(address.cep);
  if (cep.length===8 && address.street && address.city && address.state) return row;
  let fallback;
  if (document.length===14) {
    const registry = await lookupContractAddress({cnpj:document,cep:null,demo}).catch(()=>null);
    if (registry && (!cep || digits(registry.cep)===cep)) fallback = registry.fields;
  }
  if (!fallback && cep.length===8) {
    const result = await lookupContractAddress({cep,demo}).catch(()=>null);
    fallback = result?.fields;
  }
  if (!fallback) return row;
  const {number,complement,...postal} = fallback;
  const sameStreet = !address.street || address.street.trim().toLowerCase()===fallback.street?.trim().toLowerCase();
  const given = Object.fromEntries(Object.entries(address).filter(([key,value])=>
    String(value ?? '').trim() && (key!=='cep' || cep.length===8)));
  return {...row,address:{...postal,...(sameStreet?{number,complement}:{}),...given}};
}

async function loadActivationProduct(db,job,{account,provider,loadCompany,demo}) {
  const current = activationProduct(db,job.tenant_id);
  if (current) assertBillable(db,current);
  const payer = current && payerFor(db,account,current.customer_id,current.id);
  if (current?.approved && payer?.id) return current;
  if (payer?.reason && payer.reason!=='Sem pagador vinculado no Asaas') throw new ActivationReview(payer.reason);
  let raw = await loadCompany(job.tenant_id);
  if (!raw || String(raw.id)!==job.tenant_id) throw new Error('A empresa ainda não apareceu no relatório do ÁtomosChat.');
  const origin = registrationOrigin(raw);
  if (!origin.document || !origin.name) throw new ActivationReview('Preencha nome e CPF/CNPJ no ÁtomosChat.');
  if (origin.status!=='active') throw new ActivationReview('O cadastro está inativo no ÁtomosChat.');
  if (current && current.document!==origin.document) throw new ActivationReview('O CPF/CNPJ diverge do cadastro na Carteira.');
  const local = db.prepare('SELECT id FROM customers WHERE document=?').get(origin.document);
  if (!current && local) {
    assertBillable(db,{status:'active',customer_id:local.id});
    if (db.prepare("SELECT 1 FROM customer_products WHERE customer_id=? AND product_id='chat'").get(local.id)) {
      throw new ActivationReview('Já existe um ÁtomosChat com esse CPF/CNPJ. Confira o vínculo da empresa.');
    }
  }
  const terms = current?.approved ? null : sourceTerms(raw,current);
  if (!payer?.id) {
    raw = await completeAddress(raw,origin.document,demo);
    const registration = registrationOrigin(raw);
    const candidateArgs = {source,origin,document:origin.document,account,provider,demo};
    const {candidates} = await registrationCheck(db,candidateArgs);
    if (candidates.length>1 || candidates.some(item=>!item.available)) {
      throw new ActivationReview('Revise os cadastros do mesmo CPF/CNPJ no Asaas e selecione o pagador.');
    }
    await saveAsaasRegistration(db,{...candidateArgs,fields:registrationFields(registration),
      action:candidates.length ? 'link' : 'create',payerId:candidates[0]?.id});
  }
  return transaction(db,()=>{
    const product = activationProduct(db,job.tenant_id);
    if (!product) throw new ActivationReview('Confira o vínculo do produto na Carteira.');
    assertBillable(db,product);
    storeCustomerProfiles(db,source,'',[raw]);
    if (terms && !product.approved) {
      const fields = sourceTerms(raw,product);
      editCustomer(db,product.customer_id,account,new URLSearchParams({
        ...fields,action:'terms',product:product.id,approved:'yes',
      }));
    }
    return activationProduct(db,job.tenant_id);
  });
}

function coveredStart(db,product,account) {
  return db.prepare(`
    SELECT 1 FROM receivables r JOIN payment_items i ON i.receivable_id=r.id AND i.released_at IS NULL
    JOIN payments b ON b.id=i.payment_id
    WHERE r.customer_product_id=? AND r.type_code='setup' AND b.financial_account_id=?
      AND b.status NOT IN ('DELETED','CANCELLED','REFUNDED')
  `).get(product.id,account);
}

export async function runNextActivationStart(db,{account,provider,loadCompany,demo=false,clock=timestamp}) {
  const job = transaction(db,()=>{
    if (db.prepare('SELECT 1 FROM closing_batch_queue WHERE financial_account_id=? AND completed_at IS NULL').get(account)) return;
    const row = db.prepare(`
      SELECT j.*,e.tenant_id,e.received_at FROM activation_start_jobs j
      JOIN activation_events e ON e.id=j.event_id
      WHERE j.financial_account_id=? AND j.batch_id IS NULL AND j.next_at<=?
      ORDER BY j.next_at,j.event_id LIMIT 1
    `).get(account,clock());
    if (!row) return;
    const lease = randomUUID();
    db.prepare('UPDATE activation_start_jobs SET next_at=?,lease=? WHERE event_id=?')
      .run(clock()+leaseTime,lease,row.event_id);
    return {...row,lease};
  });
  if (!job) return false;
  const owns = () => db.prepare('SELECT 1 FROM activation_start_jobs WHERE event_id=? AND lease=?').get(job.event_id,job.lease);
  const setEvent = (stage,detail) => db.prepare('UPDATE activation_events SET stage=?,detail=? WHERE id=?').run(stage,detail,job.event_id);
  const finish = (stage,detail,next=null,increment=0) => transaction(db,()=>{
    if (!owns()) return;
    db.prepare('UPDATE activation_start_jobs SET next_at=?,lease=NULL,attempts=attempts+? WHERE event_id=?').run(next,increment,job.event_id);
    setEvent(stage,detail);
  });
  try {
    const existing = activationProduct(db,job.tenant_id);
    if (existing && coveredStart(db,existing,account)) {
      finish('covered','O produto já tem uma cobrança Start.');
      return true;
    }
    const due = startDueDate(job.received_at);
    if (due<today()) throw new ActivationReview('O vencimento original (D+5) já passou. Revise a cobrança.');
    const product = await loadActivationProduct(db,job,{account,provider,loadCompany,demo});
    if (!(product.setup_cents>0)) throw new ActivationReview('Confira o valor do Start nas condições do produto.');
    const form = new URLSearchParams({product:product.id,type:'setup',amount:(product.setup_cents/100).toFixed(2),due});
    db.prepare(`
      INSERT INTO users (name,email,password_hash,active,created_at) VALUES (?,?,?,0,?)
      ON CONFLICT(email) DO NOTHING
    `).run('Automação de Start',automationEmail,'disabled',Math.floor(clock()/1000));
    const userId = db.prepare('SELECT id FROM users WHERE email=? AND active=0').get(automationEmail)?.id;
    if (!userId) throw new ActivationReview('O usuário da automação precisa de revisão.');
    queueClosingBatch(db,{period:due.slice(0,7),account,provider,userId,now:clock(),prepareReceivable:()=>{
      if (!owns()) throw new Error('A tarefa mudou de responsável.');
      const current = activationProduct(db,job.tenant_id);
      if (current?.setup_cents!==product.setup_cents) throw new ActivationReview('O valor do Start mudou. Revise o evento.');
      if (coveredStart(db,current,account)) throw new ActivationReview('O produto já tem uma cobrança Start.');
      try {
        return stageProfileBoleto(db,profileBoletoFields(db,product.customer_id,form));
      } catch (error) {
        throw new ActivationReview(error.message);
      }
    },onQueued:batch=>{
      db.prepare('UPDATE activation_start_jobs SET batch_id=?,next_at=NULL,lease=NULL WHERE event_id=?').run(batch,job.event_id);
      setEvent('prepared','Start encaminhado para emissão automática.');
    }});
  } catch (error) {
    if (error.message==='Já existe um lote desta conta em andamento.') {
      finish('pending','Aguardando a fila de emissão.',clock()+5_000);
    } else if (error instanceof ActivationReview) {
      finish('pending',error.message);
    } else {
      const validation = error instanceof ProviderError && [400,401,403,422].includes(error.status) && !error.rateResetSeconds;
      const wait = Math.max(30,error.rateResetSeconds || 0) * 1000;
      const retry = !validation && job.attempts<4;
      finish('pending',retry ? 'Aguardando nova tentativa de integração.'
        : 'Revise o cadastro, a integração ou a conferência no Asaas.',retry ? clock()+wait : null,1);
    }
  }
  return true;
}

export function startActivationWorker(db,{account,provider,demo}) {
  if (!provider || demo) return;
  let working = false;
  async function tick() {
    if (working) return;
    working = true;
    try {
      await runNextActivationStart(db,{account,provider,loadCompany:async id=>{
        const token = process.env.ATOMOS_CHAT_TOKEN;
        if (!token) throw new ActivationReview('Configure a consulta do ÁtomosChat para completar o cadastro.');
        return (await chatCustomers(token)).find(company=>String(company.id)===id);
      }});
    } catch (error) {
      console.error('Falha na automação de Start:',error.code ?? error.name);
    } finally {
      working = false;
    }
  }
  setInterval(tick,5000).unref();
  void tick();
}
