import { SaxesParser } from 'saxes';
import QRCode from 'qrcode';
import { parseFiscalXml } from './fiscal.mjs';
import { escape } from './ui.mjs';

const currency=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const date=value=>value ? value.slice(0,10).split('-').reverse().join('/') : '';

export async function renderDanfse(xml,renderer=process.env.CONTRACT_RENDER_URL) {
  const note=parseFiscalXml(xml);
  if (note.environment!=='1' || !renderer) throw new Error('Renderizador de DANFSe indisponível.');
  const values=new Map();
  const tags=[];
  const parser=new SaxesParser({xmlns:true});
  parser.on('opentag',tag=>tags.push(tag.uri==='http://www.sped.fazenda.gov.br/nfse' ? tag.local : ''));
  parser.on('text',value=>{
    const path=tags.join('/');
    values.set(path,(values.get(path) ?? '')+value);
  });
  parser.on('closetag',()=>tags.pop());
  parser.write(xml.toString('utf8')).close();
  const read=path=>values.get('NFSe/infNFSe/'+path)?.trim() ?? '';
  const dps='DPS/infDPS/';
  const issuer='emit/enderNac/';
  const taker=dps+'toma/';
  const end=taker+'end/';
  const service=dps+'serv/cServ/';
  const portal='https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave='+note.key;
  const qr=await QRCode.toDataURL(portal,{margin:1,width:180,errorCorrectionLevel:'M'});
  const field=(label,value)=>`<div><b>${escape(label)}</b><span>${escape(value || 'Não informado no XML')}</span></div>`;
  const row=(...fields)=>`<div class="row">${fields.join('')}</div>`;
  const section=(title,content)=>`<section><h2>${title}</h2>${content}</section>`;
  const address=prefix=>['xLgr','nro','xCpl','xBairro'].map(key=>read(prefix+key)).filter(Boolean).join(', ');
  const total=read('valores/vLiq');
  const html=`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>DANFSe ${note.number}</title>
  <style>
    @page{size:A4;margin:12mm}*{box-sizing:border-box}body{margin:0;color:#141414;font:11px/1.4 Arial,sans-serif}
    header{background:#efefef;padding:15px;border:1px solid #444;display:flex;justify-content:space-between;align-items:center}
    h1{margin:0;font-size:21px}header p{margin:2px 0 0}section{border:1px solid #555;border-top:0}
    h2{margin:0;padding:5px 10px;background:#eee;font-size:12px}.row{display:flex;gap:12px;padding:6px 10px;break-inside:avoid}
    .row>div{flex:1;min-width:0}b,span{display:block}span{overflow-wrap:anywhere}b{font-size:9px;margin-bottom:2px}
    .ident{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-right:10px}.ident>div{flex:1;min-width:0}
    .qr{width:85px;text-align:center;color:inherit;text-decoration:none;font-size:8px}.qr img{width:72px}
    .description span{white-space:pre-wrap}footer{margin-top:8px;font-size:9px}
  </style>
  <header><div><h1>DANFSe v2.0</h1><p>Documento Auxiliar da NFS-e</p></div><div>Ambiente de produção<br>${escape(read('xLocEmi'))}</div></header>
  <section class="ident"><div>${row(field('Chave de acesso da NFS-e',note.key))}
  ${row(field('Número da NFS-e',note.number),field('Competência',date(note.competence)),field('Data de emissão',date(note.issuedOn)))}
  ${row(field('Número da DPS',read(dps+'nDPS')),field('Série da DPS',read(dps+'serie')))}</div>
  <a class="qr" href="${escape(portal)}"><img src="${qr}" alt="Código QR">Consultar no Portal Nacional</a></section>
  ${section('PRESTADOR',row(field('Nome empresarial',read('emit/xNome')),field('CNPJ',note.issuer),field('Município / UF',[read('xLocEmi'),read(issuer+'UF')].filter(Boolean).join(' / ')))+
    row(field('Endereço',address(issuer)),field('CEP',read(issuer+'CEP')),field('E-mail',read('emit/email'))))}
  ${section('TOMADOR',row(field('Nome empresarial',read(taker+'xNome')),field('CPF ou CNPJ',note.document),field('Município (código IBGE)',read(end+'endNac/cMun')))+
    row(field('Endereço',address(end)),field('CEP',read(end+'endNac/CEP')),field('E-mail',read(taker+'email'))))}
  ${section('SERVIÇO PRESTADO',row(field('Código de tributação nacional',note.serviceCode+' · '+read('xTribNac')),field('Código NBS',read(service+'cNBS')),field('Local da prestação',read('xLocPrestacao')))+
    `<div class="description">${row(field('Descrição do serviço',read(service+'xDescServ')))}</div>`)}
  ${section('TRIBUTAÇÃO',row(field('Município de incidência',read('xLocIncid')),field('Tributos do Simples Nacional',read(dps+'valores/trib/totTrib/pTotTribSN') ? read(dps+'valores/trib/totTrib/pTotTribSN').replace('.',',')+'%' : '')))}
  ${section('VALORES',row(field('Valor do serviço',currency.format(note.amountCents/100)),field('Valor líquido da NFS-e',total ? currency.format(Number(total)) : '')))}
  <footer>Documento auxiliar gerado a partir do XML autorizado pela SEFIN Nacional.</footer></html>`;
  const form=new FormData();
  form.set('files',new Blob([html],{type:'text/html'}),'index.html');
  form.set('preferCssPageSize','true');
  form.set('printBackground','true');
  const response=await fetch(new URL('/forms/chromium/convert/html',renderer),{method:'POST',body:form,redirect:'error',signal:AbortSignal.timeout(25000)});
  if (!response.ok) throw new Error('O renderizador não gerou o DANFSe.');
  const pdf=Buffer.from(await response.arrayBuffer());
  if (pdf.length>8*1024*1024 || pdf.subarray(0,5).toString()!=='%PDF-') throw new Error('DANFSe inválido.');
  return pdf;
}
