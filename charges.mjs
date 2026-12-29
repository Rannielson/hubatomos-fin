import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import nodemailer from 'nodemailer';
import { customerProfile } from './customer-profile.mjs';
import { validEmail } from './auth.mjs';
import { FinanceInputError } from './finance.mjs';
import { fiscalDownloadDisposition } from './fiscal.mjs';
import { amountCents,dateOnly,timestamp,today,transaction } from './portfolio.mjs';
import { mirrorAsaasPayment } from './asaas-webhook.mjs';
import { escape } from './ui.mjs';

const boletoTemplate=readFileSync(new URL('./email/boleto/modelo.html',import.meta.url),'utf8');
const boletoLogo={
  filename:'marca.png',
  content:readFileSync(new URL('./email/boleto/marca.png',import.meta.url)),
  contentType:'image/png',
  contentDisposition:'inline',
  cid:'marca-boleto@atomoschat.com.br',
};

export const editableCharge = row => row.payment_method==='BOLETO' && ['PENDING','OVERDUE'].includes(row.status);

export const chargeKinds = [
  ['avulsas','Avulsas'],['assinaturas','Assinaturas'],['parceladas','Parceladas'],
];
export const chargeSituations = [
  ['pendente','Aguardando pagamento',['PENDING']],
  ['vencida','Vencida',['OVERDUE']],
  ['recebida','Recebida',['RECEIVED','RECEIVED_IN_CASH','DUNNING_RECEIVED']],
  ['confirmada','Confirmada',['CONFIRMED']],
  ['estornada','Cobrança estornada',['REFUNDED']],
  ['estorno','Estorno solicitado',['REFUND_REQUESTED','REFUND_IN_PROGRESS']],
  ['parcial','Cobrança estornada parcialmente',['PARTIALLY_REFUNDED']],
  ['analise','Pagamento em análise',['AWAITING_RISK_ANALYSIS']],
  ['chargeback','Chargeback',['CHARGEBACK_REQUESTED','CHARGEBACK_DISPUTE','AWAITING_CHARGEBACK_REVERSAL']],
];
const dateFilters=['vencimento_de','vencimento_ate','recebimento_de','recebimento_ate'];

export function chargeFilters(params) {
  const current=new URLSearchParams();
  const dates=dateFilters.map(key=>{
    const value=dateOnly(params.get(key));
    if (value) current.set(key,value);
    return value;
  });
  for (const [key,options] of [['tipo',chargeKinds],['situacao',chargeSituations]]) {
    const requested=new Set(params.getAll(key));
    for (const [value] of options) if (requested.has(value)) current.append(key,value);
  }
  const types=new Set(current.getAll('tipo'));
  const selected=new Set(current.getAll('situacao'));
  const statuses=new Set(chargeSituations.filter(([key])=>selected.has(key)).flatMap(([, , values])=>values));
  const [dueFrom,dueTo,paidFrom,paidTo]=dates;
  const inRange=(value,from,to)=>(!from && !to) || (!!value && (!from || value>=from) && (!to || value<=to));
  const error=(dueFrom && dueTo && dueFrom>dueTo) || (paidFrom && paidTo && paidFrom>paidTo)
    ? 'A data inicial deve ser anterior ou igual à data final.' : '';
  return {current,error,matches:row=>!error &&
    (!types.size || types.has(row.charge_kind)) && (!statuses.size || statuses.has(row.status)) &&
    inRange(row.due_date,dueFrom,dueTo) && inRange(row.paid_date,paidFrom,paidTo)};
}

export const boletoOpenPath='/cobrancas/email/abertura/';

export function recordBoletoOpen(db,token) {
  if (!/^[a-f0-9]{48}$/.test(token)) return;
  const hash=createHash('sha256').update(token).digest('hex');
  db.prepare('UPDATE boleto_email_opens SET opened_at=? WHERE token_hash=? AND opened_at IS NULL')
    .run(timestamp(),hash);
}

