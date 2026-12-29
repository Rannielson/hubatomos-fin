import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { validEmail } from './auth.mjs';
import { timestamp, transaction } from './portfolio.mjs';
import { officialFields, renderOfficialContract } from './official-contract.mjs';

export const docusealWebhookPath = '/webhooks/docuseal';
const maxDocumentBytes = 12 * 1024 * 1024;
const maxSubmissionBytes = 24 * 1024 * 1024;

class DocuSealResponse extends Error {
  constructor(status) {
    super('DocuSeal respondeu com HTTP '+status);
    this.status = status;
  }
}

export function docusealConfiguration(env = process.env) {
  if (!env.DOCUSEAL_API_KEY || !env.DOCUSEAL_INTERNAL_URL || !env.DOCUSEAL_PUBLIC_URL) return null;
  const internal = new URL(env.DOCUSEAL_INTERNAL_URL);
  const publicUrl = new URL(env.DOCUSEAL_PUBLIC_URL);
  const mail = env.DOCUSEAL_SEND_EMAIL === '1';
  const origins = [internal.origin, publicUrl.origin];
  function localUrl(reference, base = publicUrl) {
    const url = new URL(reference,base);
    if (!origins.includes(url.origin) || url.username || url.password) throw new Error('Endereço inesperado do DocuSeal.');
    return new URL(url.pathname+url.search,internal);
  }

  async function request(path,body) {
    const res = await fetch(new URL('/api'+path,internal),{
      method:body ? 'POST' : 'GET',
      headers:{'X-Auth-Token':env.DOCUSEAL_API_KEY,Accept:'application/json','Content-Type':'application/json'},
      body:body ? JSON.stringify(body) : undefined,
      redirect:'error',signal:AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new DocuSealResponse(res.status);
    return res.json();
  }

  async function download(reference, limit) {
    let url = localUrl(reference);
    for (let n=0;n<4;n++) {
      const res = await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(15000)});
      if ([301,302,303,307,308].includes(res.status) && res.headers.has('location')) {
        await res.body?.cancel();
        url = localUrl(res.headers.get('location'),url);
        continue;
      }
      if (!res.ok || !res.body) throw new DocuSealResponse(res.status);
      if (Number(res.headers.get('content-length'))>limit) {
        await res.body.cancel();
        throw new Error('O PDF assinado ultrapassa o limite de armazenamento.');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size>limit) throw new Error('O PDF assinado ultrapassa o limite de armazenamento.');
        chunks.push(chunk);
      }
      const pdf = Buffer.concat(chunks);
      if (pdf.subarray(0,5).toString()!=='%PDF-') throw new Error('O DocuSeal não devolveu um PDF.');
      return pdf;
    }
    throw new Error('O DocuSeal redirecionou o arquivo muitas vezes.');
  }

  return {
    mail, local:['localhost','127.0.0.1','[::1]'].includes(publicUrl.hostname),
    webhookSecret:env.DOCUSEAL_WEBHOOK_SECRET,
    official:Boolean(env.CONTRACT_RENDER_URL),
    companyName:env.CONTRACT_SENDER_NAME,
    companyEmail:env.CONTRACT_SENDER_EMAIL,
    importOfficial:(id,pdf,filename)=>request('/atomoshub/contract_templates',
      {reference:id,filename,document_base64:pdf.toString('base64')}),
    templates:async () => {
      const list = [];
      let cursor;
      for (let page=0;page<10;page++) {
        const query = new URLSearchParams({limit:'100',archived:'false'});
        if (cursor) query.set('before',cursor);
        const result = await request('/templates?'+query);
        if (!Array.isArray(result.data)) throw new Error('Lista de modelos inválida.');
        list.push(...result.data.filter(item=>!item.archived_at && item.submitters?.length===1));
        if (result.data.length<100 || !result.pagination?.next || cursor===String(result.pagination.next)) return list;
        cursor = String(result.pagination.next);
      }
      return list;
    },
    template:id=>request('/templates/'+id),
    submit:body=>request('/submissions',body),
    submission:id=>request('/submissions/'+id),
    documents:id=>request('/submissions/'+id+'/documents'),
    lookup:async reference => (await request('/submitters?'+new URLSearchParams({external_id:reference,limit:'10'}))).data,
    download,
    signingUrl:slug=>new URL('/s/'+encodeURIComponent(slug),publicUrl).href,
  };
}

