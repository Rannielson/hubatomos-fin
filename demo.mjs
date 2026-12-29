import { openDatabase } from './auth.mjs';
import { billingDueDate,currentPeriod,previousPeriod,storePayment,today,transaction } from './portfolio.mjs';
import { applySnapshot } from './sync.mjs';
import { prepareMonthly } from './closing.mjs';

if (process.env.DEMO_MODE!=='1') throw new Error('Execute a carga com DEMO_MODE=1 em um banco separado.');
const db = openDatabase();
if (db.prepare("SELECT 1 FROM financial_accounts WHERE external_id<>'demonstracao' OR environment<>'sandbox'").get()) {
  throw new Error('Use um banco separado para a demonstração.');
}
const period = currentPeriod();
function seedPreviousPayments() {
  const previous = previousPeriod(period);
  const account = 'sandbox:demonstracao';
  const fixtures = [[0,690,'RECEIVED'],[1,1290,'RECEIVED'],[2,550,'RECEIVED'],[3,920,'OVERDUE']];
  const customer = db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?");
  transaction(db, () => {
    for (const [index,value,status] of fixtures) {
      const payer = 'cus_demo'+index;
      const dueDate = billingDueDate(previous,10+index);
      storePayment(db,account,{
        id:'pay_demo_prev_'+previous+'_'+index,customer:payer,billingType:'BOLETO',status,value,dueDate,
        description:'Mensalidade de demonstração',paymentDate:status==='RECEIVED' ? dueDate : null,
        creditDate:status==='RECEIVED' ? dueDate : null,
      },customer.get(account,payer)?.customer_id);
    }
  });
}

if (db.prepare("SELECT 1 FROM sync_runs WHERE source='sandbox:demonstracao'").get()) {
  seedPreviousPayments();
  console.log('Demonstração já preparada.');
  process.exit(0);
}

const todayNumber = Number(today().slice(-2));
const upcoming = Math.min(28,todayNumber+10);
const names = [
  ['Estúdio Aurora',690,450,upcoming],['Clínica Horizonte',1290,690,upcoming],
  ['Ponto Norte Design',550,null,upcoming],['Jardim do Vale',920,390,upcoming],
  ['Maré Logística',1650,840,upcoming],['Mercado Boa Praça',715,null,upcoming],
  ['Rota Criativa',480,330,upcoming],['Casa Ipê',null,null,upcoming],
];
const docs = names.map((_,i)=>'10000001000'+String(100+i));
const chat = names.map(([name,monthly_price,setup_price,due_day],i)=>({
  id:'chat-'+i,name,document:docs[i],status:'active',billing_status:'active',
  plan:{name:i%3?'Essencial':'Pro'},financial:{monthly_price,setup_price,due_day},
  ...(i===0 ? {
    legal_name:'Estúdio Aurora Comunicação Ltda.',
    contact:{name:'Marina Nogueira',email:'contato@estudioaurora.example',phone:'81900000000'},
    address:{street:'Rua das Oficinas',number:'120',complement:'Sala 402',neighborhood:'Recife Antigo',city:'Recife',state:'PE',cep:'50030000'},
    financial:{monthly_price,setup_price,due_day,billing_email:'financeiro@estudioaurora.example'},
  } : {}),
}));
const gestao = [
  {id:'gestao-0',nome:names[0][0],status:'ativa'},
  {id:'gestao-1',nome:names[3][0],status:'ativa'},
  {id:'gestao-2',nome:'Oficina Cedro',status:'ativa'},
];
const payers = names.slice(0,7).map(([name],i)=>({id:'cus_demo'+i,name,cpfCnpj:docs[i]}));
const due = billingDueDate(period,upcoming);
const p = (i,customer,value,status,dueDate,description) => ({
  id:'pay_demo'+i,customer:'cus_demo'+customer,billingType:'BOLETO',value,status,dueDate,description,
  object:'payment',subscription:i===1 || i===3 ? 'sub_demo_'+i : null,installment:i===4 || i===6 ? 'ins_demo_'+i : null,
  paymentDate:status==='RECEIVED'?today():null,
  creditDate:status==='RECEIVED'?today():null,
});
const payments = [
  p(0,0,690,'RECEIVED',today(),'Mensalidade ÁtomosChat'),
  p(1,2,550,'PENDING',due,'Mensalidade ÁtomosChat'),
  p(2,3,920,'OVERDUE',billingDueDate(period,1),'Plano Jardim do Vale'),
  p(3,4,1650,'PENDING',due,'Plano mensal Maré'),
  p(4,5,715,'RECEIVED',today(),'Mensalidade ÁtomosChat'),
  p(5,6,480,'PENDING',due,'Mensalidade ÁtomosChat'),
  p(6,0,890,'PENDING',due,'Mensalidade ÁtomosGestão'),
];
applySnapshot(db,{chat,gestao,payers,payments,environment:'sandbox',accountExternal:'demonstracao',period});

