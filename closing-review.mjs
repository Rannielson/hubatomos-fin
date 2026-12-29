import { billingDueDate, documentNumber, storePayment, timestamp, transaction } from './portfolio.mjs';
import { registerPayer } from './asaas-client.mjs';
import { editCustomer } from './customer-ops.mjs';
import { closingPlan, prepareMonthly, reviewTermsList } from './closing.mjs';

export function closingReview(db,plan,account,key) {
  const [kind,id] = (key ?? '').split(':');
  const item = kind==='item' ? plan.items.find(row=>row.id===id && row.state==='blocked' && row.resolution) : null;
  const payment = kind==='payment' ? plan.unmatched.find(row=>row.id===id) : null;
  const terms = kind==='terms' ? reviewTermsList(db).find(row=>row.id===id) : null;
  if (!item && !payment && !terms) return null;

  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get((item ?? payment ?? terms).customer_id);
  if (item?.resolution==='payer') {
    const payers = db.prepare(`
      SELECT external_id AS id,display_name AS name FROM customer_sources
      WHERE source='asaas' AND source_account=? AND customer_id=? AND source_status='active'
      ORDER BY lower(display_name),external_id
    `).all(account,customer.id);
    const registration = db.prepare('SELECT 1 FROM closing_payer_registrations WHERE financial_account_id=? AND customer_id=?').get(account,customer.id);
    const origin = db.prepare(`
      SELECT source,external_id FROM customer_sources WHERE customer_id=? AND source IN ('atomos_chat','atomos_gestao')
      ORDER BY CASE WHEN source='atomos_chat' THEN 0 ELSE 1 END,external_id LIMIT 1
    `).get(customer.id);
    const registrationLink = origin && '/clientes/cadastrar-asaas?origem='+encodeURIComponent(origin.source)+'&cliente='+encodeURIComponent(origin.external_id);
    return {key,kind:'payer',customer,item,payers,registration,registrationLink};
  }
  if (terms || item?.resolution==='terms') {
    const product = terms ?? reviewTermsList(db).find(row=>row.id===item.customer_product_id);
    return product ? {key,kind:'terms',customer,item,product} : null;
  }
  const products = db.prepare(`
    SELECT cp.id,p.name,pt.plan_name FROM customer_products cp JOIN products p ON p.id=cp.product_id
    LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id WHERE cp.customer_id=? ORDER BY p.name
  `).all(customer.id);
  return {key,kind:'payments',customer,item,products,payments:item?.candidates ?? [payment]};
}

export async function payerCandidates(db,review,account,provider,query) {
  if (!provider?.customers) return review.payers;
  const cpfCnpj = documentNumber(query) ?? (!query ? review.customer.document : null);
  const filters = cpfCnpj ? {cpfCnpj} : query.length>=3 ? {name:query} : null;
  if (!filters) return review.payers;
  const candidates = new Map(review.payers.map(row=>[row.id,row]));
  const source = db.prepare(`
    SELECT c.id,c.name FROM customer_sources cs LEFT JOIN customers c ON c.id=cs.customer_id
    WHERE cs.source='asaas' AND cs.source_account=? AND cs.external_id=?
  `);
  const customerByDocument = db.prepare('SELECT id FROM customers WHERE document=?');
  for (const row of await provider.customers(filters)) {
    if (!row.id || row.deleted || (cpfCnpj && documentNumber(row.cpfCnpj)!==cpfCnpj)) continue;
    const owner = source.get(account,row.id);
    const document = documentNumber(row.cpfCnpj);
    const otherDocument = document && customerByDocument.get(document)?.id;
    const blockedReason = owner?.id && owner.id!==review.customer.id
      ? 'Já vinculado no ÁtomosHub a '+owner.name+'.'
      : (otherDocument && otherDocument!==review.customer.id) ||
        (document && review.customer.document && document!==review.customer.document && !owner?.id)
        ? 'O CPF/CNPJ do pagador é diferente do cadastro da Carteira.'
        : null;
    candidates.set(row.id,{id:row.id,name:row.name || 'Pagador Asaas',company:row.company,document,blockedReason});
  }
  return [...candidates.values()].slice(0,20);
}


