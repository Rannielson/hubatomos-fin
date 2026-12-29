import { randomUUID } from 'node:crypto';
import { currentPeriod, today, transaction } from './portfolio.mjs';

const get = (form, name) => (form.get(name) ?? '').trim();
const required = (condition, message) => { if (!condition) throw new Error(message); };

function money(input) {
  if (!input) return null;
  required(/^\d{1,8}([,.]\d{1,2})?$/.test(input),'Informe os valores no formato 1234,56.');
  return Math.round(Number(input.replace(',','.'))*100);
}

function date(input) {
  if (!input) return null;
  const full = new Date(input+'T00:00:00.000Z');
  required(/^\d{4}-\d{2}-\d{2}$/.test(input) && Number.isFinite(full.valueOf()) && full.toISOString().slice(0,10)===input,'Informe uma data válida.');
  return input;
}

function ownedProduct(db, customerId, id) {
  const item = db.prepare(`
    SELECT cp.*,t.plan_name,t.monthly_cents,t.setup_cents,t.due_day,t.approved FROM customer_products cp
    LEFT JOIN product_terms t ON t.customer_product_id=cp.id WHERE cp.id=? AND cp.customer_id=?
  `).get(id,customerId);
  required(item,'Produto indisponível para esse cliente.');
  return item;
}

function saveTerms(db, customerId, form) {
  const product = ownedProduct(db,customerId,get(form,'product'));
  const plan = get(form,'plan');
  const monthly = money(get(form,'monthly'));
  const setup = money(get(form,'setup'));
  const due = get(form,'due');
  const approved = get(form,'approved')==='yes';
  required(plan.length<=100,'Use até 100 caracteres no nome do plano.');
  required(!due || (/^\d{1,2}$/.test(due) && Number(due)>=1 && Number(due)<=31),'Informe um dia de vencimento entre 1 e 31.');
  required(!approved || (monthly!==null && due),'Preencha a mensalidade e o vencimento para aprovar as condições.');
  db.prepare(`
    INSERT INTO product_terms (customer_product_id,plan_name,monthly_cents,setup_cents,due_day,approved) VALUES (?,?,?,?,?,?)
    ON CONFLICT(customer_product_id) DO UPDATE SET
      plan_name=excluded.plan_name,monthly_cents=excluded.monthly_cents,setup_cents=excluded.setup_cents,due_day=excluded.due_day,approved=excluded.approved
  `).run(product.id,plan || null,monthly,setup,due ? Number(due) : null,Number(approved));
  return 'Condições comerciais salvas.';
}

