import { SaxesParser } from 'saxes';
import { amountCents,dateOnly,timestamp,today,transaction } from './portfolio.mjs';
import { FinanceInputError } from './finance.mjs';

export const fiscalPath = '/financeiro/notas-fiscais';
const namespace = 'http://www.sped.fazenda.gov.br/nfse';
export const fiscalKeyPattern = /^[0-9]{9}[0-9A-Z]{14}[0-9]{26}[0-9]$/;
const validPayment = /^pay_[a-z0-9]+(?:_[a-z0-9]+)*$/i;
const received = ['RECEIVED','RECEIVED_IN_CASH'];
const ensure = (condition,message) => { if (!condition) throw new FinanceInputError(message); };
const licenseCodes = {service_code:'010501',nbs:'111032200'};
const manualProducts = {
  chat:{name:'ÁtomosChat',codes:licenseCodes},
  gestao:{name:'ÁtomosGestão',codes:licenseCodes},
};

function manualProductFromDescription(description) {
  const label=description.normalize('NFD').replace(/\p{Diacritic}/gu,'').trim().toLowerCase();
  const product=label.match(/^atomos\s*(chat|gestao)\s*(?:[·–—-]\s*)?(?:mensalidade\b|competencia\b|licenciamento\b|\d{2}\/\d{4}\b|$)/u)?.[1];
  if (!product || /atomos\s*(chat|gestao)/u.test(label.replace(/^atomos\s*(chat|gestao)/u,''))) return null;
  return manualProducts[product];
}

function manualDescription(product,competence,customer) {
  const [year,month]=competence.split('-');
  return `${product} · Competência ${month}/${year} · ${customer}`;
}

export function canManuallyIssue(row) {
  return received.includes(row.status) && !row.access_key && !row.fiscal_dps &&
    !['pending','sending','authorized'].includes(row.fiscal_state);
}

export function manualFiscalDraft(db,account,row,remote) {
  ensure(canManuallyIssue(row),'Esta cobrança já tem nota, está em processamento ou ainda não foi recebida.');
  ensure(validPayment.test(row.external_id),'Cobrança do Asaas inválida.');
  ensure(row.customer_id && /^\d{11}(\d{3})?$/.test(row.document ?? ''),'Vincule um cliente com CPF ou CNPJ à cobrança.');
  ensure(remote && remote.id===row.external_id && remote.customer===row.external_payer_id &&
    !remote.deleted && received.includes(remote.status),'O Asaas não confirmou o recebimento desta cobrança.');
  const amount=amountCents(remote.originalValue ?? remote.value);
  ensure(amount>0,'O Asaas não informou o valor original desta cobrança.');
  ensure(!(remote.refunds?.length),'Esta cobrança tem registro de estorno no Asaas. Confira antes de emitir.');
  const linked=db.prepare(`
    SELECT DISTINCT cp.product_id,p.name AS product_name,f.service_code,f.nbs
    FROM payment_items i JOIN receivables r ON r.id=i.receivable_id
    JOIN customer_products cp ON cp.id=r.customer_product_id
    JOIN products p ON p.id=cp.product_id
    LEFT JOIN fiscal_rules f ON f.customer_product_id=cp.id AND f.financial_account_id=?
    WHERE i.payment_id=? AND i.released_at IS NULL
  `).all(account,row.id);
  const originalDescription=remote.description ?? row.description ?? '';
  let codes,product;
  if (linked.length===1) {
    const rule=linked[0];
    product=rule.product_name;
    codes=rule.service_code && rule.nbs ? rule : manualProducts[rule.product_id]?.codes;
  } else if (linked.length===0) {
    const inferred=manualProductFromDescription(originalDescription);
    product=inferred?.name;
    codes=inferred?.codes;
  }
  const receivedOn=dateOnly(remote.paymentDate);
  const customer=row.customer_name?.trim();
  const standardDescription=Boolean(product && receivedOn && customer);
  const description=standardDescription ? manualDescription(product,receivedOn,customer) : originalDescription;
  return {amount,receivedOn,description,product,customer,standardDescription,service:codes?.service_code ?? '',nbs:codes?.nbs ?? ''};
}