export function contractForSignature(db,customerId,contractId) {
  return db.prepare(`
    SELECT ct.*, c.name AS customer_name, c.document AS customer_document, p.name AS product_name, p.id AS product_id, coalesce(pt.term_months,profile.term_months) AS term_months,
      profile.legal_name,profile.address,profile.cep,profile.agents,profile.channels,profile.signer_name,profile.signer_email
    FROM contracts ct JOIN customer_products cp ON cp.id=ct.customer_product_id
    JOIN customers c ON c.id=cp.customer_id JOIN products p ON p.id=cp.product_id
    LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id
    LEFT JOIN chat_contract_profiles profile ON profile.customer_product_id=cp.id
    WHERE ct.id=? AND cp.customer_id=?
  `).get(contractId,customerId);
}

export function currentSignature(db,contractId) {
  return db.prepare(`
    SELECT * FROM contract_signatures WHERE contract_id=? ORDER BY created_at DESC,id DESC LIMIT 1
  `).get(contractId);
}

const openStates = ['creating','pending','reconciling','completed'];
const terminal = new Set(['completed','expired','declined','failed']);
const acceptedId = value => Number.isSafeInteger(value) && value>0;

export function signatureCompany(db,id) {
  return db.prepare('SELECT * FROM contract_signature_companies WHERE signature_id=?').get(id);
}

function attachSubmission(db,row,submitters,provider) {
  const company = signatureCompany(db,row.id);
  const client = submitters.find(item=>item?.external_id===row.id);
  const internal = company && submitters.find(item=>item?.external_id===row.id+':company');
  const matches = (item,email) => acceptedId(item?.submission_id)
    && item.email?.toLowerCase()===email && typeof item.slug==='string' && /^[A-Za-z0-9_-]+$/.test(item.slug);
  if (submitters.length!==(company?2:1) || !matches(client,row.signer_email)
    || (company && (!matches(internal,company.signer_email) || internal.submission_id!==client.submission_id))) {
    throw new Error('Solicitação devolvida pelo DocuSeal não corresponde ao contrato.');
  }
  transaction(db,()=>{
    const changed = db.prepare(`
      UPDATE contract_signatures SET submission_id=?, signing_url=?, status='pending',updated_at=?
      WHERE id=? AND status IN ('creating','reconciling')
    `).run(client.submission_id,provider.signingUrl(client.slug),timestamp(),row.id);
    if (changed.changes && company) db.prepare('UPDATE contract_signature_companies SET signing_url=? WHERE signature_id=?')
      .run(provider.signingUrl(internal.slug),row.id);
  });
}

