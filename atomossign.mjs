import {createHash,createHmac,randomBytes,randomInt,randomUUID,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {request as httpsRequest} from 'node:https';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import {validEmail} from './auth.mjs';
import {officialFields,renderOfficialContract} from './official-contract.mjs';
import {transaction} from './portfolio.mjs';
import {escape} from './ui.mjs';

const minute=60_000;
const digest=value=>createHash('sha256').update(value).digest('hex');
const equal=(a,b)=>typeof a==='string' && typeof b==='string' && a.length===b.length &&
  timingSafeEqual(Buffer.from(a),Buffer.from(b));
const consent='Li o contrato desta renovação e concordo em assiná-lo eletronicamente.';
export const nativeAppearances={classica:['Clássica','Allura-Regular.woff2'],elegante:['Elegante','GreatVibes-Regular.woff2'],natural:['Natural','Caveat-Variable.woff2']};
const maxPdf=8*1024*1024;

export function atomosSignConfig(env=process.env) {
  const {ATOMOSSIGN_PUBLIC_URL,ATOMOSSIGN_SECRET,ATOMOSSIGN_SMTP_HOST,ATOMOSSIGN_SMTP_USER,
    ATOMOSSIGN_SMTP_PASSWORD,ATOMOSSIGN_SEALER_URL,
    ATOMOSSIGN_SEALER_CA_FILE,ATOMOSSIGN_SEALER_TOKEN_FILE,CONTRACT_RENDER_URL}=env;
  if (![ATOMOSSIGN_PUBLIC_URL,ATOMOSSIGN_SECRET,ATOMOSSIGN_SMTP_HOST,ATOMOSSIGN_SMTP_USER,
    ATOMOSSIGN_SMTP_PASSWORD,ATOMOSSIGN_SEALER_URL,
    ATOMOSSIGN_SEALER_CA_FILE,ATOMOSSIGN_SEALER_TOKEN_FILE,CONTRACT_RENDER_URL].every(Boolean)) return null;
  const publicUrl=new URL(ATOMOSSIGN_PUBLIC_URL);
  const sealUrl=new URL(ATOMOSSIGN_SEALER_URL);
  if (publicUrl.protocol!=='https:' || sealUrl.protocol!=='https:' || ATOMOSSIGN_SECRET.length<32) {
    throw new Error('Configuração de segurança do ÁtomosSign inválida.');
  }
  const ca=readFileSync(ATOMOSSIGN_SEALER_CA_FILE);
  const token=readFileSync(ATOMOSSIGN_SEALER_TOKEN_FILE,'utf8').trim();
  const port=Number(env.ATOMOSSIGN_SMTP_PORT || 587);
  const transport=nodemailer.createTransport({host:ATOMOSSIGN_SMTP_HOST,port,secure:port===465,requireTLS:true,
    auth:{user:ATOMOSSIGN_SMTP_USER,pass:ATOMOSSIGN_SMTP_PASSWORD},connectionTimeout:8000,greetingTimeout:8000,socketTimeout:12000,
    disableFileAccess:true,disableUrlAccess:true});
  const date=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'long',timeZone:'America/Recife'});
  return {origin:publicUrl.origin,secret:ATOMOSSIGN_SECRET,companyName:env.CONTRACT_SENDER_NAME,companyEmail:env.CONTRACT_SENDER_EMAIL,
    send:async (to,subject,text)=>{
      const result=await transport.sendMail({from:{name:'Grupo Átomos',address:'sign@atomoschat.com.br'},to,subject,text});
      if (!result.accepted.length) throw new Error('Convite recusado pelo servidor de e-mail.');
    },
    async finish(id,original,evidence) {
      const verification=new URL(verificationPath(id,ATOMOSSIGN_SECRET),publicUrl);
      const qr=await QRCode.toDataURL(verification.href,{width:144,margin:2});
      const fonts=[...new Set(evidence.map(p=>p.appearance))].map(key=>{
        const file=readFileSync(new URL('./public/atomossign/fonts/'+nativeAppearances[key][1],import.meta.url));
        return '@font-face{font-family:'+key+';src:url(data:font/woff2;base64,'+file.toString('base64')+');}';
      }).join('');
      const lines=evidence.map(p=>`<section><h2>${escape(p.role)}</h2><p>${escape(p.name)} · ${escape(p.email)}</p>
        <p>Aceite em ${escape(date.format(p.accepted_at))} · Código confirmado por e-mail</p><p class="visual" style="font-family:${escape(p.appearance)}">${escape(p.name)}</p><blockquote>${escape(p.accepted_consent)}</blockquote></section>`).join('');
      const html=`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Evidências de assinatura</title>
        <style>@page{size:A4;margin:20mm}body{font:14px sans-serif;color:#17253b}header{border-bottom:2px solid #548222}
        section{padding:12px 0;border-bottom:1px solid #ccc}h2{font-size:16px}code{overflow-wrap:anywhere}
        .visual{font-size:28px;margin-block:8px}${fonts}</style>
        <header><p>ÁtomosSign</p><h1>Evidências de assinatura</h1></header>
        <p>Referência do documento <code>${escape(id)}</code></p><p>SHA-256 do original <code>${digest(original)}</code></p>${lines}<p>Verifique o selo do arquivo final</p><img width="120" height="120" alt="QR de verificação" src="${qr}"></html>`;
      const htmlForm=new FormData();
      htmlForm.set('files',new Blob([html],{type:'text/html'}),'index.html');
      htmlForm.set('preferCssPageSize','true');
      const render=await fetch(new URL('/forms/chromium/convert/html',CONTRACT_RENDER_URL),
        {method:'POST',body:htmlForm,redirect:'error',signal:AbortSignal.timeout(45000)});
      if (!render.ok) throw new Error('Falha ao gerar página de evidências.');
      const mergeForm=new FormData();
      mergeForm.append('files',new Blob([original],{type:'application/pdf'}),'01-contrato.pdf');
      mergeForm.append('files',new Blob([await render.arrayBuffer()],{type:'application/pdf'}),'02-evidencias.pdf');
      const merge=await fetch(new URL('/forms/pdfengines/merge',CONTRACT_RENDER_URL),
        {method:'POST',body:mergeForm,redirect:'error',signal:AbortSignal.timeout(45000)});
      if (!merge.ok) throw new Error('Falha ao anexar evidências.');
      const call=(path,pdf)=>new Promise((resolve,reject)=>{
        const req=httpsRequest(new URL(path,sealUrl),{method:'POST',ca,signal:AbortSignal.timeout(30000),
          headers:{authorization:'Bearer '+token,'x-document-id':id,'content-type':'application/pdf','content-length':pdf.length}},res=>{
          if (res.statusCode!==200) {res.resume();reject(new Error('Resposta inválida do selador.'));return;}
          const chunks=[];
          let size=0;
          res.on('data',chunk=>{size+=chunk.length;if (size>maxPdf) res.destroy(new Error('PDF acima do limite.'));else chunks.push(chunk);});
          res.on('end',()=>resolve(Buffer.concat(chunks)));
          res.on('error',reject);
        });
        req.on('error',reject);
        req.end(pdf);
      });
      const pdf=await call('/sign',Buffer.from(await merge.arrayBuffer()));
      const metadata=JSON.parse((await call('/verify',pdf)).toString());
      const fingerprint=metadata.certificate?.fingerprint_sha256;
      if (pdf.subarray(0,5).toString()!=='%PDF-' || metadata.verified!==true ||
          metadata.sha256!==digest(pdf) || !/^[a-f0-9]{64}$/.test(fingerprint ?? '')) {
        throw new Error('PDF selado não confirmado.');
      }
      return {pdf,fingerprint};
    }};
}

