import { randomUUID } from 'node:crypto';
import { ProviderError, chatCustomers, gestaoCustomers } from './providers.mjs';
import { validEmail } from './auth.mjs';
import { storeCustomerProfiles } from './customer-profile.mjs';
import { addSourceProduct, digits, documentNumber, timestamp, transaction } from './portfolio.mjs';

export const registrationSources = {atomos_chat:'ÁtomosChat',atomos_gestao:'ÁtomosGestão'};
const clean = (value,limit=150) => String(value ?? '').trim().slice(0,limit);

export function registrationOrigin(row,current) {
  const statuses = {active:'active',trial:'trial',cancelled:'cancelled',suspended:'suspended',ativa:'active',inativa:'cancelled',suspensa:'suspended'};
  return {id:String(row.id),name:clean(row.legal_name || row.name || row.nome),document:documentNumber(row.document) || current?.document,
    status:statuses[row.status] ?? 'suspended',customerId:current?.customer_id,documentInPortfolio:current?.document,
    email:clean(row.financial?.billing_email || row.contact?.email,254),mobilePhone:digits(row.contact?.phone).replace(/^55(?=\d{10,11}$)/,''),
    postalCode:digits(row.address?.cep),address:clean(row.address?.street),addressNumber:clean(row.address?.number,20),
    complement:clean(row.address?.complement,150),province:clean(row.address?.neighborhood)};
}

export async function registrationOrigins(db,source,demo) {
  const local = db.prepare(`
    SELECT cs.external_id,cs.display_name,cs.source_status,cs.customer_id,c.document
    FROM customer_sources cs LEFT JOIN customers c ON c.id=cs.customer_id
    WHERE cs.source=? AND cs.source_account=''
  `).all(source);
  if (demo) return local.map(row=>({id:row.external_id,name:row.display_name,document:row.document,status:row.source_status,customerId:row.customer_id}));
  const chat = source==='atomos_chat';
  const token = process.env[chat?'ATOMOS_CHAT_TOKEN':'ATOMOS_GESTAO_TOKEN'];
  if (!token) throw new Error('A integração com '+registrationSources[source]+' não está configurada.');
  const rows = await (chat?chatCustomers:gestaoCustomers)(token);
  const known = new Map(local.map(row=>[row.external_id,row]));
  return rows.filter(row=>row.id!=null && (row.legal_name || row.name || row.nome))
    .map(row=>registrationOrigin(row,known.get(String(row.id))));
}

export function registrationFields(origin,form) {
  const fields = {name:origin.name,cpfCnpj:origin.document ?? '',email:origin.email ?? '',mobilePhone:origin.mobilePhone ?? '',
    postalCode:origin.postalCode ?? '',address:origin.address ?? '',addressNumber:origin.addressNumber ?? '',
    complement:origin.complement ?? '',province:origin.province ?? ''};
  if (!form) return fields;
  for (const key of Object.keys(fields)) fields[key]=clean(form.get(key),key==='email'?254:150);
  return fields;
}

function existingPortfolioCustomer(db,source,origin,document) {
  const bound = db.prepare(`
    SELECT c.* FROM customer_sources cs JOIN customers c ON c.id=cs.customer_id
    WHERE cs.source=? AND cs.source_account='' AND cs.external_id=?
  `).get(source,origin.id);
  if (bound && bound.document!==document) throw new Error('O CPF/CNPJ diverge do cadastro vinculado na Carteira.');
  return bound ?? db.prepare('SELECT * FROM customers WHERE document=?').get(document);
}