export async function requestSignature(db,provider,contract,form,userId) {
  if (!provider) throw new Error('A integração com o DocuSeal ainda não está configurada.');
  const value = key => (form?.get(key) ?? '').trim();
  const email = value('email').toLowerCase();
  const name = value('name');
  let templateId = Number(value('template'));
  const official = contract.product_id==='chat' && provider.official;
  const mail = value('mail')==='yes';
  if (!validEmail(email) || !name || name.length>120) throw new Error('Informe nome e e-mail válidos para o signatário.');
  if (mail && (!provider.mail || provider.local)) throw new Error('O envio por e-mail exige uma URL acessível e SMTP configurado.');
  let template;
  let company;
  let fields;
  if (official) {
    company = {name:value('company_name'),email:value('company_email').toLowerCase(),role:'Contratada'};
    if (!company.name || company.name.length>120 || !validEmail(company.email) || company.email===email) {
      throw new Error('Informe o nome do representante da contratada e use e-mails distintos para as duas partes.');
    }
    fields = officialFields(contract,form);
  } else {
    if (!acceptedId(templateId)) throw new Error('Escolha o modelo do contrato.');
    template = await provider.template(templateId).catch(error=>{
      if ([403,404].includes(error.status)) throw new Error('Modelo de contrato indisponível no DocuSeal.');
      throw error;
    });
    if (template.id!==templateId || template.archived_at || template.submitters?.length!==1 || !template.submitters[0]?.name
      || !template.fields?.some(field=>field.type==='signature')) {
      throw new Error('Escolha um modelo com um signatário e um campo de assinatura.');
    }
  }
  const title = official ? (contract.renewed_from ? 'Renovação ÁtomosChat' : 'Contrato inicial ÁtomosChat') : template.name;
  const row = transaction(db,()=>{
    const existing = currentSignature(db,contract.id);
    if (existing && openStates.includes(existing.status)) throw new Error('Este contrato já tem uma solicitação de assinatura.');
    const id = randomUUID();
    const now = timestamp();
    db.prepare(`
      INSERT INTO contract_signatures (id,contract_id,template_id,template_name,signer_name,signer_email,status,email_requested,requested_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,'creating',?,?,?,?)
    `).run(id,contract.id,official?0:templateId,title,name,email,Number(mail),userId,now,now);
    if (company) db.prepare('INSERT INTO contract_signature_companies (signature_id,signer_name,signer_email) VALUES (?,?,?)')
      .run(id,company.name,company.email);
    return {id,signer_email:email};
  });
  const markFailed = () => db.prepare("UPDATE contract_signatures SET status='failed',updated_at=? WHERE id=? AND status='creating'")
    .run(timestamp(),row.id);
  if (official) {
    try {
      const pdf = await renderOfficialContract(fields);
      const imported = await provider.importOfficial(row.id,pdf,(contract.renewed_from?'Renovacao-':'Contrato-')+contract.id+'.pdf');
      if (!acceptedId(imported.id) || imported.submitters?.map(item=>item.name).join('|')!=='Contratada|Contratante') {
        throw new Error('Os campos de assinatura não foram preparados.');
      }
      templateId = imported.id;
      db.prepare("UPDATE contract_signatures SET template_id=?,updated_at=? WHERE id=? AND status='creating'")
        .run(templateId,timestamp(),row.id);
    } catch (error) {
      markFailed();
      console.warn('DocuSeal: falha ao preparar o PDF oficial',error.status ?? error.code ?? error.name);
      throw new Error('Não foi possível preparar o PDF oficial para assinatura. Confira a prévia e tente novamente.');
    }
  }
  const submitters = [{email,name,role:official?'Contratante':template.submitters[0].name,external_id:row.id}];
  if (company) submitters.unshift({...company,external_id:row.id+':company'});
  try {
    const result = await provider.submit({template_id:templateId,send_email:mail,send_sms:false,order:'random',submitters});
    if (!Array.isArray(result)) throw new Error('Resposta inesperada do DocuSeal.');
    attachSubmission(db,row,result,provider);
    return 'pending';
  } catch (error) {
    const rejected = [400,401,403,404,422].includes(error.status);
    if (rejected) {
      markFailed();
      throw new Error('O DocuSeal recusou o envio. Confira os signatários.');
    }
    db.prepare("UPDATE contract_signatures SET status='reconciling',updated_at=? WHERE id=? AND status='creating'")
      .run(timestamp(),row.id);
    return 'reconciling';
  }
}

export async function syncSignature(db,provider,id) {
  let row = db.prepare('SELECT * FROM contract_signatures WHERE id=?').get(id);
  if (!row || terminal.has(row.status)) return;
  if (!row.submission_id) {
    if (row.status==='creating' && timestamp()-row.created_at<(row.template_id===0?120000:30000)) return;
    if (!row.template_id) {
      db.prepare("UPDATE contract_signatures SET status='failed',updated_at=? WHERE id=? AND status='creating'").run(timestamp(),id);
      return;
    }
    const matches = (await provider.lookup(row.id)).filter(item=>item.external_id===row.id);
    if (matches.length!==1) {
      db.prepare("UPDATE contract_signatures SET status='reconciling' WHERE id=? AND status='creating'").run(row.id);
      return;
    }
    const company = signatureCompany(db,row.id);
    const others = company ? (await provider.lookup(row.id+':company')).filter(item=>item.external_id===row.id+':company') : [];
    attachSubmission(db,row,[...matches,...others],provider);
    row = db.prepare('SELECT * FROM contract_signatures WHERE id=?').get(id);
  }

  const submission = await provider.submission(row.submission_id);
  const company = signatureCompany(db,row.id);
  const matches = (reference,email) => submission.submitters?.some(s=>s.external_id===reference && s.email?.toLowerCase()===email);
  if (submission.id!==row.submission_id || submission.template?.id!==row.template_id
    || !matches(row.id,row.signer_email) || (company && !matches(row.id+':company',company.signer_email))) {
    throw new Error('A assinatura consultada não corresponde ao contrato.');
  }
  if (submission.status!=='completed' || !submission.completed_at || (company && !submission.submitters.every(s=>s.completed_at))) {
    const declined = submission.status==='declined' || submission.submitters.some(s=>s.declined_at);
    if (declined || ['expired','archived'].includes(submission.status) || submission.archived_at) {
      db.prepare("UPDATE contract_signatures SET status=?,updated_at=? WHERE id=? AND status='pending'")
        .run(declined?'declined':'expired',timestamp(),row.id);
    }
    return;
  }

  const available = await provider.documents(row.submission_id);
  if (!Array.isArray(available.documents) || !available.documents.length || available.documents.length>10) {
    throw new Error('PDF assinado ainda não está disponível no DocuSeal.');
  }
  const documents = [];
  let remaining = maxSubmissionBytes;
  for (const document of available.documents) {
    const pdf = await provider.download(document.url,Math.min(remaining,maxDocumentBytes));
    remaining -= pdf.length;
    const name = String(document.name || 'Contrato assinado').replace(/\.pdf$/i,'').slice(0,160)+'.pdf';
    documents.push({name,pdf});
  }
  transaction(db,()=>{
    const changed = db.prepare("UPDATE contract_signatures SET status='completed',completed_at=?,updated_at=? WHERE id=? AND status='pending'")
      .run(submission.completed_at,timestamp(),row.id);
    if (!changed.changes) return;
    const insert = db.prepare('INSERT INTO contract_signed_documents VALUES (?,?,?,?)');
    documents.forEach(({name,pdf},index)=>insert.run(row.id,index+1,name,pdf.toString('base64')));
  });
}

