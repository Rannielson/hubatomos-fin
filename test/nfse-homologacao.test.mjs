import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync,readdirSync } from 'node:fs';
import { Readable } from 'node:stream';
import test from 'node:test';
import { gzipSync,gunzipSync } from 'node:zlib';
import { receiveAsaasWebhook } from '../asaas-webhook.mjs';
import { issueChatMonthlyInTest,sefinTestTransport } from '../nfse-homologacao.mjs';

const id='DPS'+'1'.repeat(42);
const key='2'.repeat(45)+'P11V2';
const paymentId='pay_teste';
const dps=`<DPS xmlns="http://www.sped.fazenda.gov.br/nfse"><infDPS Id="${id}"><tpAmb>2</tpAmb><vServ>730.00</vServ></infDPS><Signature /></DPS>`;
const xml=Buffer.from(`<NFSe><infNFSe Id="NFS${key}"><DPS><infDPS Id="${id}"/></DPS></infNFSe></NFSe>`);
const body={tipoAmbiente:2,idDps:id,chaveAcesso:key,nfseXmlGZipB64:gzipSync(xml).toString('base64')};

function fixture() {
  const db=new DatabaseSync(':memory:');
  const dir=new URL('../db/',import.meta.url);
  for (const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file,dir),'utf8'));
  db.exec(`INSERT INTO financial_accounts VALUES ('sandbox:demonstracao','sandbox','demonstracao'),('production:principal','production','principal');
    INSERT INTO customers VALUES ('c','Cliente fictício','00000000000000');
    INSERT INTO customer_products VALUES ('cp','c','chat','active');
    INSERT INTO receivables VALUES ('r','c','cp',NULL,'monthly','2026-12','2026-12-10',73000);
    INSERT INTO payments VALUES ('p','sandbox:demonstracao','c','cus_teste','pay_teste',NULL,'BOLETO','RECEIVED',73000,'2026-12-10','2026-12-08',NULL);
    INSERT INTO payment_items VALUES ('p','c','r',NULL);`);
  return db;
}

async function event(db,account='sandbox:demonstracao') {
  const secret='secret-do-webhook-em-teste-logico';
  const req=Readable.from([Buffer.from(JSON.stringify({event:'PAYMENT_RECEIVED',id:'event_test',payment:{id:paymentId,status:'RECEIVED'}}))]);
  req.method='POST';
  req.headers={'asaas-access-token':secret,'content-type':'application/json'};
  assert.equal(await receiveAsaasWebhook(req,null,{account,secret,db,send:(_res,code)=>code}),200);
}

test('replay do pagamento consulta a DPS e envia a nota de teste uma única vez',async t=>{
  const db=fixture();t.after(()=>db.close());
  await event(db);await event(db);
  assert.equal(db.prepare('SELECT count(*) AS n FROM asaas_webhook_events').get().n,1);
  const calls=[];
  let sent=0;
  const settings={paymentId,signedDps:dps,sefin:async(path,payload)=>{
    calls.push(path);
    if (path.startsWith('dps/')) return {status:404};
    assert.deepEqual(gunzipSync(Buffer.from(payload.dpsXmlGZipB64,'base64')),Buffer.from(dps));
    return {status:201,body};
  },afterAuthorization:async({xml:attachment})=>{assert.deepEqual(attachment,xml);sent++;}};
  assert.deepEqual(await issueChatMonthlyInTest(db,settings),{id,key});
  assert.deepEqual(await issueChatMonthlyInTest(db,settings),{id,key});
  assert.deepEqual(calls,['dps/'+id.slice(3),'nfse']);
  assert.equal(sent,1);
});

test('timeout na emissão é recuperado pela DPS sem outro POST',async t=>{
  const db=fixture();t.after(()=>db.close());await event(db);
  let posts=0,authorized=false;
  const settings={paymentId,signedDps:dps,sefin:async(path)=>{
    if(path.startsWith('dps/'))return authorized?{status:200,body:{tipoAmbiente:2,chaveAcesso:key}}:{status:404};
    if(path==='nfse'){posts++;authorized=true;throw new Error('timeout');}
    return {status:200,body};
  },afterAuthorization:async()=>{}};
  await assert.rejects(issueChatMonthlyInTest(db,settings),/timeout/);
  assert.deepEqual(await issueChatMonthlyInTest(db,settings),{id,key});
  assert.equal(posts,1);
});

test('ambiente de produção e cobrança sem evento sandbox são recusados',async t=>{
  const db=fixture();t.after(()=>db.close());await event(db,'production:principal');
  const options={paymentId,signedDps:dps,sefin:async()=>assert.fail('SEFIN não deveria ser chamada')};
  await assert.rejects(issueChatMonthlyInTest(db,options),/Sandbox/);
  await event(db);
  await assert.rejects(issueChatMonthlyInTest(db,{...options,signedDps:dps.replace('<tpAmb>2','<tpAmb>1')}),/homologação/);
  assert.throws(()=>sefinTestTransport({base:'https://sefin.nfse.gov.br/SefinNacional',cert:'x',key:'y'}),/Produção Restrita/);
});