export async function registrationCheck(db,{source,origin,document,account,provider,demo}) {
  if (!provider) throw new Error('Configure a integração com o Asaas para continuar.');
  const customer = existingPortfolioCustomer(db,source,origin,document);
  if (customer && db.prepare(`
    SELECT 1 FROM product_billing_payers pb JOIN customer_products cp ON cp.id=pb.customer_product_id
    WHERE pb.financial_account_id=? AND cp.customer_id=? AND cp.product_id=?
  `).get(account,customer.id,source==='atomos_chat'?'chat':'gestao')) {
    throw new Error('Este produto já possui um pagador definido no cadastro do cliente.');
  }
  const candidates = (await provider.customers({cpfCnpj:document})).filter(row=>row.id && !row.deleted && documentNumber(row.cpfCnpj)===document);
  if (demo && customer && !candidates.length) {
    candidates.push(...db.prepare(`
      SELECT external_id AS id,display_name AS name FROM customer_sources
      WHERE source='asaas' AND source_account=? AND customer_id=? AND source_status='active'
    `).all(account,customer.id));
  }
  const owner = db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?");
  return {candidates:candidates.map(row=>{
    const linkedCustomer = owner.get(account,row.id)?.customer_id;
    return {id:row.id,name:row.name,available:!linkedCustomer || linkedCustomer===customer?.id};
  })};
}

function contactPayload(fields) {
  const phone = digits(fields.mobilePhone);
  const postalCode = digits(fields.postalCode);
  return Object.fromEntries(Object.entries({
    email:fields.email,phone:phone.length===10 ? phone : '',mobilePhone:phone.length===11 ? phone : '',
    postalCode,address:fields.address,addressNumber:fields.addressNumber,complement:fields.complement,province:fields.province,
  }).filter(([,value])=>value));
}

async function fillMissingAsaasFields(provider,id,document,fields) {
  if (!provider?.customer || !provider.updateCustomer) return null;
  const current = await provider.customer(id);
  if (current.id!==id || current.deleted || documentNumber(current.cpfCnpj)!==document) {
    throw new Error('O cadastro do pagador mudou no Asaas. Consulte novamente.');
  }
  const patch = Object.fromEntries(Object.entries(contactPayload(fields)).filter(([key])=>!String(current[key] ?? '').trim()));
  const changed = Object.keys(patch);
  if (!changed.length) return current;
  const updated = await provider.updateCustomer(id,patch);
  if (updated.id!==id || documentNumber(updated.cpfCnpj)!==document || changed.some(key=>!String(updated[key] ?? '').trim())) {
    throw new Error('O Asaas não confirmou todos os dados. Confira o cadastro antes de tentar novamente.');
  }
  return updated;
}