export async function resolveClosingReview(db,{period,account,provider,review,form}) {
  const action = form.get('action');
  const kind = review.kind;
  if (kind==='payer' && ['payer','payer-create'].includes(action)) {
    let id = form.get('payer');
    if (action==='payer' && review.payers.some(row=>row.id===id)) return editCustomer(db,review.customer.id,account,form);
    const selected = action==='payer-create' && !review.payers.length
      ? await registerPayer(db,review.customer,account,provider)
      : (await payerCandidates(db,review,account,provider,(form.get('q') ?? '').trim().slice(0,100))).find(row=>row.id===id);
    if (!selected) throw new Error('Selecione um pagador disponível para este cliente.');
    if (selected.blockedReason) throw new Error(selected.blockedReason);
    id = selected.id;

    // Bring the selected payer’s current charges into the plan before making it eligible.
    const payments = await provider.payments({customer:id,'dueDate[ge]':period+'-01','dueDate[le]':billingDueDate(period,31)});
    if (payments.some(row=>row.customer!==id || !row.dueDate?.startsWith(period))) {
      throw new Error('O Asaas retornou cobranças fora da consulta. Tente novamente.');
    }
    return transaction(db,()=>{
      const current = closingReview(db,closingPlan(db,period,account),account,review.key);
      if (current?.kind!=='payer') throw new Error('A situação do pagador mudou. Atualize o fechamento.');
      const owner = db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?").get(account,id)?.customer_id;
      if (owner && owner!==review.customer.id) throw new Error('Este pagador já está vinculado a outro cliente.');
      const previousPayments = db.prepare('SELECT 1 FROM payments WHERE financial_account_id=? AND external_payer_id=? AND customer_id IS NOT NULL AND customer_id<>?').get(account,id,review.customer.id);
      if (previousPayments) throw new Error('Há cobranças deste pagador vinculadas a outro cliente.');
      db.prepare(`
        INSERT INTO customer_sources VALUES ('asaas',?,?,?,?,'active',NULL,?)
        ON CONFLICT(source,source_account,external_id) DO UPDATE SET
          customer_id=excluded.customer_id,display_name=excluded.display_name,source_status='active',synchronized_at=excluded.synchronized_at
      `).run(account,id,review.customer.id,selected.name,timestamp());
      db.prepare('UPDATE payments SET customer_id=? WHERE financial_account_id=? AND external_payer_id=? AND customer_id IS NULL').run(review.customer.id,account,id);
      for (const payment of payments) {
        if (!storePayment(db,account,payment,review.customer.id)) throw new Error('O Asaas retornou uma cobrança incompleta.');
      }
      form.set('action','payer');
      form.set('payer',id);
      editCustomer(db,review.customer.id,account,form);
      db.prepare('DELETE FROM closing_payer_registrations WHERE financial_account_id=? AND customer_id=?').run(account,review.customer.id);
      return action==='payer-create' ? 'Pagador cadastrado no Asaas e vinculado.' : 'Pagador vinculado.';
    });
  }
  if (kind==='terms' && action==='terms' && form.get('product')===review.product.id) {
    const message = editCustomer(db,review.customer.id,account,form);
    prepareMonthly(db,period);
    return message;
  }
  if (kind==='payments' && ['classify','outside'].includes(action) && review.payments.some(row=>row.id===form.get('payment'))) {
    if (action==='classify') form.set('period',period);
    return editCustomer(db,review.customer.id,account,form,{allowAmountDifference:form.get('allow_amount_difference')==='yes'});
  }
  throw new Error('A pendência mudou. Atualize o fechamento antes de continuar.');
}