export function charges(db,account,id=null) {
  return db.prepare(`
    SELECT p.*,coalesce(c.name,s.display_name,p.external_payer_id) AS customer_name,
      c.document,m.description,n.access_key,n.number,n.competence,n.amount_cents AS note_value,
      n.pdf_base64 IS NOT NULL AS has_pdf,k.credited_on,k.net_cents,t.kind AS charge_kind,
      j.state AS fiscal_state,j.detail AS fiscal_detail,j.dps_id AS fiscal_dps,
      tracking.sent_at AS open_tracking_sent_at,tracking.opened_at AS boleto_opened_at,
      coalesce(tracked.sent_at,(SELECT max(sends.sent_at) FROM (
        SELECT updated_at AS sent_at FROM collection_deliveries rule
        WHERE rule.financial_account_id=p.financial_account_id AND rule.external_payment_id=p.external_id AND rule.state='sent'
        UNION ALL
        SELECT coalesce(item.started_at,batch.confirmed_at) FROM boleto_mail_items item
        JOIN boleto_mail_batches batch ON batch.id=item.batch_id
        WHERE batch.financial_account_id=p.financial_account_id AND item.external_payment_id=p.external_id AND item.state='sent'
      ) sends)) AS last_boleto_sent_at
    FROM payments p
    LEFT JOIN customers c ON c.id=p.customer_id
    LEFT JOIN customer_sources s ON s.source='asaas' AND s.source_account=p.financial_account_id AND s.external_id=p.external_payer_id
    LEFT JOIN payment_metadata m ON m.payment_id=p.id
    LEFT JOIN payment_cash_details k ON k.payment_id=p.id
    LEFT JOIN payment_charge_types t ON t.payment_id=p.id
    LEFT JOIN boleto_email_last_sent tracked ON tracked.financial_account_id=p.financial_account_id AND tracked.external_payment_id=p.external_id
    LEFT JOIN boleto_email_opens tracking ON tracking.token_hash=(
      SELECT t.token_hash FROM boleto_email_opens t WHERE t.financial_account_id=p.financial_account_id
      AND t.external_payment_id=p.external_id AND t.sent_at=tracked.sent_at ORDER BY t.token_hash DESC LIMIT 1
    )
    LEFT JOIN fiscal_jobs j ON j.financial_account_id=p.financial_account_id AND j.external_payment_id=p.external_id
    LEFT JOIN fiscal_notes n ON n.financial_account_id=p.financial_account_id AND n.payment_id=p.id
    WHERE p.financial_account_id=? AND (CAST(? AS TEXT) IS NULL OR p.external_id=?)
    ORDER BY p.due_date DESC,p.external_id DESC
  `).all(account,id,id);
}

export function chargeEmail(db,account,row) {
  if (row.customer_id) {
    const email=customerProfile(db,{id:row.customer_id,document:row.document,name:row.customer_name},account).billingEmail;
    if (validEmail(email ?? '')) return email;
  }
  const payer=db.prepare("SELECT profile FROM customer_source_profiles WHERE source='asaas' AND source_account=? AND external_id=?")
    .get(account,row.external_payer_id);
  const profile=payer ? JSON.parse(payer.profile) : null;
  return profile && (!row.document || profile.document===row.document) && validEmail(profile.email ?? '') ? profile.email : '';
}

export function asaasChargeLink(value) {
  try {
    const link=new URL(value);
    if (link.protocol==='https:' && !link.username && !link.password &&
      /^(?:[a-z0-9-]+\.)*(?:asaas\.com|asaas\.com\.br)$/i.test(link.hostname)) return link.href;
  } catch {}
  return '';
}

export class BankSlipPdfError extends FinanceInputError {
  constructor() { super('O PDF oficial do boleto está indisponível. Confira a cobrança antes de reenviar.'); }
}

const maxSlipPdfBytes=4*1024*1024;
const isSlipPdf=buffer=>Buffer.isBuffer(buffer) && buffer.length<=maxSlipPdfBytes &&
  buffer.subarray(0,5).toString('ascii')==='%PDF-';

export async function downloadBoletoPdf(link,request=fetch) {
  const signal=AbortSignal.timeout(15000);
  try {
    let target=link;
    for (let hop=0;hop<4;hop++) {
      const allowed=asaasChargeLink(target);
      if (!allowed || new URL(allowed).port) break;
      const response=await request(allowed,{redirect:'manual',signal,headers:{Accept:'application/pdf'}});
      if ([301,302,303,307,308].includes(response.status)) {
        await response.body?.cancel();
        const location=response.headers.get('location');
        if (!location) break;
        target=new URL(location,allowed).href;
        continue;
      }
      const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (!response.ok || !response.body || !['application/pdf','application/octet-stream'].includes(type) ||
          Number(response.headers.get('content-length'))>maxSlipPdfBytes) {
        await response.body?.cancel();
        break;
      }
      const chunks=[];
      let size=0;
      for await (const chunk of response.body) {
        size+=chunk.length;
        if (size>maxSlipPdfBytes) throw new BankSlipPdfError();
        chunks.push(chunk);
      }
      const pdf=Buffer.concat(chunks,size);
      if (isSlipPdf(pdf)) return pdf;
      break;
    }
  } catch {}
  throw new BankSlipPdfError();
}

