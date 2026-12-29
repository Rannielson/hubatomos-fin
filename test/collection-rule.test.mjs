import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {openDatabase} from '../auth.mjs';
import {collectionOverview,collectionRule,customerCollectionProfiles,runCollectionDelivery,saveCollectionRule} from '../collection-rule.mjs';
import {storePayment} from '../portfolio.mjs';

test('régua classifica o histórico, respeita a pausa e envia cada etapa uma vez após conferir o Asaas',async ()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-collection-rule-'));
  process.env.DATABASE_PATH=join(dir,'test.sqlite');
  const db=openDatabase();
  const account='sandbox:regua';
  const now=new Date('2026-12-11T12:00:00Z');
  const remote=new Map();
  try {
    db.prepare('INSERT INTO financial_accounts VALUES (?,?,?)').run(account,'sandbox','regua');
    for (const [key,delays,dueDate] of [
      ['new',[],'2026-12-13'],['timely',[0,0,0],'2026-12-13'],
      ['occasional',[0,1,0],'2026-12-11'],['recurring',[0,1,2],'2026-12-09'],
    ]) {
      const payer='cus_'+key;
      db.prepare("INSERT INTO customer_sources (source,source_account,external_id,display_name,synchronized_at) VALUES ('asaas',?,?,?,1)")
        .run(account,payer,key);
      db.prepare("INSERT INTO customer_source_profiles VALUES ('asaas',?,?,?)")
        .run(account,payer,JSON.stringify({email:key+'@example.test'}));
      delays.forEach((delay,index)=>storePayment(db,account,{
        id:payer+'_paid_'+index,customer:payer,billingType:'BOLETO',status:'RECEIVED',value:700,
        dueDate:'2026-0'+(index+7)+'-01',paymentDate:'2026-0'+(index+7)+'-0'+(delay+1),
      }));
      const payment={id:'pay_'+key,customer:payer,billingType:'BOLETO',status:dueDate<'2026-12-11'?'OVERDUE':'PENDING',
        value:700,dueDate,bankSlipUrl:'https://www.asaas.com/b/pdf/'+key};
      storePayment(db,account,payment);
      remote.set(payment.id,payment);
    }
    storePayment(db,account,{
      id:'pay_recurring_future',customer:'cus_recurring',billingType:'BOLETO',status:'PENDING',value:700,dueDate:'2027-02-01',
    });
    const overview=collectionOverview(db,account,now);
    assert.deepEqual(overview.counts,{new:1,timely:1,occasional:1,recurring:1});
    assert.equal(overview.customersByProfile.recurring.length,1);
    assert.equal(overview.customersByProfile.recurring[0].open,2);
    assert.equal(overview.events.filter(event=>event.date==='2026-12-11').length,4);
    const sent=[];
    const provider={payment:async id=>remote.get(id),bankSlipPdf:async()=>Buffer.from('%PDF-1.4\n%%EOF')};
    const mail={sendMail:async message=>{sent.push(message);return {accepted:[message.to]};}};
    const run=(options={})=>runCollectionDelivery(db,{account,now,provider,mail,...options});
    assert.equal(await run(),false);
    const form=(action,extra={})=>new URLSearchParams({action,revision:collectionRule(db,account).revision,...extra});
    const save=(values)=>saveCollectionRule(db,{account,form:values,available:true,now});
    const custom=form('save',{profile:'new'});
    custom.append('offset','-2');
    custom.append('offset','5');
    save(custom);
    assert.deepEqual(collectionRule(db,account).steps.new,[-2,5]);
    assert.throws(()=>save(custom),/mudou/);
    save(form('activate'));
    assert.equal(await run({now:new Date('2026-12-11T11:59:00Z')}),false);
    remote.set('pay_timely',{...remote.get('pay_timely'),status:'RECEIVED'});
    for (let index=0;index<6;index++) await run();
    assert.deepEqual(sent.map(message=>[message.to,message.subject]),[
      ['new@example.test','Lembrete de vencimento do seu boleto'],
      ['occasional@example.test','Lembrete de vencimento do seu boleto'],
      ['recurring@example.test','Seu boleto está vencido'],
    ]);
    const results=collectionOverview(db,account,now).log;
    assert.equal(results.find(item=>item.external_payment_id==='pay_timely').state,'skipped');
    assert.equal(results.filter(item=>item.state==='sent').length,3);
    for (const profile of ['new','timely','occasional','recurring']) {
      db.prepare('INSERT INTO customers (id,name) VALUES (?,?)').run(profile,profile);
      db.prepare('UPDATE payments SET customer_id=? WHERE financial_account_id=? AND external_payer_id=?')
        .run(profile,account,'cus_'+profile);
    }
    assert.deepEqual([...customerCollectionProfiles(db,account,['recurring','timely','new','occasional'])],[
      ['recurring','recurring'],['timely','timely'],['new','new'],['occasional','occasional'],
    ]);
    assert.deepEqual(collectionOverview(db,account,now).counts,overview.counts);
    for (const [index,originalDueDate,clientPaymentDate,paymentDate] of [
      [0,'2026-07-01','2026-07-01','2026-07-02'],
      [1,'2026-07-25','2026-08-01','2026-08-01'],
      [2,'2026-08-25','2026-09-01','2026-09-01'],
    ]) {
      storePayment(db,account,{id:'cus_timely_paid_'+index,customer:'cus_timely',billingType:'BOLETO',
        status:'RECEIVED',value:700,dueDate:'2026-0'+(index+7)+'-01',originalDueDate,clientPaymentDate,paymentDate},'timely');
    }
    assert.equal(customerCollectionProfiles(db,account,['timely']).get('timely'),'recurring');
    assert.equal(collectionOverview(db,account,now).customersByProfile.recurring.length,2);
    const paid=db.prepare("SELECT due_date,paid_date FROM payments WHERE external_id='cus_timely_paid_1'").get();
    assert.deepEqual({...paid},{due_date:'2026-08-01',paid_date:'2026-08-01'});
    save(form('pause'));
    assert.equal(await run(),false);
  } finally {
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
