import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { today } from './portfolio.mjs';

const money = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const integer = new Intl.NumberFormat('pt-BR');
const source = fileURLToPath(new URL('./contract-models/atomoschat/contract.tmpl.html',import.meta.url));

export function officialFields(contract,form) {
  const get = key => (form.get(key) ?? '').trim();
  const required = (key,label,max) => {
    const value = get(key);
    if (!value || value.length>max || /[\r\n]/.test(value)) throw new Error('Confira o campo '+label+'.');
    return value;
  };
  const limit = (key,label) => {
    const value = required(key,label,36);
    return /^\d{1,9}$/.test(value) ? integer.format(Number(value)) : value;
  };
  const legalName = required('legal_name','Razão social',150);
  const address = required('address','Endereço completo',220);
  const cep = get('cep').replace(/\D/g,'');
  const months = Number(get('term'));
  if (!/^\d{8}$/.test(cep)) throw new Error('Informe um CEP com oito dígitos.');
  if (!Number.isInteger(months) || months<1 || months>120) throw new Error('Informe a fidelização em meses.');
  if (!/^\d{14}$/.test(contract.customer_document ?? '')) throw new Error('O modelo oficial exige CNPJ no cadastro do cliente.');
  if (!contract.plan_name || contract.monthly_amount_cents==null || contract.setup_amount_cents==null || !contract.due_day) {
    throw new Error('O contrato precisa ter plano, mensalidade, Start e vencimento. Use zero para Start isento.');
  }
  const renewed = Boolean(contract.renewed_from);
  const summary = get('summary');
  if (renewed && (!summary || summary.length>1000)) throw new Error('Informe o resumo da renovação em até 1.000 caracteres.');
  const escape = text => text.replace(/[&<>]/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[character]);
  return {
    ClientName:contract.customer_name, LegalName:legalName,
    Document:contract.customer_document.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,'$1.$2.$3/$4-$5'),
    Address:address, CEP:cep.replace(/^(\d{5})(\d{3})$/,'$1-$2'),
    PlanName:contract.plan_name, LimiteAtendentes:limit('agents','Atendentes'),
    QuantidadeNumerosWhatsApp:limit('numbers','Números de WhatsApp'),
    LimiteContatosAtivos:limit('contacts','Contatos ativos'),
    MonthlyValue:money.format(contract.monthly_amount_cents/100), SetupValue:money.format(contract.setup_amount_cents/100),
    TermLabel:months+(months===1?' mês':' meses'), DueDay:contract.due_day,
    ProposalDate:today().split('-').reverse().join('/'), ContractNumber:contract.id,
    ContractType:renewed?'renewal':'', PartnershipSummaryHTML:renewed?escape(summary).replace(/\r?\n/g,'<br>'):'',
  };
}

export async function renderOfficialContract(fields) {
  const renderer = process.env.CONTRACT_RENDER_URL;
  if (!renderer) throw new Error('O serviço de geração de PDFs não está configurado.');
  const folder = await mkdtemp(join(tmpdir(),'atomos-contract-'));
  try {
    const input = join(folder,'contract.json');
    const output = join(folder,'index.html');
    await writeFile(input,JSON.stringify(fields),{mode:0o600});
    await new Promise((resolve,reject)=>{
      const child = spawn('render-atomos-contract',['-template',source,'-data',input,'-output',output],
        {stdio:'ignore',signal:AbortSignal.timeout(10000)});
      child.once('error',reject);
      child.once('exit',code=>code===0?resolve():reject(new Error('Falha ao preencher o modelo oficial do contrato.')));
    });
    const form = new FormData();
    form.set('files',new Blob([await readFile(output)],{type:'text/html'}),'index.html');
    form.set('preferCssPageSize','true');
    form.set('printBackground','true');
    const res = await fetch(new URL('/forms/chromium/convert/html',renderer),
      {method:'POST',body:form,redirect:'error',signal:AbortSignal.timeout(45000)});
    if (!res.ok) throw new Error('O serviço de PDF não conseguiu gerar o contrato.');
    const pdf = Buffer.from(await res.arrayBuffer());
    if (pdf.length>2*1024*1024 || pdf.subarray(0,5).toString()!=='%PDF-') throw new Error('O PDF do contrato está inválido.');
    return pdf;
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
}

export function storeChatContractProfiles(db,rows) {
  const product = db.prepare("SELECT customer_product_id FROM source_products WHERE source='atomos_chat' AND external_id=?");
  const save = db.prepare(`
    INSERT INTO chat_contract_profiles VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(customer_product_id) DO UPDATE SET legal_name=excluded.legal_name,address=excluded.address,cep=excluded.cep,
      agents=excluded.agents,channels=excluded.channels,term_months=excluded.term_months,signer_name=excluded.signer_name,signer_email=excluded.signer_email
  `);
  const text = (value,max) => typeof value==='string' || typeof value==='number' ? String(value).trim().slice(0,max) || null : null;
  let count = 0;
  for (const row of rows) {
    const id = product.get(String(row.id))?.customer_product_id;
    if (!id) continue;
    const data = row.address;
    const address = data?.street ? [
      [data.street,data.number,data.complement].filter(Boolean).join(', '),
      data.neighborhood,[data.city,data.state].filter(Boolean).join('/'),
    ].filter(Boolean).join(' - ') : null;
    const term = Number(row.financial?.term_months);
    save.run(id,text(row.legal_name,150),text(address,220),text(data?.cep,9),text(row.plan?.max_agents,36),
      text(row.plan?.max_channels,36),Number.isInteger(term) && term>0 ? term : null,
      text(row.contact?.name,120),text(row.contact?.email,254));
    count++;
  }
  return count;
}
