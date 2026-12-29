import { request } from 'node:https';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { transaction } from './portfolio.mjs';

const restrictedHost='sefin.producaorestrita.nfse.gov.br';
const maxXmlBytes=2*1024*1024;
const dpsId=/^DPS[0-9]{7}(?:1[0-9]{14}|2[0-9A-Z]{14})[0-9]{20}$/;
const accessKey=/^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/;

export class SefinTestError extends Error {
  constructor(status,codes=[]) {
    super('SEFIN em Produção Restrita retornou '+status+(codes.length ? ' ('+codes.join(', ')+')' : ''));
    this.status=status;
    this.codes=codes;
  }
}

export function sefinTestTransport({base='https://sefin.producaorestrita.nfse.gov.br/SefinNacional/',cert,key}) {
  const origin=new URL(base);
  if (origin.protocol!=='https:' || origin.hostname!==restrictedHost || origin.port ||
      origin.username || origin.password || origin.search || origin.hash || !cert || !key) {
    throw new Error('Configure o certificado e o endereço oficial da SEFIN em Produção Restrita.');
  }
  if (!origin.pathname.endsWith('/')) origin.pathname+='/';
  return (path,payload)=>new Promise((resolve,reject)=>{
    const target=new URL(path,origin);
    if (target.origin!==origin.origin || !target.pathname.startsWith(origin.pathname) || target.username || target.password) {
      throw new Error('A conexão fiscal do piloto está restrita à SEFIN de homologação.');
    }
    const json=payload && Buffer.from(JSON.stringify(payload));
    const req=request(target,{cert,key,method:json?'POST':'GET',signal:AbortSignal.timeout(25000),
      headers:{accept:'application/json',...(json?{'content-type':'application/json','content-length':json.length}:{})}},res=>{
      const chunks=[];
      let received=0;
      res.on('data',chunk=>{
        received+=chunk.length;
        if (received>5*1024*1024) res.destroy(new Error('Resposta da SEFIN excedeu o limite.'));
        else chunks.push(chunk);
      });
      res.on('error',reject);
      res.on('end',()=>{
        const response=Buffer.concat(chunks).toString('utf8');
        let body;
        try {body=response ? JSON.parse(response) : null;}
        catch {body=null;}
        resolve({status:res.statusCode,body});
      });
    });
    req.on('error',reject);
    req.end(json);
  });
}

function validatedDpsId(xml) {
  if (Buffer.byteLength(xml)>maxXmlBytes || /<!DOCTYPE|<!ENTITY/i.test(xml) ||
      !/<DPS\b[^>]*\bxmlns="http:\/\/www\.sped\.fazenda\.gov\.br\/nfse"/.test(xml) ||
      !/<(?:[\w.-]+:)?Signature\b/.test(xml)) throw new Error('Informe uma DPS nacional assinada.');
  const id=xml.match(/<infDPS\b[^>]*\bId="([^"]+)"/)?.[1] ?? '';
  const environments=[...xml.matchAll(/<tpAmb>\s*([12])\s*<\/tpAmb>/g)];
  if (!dpsId.test(id) || environments.length!==1 || environments[0][1]!=='2') {
    throw new Error('A DPS deve ter identificador válido e declarar ambiente de homologação.');
  }
  return id;
}

function fail({status,body}) {
  const errors=Array.isArray(body?.erros) ? body.erros : body?.erro ? [body.erro] : [];
  const codes=errors.map(e=>e.codigo ?? e.Codigo).filter(code=>typeof code==='string' && /^[a-z0-9_]{1,36}$/i.test(code));
  throw new SefinTestError(status,codes);
}

function authorized(result,id,expectedKey) {
  const {status,body}=result;
  if (![200,201].includes(status)) fail(result);
  if (body?.tipoAmbiente!==2 || !accessKey.test(body.chaveAcesso ?? '') ||
      (expectedKey && body.chaveAcesso!==expectedKey) || ((body.idDps ?? body.idDPS) && (body.idDps ?? body.idDPS)!==id) ||
      typeof body.nfseXmlGZipB64!=='string') throw new Error('A SEFIN não confirmou a nota de homologação esperada.');
  const xml=gunzipSync(Buffer.from(body.nfseXmlGZipB64,'base64'),{maxOutputLength:maxXmlBytes});
  const content=xml.toString('utf8');
  if (!/<NFSe\b/.test(content) || !content.includes('Id="NFS'+body.chaveAcesso+'"') ||
      !content.includes('Id="'+id+'"')) throw new Error('A nota retornada não corresponde à DPS.');
  return {key:body.chaveAcesso,xml};
}