const mac=(key,value)=>createHmac('sha256',key).update(value).digest('hex');
const verificationPath=(id,key)=>'/assinar/verificar/'+id+'.'+mac(key,'verify:'+id);
export function verifiedNative(db,access) {
  const [id,proof]=access.split('.');
  const row=db.prepare(`SELECT sealed_sha256,certificate_sha256,verification_hash FROM atomossign_requests
    WHERE signature_id=? AND sealed_sha256 IS NOT NULL`).get(id);
  return row && equal(row.verification_hash,digest(proof)) ? row : null;
}
const accessPath=(party,key)=>'/assinar/'+party.id+'.'+mac(key,'invite:'+party.id);
export const isNativeRenewal=contract=>contract?.product_id==='chat' && Boolean(contract.renewed_from);
export const nativeRequest=(db,id)=>db.prepare('SELECT * FROM atomossign_requests WHERE signature_id=?').get(id);
export const nativeParties=(db,id)=>db.prepare('SELECT * FROM atomossign_parties WHERE signature_id=? ORDER BY role').all(id);
export function nativeParty(db,settings,access) {
  const [id,proof]=access.split('.');
  if (!equal(proof,mac(settings.secret,'invite:'+id))) return null;
  return db.prepare(`SELECT p.*,r.expires_at,r.original_sha256,s.status
    FROM atomossign_parties p JOIN atomossign_requests r ON r.signature_id=p.signature_id
    JOIN contract_signatures s ON s.id=p.signature_id WHERE p.id=?`).get(id);
}