const pixLinkHash=token=>createHash('sha256').update(token).digest('hex');
const pixToken=/^[A-Za-z0-9_-]{32}$/;
const pixLinkLifetime=30*24*60*60*1000;
export const boletoPixPath='/boleto/pix/';

async function pixPayload(provider,paymentId) {
  try {
    const response=await provider?.pixQrCode?.(paymentId);
    const payload=response?.payload;
    if (typeof payload==='string' && payload.startsWith('000201') && payload.length<=1024 &&
        !/[\x00-\x1f\x7f]/.test(payload)) return payload;
  } catch {}
  return '';
}

async function createBoletoPixLink(db,account,payment,provider) {
  if (!db || !process.env.APP_ORIGIN || !await pixPayload(provider,payment.id)) return '';
  const token=randomBytes(24).toString('base64url');
  db.prepare('DELETE FROM boleto_pix_links WHERE expires_at<=?').run(Date.now());
  db.prepare(`
    INSERT INTO boleto_pix_links (token_hash,financial_account_id,external_payment_id,external_payer_id,expires_at)
    VALUES (?,?,?,?,?)
  `).run(pixLinkHash(token),account,payment.id,payment.customer,Date.now()+pixLinkLifetime);
  return new URL(boletoPixPath+token,process.env.APP_ORIGIN).href;
}

export async function boletoPixForLink(db,account,token,provider) {
  if (!pixToken.test(token)) return null;
  const row=db.prepare(`
    SELECT external_payment_id AS external_id,external_payer_id FROM boleto_pix_links
    WHERE token_hash=? AND financial_account_id=? AND expires_at>?
  `).get(pixLinkHash(token),account,Date.now());
  if (!row) return null;
  const payment=await readChargeBoleto(row,provider);
  return {payment,payload:await pixPayload(provider,payment.id),link:asaasChargeLink(payment.bankSlipUrl)};
}

export async function editCharge(db,account,row,provider,form) {
  const dueDate=dateOnly(form.get('vencimento'));
  const raw=form.get('valor') ?? '';
  const value=/^\d{1,10}(?:[,.]\d{1,2})?$/.test(raw) ? Number(raw.replace(',','.')) : 0;
  if (!editableCharge(row) || !dueDate || !value || !provider?.updatePayment) {
    throw new FinanceInputError('Informe um valor e um vencimento válidos para um boleto em aberto.');
  }
  const current=await provider.payment(row.external_id);
  if (current.id!==row.external_id || current.deleted || current.customer!==row.external_payer_id ||
      !editableCharge({payment_method:current.billingType,status:current.status}) ||
      amountCents(current.value)!==row.amount_cents || current.dueDate!==row.due_date ||
      form.get('original')!==row.amount_cents+'|'+row.due_date) {
    throw new FinanceInputError('O boleto mudou no Asaas. Atualize a consulta antes de editar.');
  }
  if (current.value===value && current.dueDate===dueDate) return false;
  const payment=await provider.updatePayment(row.external_id,{billingType:current.billingType,value,dueDate});
  if (payment.id!==row.external_id || payment.customer!==row.external_payer_id ||
      amountCents(payment.value)!==amountCents(value) || payment.dueDate!==dueDate) {
    throw new FinanceInputError('O Asaas não confirmou a alteração. Atualize a consulta.');
  }
  transaction(db,()=>mirrorAsaasPayment(db,account,payment));
  return true;
}

export function chargeMail(env=process.env) {
  const { DOCUSEAL_SMTP_ADDRESS:host,DOCUSEAL_SMTP_USERNAME:user,DOCUSEAL_SMTP_PASSWORD:pass }=env;
  if (!host || !user || !pass) return null;
  const port=Number(env.DOCUSEAL_SMTP_PORT || 587);
  return nodemailer.createTransport({host,port,secure:port===465,requireTLS:true,auth:{user,pass},
    disableFileAccess:true,disableUrlAccess:true,connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000});
}

export const boletoTone=(status,due,date=today()) => status==='OVERDUE' || due<date ? 'overdue' : 'reminder';
export const boletoAction='Consultar boleto';