export function queueManualFiscal(db,{account,row,draft,userId,form}) {
  const competence=dateOnly(form.get('competencia'));
  const service=String(form.get('servico') ?? '').trim().replaceAll('.','');
  const nbs=String(form.get('nbs') ?? '').trim().replaceAll('.','');
  const enteredDescription=String(form.get('descricao') ?? '').trim();
  ensure(competence && competence<=today(),'Informe uma competência válida e que não seja futura.');
  const description=draft.standardDescription && enteredDescription===draft.description
    ? manualDescription(draft.product,competence,draft.customer) : enteredDescription;
  ensure(/^\d{6}$/.test(service) && /^\d{9}$/.test(nbs),'Preencha o código nacional do serviço e o NBS.');
  ensure(description.length>=3 && description.length<=1700,'Informe a descrição do serviço, com até 1.700 caracteres.');
  ensure(form.get('valor')===String(draft.amount),'O valor original mudou no Asaas. Confira o valor atualizado.');
  ensure(form.get('confirmar')==='1','Confirme que a cobrança ainda não tem NFS-e emitida.');
  return transaction(db,()=>{
    const payment=paymentFor(db,account,row.external_id);
    ensure(payment?.customer_id===row.customer_id && received.includes(payment.status) &&
      !db.prepare('SELECT 1 FROM fiscal_notes WHERE payment_id=?').get(row.id),'A situação da cobrança mudou. Atualize a consulta.');
    const now=timestamp();
    const saved=db.prepare(`
      INSERT INTO fiscal_jobs (financial_account_id,external_payment_id,state,next_at,created_at)
      VALUES (?,?,'pending',?,?)
      ON CONFLICT(financial_account_id,external_payment_id) DO UPDATE SET state='pending',
        next_at=excluded.next_at,created_at=excluded.created_at,detail=NULL
      WHERE fiscal_jobs.state IN ('review','skipped') AND fiscal_jobs.dps_id IS NULL
    `).run(account,row.external_id,now,now);
    ensure(saved.changes,'Já existe uma emissão em andamento para esta cobrança.');
    db.prepare(`
      INSERT INTO fiscal_manual_requests VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(financial_account_id,external_payment_id) DO UPDATE SET customer_id=excluded.customer_id,
        competence=excluded.competence,service_code=excluded.service_code,nbs=excluded.nbs,
        description=excluded.description,amount_cents=excluded.amount_cents,requested_by=excluded.requested_by
    `).run(account,row.external_id,row.customer_id,competence,service,nbs,description,draft.amount,userId);
  });
}

export function fiscalDownloadDisposition(customerName,competence,format) {
  const cleanName = customerName.toWellFormed().normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu,' ').replace(/\s+/g,' ').trim();
  let name = '';
  for (const character of cleanName) {
    if (Buffer.byteLength(name + character)>200) break;
    name += character;
  }
  name = name.replace(/^[.\s]+|[.\s]+$/g,'') || 'Cliente';
  const suffix = ' - '+competence.split('-').reverse().join('-')+'.'+format;
  const ascii = name.normalize('NFD').replace(/\p{Mark}|[^\x20-\x7e]/gu,'').trim() || 'Cliente';
  const utf8 = encodeURIComponent(name+suffix).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii+suffix}"; filename*=UTF-8''${utf8}`;
}