function saveContract(db, customerId, form) {
  const product = ownedProduct(db,customerId,get(form,'product'));
  const start = date(get(form,'start'));
  const end = date(get(form,'end'));
  const predecessor = get(form,'renewed') || null;
  required(start && (!end || end>=start),'Informe o início e um término igual ou posterior.');
  return transaction(db, () => {
    if (predecessor) {
      const previous = db.prepare('SELECT * FROM contracts WHERE id=? AND customer_product_id=?').get(predecessor,product.id);
      required(previous && previous.start_date<start,'A renovação precisa começar após o contrato anterior.');
      required(!db.prepare('SELECT 1 FROM contracts WHERE renewed_from=?').get(predecessor),'Esse contrato já tem uma renovação.');
      if (!previous.end_date) {
        const prior = new Date(start+'T00:00:00.000Z');
        prior.setUTCDate(prior.getUTCDate()-1);
        db.prepare('UPDATE contracts SET end_date=? WHERE id=?').run(prior.toISOString().slice(0,10),predecessor);
      }
    }
    required(!db.prepare(`
      SELECT 1 FROM contracts WHERE customer_product_id=? AND start_date<=coalesce(?, '9999-12-31') AND coalesce(end_date, '9999-12-31')>=?
    `).get(product.id,end,start),'Há um contrato com datas que se sobrepõem.');
    const reference = get(form,'document');
    required(reference.length<=400,'Use até 400 caracteres na referência do contrato.');
    db.prepare('INSERT INTO contracts VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),product.id,predecessor,product.plan_name,start,end,product.monthly_cents,product.setup_cents,product.due_day,reference || null);
    // Contracts always use the commercial conditions at the time they are recorded.
    return predecessor ? 'Renovação registrada.' : 'Contrato registrado.';
  });
}

function selectPayer(db, customerId, account, form) {
  const payer = get(form,'payer');
  required(db.prepare(`
    SELECT 1 FROM customer_sources WHERE source='asaas' AND external_id=? AND customer_id=? AND source_account=? AND source_status='active'
  `).get(payer,customerId,account),'Selecione um pagador válido.');
  db.prepare(`
    INSERT INTO billing_payers VALUES (?,?,?) ON CONFLICT(customer_id,financial_account_id) DO UPDATE SET external_payer_id=excluded.external_payer_id
  `).run(customerId,account,payer);
  return 'Pagador selecionado.';
}

function existingStart(db,productId,contractId) {
  const firstContract = db.prepare('SELECT id FROM contracts WHERE customer_product_id=? ORDER BY start_date LIMIT 1').get(productId);
  return db.prepare(`
    SELECT r.* FROM receivables r WHERE r.customer_product_id=? AND r.type_code='setup'
      AND (r.contract_id=? OR (r.contract_id IS NULL AND ?=1))
    ORDER BY EXISTS(SELECT 1 FROM payment_items i WHERE i.receivable_id=r.id) DESC,
      EXISTS(SELECT 1 FROM issue_attempts a WHERE a.receivable_id=r.id AND a.state<>'rejected') DESC,
      CASE WHEN r.contract_id IS NULL THEN 1 ELSE 0 END, r.due_date, r.id
    LIMIT 1
  `).get(productId,contractId,Number(!contractId || firstContract?.id===contractId));
}

function stageStart(db,customerId,form) {
  const product = ownedProduct(db,customerId,get(form,'product'));
  const due = date(get(form,'due'));
  const period = currentPeriod();
  required(due && due>=today() && due.startsWith(period),'Informe um vencimento válido para a competência atual.');
  required(db.prepare('SELECT allows_billing FROM customer_effective_situations WHERE customer_id=?').get(customerId)?.allows_billing,'A situação do cliente impede a preparação de cobranças.');
  required(product.status==='active' && product.approved && product.setup_cents>0,'Aprovar as condições de Start antes de preparar a cobrança.');
  const contract = db.prepare(`
    SELECT id FROM contracts WHERE customer_product_id=? AND start_date<=? AND (end_date IS NULL OR end_date>=?) ORDER BY start_date DESC LIMIT 1
  `).get(product.id,due,due);
  required(contract,'Cadastre um contrato vigente para preparar o Start.');
  const existing = existingStart(db,product.id,contract.id);
  required(!existing,'Já existe um Start vinculado a esse contrato.');
  db.prepare(`
    INSERT INTO receivables VALUES (?,?,?,?,'setup',?,?,?)
  `).run(randomUUID(),customerId,product.id,contract.id,period,due,product.setup_cents);
  return 'Start incluído no fechamento.';
}

export function profileBoletoFields(db,customerId,form) {
  const product = ownedProduct(db,customerId,get(form,'product'));
  const due = date(get(form,'due'));
  const amount = money(get(form,'amount'));
  const type = get(form,'type');
  required(due && due>=today(),'Informe um vencimento a partir de hoje.');
  required(amount>0,'Informe um valor maior que zero.');
  required(['monthly','setup'].includes(type),'Selecione o tipo de boleto.');
  required(product.status==='active' && product.approved,'Revise e aprove as condições do produto antes de emitir.');
  const situation = db.prepare('SELECT allows_billing FROM customer_effective_situations WHERE customer_id=?').get(customerId);
  required(situation?.allows_billing,'A situação do cliente impede emitir boletos.');
  const contract = db.prepare(`
    SELECT id FROM contracts WHERE customer_product_id=? AND start_date<=? AND (end_date IS NULL OR end_date>=?)
    ORDER BY start_date DESC LIMIT 1
  `).get(product.id,due,due);
  const hasContracts = db.prepare('SELECT 1 FROM contracts WHERE customer_product_id=?').get(product.id);
  required(contract || !hasContracts,'Cadastre um contrato vigente no vencimento informado.');
  return {product,customerId,due,amount,type,period:due.slice(0,7),contractId:contract?.id ?? null};
}

export function stageProfileBoleto(db,fields) {
  const {product,customerId,due,amount,type,period,contractId} = fields;
  const existing = type==='monthly'
    ? db.prepare("SELECT * FROM receivables WHERE customer_product_id=? AND type_code='monthly' AND billing_period=?").get(product.id,period)
    : existingStart(db,product.id,contractId);
  if (existing) {
    required(!db.prepare('SELECT 1 FROM payment_items WHERE receivable_id=? LIMIT 1').get(existing.id),
      'Já existe um boleto vinculado a esse produto e tipo. Confira o histórico.');
    required(!db.prepare("SELECT 1 FROM issue_attempts WHERE receivable_id=? AND state<>'rejected'").get(existing.id),
      'Já existe uma emissão para este boleto. Confira o fechamento.');
  }
  const id = existing?.id ?? randomUUID();
  if (existing) {
    db.prepare('UPDATE receivables SET due_date=?,amount_cents=?,billing_period=?,contract_id=? WHERE id=?')
      .run(due,amount,period,contractId,id);
  } else {
    db.prepare('INSERT INTO receivables VALUES (?,?,?,?,?,?,?,?)').run(id,customerId,product.id,contractId,type,period,due,amount);
  }
  db.prepare('INSERT INTO manual_receivables VALUES (?) ON CONFLICT DO NOTHING').run(id);
  return id;
}

function inspectPayment(db,customerId,account,form,outside,{allowAmountDifference=false}={}) {
  return transaction(db, () => {
    const payment = db.prepare('SELECT * FROM payments WHERE id=? AND customer_id=? AND financial_account_id=?')
      .get(get(form,'payment'),customerId,account);
    required(payment,'Cobrança indisponível.');
    required(!db.prepare('SELECT 1 FROM payment_items WHERE payment_id=? AND released_at IS NULL').get(payment.id),'A cobrança já tem vínculo.');
    if (outside) {
      const note = get(form,'note');
      required(note.length>=8 && note.length<=300,'Justifique a classificação em 8 a 300 caracteres.');
      db.prepare(`
        INSERT INTO payment_reviews VALUES (?,?) ON CONFLICT(payment_id) DO UPDATE SET note=excluded.note
      `).run(payment.id,note);
      return 'Cobrança marcada como fora da carteira.';
    }
    const product = ownedProduct(db,customerId,get(form,'product'));
    const type = get(form,'type');
    const period = get(form,'period');
    required(['monthly','setup'].includes(type) && /^\d{4}-(0[1-9]|1[0-2])$/.test(period),'Informe a natureza e uma competência válida.');
    linkPayment(db,payment,product,type,period,{allowAmountDifference});
    return 'Cobrança vinculada ao produto e à natureza.';
  });
}

// Callers hold a transaction while selecting and linking a payment.
export function linkPayment(db,payment,product,type,period,{allowAmountDifference=false}={}) {
  const customerId = product.customer_id;
  required(payment.customer_id===customerId,'A cobrança pertence a outro cliente.');
  const contract = db.prepare(`
    SELECT id FROM contracts WHERE customer_product_id=? AND start_date<=? AND (end_date IS NULL OR end_date>=?) ORDER BY start_date DESC LIMIT 1
  `).get(product.id,payment.due_date,payment.due_date);
  const existing = type==='monthly'
    ? db.prepare("SELECT * FROM receivables WHERE type_code='monthly' AND customer_product_id=? AND billing_period=?").get(product.id,period)
    : contract && db.prepare("SELECT * FROM receivables WHERE type_code='setup' AND contract_id=?").get(contract.id);
  if (existing) {
    required(!db.prepare('SELECT 1 FROM issue_attempts WHERE receivable_id=? AND state IN (\'sending\',\'unknown\',\'done\')').get(existing.id),
      'Existe uma emissão em conciliação para esta cobrança.');
    required(!db.prepare('SELECT 1 FROM payment_items WHERE receivable_id=? AND released_at IS NULL').get(existing.id),
      'Já existe uma cobrança vinculada a esse produto, natureza e competência.');
    required(existing.billing_period===period,'A competência diverge da cobrança preparada.');
    required(existing.amount_cents===payment.amount_cents || allowAmountDifference,'O valor diverge da cobrança preparada. Confira os dados antes de autorizar o vínculo.');
  }
  const id = existing?.id ?? randomUUID();
  if (!existing) db.prepare('INSERT INTO receivables VALUES (?,?,?,?,?,?,?,?)')
    .run(id,customerId,product.id,contract?.id ?? null,type,period,payment.due_date,payment.amount_cents);
  db.prepare('INSERT INTO payment_items VALUES (?,?,?,NULL)').run(payment.id,customerId,id);
  db.prepare('DELETE FROM payment_reviews WHERE payment_id=?').run(payment.id);
}

export function editCustomer(db,id,account,form,options) {
  const action = get(form,'action');
  switch (action) {
    case 'terms': return saveTerms(db,id,form);
    case 'contract': return saveContract(db,id,form);
    case 'payer': return selectPayer(db,id,account,form);
    case 'start': return stageStart(db,id,form);
    case 'classify': return inspectPayment(db,id,account,form,false,options);
    case 'outside': return inspectPayment(db,id,account,form,true);
    default: throw new Error('Ação não reconhecida.');
  }
}