export async function prepareNative(db,settings,contract,form,userId,render=renderOfficialContract) {
  if (!settings || !isNativeRenewal(contract)) throw new Error('Assinatura por e-mail indisponível para este contrato.');
  const party=(role,n,e)=>({id:randomUUID(),role,name:(form.get(n) ?? '').trim(),email:(form.get(e) ?? '').trim().toLowerCase()});
  const parties=[party('Contratante','name','email'),party('Contratada','company_name','company_email')];
  if (!parties.every(p=>p.name && p.name.length<=120 && validEmail(p.email)) || parties[0].email===parties[1].email) {
    throw new Error('Confira os nomes e informe um e-mail diferente para cada representante.');
  }
  const pdf=await render(officialFields(contract,form));
  const id=randomUUID();
  const now=Date.now();
  transaction(db,()=>{
    db.prepare(`UPDATE contract_signatures SET status='expired',updated_at=?
      WHERE contract_id=? AND status='pending' AND id IN (
        SELECT r.signature_id FROM atomossign_requests r WHERE r.expires_at<=?
        AND (SELECT count(*) FROM atomossign_parties p WHERE p.signature_id=r.signature_id AND p.accepted_at IS NOT NULL)<2)`)
      .run(now,contract.id,now);
    db.prepare(`INSERT INTO contract_signatures
      (id,contract_id,template_id,template_name,signer_name,signer_email,status,email_requested,requested_by,created_at,updated_at)
      VALUES (?,?,0,'Renovação ÁtomosChat · ÁtomosSign',?,?,'pending',1,?,?,?)`).run(id,contract.id,parties[0].name,parties[0].email,userId,now,now);
    db.prepare('INSERT INTO atomossign_requests (signature_id,original_base64,original_sha256,expires_at) VALUES (?,?,?,?)')
      .run(id,pdf.toString('base64'),digest(pdf),now+14*24*60*minute);
    const insert=db.prepare('INSERT INTO atomossign_parties (id,signature_id,role,name,email) VALUES (?,?,?,?,?)');
    for (const p of parties) insert.run(p.id,id,p.role,p.name,p.email);
  });
  return id;
}

export async function sendNativeInvites(db,settings,id) {
  const request=nativeRequest(db,id);
  if (!settings || !request || request.expires_at<=Date.now()) throw new Error('Convites indisponíveis.');
  const now=Date.now();
  const reserve=db.prepare('UPDATE atomossign_parties SET invite_lease_until=? WHERE id=? AND invited_at IS NULL AND invite_lease_until<=?');
  const lease=now+minute;
  let failed=false;
  for (const p of nativeParties(db,id)) {
    if (!reserve.run(lease,p.id,now).changes) continue;
    try {
      const link=new URL(accessPath(p,settings.secret),settings.origin);
      await settings.send(p.email,'Renovação ÁtomosChat · convite para assinatura',
        `Olá, ${p.name}.\n\nAcesse seu link individual para revisar e assinar a renovação.\n${link.href}\n\nA confirmação usa um código enviado a este e-mail.`);
      db.prepare('UPDATE atomossign_parties SET invited_at=?,invite_lease_until=0 WHERE id=? AND invite_lease_until=?')
        .run(Date.now(),p.id,lease);
    } catch {
      db.prepare('UPDATE atomossign_parties SET invite_lease_until=0 WHERE id=? AND invite_lease_until=?').run(p.id,lease);
      failed=true;
    }
  }
  if (failed || nativeParties(db,id).some(p=>!p.invited_at)) throw new Error('Convites pendentes.');
}

export async function sendNativeCode(db,settings,party) {
  const now=Date.now();
  const code=String(randomInt(1_000_000)).padStart(6,'0');
  const otp=mac(settings.secret,'otp:'+party.id+':'+code);
  const day=Math.floor(now/(24*60*minute));
  const reserved=db.prepare(`UPDATE atomossign_parties SET otp_hash=?,otp_expires_at=?,otp_sent_at=?,otp_attempts=0,
    otp_requests=CASE WHEN otp_day=? THEN otp_requests+1 ELSE 1 END,otp_day=?
    WHERE id=? AND (otp_sent_at IS NULL OR otp_sent_at<=?)
    AND (otp_day IS NULL OR otp_day<>? OR otp_requests<12)`).run(otp,now+10*minute,now,day,day,party.id,now-minute,day);
  if (!reserved.changes) return false;
  try {
    await settings.send(party.email,'ÁtomosSign · código de confirmação',`Seu código é ${code}. Ele expira em 10 minutos.\n\nUse-o apenas na tela de assinatura.`);
  } catch (error) {
    db.prepare('UPDATE atomossign_parties SET otp_hash=NULL,otp_sent_at=NULL WHERE id=? AND otp_hash=?').run(party.id,otp);
    throw error;
  }
  return true;
}

