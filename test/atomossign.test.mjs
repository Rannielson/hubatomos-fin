import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {acceptNative,nativeParty,nativeParties,nativeRequest,nativeSession,prepareNative,sealNative,sendNativeCode,sendNativeInvites,verifyNativeCode} from '../atomossign.mjs';

test('renovação confirma dois e-mails e publica um único PDF selado',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON');
  const dir=new URL('../db/',import.meta.url);
  for (const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,dir),'utf8'));
  db.exec(`INSERT INTO users VALUES (1,'Teste','operacao@example.com','hash',1,1);
    INSERT INTO customers VALUES ('c','Cliente','00000000000000');
    INSERT INTO customer_products VALUES ('cp','c','chat','active');
    INSERT INTO contracts (id,customer_product_id,start_date,end_date) VALUES ('old','cp','2025-12-01','2026-11-30');
    INSERT INTO contracts (id,customer_product_id,start_date,renewed_from) VALUES ('renew','cp','2026-12-01','old');`);
  const sent=[];
  let sealerCalls=0;
  const settings={origin:'https://assine.example.com',secret:'qa-fixture-secret-not-for-production-1',
    send:async (to,subject,text)=>sent.push({to,subject,text}),
    finish:async (_id,pdf,evidence)=>{
      assert.equal(pdf.toString(),'%PDF-original');
      assert.equal(evidence.length,2);
      assert.ok(evidence.every(p=>p.accepted_at && p.accepted_consent));
      sealerCalls++;
      return {pdf:Buffer.from('%PDF-final'),fingerprint:'a'.repeat(64)};
    }};
  const contract={id:'renew',renewed_from:'old',product_id:'chat',customer_name:'Cliente',customer_document:'00000000000000',
    plan_name:'Plano teste',monthly_amount_cents:90000,setup_amount_cents:0,due_day:10};
  const form=new URLSearchParams({name:'Cliente Teste',email:'cliente@example.com',company_name:'Operação Teste',company_email:'empresa@example.com',
    legal_name:'Cliente Teste',address:'Rua A, 20',cep:'50000000',term:'12',agents:'5',numbers:'1',contacts:'100',summary:'Renovação teste'});
  const id=await prepareNative(db,settings,contract,form,1,async()=>Buffer.from('%PDF-original'));
  const r=nativeRequest(db,id);
  await sendNativeInvites(db,settings,id);
  await sendNativeInvites(db,settings,id);
  assert.equal(sent.length,2);
  assert.equal(await sealNative(db,settings,id),false);
  const accesses=sent.map(mail=>mail.text.match(/\/assinar\/(\S+)/)[1]);
  const parties=accesses.map(access=>nativeParty(db,settings,access));
  assert.equal(nativeParty(db,settings,accesses[0]+ '0'),null);
  for (const [index,party] of parties.entries()) {
    assert.equal(await sendNativeCode(db,settings,party),true);
    assert.equal(await sendNativeCode(db,settings,party),false);
    const code=sent.at(-1).text.match(/[0-9]{6}/)[0];
    assert.equal(verifyNativeCode(db,settings,party,code==='000000'?'000001':'000000'),null);
    const token=verifyNativeCode(db,settings,party,code);
    assert.ok(token);
    assert.equal(verifyNativeCode(db,settings,party,code),null);
    assert.equal(nativeSession(nativeParty(db,settings,accesses[1-index]),token),false);
    assert.equal(acceptNative(db,party,token,'yes','outro','classica'),false);
    assert.equal(acceptNative(db,party,token,'yes',r.original_sha256,'classica'),true);
    if (!index) assert.equal(await sealNative(db,settings,id),false);
  }
  assert.equal(nativeParties(db,id).filter(p=>p.accepted_at).length,2);
  assert.deepEqual(await Promise.all([sealNative(db,settings,id),sealNative(db,settings,id)]),[true,false]);
  assert.equal(sealerCalls,1);
  assert.equal(db.prepare('SELECT status FROM contract_signatures WHERE id=?').get(id).status,'completed');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM contract_signed_documents WHERE signature_id=?').get(id).count,1);
});
