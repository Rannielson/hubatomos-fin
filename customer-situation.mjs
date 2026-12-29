import { timestamp } from './portfolio.mjs';

export const customerSituations = {
  active: ['Ativo','good'],
  delinquent: ['Inadimplente','warn'],
  suspended: ['Suspenso','warn'],
  trial: ['Inativo - Teste','neutral'],
  cancelled: ['Cancelado','danger'],
};

export const financialSelections = {
  auto:['Automático pelo Asaas','neutral'],
  active:customerSituations.active,
  delinquent:customerSituations.delinquent,
  suspended:customerSituations.suspended,
  cancelled:customerSituations.cancelled,
  trial:['Em teste','neutral'],
};

export const customerFilters = {
  ativos: {label:'Ativos', financial:'active'},
  inadimplentes: {label:'Inadimplentes', financial:'delinquent'},
  suspensos: {label:'Suspensos', financial:'suspended'},
  cancelados: {label:'Cancelados', financial:'cancelled'},
  teste: {label:'Em teste', financial:'trial'},
  'sem-vinculo': {label:'Sem vínculo no Asaas', financial:'unlinked'},
  todos: {label:'Todos'},
  reconciliar: {label:'Para conciliar'},
};

export function matchesCustomerFilter(customer, filter) {
  const {financial} = customerFilters[filter];
  return !financial || customer.financial_situation===financial;
}

function readSituation(db,form,options) {
  const customer = form?.get('customer');
  const situation = form?.get('situation');
  if (!db.prepare('SELECT 1 FROM customer_products WHERE customer_id=?').get(customer ?? '')) {
    throw new Error('Cliente indisponível.');
  }
  if (!Object.hasOwn(options,situation)) throw new Error('Selecione uma situação válida.');

  let date = null;
  let reason = null;
  if (situation==='cancelled') {
    date = form.get('date') ?? '';
    reason = (form.get('reason') ?? '').trim();
    const parsed = new Date(date+'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==date) {
      throw new Error('Informe uma data de cancelamento válida.');
    }
    if (!reason || reason.length>2000) throw new Error('Informe o motivo do cancelamento em até 2.000 caracteres.');
  }

  return {customer,situation,date,reason};
}

export function changeCustomerSituation(db,form,userId) {
  const {customer,situation,date,reason}=readSituation(db,form,customerSituations);
  db.prepare(`
    INSERT INTO customer_situation_changes (customer_id,situation,cancellation_date,cancellation_reason,changed_by,changed_at)
    VALUES (?,?,?,?,?,?)
  `).run(customer,situation,date,reason,userId,timestamp());
}


export function changeCustomerFinancialSituation(db,account,form,userId) {
  const {customer,situation,date,reason}=readSituation(db,form,financialSelections);
  db.prepare(`
    INSERT INTO customer_financial_situation_changes
      (financial_account_id,customer_id,situation,cancellation_date,cancellation_reason,changed_by,changed_at)
    VALUES (?,?,?,?,?,?,?)
  `).run(account,customer,situation,date,reason,userId,timestamp());
}