export function verifyNativeCode(db,settings,party,code) {
  if (!/^[0-9]{6}$/.test(code)) return null;
  return transaction(db,()=>{
    const p=db.prepare('SELECT * FROM atomossign_parties WHERE id=?').get(party.id);
    if (!p.otp_hash || p.otp_expires_at<=Date.now() || p.otp_attempts>=5) return null;
    db.prepare('UPDATE atomossign_parties SET otp_attempts=otp_attempts+1 WHERE id=?').run(p.id);
    if (!equal(p.otp_hash,mac(settings.secret,'otp:'+p.id+':'+code))) return null;
    const session=randomBytes(32).toString('base64url');
    db.prepare('UPDATE atomossign_parties SET session_hash=?,session_expires_at=?,otp_hash=NULL WHERE id=?')
      .run(digest(session),Date.now()+30*minute,p.id);
    return session;
  });
}

export const nativeSession=(party,token)=>Boolean(token && party.session_expires_at>Date.now() && equal(party.session_hash,digest(token)));
export function acceptNative(db,party,token,agreed,sha256,appearance) {
  return transaction(db,()=>{
    const p=db.prepare('SELECT * FROM atomossign_parties WHERE id=?').get(party.id);
    const r=nativeRequest(db,party.signature_id);
    if (!nativeSession(p,token) || r.expires_at<=Date.now() || agreed!=='yes' || sha256!==r.original_sha256 || !Object.hasOwn(nativeAppearances,appearance)) return false;
    db.prepare('UPDATE atomossign_parties SET accepted_at=?,accepted_consent=?,appearance=? WHERE id=? AND accepted_at IS NULL').run(Date.now(),consent,appearance,p.id);
    return true;
  });
}

export async function sealNative(db,settings,id) {
  const now=Date.now();
  const claim=db.prepare(`UPDATE atomossign_requests SET next_seal_at=? WHERE signature_id=?
    AND sealed_sha256 IS NULL AND next_seal_at<=?
    AND (SELECT count(*) FROM atomossign_parties WHERE signature_id=? AND accepted_at IS NOT NULL)=2`)
    .run(now+5*minute,id,now,id);
  if (!claim.changes) return false;
  const r=nativeRequest(db,id);
  const original=Buffer.from(r.original_base64,'base64');
  if (!equal(digest(original),r.original_sha256)) throw new Error('Conteúdo do original divergente.');
  const {pdf,fingerprint}=await settings.finish(id,original,nativeParties(db,id));
  return transaction(db,()=>{
    const updated=db.prepare(`UPDATE contract_signatures SET status='completed',completed_at=?,updated_at=?
      WHERE id=? AND status='pending'`).run(new Date().toISOString(),Date.now(),id);
    if (!updated.changes) return false;
    db.prepare('INSERT INTO contract_signed_documents VALUES (?,1,?,?)').run(id,'Renovação assinada.pdf',pdf.toString('base64'));
    db.prepare('UPDATE atomossign_requests SET sealed_sha256=?,certificate_sha256=?,verification_hash=? WHERE signature_id=?')
      .run(digest(pdf),fingerprint,digest(mac(settings.secret,'verify:'+id)),id);
    return true;
  });
}

export function startNativeSealing(db,settings) {
  if (!settings) return;
  let running=false;
  const tick=async()=>{
    if (running) return;
    running=true;
    try {
      const rows=db.prepare(`SELECT r.signature_id FROM atomossign_requests r JOIN contract_signatures s ON s.id=r.signature_id
        WHERE s.status='pending' AND r.next_seal_at<=?
        AND (SELECT count(*) FROM atomossign_parties WHERE signature_id=r.signature_id AND accepted_at IS NOT NULL)=2
        ORDER BY r.next_seal_at LIMIT 4`).all(Date.now());
      for (const row of rows) try {await sealNative(db,settings,row.signature_id);}
      catch (error) { console.warn('ÁtomosSign: selagem pendente',error.code ?? error.name); }
    } catch (error) { console.warn('ÁtomosSign: processamento indisponível',error.code ?? error.name); }
    finally {running=false;}
  };
  setInterval(tick,15000).unref();
}

export {consent as nativeConsent};