for (const [i,chatIndex,cents] of [[0,0,89000],[1,3,76000]]) {
  const customer = db.prepare('SELECT id FROM customers WHERE document=?').get(docs[chatIndex]);
  db.prepare("UPDATE customer_sources SET customer_id=? WHERE source='atomos_gestao' AND external_id=?").run(customer.id,'gestao-'+i);
  const id = 'demo-gestao-'+i;
  db.prepare("INSERT INTO customer_products VALUES (?,?,'gestao','active')").run(id,customer.id);
  db.prepare("INSERT INTO source_products VALUES ('atomos_gestao',?,?)").run('gestao-'+i,id);
  db.prepare("INSERT INTO product_terms (customer_product_id,plan_name,monthly_cents,due_day,approved) VALUES (?,'Profissional',?,?,1)").run(id,cents,upcoming);
}
db.prepare('UPDATE product_terms SET approved=1 WHERE monthly_cents IS NOT NULL').run();
const aurora = db.prepare("SELECT cp.* FROM customer_products cp JOIN customers c ON c.id=cp.customer_id WHERE c.document=? AND cp.product_id='chat'").get(docs[0]);
const demoStart = period.slice(0,4)+'-01-01';
const demoEnd = period.slice(0,4)+'-12-31';
db.prepare("INSERT INTO contracts VALUES ('demo-contrato',?,NULL,'Pro',?,?,69000,45000,?,'CT-2026-001')").run(aurora.id,demoStart,demoEnd,upcoming);
const horizonte = db.prepare("SELECT cp.* FROM customer_products cp JOIN customers c ON c.id=cp.customer_id WHERE c.name='Clínica Horizonte'").get();
db.prepare("INSERT INTO contracts VALUES ('demo-contrato-h',?,NULL,'Essencial',?,?,129000,69000,?,'CT-2026-002')").run(horizonte.id,demoStart,demoEnd,upcoming);
prepareMonthly(db,period);
db.prepare("INSERT INTO receivables VALUES ('demo-start',?,?,'demo-contrato-h','setup',?,?,69000)").run(horizonte.customer_id,horizonte.id,period,due);
for (const [i,chatIndex,product] of [[0,0,'chat'],[1,2,'chat'],[4,5,'chat'],[5,6,'chat'],[6,0,'gestao']]) {
  const customer = db.prepare('SELECT id FROM customers WHERE document=?').get(docs[chatIndex]);
  const receivable = db.prepare(`
    SELECT r.id FROM receivables r JOIN customer_products cp ON cp.id=r.customer_product_id
    WHERE r.customer_id=? AND cp.product_id=? AND r.billing_period=? AND r.type_code='monthly'
  `).get(customer.id,product,period);
  const payment = db.prepare('SELECT id FROM payments WHERE external_id=?').get('pay_demo'+i);
  db.prepare('INSERT INTO payment_items VALUES (?,?,?,NULL)').run(payment.id,customer.id,receivable.id);
}
seedPreviousPayments();
console.log('Demonstração preparada.');