export function startDocusealSync(db,provider) {
  if (!provider) return;
  let running = false;
  async function poll() {
    if (running) return;
    running = true;
    try {
      const cutoff = timestamp()-25000;
      const rows = db.prepare(`
        SELECT id FROM contract_signatures WHERE status IN ('creating','pending','reconciling') AND updated_at<=?
        AND NOT EXISTS (SELECT 1 FROM atomossign_requests WHERE signature_id=contract_signatures.id)
        ORDER BY updated_at,id LIMIT 20
      `).all(cutoff);
      for (const {id} of rows) {
        try { await syncSignature(db,provider,id); }
        catch (error) { console.warn('DocuSeal: erro ao sincronizar',error.status ?? error.name); }
        finally { db.prepare("UPDATE contract_signatures SET updated_at=? WHERE id=? AND template_id<>0 AND status IN ('creating','pending','reconciling')").run(timestamp(),id); }
      }
    } catch (error) { console.error('DocuSeal: sincronização indisponível',error.code ?? error.name); }
    finally { running = false; }
  }
  setInterval(poll,15000).unref();
  void poll();
}

export async function receiveDocusealWebhook(req,res,{db,provider,send}) {
  const reply = status => send(res,status,'','text/plain');
  if (req.method!=='POST') return reply(405);
  const header = req.headers['x-docuseal-signature'];
  if (!provider?.webhookSecret || typeof header!=='string' || !/^\d{10}\.[a-f0-9]{64}$/.test(header)) return reply(401);
  const [time,signature] = header.split('.');
  if (Math.abs(Date.now()/1000-Number(time))>300) return reply(401);
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>262144) return reply(413);
    chunks.push(chunk);
  }
  const body=Buffer.concat(chunks);
  const valid=createHmac('sha256',provider.webhookSecret).update(time+'.').update(body).digest();
  if (!timingSafeEqual(valid,Buffer.from(signature,'hex'))) return reply(401);
  let event;
  try {event=JSON.parse(body);} catch {return reply(400);}
  const byEvent={'submission.completed':event?.data?.id,'submission.expired':event?.data?.id,
    'form.completed':event?.data?.submission_id,'form.declined':event?.data?.submission_id};
  const submission=byEvent[event?.event_type];
  if (acceptedId(submission)) {
    // Make the event durable quickly; the worker re-reads authoritative status and documents.
    db.prepare("UPDATE contract_signatures SET updated_at=0 WHERE submission_id=? AND status='pending'").run(submission);
  }
  return reply(204);
}

export function signatureDocuments(db,contractId) {
  return db.prepare(`
    SELECT d.position,d.name FROM contract_signed_documents d
    JOIN contract_signatures s ON s.id=d.signature_id
    WHERE s.contract_id=? AND s.status='completed' ORDER BY d.position
  `).all(contractId);
}
