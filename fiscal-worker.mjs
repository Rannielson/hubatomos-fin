import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { gzipSync,gunzipSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';
import { escape } from './ui.mjs';
import { customerProfile } from './customer-profile.mjs';
import { amountCents,dateOnly,digits,storePayment,timestamp,today,transaction } from './portfolio.mjs';
import { registerFiscalNote,fiscalKeyPattern } from './fiscal.mjs';
import { startFiscalDelivery } from './fiscal-delivery.mjs';

const NS='http://www.sped.fazenda.gov.br/nfse';
const lease=90_000;
const fiscalClient=()=>{
  const config=process.env;
  if (config.NFSE_AUTO_ISSUE!=='1') return null;
  if (!/^\d{14}$/.test(config.NFSE_ISSUER_CNPJ ?? '') || !/^\d{7}$/.test(config.NFSE_ISSUER_CITY ?? '') ||
      !/^\d{1,5}$/.test(config.NFSE_DPS_SERIES ?? '') || !config.NFSE_CERT_FILE || !config.NFSE_KEY_FILE) return null;
  return {issuer:config.NFSE_ISSUER_CNPJ,city:config.NFSE_ISSUER_CITY,series:config.NFSE_DPS_SERIES,
    cert:readFileSync(config.NFSE_CERT_FILE,'utf8'),key:readFileSync(config.NFSE_KEY_FILE,'utf8')};
};

function sefin(client,path,payload) {
  return new Promise((resolve,reject)=>{
    const body=payload && JSON.stringify(payload);
    const req=request(new URL(path,'https://sefin.nfse.gov.br/SefinNacional/'),{
      cert:client.cert,key:client.key,signal:AbortSignal.timeout(20000),method:body?'POST':'GET',
      headers:{accept:'application/json',...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})},
    },res=>{
      const chunks=[];
      let size=0;
      res.on('data',chunk=>{
        size+=chunk.length;
        if (size>4*1024*1024) res.destroy(new Error('Resposta inesperada da SEFIN.'));
        else chunks.push(chunk);
      });
      res.on('error',reject);
      res.on('end',()=>{
        let json;
        try { json=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({status:res.statusCode,json});
      });
    });
    req.on('error',reject);
    req.end(body);
  });
}

const el=(name,value)=>value ? '<'+name+'>'+escape(value)+'</'+name+'>' : '';
// Allow for a small clock difference with the SEFIN processing server.
const isoNow=()=>new Date(Date.now()-3*60*60*1000-30_000).toISOString().replace(/\.\d{3}Z$/,'-03:00');

async function recipient(db,account,charge,remote) {
  const profile=customerProfile(db,{id:charge.customer_id,document:charge.document},account);
  const a=profile.address;
  const zip=digits(a.cep);
  if (!/^(\d{11}|\d{14})$/.test(charge.document ?? '') || !a.street || !a.number || !a.neighborhood || zip.length!==8) {
    throw new Error('Complete o endereço fiscal e o CPF/CNPJ do tomador.');
  }
  const address=await fetch('https://viacep.com.br/ws/'+zip+'/json/',{signal:AbortSignal.timeout(7000),redirect:'error'});
  if (!address.ok) throw new Error('Não foi possível verificar o município do tomador.');
  const {ibge,cep,uf,localidade}=await address.json();
  if (!/^\d{7}$/.test(ibge ?? '') || digits(cep)!==zip || a.state?.toUpperCase()!==uf ||
      a.city?.normalize('NFD').replace(/\p{Diacritic}/gu,'').toUpperCase()!==localidade?.normalize('NFD').replace(/\p{Diacritic}/gu,'').toUpperCase()) {
    throw new Error('O município, a UF e o CEP do tomador precisam coincidir.');
  }
  if (charge.external_payer_id!==remote.customer) throw new Error('O pagador atual diverge da cobrança registrada.');
  return {document:charge.document,name:profile.legalName || charge.name,email:profile.billingEmail || profile.email,
    ...a,city:ibge,zip};
}