export const boletoCopy={
  available:{
    title:'Seu boleto está disponível',
    before:'O boleto emitido para ',after:' está disponível.',instruction:'Para acessar o documento,',
  },
  overdue:{
    title:'Seu boleto está vencido',
    before:'O boleto emitido para ',after:' venceu e permanece em aberto.',
    instruction:'Para consultar o valor atualizado e regularizar o pagamento,',
    footer:'Caso o pagamento já tenha sido efetuado, por favor, desconsidere este aviso.',
  },
  reminder:{
    title:'Lembrete de vencimento do seu boleto',
    before:'Este é um lembrete sobre o vencimento do boleto emitido para ',after:'.',
    instruction:'Para acessar o documento e programar o pagamento,',
  },
};

export async function readChargeBoleto(row,provider) {
  const payment=await provider?.payment?.(row.external_id);
  if (!asaasChargeLink(payment?.bankSlipUrl) || payment.id!==row.external_id || payment.customer!==row.external_payer_id ||
      payment.deleted || !dateOnly(payment.dueDate) || !amountCents(payment.value) ||
      !editableCharge({payment_method:payment.billingType,status:payment.status})) {
    throw new FinanceInputError('O boleto não está disponível para envio. Confira a situação no Asaas.');
  }
  return payment;
}

export function boletoProduct(db,account,row,payment) {
  const products=db && row.id ? db.prepare(`
    SELECT DISTINCT product.name FROM payment_items i
    JOIN payments p ON p.id=i.payment_id
    JOIN receivables r ON r.id=i.receivable_id
    JOIN customer_products cp ON cp.id=r.customer_product_id
    JOIN products product ON product.id=cp.product_id
    WHERE p.financial_account_id=? AND i.payment_id=? AND i.released_at IS NULL
    ORDER BY product.name
  `).all(account,row.id).map(product=>product.name) : [];
  const description=String(payment.description || row.description || '').trim().replace(/\s+/g,' ').slice(0,500);
  if (!products.length) {
    const normalized=description.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
    if (/\batomos[\s-]*chat\b/.test(normalized)) products.push('ÁtomosChat');
    if (/\batomos[\s-]*gestao\b/.test(normalized)) products.push('ÁtomosGestão');
  }
  if (products.length) return {label:products.length===1?'Produto':'Produtos',value:products.join(' · ')};
  return description ? {label:'Descrição da cobrança',value:description} : null;
}

