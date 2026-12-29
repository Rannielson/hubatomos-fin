import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { contractForSignature,currentSignature,requestSignature,signatureDocuments,syncSignature } from '../docuseal.mjs';

function fixture() {
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for(const file of ['001_auth.sql','002_carteira.sql','003_operacao.sql','009_boletos_manuais.sql','004_assinaturas.sql', '012_financeiro.sql']){
    db.exec(readFileSync(new URL('../db/'+file,import.meta.url),'utf8'));
  }
  db.exec(`
    INSERT INTO users VALUES (1,'Teste','teste@example.com','hash',1,1);
    INSERT INTO customers VALUES ('c','Cliente teste',NULL);
    INSERT INTO customer_products VALUES ('cp','c','chat','active');
    INSERT INTO contracts (id,customer_product_id,start_date) VALUES ('doc','cp','2026-12-01');
  `);
  const contract=contractForSignature(db,'c','doc');
  const form=new URLSearchParams({name:'Pessoa de Teste',email:'qa@example.com',template:'1'});
  let submitter;
  let status='awaiting';
  let calls=0;
  const provider={
    template:async()=>({id:1,name:'Contrato teste',submitters:[{name:'Cliente'}],fields:[{type:'signature'}]}),
    submit:async body=>{
      calls++;
      assert.equal(body.send_email,false);
      submitter={...body.submitters[0],submission_id:42,slug:'sign-qa'};
      return [submitter];
    },
    lookup:async()=>[submitter],
    signingUrl:slug=>'https://docs.example.com/s/'+slug,
    submission:async()=>({id:42,template:{id:1},submitters:[submitter],status,completed_at:status==='completed'?'2026-12-02T16:00:00Z':null}),
    documents:async()=>({documents:[{url:'https://docs.example.com/teste',name:'contrato'}]}),
    download:async()=>Buffer.from('%PDF-test'),
  };
  return {db,form,contract,provider,complete:()=>{status='completed';},calls:()=>calls};
}

test('pedido único e conclusão idempotente guardam o arquivo no contrato correto',async()=>{
  const f=fixture();
  assert.equal(contractForSignature(f.db,'outra-conta','doc'),undefined);
  assert.equal(await requestSignature(f.db,f.provider,f.contract,f.form,1),'pending');
  await assert.rejects(requestSignature(f.db,f.provider,f.contract,f.form,1),/já tem uma solicitação/);
  assert.equal(f.calls(),1);
  const {id}=currentSignature(f.db,'doc');
  await syncSignature(f.db,f.provider,id);
  assert.deepEqual(signatureDocuments(f.db,'doc'),[]);
  f.complete();
  await syncSignature(f.db,f.provider,id);
  await syncSignature(f.db,f.provider,id);
  assert.equal(currentSignature(f.db,'doc').status,'completed');
  assert.equal(signatureDocuments(f.db,'doc').length,1);
  const file=f.db.prepare('SELECT pdf_base64 FROM contract_signed_documents').get();
  assert.equal(Buffer.from(file.pdf_base64,'base64').toString(),'%PDF-test');
});

test('uma resposta de envio incerta é reconciliada pela referência, sem reenviar',async()=>{
  const f=fixture();
  const submit=f.provider.submit;
  f.provider.submit=async body=>{await submit(body);throw new Error('resposta interrompida');};
  assert.equal(await requestSignature(f.db,f.provider,f.contract,f.form,1),'reconciling');
  const {id}=currentSignature(f.db,'doc');
  await syncSignature(f.db,f.provider,id);
  assert.equal(currentSignature(f.db,'doc').status,'pending');
  assert.equal(f.calls(),1);
});

test('falha ao baixar o PDF mantém o contrato pendente até conseguir vinculá-lo',async()=>{
  const f=fixture();
  await requestSignature(f.db,f.provider,f.contract,f.form,1);
  f.complete();
  const {id}=currentSignature(f.db,'doc');
  f.provider.download=async()=>{throw new Error('arquivo indisponível');};
  await assert.rejects(syncSignature(f.db,f.provider,id),/arquivo indisponível/);
  assert.equal(currentSignature(f.db,'doc').status,'pending');
  assert.deepEqual(signatureDocuments(f.db,'doc'),[]);
});