export async function saveAsaasRegistration(db,{source,origin,fields,account,provider,demo,action,payerId}) {
  const document = documentNumber(fields.cpfCnpj);
  if (!document || !fields.name) throw new Error('Informe o nome e um CPF/CNPJ válido.');
  if (origin.document && documentNumber(origin.document)!==document) throw new Error('O CPF/CNPJ precisa corresponder ao cadastro de origem.');
  if (fields.email && !validEmail(fields.email)) throw new Error('Informe um e-mail válido.');
  const mobile = digits(fields.mobilePhone);
  const postal = digits(fields.postalCode);
  if (mobile && !/^\d{10,11}$/.test(mobile)) throw new Error('Informe o telefone com DDD, com 10 ou 11 dígitos.');
  if (postal && postal.length!==8) throw new Error('Informe um CEP com oito dígitos.');
  const checked = await registrationCheck(db,{source,origin,document,account,provider,demo});
  const candidate = action==='link' && checked.candidates.find(row=>row.id===payerId && row.available);
  if ((action==='link' && !candidate) || (action==='create' && checked.candidates.length)) {
    throw new Error('A situação do cadastro mudou no Asaas. Confira os resultados antes de continuar.');
  }
  if (!['create','link'].includes(action)) throw new Error('Operação inválida.');
  const customer = transaction(db,()=>{
    let local = existingPortfolioCustomer(db,source,origin,document);
    if (!local) {
      db.prepare('INSERT INTO customers VALUES (?,?,?) ON CONFLICT DO NOTHING').run(randomUUID(),fields.name,document);
      local = db.prepare('SELECT * FROM customers WHERE document=?').get(document);
    }
    db.prepare(`
      INSERT INTO customer_sources VALUES (?,'',?,?,?, ?,NULL,?)
      ON CONFLICT(source,source_account,external_id) DO UPDATE SET customer_id=excluded.customer_id
    `).run(source,origin.id,local.id,origin.name,origin.status,timestamp());
    const localProduct = db.prepare('SELECT 1 FROM customer_products WHERE customer_id=? AND product_id=?').get(local.id,source==='atomos_chat'?'chat':'gestao');
    const originProduct = db.prepare('SELECT 1 FROM source_products WHERE source=? AND external_id=?').get(source,origin.id);
    if (!originProduct && !localProduct) addSourceProduct(db,source,origin.id,local.id,source==='atomos_chat'?'chat':'gestao',origin.status);
    return local;
  });
  const payer = candidate || await registerPayer(db,customer,account,provider,{name:fields.name,...contactPayload(fields)});
  const payerProfile = candidate ? await fillMissingAsaasFields(provider,payer.id,document,fields) : payer;
  transaction(db,()=>{
    const row = db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?").get(account,payer.id);
    if (row?.customer_id && row.customer_id!==customer.id) throw new Error('O pagador já está vinculado a outro cliente na Carteira.');
    if (db.prepare('SELECT 1 FROM payments WHERE financial_account_id=? AND external_payer_id=? AND customer_id IS NOT NULL AND customer_id<>?').get(account,payer.id,customer.id)) {
      throw new Error('Há cobranças desse pagador em outro cadastro. Revise o vínculo antes de continuar.');
    }
    db.prepare(`
      INSERT INTO customer_sources VALUES ('asaas',?,?,?,?,'active',NULL,?)
      ON CONFLICT(source,source_account,external_id) DO UPDATE SET customer_id=excluded.customer_id,
        source_status=excluded.source_status,synchronized_at=excluded.synchronized_at
    `).run(account,payer.id,customer.id,payer.name || customer.name,timestamp());
    if (payerProfile) storeCustomerProfiles(db,'asaas',account,[payerProfile]);
    db.prepare('UPDATE payments SET customer_id=? WHERE financial_account_id=? AND external_payer_id=? AND customer_id IS NULL').run(customer.id,account,payer.id);
    db.prepare('DELETE FROM closing_payer_registrations WHERE financial_account_id=? AND customer_id=?').run(account,customer.id);
  });
  return customer.id;
}

export async function registerPayer(db,customer,account,provider,fields={}) {
  if (!provider?.createCustomer || !customer.document) throw new Error('Informe o CPF/CNPJ do cliente para cadastrar o pagador.');
  const existing = await provider.customers({cpfCnpj:customer.document});
  if (existing.some(row=>!row.deleted && documentNumber(row.cpfCnpj)===customer.document)) {
    throw new Error('Já existe um cadastro no Asaas com esse CPF/CNPJ. Busque e vincule o pagador.');
  }
  const claimed = transaction(db,()=>{
    const linked = db.prepare("SELECT 1 FROM customer_sources WHERE source='asaas' AND source_account=? AND customer_id=? AND source_status='active'").get(account,customer.id);
    return !linked && db.prepare('INSERT INTO closing_payer_registrations VALUES (?,?,?) ON CONFLICT DO NOTHING')
      .run(account,customer.id,timestamp()).changes;
  });
  if (!claimed) throw new Error('Já há uma solicitação de cadastro. Consulte o pagador existente antes de tentar novamente.');
  try {
    const created = await provider.createCustomer({...fields,name:fields.name || customer.name,cpfCnpj:customer.document,externalReference:'carteira:'+customer.id});
    if (!created.id || created.deleted || documentNumber(created.cpfCnpj)!==customer.document) throw new Error();
    return {...created,name:created.name || customer.name};
  } catch (error) {
    if (error instanceof ProviderError && [400,401,403,422,429].includes(error.status)) {
      db.prepare('DELETE FROM closing_payer_registrations WHERE financial_account_id=? AND customer_id=?').run(account,customer.id);
      throw new Error('O Asaas recusou o cadastro. Confira o CPF/CNPJ e tente novamente.');
    }
    throw new Error('Não foi possível confirmar o cadastro. Pesquise novamente pelo CPF/CNPJ antes de criar outro pagador.');
  }
}