function signDps(client,{sequence,id,draft,charge,taker}) {
  const signed=new SignedXml({privateKey:client.key,publicCert:client.cert.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0],
    canonicalizationAlgorithm:'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    signatureAlgorithm:'http://www.w3.org/2000/09/xmldsig#rsa-sha1'});
  signed.addReference({xpath:"//*[local-name(.)='infDPS']",transforms:['http://www.w3.org/2000/09/xmldsig#enveloped-signature',
    'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'],digestAlgorithm:'http://www.w3.org/2000/09/xmldsig#sha1'});
  const xml=`<?xml version="1.0" encoding="UTF-8"?><DPS xmlns="${NS}" versao="1.01"><infDPS Id="${id}"><tpAmb>1</tpAmb>${el('dhEmi',isoNow())}<verAplic>CarteiraAtomos</verAplic>${el('serie',client.series)}${el('nDPS',sequence)}${el('dCompet',draft.competence)}<tpEmit>1</tpEmit>${el('cLocEmi',client.city)}
    <prest>${el('CNPJ',client.issuer)}<regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest>
    <toma>${el(taker.document.length===14?'CNPJ':'CPF',taker.document)}${el('xNome',taker.name)}<end><endNac>${el('cMun',taker.city)}${el('CEP',taker.zip)}</endNac>${el('xLgr',taker.street)}${el('nro',taker.number)}${el('xCpl',taker.complement)}${el('xBairro',taker.neighborhood)}</end>${el('email',taker.email)}</toma>
    <serv><locPrest>${el('cLocPrestacao',client.city)}</locPrest><cServ>${el('cTribNac',draft.serviceCode)}${el('xDescServ',charge.description || (charge.product_name+' · '+(charge.type_code==='monthly'?'Mensalidade':'Start')+' · '+charge.billing_period+' · Cobrança '+charge.external_id))}${el('cNBS',charge.nbs)}</cServ></serv>
    <valores><vServPrest>${el('vServ',(draft.amountCents/100).toFixed(2))}</vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun>${charge.description?'<tribFed><piscofins><CST>00</CST><tpRetPisCofins>0</tpRetPisCofins></piscofins></tribFed>':''}<totTrib><pTotTribSN>${client.totalTax}</pTotTribSN></totTrib></trib></valores></infDPS></DPS>`;
  signed.computeSignature(xml,{location:{reference:"/*[local-name(.)='DPS']",action:'append'}});
  return signed.getSignedXml();
}

const linked = (db,account,externalId) => db.prepare(`
  SELECT b.external_id,b.external_payer_id,c.id AS customer_id,c.name,c.document,r.type_code,r.billing_period,r.amount_cents,
    p.name AS product_name,f.active,f.service_code,f.nbs,f.enabled_at
  FROM payments b JOIN customers c ON c.id=b.customer_id JOIN payment_items i ON i.payment_id=b.id AND i.released_at IS NULL
  JOIN receivables r ON r.id=i.receivable_id JOIN customer_products cp ON cp.id=r.customer_product_id
  JOIN products p ON p.id=cp.product_id LEFT JOIN fiscal_rules f ON f.financial_account_id=b.financial_account_id AND f.customer_product_id=cp.id
  WHERE b.financial_account_id=? AND b.external_id=?
`).all(account,externalId);

const manual = (db,account,externalId) => db.prepare(`
  SELECT m.*,c.name,c.document,p.external_payer_id,p.status,p.customer_id AS current_customer_id
  FROM fiscal_manual_requests m
  JOIN payments p ON p.financial_account_id=m.financial_account_id
    AND p.external_id=m.external_payment_id
  JOIN customers c ON c.id=m.customer_id
  WHERE m.financial_account_id=? AND m.external_payment_id=?
`).get(account,externalId);

function storeResponse(db,account,job,body,client,draft) {
  const key=body?.chaveAcesso;
  if (!fiscalKeyPattern.test(key ?? '') || body.tipoAmbiente!==1 || typeof body.nfseXmlGZipB64!=='string') throw new Error('A SEFIN não retornou o XML autorizado esperado.');
  const xml=gunzipSync(Buffer.from(body.nfseXmlGZipB64,'base64'),{maxOutputLength:2*1024*1024});
  if (!xml.toString('utf8').includes('Id="'+job.dps_id+'"')) throw new Error('A nota retornada pela SEFIN não corresponde à DPS.');
  registerFiscalNote(db,{account,externalId:job.external_payment_id,xml,origin:'sefin',deliver:true,issuer:client.issuer,
    expected:draft && {...draft,key}});
}

async function work(db,account,provider,client,job) {
  const key=job.external_payment_id;
  const update=(state,detail,next=timestamp())=>db.prepare(`
    UPDATE fiscal_jobs SET state=?,detail=?,next_at=? WHERE financial_account_id=? AND external_payment_id=? AND state<>'authorized'
  `).run(state,detail,next,account,key);
  async function submit(dps,draft) {
    try {
      const result=await sefin(client,'nfse',{dpsXmlGZipB64:gzipSync(dps.xml).toString('base64')});
      if ([200,201].includes(result.status)) return storeResponse(db,account,{...job,dps_id:dps.id},result.json,client,draft);
      const firstError=result.json?.erros?.[0];
      const code=firstError?.Codigo ?? firstError?.codigo;
      return update('review','A SEFIN retornou HTTP '+result.status+(/^[A-Z0-9_]{1,24}$/.test(code ?? '')?' ('+code+')':'')+'. Consulte a DPS.',timestamp()+15*60_000);
    } catch {
      return update('review','Resposta da emissão indisponível. A Carteira vai consultar a DPS antes de qualquer nova emissão.',timestamp()+15*60_000);
    }
  }
  if (job.dps_id) {
    try {
      const result=await sefin(client,'dps/'+job.dps_id);
      if (result.status===200 && fiscalKeyPattern.test(result.json?.chaveAcesso ?? '')) {
        const found=await sefin(client,'nfse/'+result.json.chaveAcesso);
        if (found.status===200) return storeResponse(db,account,job,found.json,client);
      }
      if (result.status===404 && job.signed_dps && job.detail==='A SEFIN retornou HTTP 400 (E0008). Consulte a DPS.') {
        const invoices=await provider.paymentInvoices(key);
        if (invoices.some(note=>!['CANCELED','ERROR'].includes(note.status))) {
          return update('review','Existe uma nota emitida ou em processamento no Asaas para esta cobrança.');
        }
        return submit({id:job.dps_id,xml:job.signed_dps});
      }
    } catch {}
    return update('review','Resultado da SEFIN pendente de confirmação. Consulte a DPS antes de emitir outra nota.',timestamp()+15*60_000);
  }
  const requested=manual(db,account,key);
  if (requested && requested.current_customer_id!==requested.customer_id) return update('review','O cliente vinculado à cobrança mudou.');
  const rows=requested ? [requested] : linked(db,account,key);
  if (rows.length!==1) return update('review','Concilie uma única cobrança com a conta a receber do produto.');
  const charge=rows[0];
  if (!requested && (!charge.active || charge.enabled_at>job.created_at)) return update('skipped','Emissão automática desativada para este cliente e produto.');
  const remote=await provider.payment(key).catch(()=>null);
  if (!remote) return update('pending','Asaas indisponível. Nova tentativa agendada.',timestamp()+60_000);
  if (remote.id!==key || remote.deleted || !['RECEIVED','RECEIVED_IN_CASH'].includes(remote.status)) return update('review','O Asaas não confirmou o recebimento da cobrança.');
  if (requested) {
    if (remote.refunds?.length) return update('review','A cobrança tem registro de estorno no Asaas.');
    const [payer,invoices]=await Promise.all([provider.customer(remote.customer),provider.paymentInvoices(key)]).catch(()=>[]);
    if (!payer || !invoices) return update('pending','Consulta fiscal do Asaas indisponível. Nova tentativa agendada.',timestamp()+60_000);
    if (payer.deleted || digits(payer.cpfCnpj)!==charge.document) return update('review','O CPF/CNPJ do pagador no Asaas diverge do cadastro no Hub.');
    if (invoices.some(note=>!['CANCELED','ERROR'].includes(note.status))) {
      return update('review','Existe uma nota emitida ou em processamento no Asaas para esta cobrança.');
    }
  }
  storePayment(db,account,remote,charge.customer_id);
  const competence=dateOnly(requested?.competence ?? remote.paymentDate);
  const principal=amountCents(remote.originalValue ?? remote.value);
  if (!competence || competence>today() || principal!==charge.amount_cents) return update('review','Confira a data de pagamento e o valor original no Asaas.');
  const draft={competence,amountCents:principal,serviceCode:charge.service_code};
  let taker;
  try { taker=await recipient(db,account,charge,remote); }
  catch (error) { return update('review',error.message); }
  const locked=transaction(db,()=>{
    const current=requested ? null : linked(db,account,key);
    if (!requested && (current.length!==1 || !current[0].active || current[0].enabled_at!==charge.enabled_at)) return null;
    if (requested) {
      const latest=manual(db,account,key);
      if (!latest || latest.current_customer_id!==latest.customer_id || !['RECEIVED','RECEIVED_IN_CASH'].includes(latest.status)) return null;
    }
    if (db.prepare(`SELECT 1 FROM fiscal_notes n JOIN payments p ON p.id=n.payment_id
      WHERE n.financial_account_id=? AND p.external_id=?`).get(account,key)) return null;
    const prefix='DPS'+client.city+'2'+client.issuer+client.series.padStart(5,'0');
    const last=db.prepare('SELECT dps_id FROM fiscal_jobs WHERE substr(dps_id,1,?)=? ORDER BY dps_id DESC LIMIT 1').get(prefix.length,prefix)?.dps_id;
    const sequence=last ? Number(last.slice(-15))+1 : 1;
    const id=prefix+String(sequence).padStart(15,'0');
    const xml=signDps(client,{sequence,id,draft,charge,taker});
    const result=db.prepare(`UPDATE fiscal_jobs SET dps_id=?,signed_dps=? WHERE financial_account_id=? AND external_payment_id=? AND state='sending' AND dps_id IS NULL`)
      .run(id,xml,account,key);
    return result.changes ? {id,xml} : null;
  });
  if (!locked) return update('skipped','A regra fiscal mudou ou a nota já foi registrada.');
  return submit(locked,draft);
}

export function startFiscalWorker(db,{account,provider,demo}) {
  if (demo || !provider || !account.startsWith('production:')) return false;
  startFiscalDelivery(db,account);
  let client;
  try { client=fiscalClient(); } catch { return false; }
  const totalTax=process.env.NFSE_SIMPLIFIED_TOTAL_PERCENT;
  if (!client || !/^\d{1,2}\.\d{2}$/.test(totalTax ?? '')) return false;
  client.totalTax=totalTax;
  let busy=false;
  const tick=async()=>{
    if (busy) return;
    busy=true;
    try {
      const now=timestamp();
      const job=transaction(db,()=>{
        const candidate=db.prepare(`SELECT * FROM fiscal_jobs WHERE financial_account_id=? AND next_at<=? AND
          (state IN ('pending','sending') OR (state='review' AND dps_id IS NOT NULL)) ORDER BY next_at LIMIT 1`).get(account,now);
        if (!candidate) return null;
        db.prepare("UPDATE fiscal_jobs SET state='sending',next_at=? WHERE financial_account_id=? AND external_payment_id=?")
          .run(now+lease,account,candidate.external_payment_id);
        return candidate;
      });
      if (job) await work(db,account,provider,client,job);
    } catch (error) { console.warn('Fila de notas fiscais: '+String(error.code ?? error.name)); }
    finally { busy=false; }
  };
  setInterval(tick,5000).unref();
  void tick();
  return true;
}