export function parseFiscalXml(xml) {
  ensure(xml.length > 0 && xml.length <= 2*1024*1024,'Envie um XML de NFS-e de até 2 MB.');
  const path = [];
  const values = new Map();
  let key;
  let root;
  const fields = new Set(['nNFSe','dhProc','cStat','emit/CNPJ','DPS/infDPS/tpAmb','DPS/infDPS/dCompet',
    'DPS/infDPS/toma/CNPJ','DPS/infDPS/toma/CPF','DPS/infDPS/serv/cServ/cTribNac','DPS/infDPS/valores/vServPrest/vServ']);
  const opening = 'NFSe/infNFSe';
  const parser = new SaxesParser({xmlns:true});
  parser.on('doctype',()=>{ throw new Error('DTD'); });
  parser.on('opentag',tag=>{
    if (!path.length) root=tag.local==='NFSe' && tag.uri===namespace;
    path.push(tag.uri===namespace ? tag.local : '');
    const current=path.join('/');
    if (current===opening) {
      if (key) throw new Error('Duplicate');
      key=tag.attributes.Id?.value?.replace(/^NFS/,'');
    }
    const field=current.slice(opening.length+1);
    if (current.startsWith(opening+'/') && fields.has(field)) {
      if (values.has(field)) throw new Error('Duplicate');
      values.set(field,'');
    }
  });
  parser.on('text',text=>{
    const current=path.join('/');
    const field=current.slice(opening.length+1);
    if (current.startsWith(opening+'/') && values.has(field)) values.set(field,values.get(field)+text);
  });
  parser.on('closetag',()=>path.pop());
  try { parser.write(new TextDecoder('utf-8',{fatal:true}).decode(xml)).close(); }
  catch { throw new FinanceInputError('O XML da NFS-e está inválido.'); }
  const get = name => values.get(name)?.trim();
  const dps = 'DPS/infDPS/';
  const rawAmount=get(dps+'valores/vServPrest/vServ');
  const cents=rawAmount && /^\d{1,12}(?:\.\d{1,2})?$/.test(rawAmount) ? amountCents(Number(rawAmount)) : null;
  const note = {key,number:get('nNFSe'),issuedOn:dateOnly(get('dhProc')?.slice(0,10)),
    competence:dateOnly(get(dps+'dCompet')),serviceCode:get(dps+'serv/cServ/cTribNac'),
    issuer:get('emit/CNPJ'),document:get(dps+'toma/CNPJ') || get(dps+'toma/CPF'),amountCents:cents,
    environment:get(dps+'tpAmb')};
  ensure(root && fiscalKeyPattern.test(key ?? '') && get('cStat')==='100' && /^\d{1,13}$/.test(note.number ?? '') &&
    note.issuedOn && note.competence && /^\d{6}$/.test(note.serviceCode ?? '') && /^\d{14}$/.test(note.issuer ?? '') &&
    /^(\d{11}|\d{14})$/.test(note.document ?? '') && cents>0,'Use o XML de uma NFS-e nacional autorizada com tomador identificado.');
  return note;
}

const paymentFor = (db,account,externalId) => db.prepare(`
  SELECT p.*,c.document FROM payments p JOIN customers c ON c.id=p.customer_id
  WHERE p.financial_account_id=? AND p.external_id=?
`).get(account,externalId);

export function registerFiscalNote(db,{account,externalId,xml,pdf,origin='imported',expected,deliver=false,issuer=process.env.NFSE_ISSUER_CNPJ || '53431027000103'}) {
  ensure(validPayment.test(externalId ?? ''),'Informe o ID da cobrança do Asaas (pay_...).');
  const note=parseFiscalXml(xml);
  ensure(note.issuer===issuer && note.environment===(origin==='demo'?'2':'1'),'A nota precisa pertencer ao emitente e ambiente desta conta.');
  if (expected) ensure(note.competence===expected.competence && note.serviceCode===expected.serviceCode &&
    note.amountCents===expected.amountCents && note.key===expected.key,'A SEFIN retornou uma nota diferente da DPS enviada.');
  ensure(!pdf || (pdf.length<=8*1024*1024 && pdf.subarray(0,5).toString()==='%PDF-'),'Envie um PDF de até 8 MB.');
  return transaction(db,()=>{
    const payment=paymentFor(db,account,externalId);
    ensure(payment && received.includes(payment.status),'A cobrança precisa estar recebida e vinculada a um cliente nesta conta.');
    ensure(payment.document===note.document,'O CPF/CNPJ do tomador do XML difere do cliente vinculado à cobrança.');
    const existing=db.prepare('SELECT access_key FROM fiscal_notes WHERE financial_account_id=? AND payment_id=?').get(account,payment.id);
    ensure(!existing || existing.access_key===note.key,'Esta cobrança já tem uma nota vinculada.');
    const pending=db.prepare('SELECT state,dps_id FROM fiscal_jobs WHERE financial_account_id=? AND external_payment_id=?').get(account,externalId);
    ensure(!pending?.dps_id || pending.state==='authorized' || origin==='sefin' ||
      xml.toString('utf8').includes('Id="'+pending.dps_id+'"'),'A emissão desta cobrança tem uma DPS em andamento. Confira o resultado antes de vincular outra nota.');
    const sameKey=db.prepare('SELECT payment_id,financial_account_id FROM fiscal_notes WHERE access_key=?').get(note.key);
    ensure(!sameKey || (sameKey.payment_id===payment.id && sameKey.financial_account_id===account),'Esta chave já está vinculada a outra cobrança.');
    db.prepare(`
      INSERT INTO fiscal_notes VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(access_key) DO UPDATE SET pdf_base64=coalesce(excluded.pdf_base64,fiscal_notes.pdf_base64),
      origin=CASE WHEN excluded.origin='sefin' THEN 'sefin' ELSE fiscal_notes.origin END
    `).run(note.key,account,payment.id,note.number,note.competence,note.issuedOn,
      note.serviceCode,note.amountCents,origin,xml.toString('base64'),pdf?.toString('base64') ?? null,timestamp());
    db.prepare("UPDATE fiscal_jobs SET state='authorized',detail=NULL WHERE financial_account_id=? AND external_payment_id=?").run(account,externalId);
    if (deliver) {
      db.prepare("INSERT INTO fiscal_deliveries (access_key,state,next_at) VALUES (?,'pending',?) ON CONFLICT DO NOTHING").run(note.key,timestamp());
    }
    return note;
  });
}