export async function issueChatMonthlyInTest(db,{paymentId,signedDps,sefin,afterAuthorization}) {
  const account='sandbox:demonstracao';
  const event=db.prepare(`SELECT 1 FROM asaas_webhook_events
    WHERE financial_account_id=? AND payment_external_id=? AND event_type='PAYMENT_RECEIVED' AND resource_status='RECEIVED'`)
    .get(account,paymentId);
  const charge=db.prepare(`SELECT p.status,r.type_code,cp.product_id,r.amount_cents
    FROM payments p JOIN payment_items i ON i.payment_id=p.id AND i.released_at IS NULL
    JOIN receivables r ON r.id=i.receivable_id JOIN customer_products cp ON cp.id=r.customer_product_id
    WHERE p.financial_account_id=? AND p.external_id=?`).all(account,paymentId);
  if (!event || charge.length!==1 || charge[0].status!=='RECEIVED' ||
      charge[0].product_id!=='chat' || charge[0].type_code!=='monthly') {
    throw new Error('O piloto exige uma mensalidade única do ÁtomosChat recebida no Sandbox.');
  }
  const id=validatedDpsId(signedDps);
  const values=[...signedDps.matchAll(/<vServ>([0-9]{1,12})[.]([0-9]{2})<\/vServ>/g)];
  if (values.length!==1 || Number(values[0][1])*100+Number(values[0][2])!==charge[0].amount_cents) {
    throw new Error('O valor do serviço na DPS precisa coincidir com a mensalidade do piloto.');
  }
  const hash=createHash('sha256').update(signedDps).digest('hex');
  db.exec(`CREATE TABLE IF NOT EXISTS nfse_homologacao (
    payment_id TEXT PRIMARY KEY,
    dps_id TEXT NOT NULL UNIQUE,
    dps_sha256 TEXT NOT NULL,
    access_key TEXT,
    authorized_xml_b64 TEXT,
    email_status TEXT NOT NULL DEFAULT 'pending',
    issue_lease_until INTEGER NOT NULL DEFAULT 0
  );`);
  const row=transaction(db,()=>{
    db.prepare(`INSERT INTO nfse_homologacao(payment_id,dps_id,dps_sha256) VALUES (?,?,?)
      ON CONFLICT(payment_id) DO NOTHING`).run(paymentId,id,hash);
    const current=db.prepare('SELECT * FROM nfse_homologacao WHERE payment_id=?').get(paymentId);
    if (current.dps_id!==id || current.dps_sha256!==hash) throw new Error('Esta cobrança já está vinculada a outra DPS.');
    return current;
  });
  if (row.email_status==='sent') return {id,key:row.access_key};
  let document;
  if (row.authorized_xml_b64) {
    document={key:row.access_key,xml:Buffer.from(row.authorized_xml_b64,'base64')};
  } else {
    const now=Date.now();
    const lease=now+90_000;
    const claim=db.prepare(`UPDATE nfse_homologacao SET issue_lease_until=?
      WHERE payment_id=? AND access_key IS NULL AND issue_lease_until<=?`).run(lease,paymentId,now);
    if (!claim.changes) throw new Error('A emissão deste pagamento já está sendo processada.');
    try {
      // Recovery is always by the original DPS, including after a timeout on POST.
      const lookup=await sefin('dps/'+id.slice(3));
      if (lookup.status===200) {
        if (lookup.body?.tipoAmbiente!==2 || !accessKey.test(lookup.body?.chaveAcesso ?? '')) fail(lookup);
        document=authorized(await sefin('nfse/'+lookup.body.chaveAcesso),id,lookup.body.chaveAcesso);
      } else if (lookup.status===404) {
        document=authorized(await sefin('nfse',{dpsXmlGZipB64:gzipSync(signedDps).toString('base64')}),id);
      } else fail(lookup);
      db.prepare('UPDATE nfse_homologacao SET access_key=?,authorized_xml_b64=? WHERE payment_id=? AND access_key IS NULL')
        .run(document.key,document.xml.toString('base64'),paymentId);
    } finally {
      db.prepare('UPDATE nfse_homologacao SET issue_lease_until=0 WHERE payment_id=? AND issue_lease_until=?').run(paymentId,lease);
    }
  }
  const claimed=db.prepare(`UPDATE nfse_homologacao SET email_status='sending'
    WHERE payment_id=? AND email_status='pending'`).run(paymentId);
  if (!claimed.changes) {
    const current=db.prepare('SELECT email_status FROM nfse_homologacao WHERE payment_id=?').get(paymentId);
    if (current.email_status==='sent') return {id,key:document.key};
    throw new Error('O envio anterior precisa ser conferido no SES antes de reenviar.');
  }
  await afterAuthorization(document);
  db.prepare("UPDATE nfse_homologacao SET email_status='sent' WHERE payment_id=?").run(paymentId);
  return {id,key:document.key};
}