export async function sendChargeEmail(db,account,row,type,email,mail,provider,tone='available') {
  if (!mail || !email || !validEmail(email)) throw new FinanceInputError('O envio exige um e-mail financeiro cadastrado.');
  const isNote=type==='enviar-nf';
  const attachments=[];
  let subject,text,html;
  if (isNote) {
    const note=db.prepare('SELECT * FROM fiscal_notes WHERE financial_account_id=? AND payment_id=?').get(account,row.id);
    if (!note?.xml_base64) throw new FinanceInputError('Não há NFS-e vinculada a esta cobrança.');
    if (!note.pdf_base64) throw new FinanceInputError('Aguarde o PDF para enviar os dois arquivos da nota.');
    for (const format of ['pdf','xml']) {
      if (!note[format+'_base64']) continue;
      const filename=decodeURIComponent(fiscalDownloadDisposition(row.customer_name,note.competence,format).split("UTF-8''")[1]);
      attachments.push({filename,content:Buffer.from(note[format+'_base64'],'base64')});
    }
    subject='Sua nota fiscal está disponível';
    text=`Olá, equipe financeira.\n\nSegue em anexo a nota fiscal emitida para ${row.customer_name}, com competência de ${note.competence.split('-').reverse().join('/')}.\n\nGrupo Átomos`;
  } else {
    const current=await readChargeBoleto(row,provider);
    const link=asaasChargeLink(current.bankSlipUrl);
    const total=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(current.value);
    const due=current.dueDate.split('-').reverse().join('/');
    const copy=boletoCopy[tone];
    const product=boletoProduct(db,account,row,current);
    const pdf=await (provider.bankSlipPdf ?? downloadBoletoPdf)(link);
    if (!isSlipPdf(pdf)) throw new BankSlipPdfError();
    const pixLink=await createBoletoPixLink(db,account,current,provider);
    subject=copy.title;
    const message=copy.before+row.customer_name+copy.after;
    text=`Olá, equipe financeira.\n\n${message} ${copy.instruction} consulte o PDF anexo ou use o link abaixo.\n\n${product?product.label+': '+product.value+'\n':''}Valor do boleto: ${total}\nVencimento: ${due}\n\n${boletoAction}\n${link}\n\n${pixLink?'Pix Copia e Cola\n'+pixLink+'\n\n':''}${copy.footer?copy.footer+'\n\n':''}Grupo Átomos`;
    const url=escape(link);
    const label=escape(boletoAction)+' &nbsp;→';
    const button= tone==='available'
      ? `<a class="cta" href="${url}" style="display:inline-block;background:#c7eb86;color:#1e2913;padding:14px 20px;border-radius:8px;font-weight:bold;text-decoration:none;font-size:16px">${label}</a>`
      : `<a href="${url}" style="display:inline-block;background:${tone==='overdue'?'#d4eea8':'#263e20'};color:${tone==='overdue'?'#172515':'#fff'};padding:14px 20px;border-radius:8px;font-weight:bold;text-decoration:none;font-size:16px">${label}</a>`;
    const title=escape(copy.title);
    const header=tone==='available'
      ? `<h1 style="margin:0 0 24px;font-size:42px;letter-spacing:-2px;line-height:1.08">${title}</h1>`
      : `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px"><tr>
        <td class="boleto-hero" align="center" bgcolor="${tone==='overdue'?'#20351f':'#eaf3dc'}" style="border-radius:12px;padding:30px 20px;color:${tone==='overdue'?'#fff':'#182018'}">
          <h1 style="margin:0 0 18px;font-size:40px;letter-spacing:-1.5px;line-height:1.12">${title}</h1>
          ${button}
        </td></tr></table>`;
    const fields={
      titulo:title,cabecalho:header,valor:escape(total),vencimento:escape(due),
      acao_final:tone==='available'?`<div align="center" style="margin-top:23px;text-align:center">${button}</div>`:'',
      mensagem:escape(copy.before)+'<strong>'+escape(row.customer_name)+'</strong>'+escape(copy.after)+
        ' '+escape(copy.instruction)+' consulte o PDF anexo ou use o botão <strong>'+escape(boletoAction)+'</strong>.',
      pix:pixLink?`<div align="center" style="margin-top:14px;text-align:center">
        <a href="${escape(pixLink)}" style="display:inline-block;border:1px solid #9fb390;border-radius:8px;color:#263e20;padding:12px 18px;font-size:16px;font-weight:bold;text-decoration:none">Pix Copia e Cola &nbsp;→</a>
      </div>`:'',
      produto:product?`<tr><td style="padding:0 22px 16px;color:#374131;font-size:16px;overflow-wrap:anywhere">
        ${escape(product.label)} &nbsp; <strong>${escape(product.value)}</strong></td></tr>`:'',
      rodape:copy.footer?`<p style="font-size:14px;line-height:1.55;color:#45533d;margin:20px 0 0">${escape(copy.footer)}</p>`:'',
    };
    html=boletoTemplate.replace(/\{\{(titulo|cabecalho|valor|vencimento|acao_final|mensagem|produto|pix|rodape)\}\}/g,(_,field)=>fields[field]);
    attachments.push(boletoLogo,{filename:'Boleto - vencimento '+due.replaceAll('/','-')+'.pdf',content:pdf,contentType:'application/pdf'});
  }
  const address=isNote ? 'nf@atomoschat.com.br' : 'financeiro@atomoschat.com.br';
  let openHash;
  if (!isNote && db && account && process.env.APP_ORIGIN?.startsWith('https://')) {
    const token=randomBytes(24).toString('hex');
    openHash=createHash('sha256').update(token).digest('hex');
    db.prepare('INSERT INTO boleto_email_opens (token_hash,financial_account_id,external_payment_id) VALUES (?,?,?)')
      .run(openHash,account,row.external_id);
    const url=new URL(boletoOpenPath+token+'.gif',process.env.APP_ORIGIN).href;
    html=html.replace('</body>',`<img src="${escape(url)}" width="1" height="1" alt=""></body>`);
  }
  const result=await mail.sendMail({from:{name:'Grupo Átomos',address},to:email,subject,text,html,attachments});
  if (!result.accepted.includes(email)) throw new FinanceInputError('O servidor de e-mail não confirmou o envio.');
  if (!isNote && db && account) {
    const sentAt=timestamp();
    transaction(db,()=>{
      db.prepare(`
      INSERT INTO boleto_email_last_sent (financial_account_id,external_payment_id,sent_at) VALUES (?,?,?)
      ON CONFLICT (financial_account_id,external_payment_id) DO UPDATE SET sent_at=excluded.sent_at
      WHERE boleto_email_last_sent.sent_at<excluded.sent_at
      `).run(account,row.external_id,sentAt);
      if (openHash) db.prepare('UPDATE boleto_email_opens SET sent_at=? WHERE token_hash=?').run(sentAt,openHash);
    });
  }
  return result.response;
}