export function fiscalNotes(db,account,customerId=null) {
  return db.prepare(`
    SELECT n.access_key,n.number,n.competence,n.issued_on,n.service_code,n.amount_cents,n.origin,
      n.pdf_base64 IS NOT NULL AS has_pdf,p.external_id,p.customer_id,c.name AS customer_name,m.description
    FROM fiscal_notes n JOIN payments p ON p.id=n.payment_id JOIN customers c ON c.id=p.customer_id
    LEFT JOIN payment_metadata m ON m.payment_id=p.id
    WHERE n.financial_account_id=? AND (CAST(? AS TEXT) IS NULL OR p.customer_id=?)
    ORDER BY n.issued_on DESC,n.access_key DESC
  `).all(account,customerId,customerId);
}

export function fiscalRules(db,account,customerId) {
  return db.prepare(`
    SELECT cp.id,p.name,coalesce(r.active,0) AS active,r.service_code,r.nbs,t.plan_name
    FROM customer_products cp JOIN products p ON p.id=cp.product_id
    LEFT JOIN product_terms t ON t.customer_product_id=cp.id
    LEFT JOIN fiscal_rules r ON r.customer_product_id=cp.id AND r.financial_account_id=?
    WHERE cp.customer_id=? AND cp.status='active' ORDER BY p.name,cp.id
  `).all(account,customerId);
}

export function saveFiscalRule(db,{account,customerId,userId,form}) {
  const product=form.get('product'), active=form.get('active')==='1';
  const rule=fiscalRules(db,account,customerId).find(row=>row.id===product);
  ensure(rule,'Produto indisponível neste cliente.');
  const service=String(form.get('service') ?? '').trim().replaceAll('.','') || rule.service_code;
  const nbs=String(form.get('nbs') ?? '').trim().replaceAll('.','') || rule.nbs;
  if (!active && !rule.active) return;
  ensure(/^\d{6}$/.test(service ?? '') && /^\d{9}$/.test(nbs ?? ''),'Preencha o código nacional do serviço e o código NBS.');
  db.prepare(`
    INSERT INTO fiscal_rules VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(financial_account_id,customer_product_id) DO UPDATE SET
      enabled_at=CASE WHEN fiscal_rules.active=excluded.active AND fiscal_rules.service_code=excluded.service_code AND fiscal_rules.nbs=excluded.nbs
        THEN fiscal_rules.enabled_at ELSE excluded.enabled_at END,
      active=excluded.active,service_code=excluded.service_code,nbs=excluded.nbs,updated_by=excluded.updated_by
  `).run(account,product,service,nbs,Number(active),timestamp(),userId);
}

export function queueFiscalPayment(db,account,externalId,receivedAt) {
  if (!validPayment.test(externalId ?? '')) return;
  db.prepare(`
    INSERT INTO fiscal_jobs(financial_account_id,external_payment_id,state,next_at,created_at)
    SELECT ?,?,'pending',?,? WHERE EXISTS (SELECT 1 FROM fiscal_rules WHERE financial_account_id=? AND active=1 AND enabled_at<=?)
    AND NOT EXISTS (SELECT 1 FROM fiscal_notes n JOIN payments p ON p.id=n.payment_id WHERE n.financial_account_id=? AND p.external_id=?)
    ON CONFLICT DO NOTHING
  `).run(account,externalId,receivedAt,receivedAt,account,receivedAt,account,externalId);
}

export function fiscalPending(db,account) {
  return db.prepare(`
    SELECT j.external_payment_id,j.state,j.detail,c.name AS customer_name
    FROM fiscal_jobs j LEFT JOIN payments p ON p.financial_account_id=j.financial_account_id AND p.external_id=j.external_payment_id
    LEFT JOIN customers c ON c.id=p.customer_id WHERE j.financial_account_id=? AND j.state IN ('pending','review','sending')
    ORDER BY j.created_at DESC LIMIT 100
  `).all(account);
}
