import { canManuallyIssue, fiscalPath } from './fiscal.mjs';
import { monthOffset } from './finance.mjs';
import { closingInterval } from './closing-queue.mjs';
import { closingPaymentDescription, individualClosingSignature } from './closing.mjs';
import { appDocument, appName, appWordmark, calendarPanel, escape as e, icon } from './ui.mjs';
import { customerFilters,financialSelections } from './customer-situation.mjs';
import { billingDueDate, dashboardDateBases, dashboardPaymentMethods, dateOnly, digits, today } from './portfolio.mjs';
import { asaasChargeLink, boletoAction, boletoCopy, chargeKinds, chargeSituations, editableCharge } from './charges.mjs';

import { collectionProfiles,collectionRulePath } from './collection-rule.mjs';

const money = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const monthName = new Intl.DateTimeFormat('pt-BR',{year:'numeric',month:'long',timeZone:'America/Recife'});
const dateName = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeZone:'America/Recife'});
const stamp = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Recife'});
const cash = cents => cents === null || cents === undefined ? '—' : money.format(cents/100);
const month = period => monthName.format(new Date(period+'-05T12:00:00Z'));
const day = date => date && Number.isFinite(new Date(date+'T12:00:00Z').valueOf()) ? dateName.format(new Date(date+'T12:00:00Z')) : '—';
const url = encodeURIComponent;
const statuses = {
  active:['Ativo','good'],trial:['Teste','neutral'],suspended:['Suspenso','warn'],cancelled:['Cancelado','neutral'],
  PENDING:['Em aberto','warn'],OVERDUE:['Vencido','danger'],RECEIVED:['Recebido','good'],
  CONFIRMED:['Confirmado','good'],RECEIVED_IN_CASH:['Recebido','good'],DELETED:['Excluído','neutral'],
  REFUNDED:['Estornado','neutral'],CANCELLED:['Cancelado','neutral'],AWAITING_RISK_ANALYSIS:['Em análise','warn'],
  REFUND_REQUESTED:['Estorno solicitado','warn'],REFUND_IN_PROGRESS:['Estorno em processamento','warn'],
  PARTIALLY_REFUNDED:['Estornado parcialmente','neutral'],CHARGEBACK_REQUESTED:['Chargeback solicitado','danger'],
  CHARGEBACK_DISPUTE:['Chargeback em disputa','danger'],AWAITING_CHARGEBACK_REVERSAL:['Aguardando reversão','warn'],
  DUNNING_RECEIVED:['Recebido por negativação','good'],
};
const sources = {atomos_chat:'ÁtomosChat',atomos_gestao:'ÁtomosGestão',asaas:'Asaas'};
const nature = {monthly:'Mensalidade',setup:'Start'};
const fieldValue = cents => cents == null ? '' : (cents/100).toFixed(2).replace('.',',');
const status = (code) => pill(...(statuses[code] ?? [code || '—','neutral']));
const input = (name,value) => `<input type="hidden" name="${name}" value="${e(value)}">`;
const pill = (label,tone = 'neutral') => `<span class="app-pill ${tone}">${e(label)}</span>`;
const financialSituations={...financialSelections,unlinked:['Sem vínculo no Asaas','neutral']};
const financialPill = situation => pill(...financialSituations[situation ?? 'unlinked']);
const nav = [
  ['/carteira','Visão geral','dashboard','dashboard'],
  ['/clientes','Clientes','users','clients'],
  ['/cobrancas','Cobranças','file','charges'],
  ['/financeiro','Financeiro','wallet','closing'],
  ['/integracoes','Integrações','link','integrations'],
];

const financeViews=[['caixa','Fluxo de caixa'],['pagar','Contas a pagar'],['receber','Contas a receber'],['dre','DRE e análise'],['fechamento','Fechamento'],['notas','Notas fiscais']];

function financeSidebar(section,financeNav) {
  const active=section==='closing';
  const {view='fechamento',period,range,center}=financeNav ?? {};
  return `<button type="button" class="finance-nav-toggle${active?' is-section-active':''}" aria-controls="finance-subnav"
    aria-expanded="${active}" data-finance-nav-toggle>${icon('wallet')}<span>Financeiro</span>${icon('chevron')}</button>
    <div id="finance-subnav" class="finance-subnav"${active?'':' hidden'}>
      ${financeViews.map(([key,label])=>{
        const href=key==='notas' ? fiscalPath : key==='fechamento' ? '/financeiro/fechamento'
          : financePath(period,key,{...(key==='dre' && range?{comparar:range}:{}),...(center?{centro:center.id}:{})});
        return `<a href="${e(href)}"${active && view===key?' aria-current="page"':''}>${label}</a>`;
      }).join('')}
    </div>`;
}

function shell({user,demo,section,title,description,actions='',heading='',body,financeNav}) {
  return appDocument(title,`<div class="app-shell">
    <aside class="app-side">
      <a class="brand" href="/carteira"><span class="brand-mark"><img src="/atomos-logo.png" alt="" width="23" height="24"></span>${appWordmark}</a>
      <nav class="app-nav" aria-label="Navegação principal">${nav.map(([href,label,symbol,key]) =>
        key==='closing' ? financeSidebar(section,financeNav) :
        `<a href="${href}"${section===key ? ' aria-current="page"' : ''}>${icon(symbol)}<span>${label}</span></a>`).join('')}</nav>
      <div class="app-profile"><span class="profile-icon" aria-hidden="true">${e(user.name.slice(0,1).toUpperCase())}</span><div><strong>${e(user.name)}</strong><small>${e(user.email)}</small></div></div>
    </aside>
    <div class="app-content">
      <header class="app-top">
        <div class="app-top-main"><span class="app-context">${appName} / ${nav.find(item=>item[3]===section)?.[1] ?? 'Visão geral'}</span>
        <form class="app-quick-search" action="/clientes" method="get">${input('f','todos')}<label>${icon('search')}<input type="search" name="q" placeholder="Buscar clientes" aria-label="Buscar clientes na carteira" maxlength="100" required></label></form></div>
        <div class="header-actions">${demo ? pill('Demonstração','good') : ''}
          <button type="button" id="theme" class="icon-button" aria-label="Alternar tema"><span class="light-icon">${icon('moon')}</span><span class="dark-icon">${icon('sun')}</span></button>
          <form method="post" action="/sair"><button class="secondary" type="submit">Sair</button></form>
        </div>
      </header>
      <main class="app-main">
        ${heading || `<div class="app-heading"><div><h1>${e(title)}</h1><p>${e(description)}</p></div>${actions ? `<div class="heading-actions">${actions}</div>` : ''}</div>`}
        ${body}
      </main>
    </div>
  </div>`);
}

function panel(title, subtitle, body, action='') {
  return `<section class="app-panel"><header class="panel-head"><div><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>${action}</header>${body}</section>`;
}

function blank(message) {
  return `<p class="app-empty">${e(message)}</p>`;
}

function notice(message, danger = false) {
  return message ? `<p class="app-notice${danger ? ' is-error' : ''}" role="${danger ? 'alert' : 'status'}">${icon(danger ? 'alert' : 'check')}<span>${e(message)}</span></p>` : '';
}

const link = (href,label) => `<a class="app-link" href="${e(href)}">${e(label)}${icon('chevron')}</a>`;
const button = (label, primary = false) => `<button class="app-button${primary ? ' app-primary' : ''}" type="submit">${e(label)}</button>`;
const actionLink = (href,label,primary = false) => `<a class="app-button${primary ? ' app-primary' : ''}" href="${e(href)}">${e(label)}</a>`;
function dailyCashChart({dates,totals}) {
  const chart=dates.map(row=>({...row,entry:row.received+row.incoming,exit:row.paid+row.outgoing}));
  if (!chart.some(row=>row.receipts || row.expenses)) return blank('Sem movimentações para este mês.');
  const width=chart.length*24, height=180;
  const max=Math.max(1,...chart.flatMap(row=>[row.entry,row.exit]));
  const min=Math.min(0,...chart.map(row=>row.net));
  const y=value=>8+(max-value)/(max-min)*(height-16);
  const base=y(0);
  const limits=min<0?[max,0,min]:[max,max/2,0];
  const bars=chart.map((row,i)=>[
    row.entry?`<rect class="flow-income" x="${24*i+4}" y="${y(row.entry)}" width="7" height="${base-y(row.entry)}" rx="2"/>`:'',
    row.exit?`<rect class="flow-expense" x="${24*i+13}" y="${y(row.exit)}" width="7" height="${base-y(row.exit)}" rx="2"/>`:'',
  ].join('')).join('');
  const stroke=chart.map((row,i)=>`${24*i+12},${y(row.net)}`).join(' ');
  const dots=chart.filter(row=>row.receipts || row.expenses).map(row=>{
    const index=Number(row.date.slice(-2))-1;
    return `<circle class="flow-point" cx="${index*24+12}" cy="${y(row.net)}" r="2.8"/>`;
  }).join('');
  const dayButton=(row,body,plot=false,index=0)=>`<button type="button" data-cash-day-url="/financeiro/fluxo-diario?data=${row.date}"
    data-cash-day-date="${day(row.date)}" aria-haspopup="dialog" aria-controls="cash-day-dialog"
    ${plot?`data-flow-point data-income="${cash(row.entry)}" data-expense="${cash(row.exit)}" data-net="${cash(row.net)}"
      tabindex="${index===0?0:-1}" aria-label="${day(row.date)} · Entradas ${cash(row.entry)} · Saídas ${cash(row.exit)} · Saldo ${cash(row.net)}"`:''}>${body}</button>`;
  const summary=chart.filter(row=>row.receipts || row.expenses).map(row=>`<li>${dayButton(row,`
    <time datetime="${row.date}">${day(row.date)}</time>
    <span><small>Entradas</small><strong>${cash(row.entry)}</strong></span>
    <span><small>Saídas</small><strong>${cash(row.exit)}</strong></span>
    <span><small>Saldo do dia</small><strong class="${row.net<0?'finance-negative':''}">${cash(row.net)}</strong></span>
    ${icon('chevron')}`)}</li>`).join('');
  return `<div class="dashboard-flow">
    <ul class="dashboard-flow-legend" aria-label="Legenda do gráfico">
      <li class="flow-income-key">Entradas</li><li class="flow-expense-key">Saídas</li><li class="flow-net-key">Saldo do dia</li>
    </ul>
    <div class="dashboard-flow-scroll">
      <div class="dashboard-flow-graph">
        <div class="dashboard-flow-scale" aria-hidden="true">${limits.map(value=>`<span data-flow-y="${y(value)/height*100}">${cash(value)}</span>`).join('')}</div>
        <div class="dashboard-flow-plot">
          <svg aria-hidden="true" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
            ${limits.map(value=>`<line class="flow-grid-line" x1="0" x2="${width}" y1="${y(value)}" y2="${y(value)}"/>`).join('')}
            ${bars}<polyline class="flow-net-line" points="${stroke}"/>${dots}
          </svg>
          <div class="dashboard-flow-days" role="group" aria-label="Movimentações por dia">
            ${chart.map((row,index)=>dayButton(row,
              [0,6,13,20,chart.length-1].includes(index)?`<span aria-hidden="true">${row.date.slice(-2)}</span>`:'',
              true,index)).join('')}
          </div>
          <div class="dashboard-flow-tooltip" data-flow-tooltip hidden aria-hidden="true"></div>
        </div>
      </div>
    </div>
    <p class="dashboard-flow-caption">Entradas líquidas quando informadas pelo Asaas. Inclui valores realizados e previstos.
      ${totals.carried?` Despesas vencidas em aberto projetadas para hoje: ${cash(totals.carried)}.`:''}</p>
  </div>
  <details class="app-details dashboard-flow-summary"><summary>Ver valores por dia</summary><ul>${summary}</ul></details>${cashDayDialog()}`;
}

export function dashboardChargeDetails(rows) {
  if (!rows.length) return blank('Nenhuma cobrança com vencimento neste dia.');
  const methods = {BOLETO:'Boleto',PIX:'Pix',CREDIT_CARD:'Cartão',UNDEFINED:'A definir'};
  const total = rows.reduce((sum,row)=>sum+row.amount_cents,0);
  const entries = rows.map(row=>{
    const name = e(row.customer_name || 'Cliente a identificar');
    const customer = row.customer_id ? `<a class="app-link" href="/clientes/${url(row.customer_id)}">${name}</a>` : name;
    const products = [...row.products].join(' · ') || 'A conciliar';
    const types = [...row.types,methods[row.payment_method]].filter(Boolean).join(' · ');
    const note = !row.products.size && row.description ? row.description : types;
    return `<tr><td><strong>${customer}</strong></td><td data-label="Produto"><div>${e(products)}${note ? `<small>${e(note)}</small>` : ''}</div></td>
      <td data-label="Valor" class="record-amount"><strong>${cash(row.amount_cents)}</strong></td><td data-label="Situação">${status(row.status)}</td></tr>`;
  }).join('');
  return `<div class="daily-charge-total"><span>${rows.length===1?'1 cobrança':rows.length+' cobranças'}</span>
    <div><span>Total do dia</span><strong>${cash(total)}</strong></div></div>
    <div class="table-wrap daily-charge-table"><table class="app-table client-table"><thead><tr>
      <th scope="col">Cliente</th><th scope="col">Produto</th><th scope="col">Valor</th><th scope="col">Situação</th>
    </tr></thead><tbody>${entries}</tbody></table></div>`;
}

const summaryLabels={received:'Recebido',confirmed:'Confirmadas',pending:'A receber',overdue:'Vencido',
  'due-today':'A vencer hoje',paid:'Já pagas',late:'Vencidas',upcoming:'A vencer nos próximos dias'};

export function dashboardMetricsDetail({rows,period,kind,expenses,basis}) {
  const total=rows.reduce((sum,row)=>sum+row.amount_cents,0);
  const noun=expenses?(rows.length===1?'despesa':'despesas'):(rows.length===1?'cobrança':'cobranças');
  const grouped=kind==='total' || kind==='payable-total';
  const groups=grouped ? (expenses?['due-today','paid','late','upcoming']:['received','confirmed','pending','overdue'])
    .map(key=>[summaryLabels[key],rows.filter(row=>row.metric===key)]).filter(([,items])=>items.length) : [['',rows]];
  const detailRow=row=>{
    const name=expenses ? row.supplier : row.customer_name || 'Cliente a identificar';
    const target=expenses ? '/financeiro/despesas/'+url(row.id)+'?mes='+url(period) :
      row.external_id ? '/cobrancas/'+url(row.external_id) : row.customer_id ? '/clientes/'+url(row.customer_id) : '';
    const description=row.description || '';
    const normalized=description.normalize('NFD').replace(/\p{Diacritic}/gu,'');
    const listed=expenses ? [row.product || row.center] : [...row.products];
    if (!expenses && !listed.length) {
      if (/\batomos\s*chat\b/i.test(normalized)) listed.push('ÁtomosChat');
      if (/\batomos\s*gestao\b/i.test(normalized)) listed.push('ÁtomosGestão');
    }
    const classification=listed.filter(Boolean).join(' · ') || 'Produto não vinculado';
    const dateLabel=!expenses && basis==='vencimento'?'Vencimento':!expenses && basis==='pagamento'?'Pagamento':row.metric==='received'?'Crédito':['confirmed','paid'].includes(row.metric)?'Pagamento':'Vencimento';
    const note=expenses ? [row.category,description].filter(Boolean).join(' · ') : description;
    return `<tr data-summary-cents="${row.amount_cents}"><td>${target?`<a class="app-link" href="${e(target)}">${e(name)}</a>`:e(name)}</td>
      <td data-label="${expenses?'Centro de custo / produto':'Produto'}"><div><strong>${e(classification)}</strong>
        ${note?`<small class="summary-description" title="${e(note)}">${e(note)}</small>`:''}</div></td>
      <td data-label="${dateLabel}"><div><time datetime="${e(row.date)}">${day(row.date)}</time><small>${dateLabel}</small></div></td>
      <td data-label="Valor" class="record-amount"><strong>${cash(row.amount_cents)}</strong></td></tr>`;
  };
  const lists=rows.length ? groups.map(([title,items])=>{
    const subtotal=items.reduce((sum,row)=>sum+row.amount_cents,0);
    return `<section class="summary-items">${title?`<h3>${title}<span>${cash(subtotal)}</span></h3>`:''}
      ${financeTable([expenses?'Fornecedor':'Cliente',expenses?'Centro de custo / produto':'Produto','Data','Valor'],items.map(detailRow).join(''),'dashboard-summary-table')}</section>`;
  }).join('') : blank('Nenhuma '+(expenses?'despesa':'cobrança')+' neste recorte.');
  return `<div class="daily-charge-total" data-summary-total="${total}"><span>${rows.length} ${noun}</span><div><span>Total</span><strong>${cash(total)}</strong></div></div>${lists}`;
}

function summaryCards(stats,period,source,ready=true,filters) {
  const query=new URLSearchParams();
  if (filters?.custom) {
    query.set('periodo_de',filters.start);
    query.set('periodo_ate',filters.end);
  }
  if (filters?.basis && filters.basis!=='padrao') query.set('data_base',filters.basis);
  if (filters?.method) query.set('meio',filters.method);
  const rangeLabel=filters?.custom ? day(filters.start)+' a '+day(filters.end) : '';
  const basisLabel=filters?.basis && filters.basis!=='padrao' ? dashboardDateBases[filters.basis] : '';
  const methodLabel=filters?.method ? dashboardPaymentMethods[filters.method] : '';

  return `<div class="metrics">${stats.map(([key,label,value,detail,symbol,tone])=>`<button type="button" class="metric summary-card ${tone}"
    data-summary-kind="${key}" data-summary-label="${label}" data-summary-source="${source}" data-summary-period="${period}"
    data-summary-filters="${e(query.toString())}" data-summary-range="${e(rangeLabel)}" data-summary-basis="${e(basisLabel)}" data-summary-method="${e(methodLabel)}" data-summary-cents="${value}" aria-label="${source}: ${label}, ${ready?cash(value):'sem dados'}" aria-haspopup="dialog" aria-controls="dashboard-summary-dialog"${ready?'':' disabled'}>
    <span class="metric-label"><span>${label}</span><i>${icon(symbol)}</i></span><strong>${ready?cash(value):'—'}</strong><span class="metric-description">${detail}</span>
  </button>`).join('')}</div>`;
}

function summaryDialog() {
  return `<dialog class="review-dialog dashboard-summary-dialog" id="dashboard-summary-dialog" aria-labelledby="dashboard-summary-title" aria-describedby="dashboard-summary-caption">
    <header><div><h2 id="dashboard-summary-title"></h2><p id="dashboard-summary-caption"></p></div>
    <form method="dialog"><button class="icon-button review-close" type="submit" aria-label="Fechar detalhamento" autofocus><span aria-hidden="true">×</span></button></form></header>
    <div class="review-dialog-body">
      <div data-summary-content aria-busy="false"></div>
      <div class="summary-loading" role="status" data-summary-loading hidden><span aria-hidden="true"></span>Carregando lançamentos…</div>
      <p class="app-notice is-error" role="alert" data-summary-error hidden>Não foi possível carregar os lançamentos.</p>
      <button class="app-button" type="button" data-summary-retry hidden>Tentar novamente</button>
    </div>
  </dialog>`;
}

function dashboardChargeFilterPanel({previous,chargeFilters:{from,to,basis,method,custom,error}}) {
  const monthlyQuery=new URLSearchParams();
  if (basis!=='padrao') monthlyQuery.set('data_base',basis);
  if (method) monthlyQuery.set('meio',method);
  const currentHref='/carteira'+(monthlyQuery.size?'?'+monthlyQuery:'');
  monthlyQuery.set('mes','anterior');
  const previousHref='/carteira?'+monthlyQuery;
  const controls=(name,options,value)=>Object.entries(options)
    .map(([key,label])=>choice(name,key,label,key===value)).join('');
  return `<div class="dashboard-charge-controls">
    <nav class="filter-group period-filter" aria-label="Atalhos de período">
      <a href="${e(currentHref)}"${!custom && !previous?' aria-current="page"':''}>Mês atual</a>
      <a href="${e(previousHref)}"${!custom && previous?' aria-current="page"':''}>Mês anterior</a>
    </nav>
    <details class="dashboard-charge-filter"${custom || basis!=='padrao' || method || error?' open':''}>
      <summary class="app-button">${icon('filter')} Analisar período ${icon('chevron')}</summary>
      <form class="app-form dashboard-charge-form" method="get" action="/carteira" data-today="${today()}">
        ${previous?input('mes','anterior'):''}${notice(error,true)}
        ${chargeDateRange('periodo','Período',from,to)}
        <fieldset><legend>Data de referência</legend><div class="choices">${controls('data_base',dashboardDateBases,basis)}</div></fieldset>
        <fieldset><legend>Meio de pagamento</legend><div class="choices">${controls('meio',dashboardPaymentMethods,method)}</div></fieldset>
        <div class="form-actions">${actionLink(previous?'/carteira?mes=anterior':'/carteira','Limpar filtros')}${button('Aplicar',true)}</div>
      </form>
    </details>
  </div>`;
}

export function dashboardPage(ctx, data) {
  const {active,unlinked,money:totals,tickets,sync,paymentsSyncedAt,payables,flow} = data;
  const monthLabel = e(month(ctx.period));
  const financeSource = ctx.demo ? 'Cobranças da demonstração' : 'Cobranças da conta Asaas';
  const percentage = value => totals.total > 0 ? value/totals.total*100 : 0;
  const formatPercent = new Intl.NumberFormat('pt-BR',{style:'percent',maximumFractionDigits:1});
  const filters=ctx.chargeFilters;
  const byPayment=filters.basis==='pagamento';
  const byDue=filters.basis==='vencimento';
  const chargeLabel=filters.custom ? e(day(filters.start)+' a '+day(filters.end)) : monthLabel;
  const notes=byPayment ? 'Pagamentos pela data em que o cliente pagou.' : byDue ? 'Cobranças pelo vencimento, incluindo valores pagos e em aberto.'
    : 'Recebidos pela data de crédito e valores em aberto pelo vencimento.';
  const stats = [
    ['received','Recebido',totals.received,byPayment?'Por data do pagamento':byDue?'Cobranças recebidas no recorte de vencimento':totals.confirmed ? cash(totals.confirmed)+' confirmados, aguardando crédito' : 'Por data de crédito no Asaas','check','metric-green'],
    ...(byPayment ? [
      ['confirmed','Confirmado',totals.confirmed,'Pagamento confirmado, aguardando crédito','wallet',''],
    ] : [
      ['pending','A receber',totals.pending,'Em aberto, dentro do prazo','wallet',''],
      ['overdue','Vencido',totals.overdue,'Em aberto, após o vencimento','alert','metric-amber'],
    ]),
    ['total',byPayment?'Total pago':'Total',totals.total,byPayment?'Recebido e confirmado':'Recebido, confirmado e em aberto','file','metric-total'],
  ];
  const expenses=[
    ['due-today','A vencer hoje',payables.money['due-today'],payables.todayInPeriod?'Em aberto com vencimento hoje':'Hoje está fora do mês selecionado','calendar',''],
    ['paid','Já pagas',payables.money.paid,'Por data do pagamento','check','metric-green'],
    ['late','Vencidas',payables.money.late,payables.todayInPeriod?'Inclui vencimentos anteriores':'Em aberto após o vencimento','alert','metric-amber'],
    ['payable-total','Total',payables.money['payable-total'],payables.todayInPeriod?'Pagas no mês e pendências em aberto':'Pagas e em aberto no mês','file','metric-total'],
  ];
  const customerStatus = unlinked ? unlinked===1 ? '1 conta ativa aguarda vínculo' : `${unlinked} contas ativas aguardam vínculo` : 'Clientes únicos com produto ativo';
  const ticketRows = [...tickets].sort((a,b)=>a.id ? b.id ? a.name.localeCompare(b.name) : 1 : -1).map(row =>
    `<tr><th scope="row">${e(row.name)}</th><td>${row.covered} de ${row.total}</td><td>${row.covered ? cash(row.amount/row.covered) : '—'}</td></tr>`).join('');
  const plot = byPayment ? [['Recebido',totals.received],['Confirmado',totals.confirmed]]
    : [['Pago ou confirmado',totals.received+totals.confirmed],['A receber',totals.pending],['Vencido',totals.overdue]];
  const body = `${!sync.length ? notice('Sincronize as fontes para carregar a carteira e as cobranças.') : ''}
    <section aria-label="Resumo financeiro">
      <div class="ledger-head dashboard-charge-heading"><div><h2>Cobranças de ${chargeLabel}</h2><p>${notes}${filters.method?' Somente boletos.':''}</p></div>
      ${dashboardChargeFilterPanel(ctx)}</div>
      ${summaryCards(stats,ctx.period,'Cobranças',Boolean(sync.length) && !filters.error,filters)}
    </section>
    <section aria-label="Contas a pagar">
      <div class="ledger-head"><div><h2>Contas a pagar de ${monthLabel}</h2><p>Pagas pela data do pagamento e em aberto pelo vencimento.</p></div></div>
      ${summaryCards(expenses,ctx.period,'Contas a pagar')}
    </section>
    ${panel('Fluxo de caixa por dia',`${filters.custom?monthLabel+' · ':''}Clique em uma data para detalhar entradas e saídas.`,dailyCashChart(flow))}
    <div class="dashboard-columns">
      ${panel('Distribuição das cobranças',financeSource,`<div class="finance-viz" aria-hidden="true">${plot.map(([,value],i)=>value>0 ? `<div class="finance-segment segment-${i}" data-width="${percentage(value)}"></div>`:'').join('')}</div>
        <div class="finance-legend">${plot.map(([label,value],i)=>`<div class="money-row"><span><i class="swatch segment-${i}"></i>${label}</span><strong>${sync.length ? formatPercent.format(percentage(value)/100) : '—'}</strong></div>`).join('')}</div>`,link('/financeiro/fechamento',ctx.previous ? 'Ver fechamento atual' : 'Ver fechamento'))}
      ${panel('Ticket médio mensal','Valor contratado na carteira atual.',`
        <div class="portfolio-active"><div><h3>Clientes ativos</h3><p>${customerStatus}</p></div><strong>${sync.length || active ? active : '—'}</strong></div>
        <div class="table-wrap"><table class="app-table ticket-table"><thead><tr><th>Produto</th><th>Com valor</th><th>Ticket</th></tr></thead><tbody>${ticketRows}</tbody></table></div>`)}
    </div>
    <div class="app-bottom"><span>${paymentsSyncedAt ? 'Cobranças conciliadas em '+e(stamp.format(Number(paymentsSyncedAt))) : 'Sem conciliação registrada'}</span>${unlinked ? link('/clientes?f=reconciliar','Conciliar clientes') : link('/clientes','Ver clientes')}</div>`;
  const balance = `<div class="account-balance">
    <div><span>Saldo disponível no Asaas</span><strong id="account-balance-value" aria-live="polite">••••••</strong></div>
    <button class="icon-button" type="button" data-account-balance aria-label="Mostrar saldo" aria-controls="account-balance-value">
      <span class="balance-show">${icon('eye')}</span><span class="balance-hide" hidden>${icon('eyeOff')}</span>
    </button>
  </div>`;
  return shell({...ctx,section:'dashboard',title:'Visão geral',description:'Clientes ativos, cobranças e ticket médio da carteira.',actions:balance,
    body:'<link rel="stylesheet" href="/dashboard-summary.css?v=4"><script type="module" src="/dashboard-summary.js?v=4"></script><link rel="stylesheet" href="/dashboard-flow.css"><script type="module" src="/dashboard-flow.js"></script>'+body+summaryDialog()});
}

function searchForm(value,filter,action='/clientes',placeholder='Buscar por nome ou CPF/CNPJ',hidden='') {
  return `<form method="get" action="${e(action)}" class="app-search">${filter ? input('f',filter) : ''}${hidden}<label class="search-field">${icon('search')}<input type="search" name="q" aria-label="Buscar clientes" value="${e(value)}" placeholder="${e(placeholder)}" maxlength="100"></label>${button('Buscar')}</form>`;
}
const chips = names => `<span class="product-chips">${names.map(name=>pill(name)).join('')}</span>`;

function formatDocument(document) {
  if (!document) return null;
  return document.length===14
    ? 'CNPJ '+document.replace(/^(..)(...)(...)(....)(..)$/, '$1.$2.$3/$4-$5')
    : 'CPF '+document.replace(/^(...)(...)(...)(..)$/, '$1.$2.$3-$4');
}

function collectionProfileTag(profile) {
  const tone={new:'neutral',timely:'good',occasional:'warn',recurring:'danger'}[profile];
  return pill('Régua · '+collectionProfiles[profile].name,tone);
}

function clientName(name,document,path,profile) {
  const initials = name.trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join('').toUpperCase();
  return `<div class="client-row-name"><span class="client-avatar" aria-hidden="true">${e(initials)}</span><div>
    <strong>${path ? `<a href="${e(path)}">${e(name)}</a>` : e(name)}</strong>${document ? `<small>${e(document)}</small>` : ''}
    ${profile ? collectionProfileTag(profile) : ''}
  </div></div>`;
}

function clientFilterMenu({id,label,current,options,count=0}) {
  return `<button type="button" class="app-button charge-actions-trigger client-profile-trigger" popovertarget="${id}"
      aria-haspopup="dialog" aria-expanded="false" aria-controls="${id}" aria-label="${e(label+' · '+current)}">
      ${icon('filter')}${e(current)}${count ? `<span class="client-filter-count">${count}</span>` : ''}${icon('chevron')}</button>
    <div id="${id}" class="status-menu charge-actions-menu client-profile-menu" popover role="dialog" aria-label="${e(label)}">
      ${options.map(option=>`<a href="${e(option.href)}"${option.selected?' aria-current="true" autofocus':''}>
        <span>${e(option.label)}${option.count ? ` <span class="client-filter-count">${option.count}</span>` : ''}</span>
        ${option.selected ? icon('check') : ''}</a>`).join('')}
    </div>`;
}

export function clientsPage(ctx,{rows,filter,profile,query,pending,total,index,pages,profiles}) {
  const pendingView = filter==='reconciliar';
  const href=(scope=filter,key=profile,page=1)=>{
    const params=new URLSearchParams({f:scope});
    if (query) params.set('q',query);
    if (key && scope!=='reconciliar') params.set('perfil',key);
    if (page>1) params.set('p',String(page));
    return '/clientes?'+params;
  };
  const situationFilter=clientFilterMenu({
    id:'client-situation-filter',label:'Situação financeira',current:customerFilters[filter].label,count:pendingView ? pending : 0,
    options:Object.entries(customerFilters).map(([key,{label}])=>({
      label,href:href(key),selected:key===filter,count:key==='reconciliar' ? pending : 0,
    })),
  });
  const profileFilter=pendingView ? '' : clientFilterMenu({
    id:'client-profile-filter',label:'Perfil da régua',current:profile ? collectionProfiles[profile].name : 'Perfil da régua',
    options:[['','Todos os perfis'],...Object.entries(collectionProfiles).map(([key,item])=>[key,item.name])]
      .map(([key,label])=>({label,href:href(filter,key),selected:key===profile})),
  });
  const grid = (headers, content) => `<div class="table-wrap"><table class="app-table client-table records-table"><thead><tr>${headers.map(label=>`<th scope="col">${label || '<span class="visually-hidden">Ação</span>'}</th>`).join('')}</tr></thead><tbody>${content}</tbody></table></div>`;
  const items = pendingView
    ? grid(['Empresa','Origem',''],rows.map(row=>`<tr><td data-label="Empresa">${clientName(row.display_name,'','')}</td><td data-label="Origem">${chips([sources[row.source]])}</td><td data-label="Ação">${link('/clientes/vinculos/'+url(row.external_id),'Vincular')}</td></tr>`).join(''))
    : grid(['Cliente','Produtos','Situação financeira','Mensalidade','Ações'],rows.map(row=>{
        const path = '/clientes/'+url(row.id);
        return `<tr><td data-label="Cliente">${clientName(row.name,formatDocument(row.document) || 'Documento pendente',path,profiles.get(row.id))}</td>
          <td data-label="Produtos"><a class="app-button product-open" href="${e(path)}" data-product-open aria-haspopup="dialog">Ver produtos</a></td>
          <td data-label="Situação financeira"><button type="button" class="status-picker" data-customer-situation data-id="${e(row.id)}" data-name="${e(row.name)}"
            data-status="${e(row.financial_selection)}" data-date="${e(row.cancellation_date ?? '')}" data-reason="${e(row.cancellation_reason ?? '')}"
            aria-haspopup="menu" aria-expanded="false" aria-controls="customer-financial-status-menu" aria-label="Alterar situação financeira de ${e(row.name)} · ${e(financialSituations[row.financial_situation][0])}${row.financial_selection==='auto' ? '' : ' · Ajuste manual'}">
            ${financialPill(row.financial_situation)}${row.financial_selection==='auto' ? '' : '<small>Manual</small>'}${icon('chevron')}
          </button></td>
          <td data-label="Mensalidade" class="record-amount">${cash(row.monthly)}</td><td data-label="Ações">${link(path,'Ver cadastro')}</td></tr>`;
      }).join(''));
  const pageHref = i => href(filter,profile,i);
  const pager = pages>1 ? `<div class="app-pagination"><span>Página ${index} de ${pages}</span><div>${index>1?actionLink(pageHref(index-1),'Anterior'):''}${index<pages?actionLink(pageHref(index+1),'Próxima'):''}</div></div>` : '';
  const count = pendingView ? (total===1?'1 cadastro de origem':total+' cadastros de origem') : (total===1?'1 cliente':total+' clientes');
  const body = `<link rel="stylesheet" href="/charges-actions.css"><link rel="stylesheet" href="/collection-rule.css?v=2"><script type="module" src="/charges-actions.js"></script>
    <section class="app-panel clients-controls" aria-label="Busca e filtros">${searchForm(query,filter,'/clientes','Buscar por nome ou CPF/CNPJ',profile?input('perfil',profile):'')}
      <div class="client-profile-controls">${profileFilter}${situationFilter}</div></section>
    <div data-customer-situation-feedback aria-live="polite"></div>
    <div data-client-results>${panel(pendingView?'Cadastros para conciliar':'Carteira de clientes',query ? e(count+' para “'+query+'”') : count,
      (rows.length ? items : `<div class="client-empty"><span class="client-avatar">${icon('search')}</span>${blank('Nenhum cadastro encontrado para este filtro.')}</div>`)+pager)}</div>
    ${pendingView ? '' : customerFinancialSituationControls()+productDialog()}`;
  return shell({...ctx,section:'clients',title:'Clientes',description:'Gerencie as empresas da carteira e seus produtos contratados.',actions:actionLink('/clientes/cadastrar-asaas','Cadastrar no Asaas',true),body});
}

export function asaasRegistrationPage(ctx,{source,query,results,origin,fields,checked,error}) {
  const path = '/clientes/cadastrar-asaas';
  const sourceNames = {atomos_chat:'ÁtomosChat',atomos_gestao:'ÁtomosGestão'};
  const identity = origin ? input('source',source)+input('originId',origin.id) : '';
  const fieldsForm = fields && `<div class="form-grid">
    ${formLine('Nome ou razão social','name',fields.name,'required maxlength="150"')}
    ${formLine('CPF ou CNPJ','cpfCnpj',fields.cpfCnpj,'required maxlength="20" inputmode="numeric"'+(origin.document?' readonly':''))}
    ${formLine('E-mail de cobrança','email',fields.email,'type="email" maxlength="254"')}
    ${formLine('Telefone com DDD','mobilePhone',fields.mobilePhone,'inputmode="tel" maxlength="20"')}
    ${formLine('CEP','postalCode',fields.postalCode,'inputmode="numeric" maxlength="9"')}
    ${formLine('Logradouro','address',fields.address,'maxlength="150"')}
    ${formLine('Número','addressNumber',fields.addressNumber,'maxlength="20"')}
    ${formLine('Complemento','complement',fields.complement,'maxlength="150"')}
    ${formLine('Bairro','province',fields.province,'maxlength="150"')}
  </div>`;
  let body;
  if (!origin) {
    const search = `<form method="get" action="${path}" class="app-form panel-form">
      <fieldset><legend>Buscar cliente em</legend><div class="choices">${Object.entries(sourceNames)
        .map(([key,label])=>choice('origem',key,label,source===key)).join('')}</div></fieldset>
      <div class="app-search registration-search"><label class="search-field">${icon('search')}<input type="search" name="q" value="${e(query)}"
        aria-label="Nome ou CPF/CNPJ" placeholder="Nome ou CPF/CNPJ" maxlength="100" required></label>${button('Buscar cliente',true)}</div>
      </form>`;
    const listing = results.length ? `<div class="table-wrap"><table class="app-table client-table"><thead><tr><th>Cliente</th><th>Situação na origem</th><th>Ação</th></tr></thead>
      <tbody>${results.map(row=>`<tr><td data-label="Cliente">${clientName(row.name,formatDocument(row.document) || 'CPF/CNPJ a confirmar','')}</td>
        <td data-label="Situação">${status(row.status)}</td>
        <td data-label="Ação">${link(path+'?origem='+url(source)+'&cliente='+url(row.id),'Selecionar cliente')}</td></tr>`).join('')}</tbody></table></div>`
      : query && !error ? blank('Nenhum cliente encontrado. Tente buscar por parte do nome.') : '';
    body = panel('Localizar cliente','Selecione a origem e busque por nome ou CPF/CNPJ.',search+listing);
  } else if (!checked) {
    body = panel(e(fields.name || origin.name),sourceNames[source],`<div class="panel-form">
      <p class="registration-note subtext">Confira os dados da origem e complete o que estiver faltando.</p>
      ${editForm(path,'review',identity+fieldsForm,'Consultar no Asaas')}</div>`);
  } else {
    const selected = checked.candidates.filter(row=>row.available);
    const hidden = identity+Object.entries(fields).map(([key,value])=>input(key,value)).join('');
    const candidates = selected.length ? editForm(path,'link',hidden+`<fieldset><legend>Pagador existente</legend><div class="choices closing-review-choices">
      ${selected.map(row=>choice('payer',row.id,row.name+' · '+row.id,selected.length===1)).join('')}</div></fieldset><p class="subtext">Os dados conferidos preenchem os campos vazios do pagador no Asaas.</p>`,'Vincular e completar cadastro')
      : checked.candidates.length ? notice('O CPF/CNPJ encontrado já está vinculado a outro cadastro do HubÁtomos.',true)
      : editForm(path,'create',hidden,'Cadastrar e vincular no Asaas');
    const details = `<dl class="customer-facts registration-facts">
      <div><dt>CPF/CNPJ</dt><dd>${e(formatDocument(fields.cpfCnpj.replace(/\D/g,'')))}</dd></div>
      <div><dt>E-mail de cobrança</dt><dd>${e(fields.email || '—')}</dd></div>
      <div><dt>Telefone</dt><dd>${e(fields.mobilePhone || '—')}</dd></div>
      <div><dt>Endereço</dt><dd>${e([fields.address,fields.addressNumber,fields.complement,fields.province,fields.postalCode].filter(Boolean).join(', ') || '—')}</dd></div>
      </dl>`;
    body = panel(e(fields.name),checked.candidates.length?'Cadastro localizado no Asaas.':'Nenhum cadastro ativo com este CPF/CNPJ no Asaas.',
      details+`<div class="panel-form">${candidates}</div>`,
      `<form method="post" action="${path}">${input('action','edit')}${hidden}${button('Editar dados')}</form>`);
  }
  return shell({...ctx,section:'clients',title:'Cadastrar no Asaas',description:'Busque um cliente da Átomos e confirme o pagador que será usado no HubÁtomos.',
    actions:actionLink(origin?path+'?origem='+url(source):'/clientes',origin?'Buscar outro cliente':'Voltar a clientes'),
    body:`<div class="registration-flow">${notice(error,true)}${body}</div>`});
}

export function customerBoletoPage(ctx,{customer,products,form,quote,error,available,registrationLink}) {
  const back = '/clientes/'+url(customer.id);
  const path = back+'/emitir-boleto';
  const value = field=>form?.get(field) ?? '';
  let contents;
  if (quote) {
    const details = `<dl class="customer-facts registration-facts">
      ${[['Produto',quote.productName],['Tipo de boleto',nature[quote.type]],['Valor',cash(quote.amount)],
        ['Vencimento',day(quote.due)],['Descrição no Asaas',closingPaymentDescription({product_name:quote.productName,type_name:nature[quote.type]},quote.period)]]
        .map(([label,text])=>`<div><dt>${label}</dt><dd>${e(text)}</dd></div>`).join('')}</dl>`;
    const hidden = ['product','type','amount','due'].map(field=>input(field,value(field))).join('');
    contents = panel('Conferir boleto',e(customer.name),details+`<div class="panel-form">
      ${editForm(path,'confirm',hidden,ctx.demo?'Emitir boleto de teste':'Confirmar emissão')}</div>`,
      `<form method="post" action="${path}">${input('action','edit')}${hidden}${button('Editar dados')}</form>`);
  } else {
    const options = products.filter(product=>product.status==='active');
    const fields = `<fieldset><legend>Produto</legend><div class="choices">${options.map(product=>choice('product',product.id,product.name,
      value('product')===product.id || options.length===1)).join('')}</div></fieldset>
      <fieldset><legend>Tipo de boleto</legend><div class="choices">${Object.entries(nature).map(([key,label])=>
        choice('type',key,label,key===(value('type') || 'monthly'))).join('')}</div></fieldset>
      <div class="form-grid">${formLine('Valor (R$)','amount',value('amount'),'required inputmode="decimal" maxlength="12" placeholder="0,00"')}
      ${formLine('Vencimento','due',value('due'),'type="date" min="'+today()+'" required')}</div>`;
    contents = panel('Dados da cobrança',e(customer.name),available && options.length
      ? `<div class="panel-form">${editForm(path,'review',fields,'Revisar boleto')}</div>`
      : blank(available?'Este cliente precisa de um produto ativo para emitir.':'Configure a integração com o Asaas para emitir.'));
  }
  return shell({...ctx,section:'clients',title:'Emitir boleto',description:'Prepare uma cobrança individual para este cliente.',
    actions:actionLink(back,'Voltar ao cadastro'),body:`<div class="registration-flow">${notice(error,true)}${error==='Sem pagador vinculado no Asaas' && registrationLink ? `<p class="registration-note">${link(registrationLink,'Cadastrar ou vincular pagador no Asaas')}</p>` : ''}${contents}</div>`});
}

function productDialog() {
  return `<dialog class="review-dialog product-dialog" data-product-dialog aria-labelledby="product-modal-title" aria-describedby="product-modal-customer">
    <header><div><h2 id="product-modal-title">Produtos do cliente</h2><p id="product-modal-customer"></p></div>
      <button type="button" class="icon-button review-close" data-product-close aria-label="Fechar modal" autofocus><span aria-hidden="true">×</span></button>
    </header>
    <div class="review-dialog-body"><p class="app-notice" data-product-feedback aria-live="polite" hidden></p><div data-product-content></div></div>
  </dialog>`;
}

function customerFinancialSituationControls() {
  const menu = `<div id="customer-financial-status-menu" class="status-menu" role="menu" aria-label="Alterar situação financeira" popover>
    ${Object.entries(financialSelections).map(([value,[label,tone]])=>`<button type="button" role="menuitemradio" aria-checked="false" class="status-option" data-situation="${value}">
      <span class="status-option-dot ${tone}" aria-hidden="true"></span><span>${e(label)}</span>${icon('check')}</button>`).join('')}
  </div>`;
  const dialog = `<dialog class="review-dialog customer-cancel-dialog" aria-labelledby="cancel-title" aria-describedby="cancel-client">
    <header><div><h2 id="cancel-title">Marcar como cancelado</h2><p id="cancel-client"></p></div>
      <button type="button" data-cancel-close class="icon-button review-close" aria-label="Fechar modal"><span aria-hidden="true">×</span></button>
    </header>
    <div class="review-dialog-body"><form method="post" action="/clientes/situacao-financeira" class="app-form">
      <p class="app-notice is-error" role="alert" hidden></p>
      <label>Data do cancelamento<input required type="date" name="date" value="${today()}" autofocus></label>
      <label>Motivo do cancelamento<textarea name="reason" rows="3" maxlength="2000" required></textarea></label>
      <div class="form-actions"><button type="button" data-cancel-close class="app-button">Voltar</button><button type="submit" class="app-button cancel-confirm">Salvar cancelamento</button></div>
    </form></div></dialog>`;
  return '<script type="module" src="/customer-financial-situation.js"></script>'+menu+dialog;
}

export function bindingPage(ctx,{source,matches,query,error}) {
  const action = '/clientes/vinculos/'+url(source.external_id);
  const candidates = matches.map(row=>`<tr><td><strong>${e(row.name)}</strong><small>${e(row.document ?? 'Documento pendente')}</small></td><td><form method="post" action="${e(action)}">${input('customer',row.id)}${button('Vincular a este cliente')}</form></td></tr>`).join('');
  const body = `${notice(error,true)}${panel('Localizar cadastro','Confirme o CPF ou CNPJ antes de vincular a empresa.',`
    <div class="panel-controls">${searchForm(query,'reconciliar',action)}</div>
    ${matches.length ? `<div class="table-wrap"><table class="app-table"><tbody>${candidates}</tbody></table></div>` : blank('Nenhum cliente encontrado. Pesquise pelo CPF/CNPJ ou cadastre a empresa abaixo.')}`)}
    ${panel('Cadastrar novo cliente','Use esta opção quando a empresa ainda não estiver na carteira.',`<form method="post" action="${e(action)}" class="app-form panel-form"><label>CPF ou CNPJ<input name="document" inputmode="numeric" maxlength="20" required></label>${button('Cadastrar e vincular',true)}</form>`)}`;
  return shell({...ctx,section:'clients',title:source.display_name,description:'Vincular cadastro do ÁtomosGestão',actions:actionLink('/clientes?f=reconciliar','Voltar à conciliação'),body});
}

function formLine(label,name,value='',properties='') {
  return `<label>${label}<input name="${name}" value="${e(value)}" ${properties}></label>`;
}
function choice(name,value,label,checked=false) {
  return `<label class="app-choice"><input type="radio" name="${name}" value="${e(value)}" ${checked?'checked':''} required><span>${e(label)}</span></label>`;
}
function editForm(path,action,content,submit) {
  return `<form method="post" action="${e(path)}" class="app-form">${input('action',action)}${content}<div class="form-actions">${button(submit,true)}</div></form>`;
}

function productAction(product,label,symbol,content) {
  return `<details class="product-action" name="product-${e(product.id)}">
    <summary>${icon(symbol)}<span>${label}</span>${icon('chevron')}</summary>
    <div class="product-action-body">${content}</div>
  </details>`;
}

const signatureLabels = {
  creating:['Preparando envio','neutral'],pending:['Aguardando assinatura','warn'],reconciling:['Aguardando confirmação do envio','warn'],
  completed:['Assinado','good'],declined:['Recusado','danger'],expired:['Expirado','neutral'],failed:['Falha no envio','danger'],
};

function contractsFor(path, product, contracts, signaturesEnabled) {
  const history = contracts.filter(row=>row.customer_product_id===product.id);
  const predecessor = history[0]?.id ?? '';
  const historyItems = history.map(row=>{
    const signaturePath = path+'/contratos/'+url(row.id)+'/assinatura';
    const badge = signatureLabels[row.signature_status];
    return `<li class="contract-row">
      <span><strong>${day(row.start_date)} – ${row.end_date ? day(row.end_date) : 'Prazo indeterminado'}</strong>
      ${row.signed_document_key ? `<small>${e(row.signed_document_key)}</small>` : ''}</span>
      <div class="contract-row-actions">${pill(row.renewed_from?'Renovação':'Contrato')}${badge ? pill(...badge) : ''}
        ${signaturesEnabled || badge ? link(signaturePath,badge?'Ver assinatura':'Enviar para assinatura') : ''}
      </div></li>`;
  }).join('');

  const list = historyItems ? `<ul class="history">${historyItems}</ul>` : '<p class="product-action-note">Nenhum contrato registrado.</p>';
  return productAction(product,'Contratos e renovações','file',list+
    editForm(path,'contract',input('product',product.id)+input('renewed',predecessor)+
      `<div class="form-grid">${formLine('Início','start','','type="date" required')}${formLine('Término','end','','type="date"')}${formLine('Referência do documento assinado','document','','maxlength="400"')}</div>`,predecessor ? 'Registrar renovação' : 'Registrar contrato'));
}

function productTermsForm(path,p,extra='') {
  return editForm(path,'terms',input('product',p.id)+extra+`<div class="form-grid">${formLine('Plano','plan',p.plan_name ?? '','maxlength="100"')}${formLine('Mensalidade (R$)','monthly',fieldValue(p.monthly_cents),'inputmode="decimal"')}${formLine('Start (R$)','setup',fieldValue(p.setup_cents),'inputmode="decimal"')}${formLine('Dia de vencimento','due',p.due_day ?? '','type="number" min="1" max="31"')}</div><label class="check-choice"><input type="checkbox" name="approved" value="yes" ${p.approved?'checked':''}>Condições comerciais revisadas e aprovadas</label>`,'Salvar condições');
}

function productCard(path,p,contracts,period,signaturesEnabled,financialSituation) {
  const terms = productTermsForm(path,p);
  const start = p.approved && p.setup_cents>0 && p.status==='active'
    ? productAction(p,'Cobrar Start','wallet',editForm(path,'start',input('product',p.id)+formLine('Vencimento','due','','type="date" min="'+today()+'" max="'+billingDueDate(period,31)+'" required'),'Incluir no fechamento')) : '';
  const data = [
    ['Mensalidade',p.monthly_cents == null ? null : cash(p.monthly_cents)],
    ['Start',p.setup_cents == null ? null : cash(p.setup_cents)],
    ['Vencimento',p.due_day ? 'Dia '+p.due_day : null],
  ];
  const values = data.some(([,value])=>value!==null)
    ? `<dl class="product-values">${data.map(([label,value])=>`<div><dt>${label}</dt><dd${value===null?' class="product-missing"':''}>${value ?? 'A definir'}</dd></div>`).join('')}</dl>`
    : `<div class="product-pending">${icon('alert')}<span>Condições comerciais pendentes</span></div>`;
  return `<article class="product-card"><header>
    <div class="product-identity"><span class="product-icon ${p.product_id==='chat'?'is-chat':''}">${icon(p.product_id==='chat'?'message':'wallet')}</span><div><h3>${e(p.name)}</h3>${p.plan_name ? `<p>${e(p.plan_name)}</p>` : ''}</div></div>${financialPill(financialSituation)}
    </header>${values}<div class="product-actions">${productAction(p,'Editar condições','edit',terms)}${contractsFor(path,p,contracts,signaturesEnabled)}${start}</div></article>`;
}

function safeExternalLink(value) {
  try {
    const target = new URL(value);
    if (target.protocol==='https:' && /(^|\.)asaas\.com$/.test(target.hostname)) return target.href;
  } catch {}
  return null;
}

function paymentHistory(path,rows,products,notes,history) {
  const payments=new Map();
  for (const row of rows) {
    if (!payments.has(row.id)) payments.set(row.id,[]);
    payments.get(row.id).push(row);
  }
  const dialogs=[];
  const methods={BOLETO:'Boleto',PIX:'Pix',CREDIT_CARD:'Cartão de crédito',DEBIT_CARD:'Cartão de débito',UNDEFINED:'A definir'};
  const body=[...payments.values()].map(items=>{
    const [row]=items;
    const paymentLink=asaasChargeLink(row.bank_slip_url);
    const note=notes.get(row.external_id);
    const description=row.description || (row.external_id?'Cobrança do Asaas':'Cobrança');
    const links=[...new Set(items.map(item=>[item.product_name,nature[item.type_code],item.billing_period && month(item.billing_period)].filter(Boolean).join(' · ')).filter(Boolean))];
    const paid=dateOnly(row.client_paid_date) || dateOnly(row.paid_date);
    const original=dateOnly(row.original_due_date);
    const due=original || dateOnly(row.due_date);
    const days=paid && due ? (Date.parse(paid)-Date.parse(due))/86_400_000 : 0;
    const canReview=products.length && !items.some(item=>item.type_code);
    const reviewTitle=row.note?'Reclassificar cobrança':'Conciliar cobrança';
    const reviewId='profile-payment-'+row.id;
    const returnToHistory=history?input('returnHistory','1'):'';
    if (canReview) {
      dialogs.push(`<dialog class="review-dialog profile-payment-dialog" id="${e(reviewId)}" aria-labelledby="${e(reviewId)}-title">
        <header><div><h2 id="${e(reviewId)}-title">${reviewTitle}</h2><p>${e(description)} · ${cash(row.amount_cents)}</p></div>
          <form method="dialog"><button class="icon-button" aria-label="Fechar conciliação">×</button></form></header>
        <div class="review-dialog-body">
          ${editForm(path,'classify',input('payment',row.id)+returnToHistory+
            `<fieldset><legend>Produto</legend><div class="choices">${products.map((p,i)=>choice('product',p.id,p.name+(p.plan_name?' · '+p.plan_name:''),i===0)).join('')}</div></fieldset>
            <fieldset><legend>Natureza</legend><div class="choices">${choice('type','monthly','Mensalidade',true)}${choice('type','setup','Start')}</div></fieldset>
            ${formLine('Competência','period',row.due_date.slice(0,7),'type="month" required')}`,'Vincular cobrança')}
          <details class="app-details"><summary>Marcar fora da carteira</summary><div class="detail-inner">
            ${editForm(path,'outside',input('payment',row.id)+returnToHistory+
              formLine('Justificativa','note',row.note ?? '','minlength="8" maxlength="300" required'),'Salvar classificação')}
          </div></details>
        </div>
      </dialog>`);
    }
    const fiscal=note ? `<div class="profile-payment-note"><span>NFS-e ${e(note.number)}</span>${fiscalDownloads(note)}</div>`
      : ['RECEIVED','RECEIVED_IN_CASH'].includes(row.status) && row.external_id ? link(fiscalPath+'?cobranca='+url(row.external_id)+'#importar','Vincular NFS-e') : '';
    return `<tr>
      <td><div><strong>${e(links.length ? links.join(' / ') : description)}</strong><small>${e(methods[row.payment_method] ?? row.payment_method ?? '')}</small></div></td>
      <td data-label="Venc. original"><time${original?` datetime="${original}"`:''}>${day(original)}</time></td>
      <td data-label="Vencimento"><time datetime="${e(row.due_date)}">${day(row.due_date)}</time></td>
      <td data-label="Pagamento"><div><time${paid?` datetime="${paid}"`:''}>${day(paid)}</time>${days>0?`<small class="profile-payment-delay">${days} ${days===1?'dia':'dias'} de atraso</small>`:''}</div></td>
      <td data-label="Valor"><strong>${cash(row.amount_cents)}</strong></td>
      <td data-label="Situação">${status(row.status)}</td>
      <td data-label="Ações"><div class="profile-payment-actions">
        ${paymentLink?`<a class="app-link" href="${e(paymentLink)}" target="_blank" rel="noopener noreferrer">Boleto</a>`:''}
        ${fiscal}
        ${canReview?`<button class="app-button" type="button" aria-haspopup="dialog" aria-controls="${e(reviewId)}"
          data-profile-payment-review="${e(reviewId)}">${reviewTitle}</button>`:''}
        ${!paymentLink && !fiscal && !canReview?'—':''}
      </div></td>
    </tr>`;
  }).join('');
  return financeTable(['Cobrança','Venc. original','Vencimento','Pagamento','Valor','Situação','Ações'],body,'profile-payment-table')+dialogs.join('');
}

export function contractSignaturePage(ctx,{contract,path,current,company,official,templates,form,error,signatures,documents,sent,native=false,nativeParties=[],nativeExpired=false,canPreview=false}) {
  const customerPath = path.split('/contratos/')[0];
  const state = current ? pill(...signatureLabels[current.status]) : '';
  const configurable = !current || ['failed','declined','expired'].includes(current.status) ||
    (nativeExpired && nativeParties.some(p=>!p.accepted_at));
  const selected = form?.get('template');
  const field = (label,name,fallback='',attrs='') => formLine(label,name,form?.get(name) ?? fallback ?? '','required '+attrs);
  const officialName = contract.renewed_from?'Renovação ÁtomosChat':'Contrato inicial ÁtomosChat';
  const choices = official
    ? `<fieldset><legend>Dados do contrato oficial</legend><div class="signature-summary">
      <strong>${e(officialName)}</strong><span>${e(contract.plan_name || 'Plano pendente')}</span><span>Mensalidade ${cash(contract.monthly_amount_cents)}</span>
      <span>Start ${cash(contract.setup_amount_cents)}</span><span>Vencimento ${contract.due_day?'dia '+contract.due_day:'pendente'}</span></div>
      <div class="form-grid">${field('Razão social','legal_name',contract.legal_name || contract.customer_name,'maxlength="150"')}
      <label>CNPJ<input value="${e(formatDocument(contract.customer_document)?.replace(/^CNPJ /,'') || 'Pendente no cadastro')}" readonly></label>
      <div class="contract-address-group" data-contract-address="${e(path)}/endereco"${form?'':' data-lookup-on-open'}>
        ${field('Endereço completo','address',contract.address,'maxlength="220" autocomplete="street-address"')}
        <div class="contract-address-postal">${field('CEP','cep',contract.cep,'maxlength="9" inputmode="numeric" autocomplete="postal-code"')}
          <button class="app-button" type="button" data-address-lookup="cep">${icon('search')}Buscar CEP</button>
          <button class="app-button" type="button" data-address-lookup="cnpj">Consultar CNPJ</button></div>
        <p class="subtext" data-address-status aria-live="polite"></p>
      </div>
      ${field('Atendentes','agents',contract.agents,'maxlength="36"')}${field('Números de WhatsApp','numbers',contract.channels,'maxlength="36"')}
      ${field('Contatos ativos','contacts','','maxlength="36"')}
      ${field('Fidelização em meses','term',contract.term_months ?? '','type="number" min="1" max="120"')}</div>
      ${contract.renewed_from ? `<label>Resumo da renovação<textarea name="summary" required maxlength="1000" rows="4">${e(form?.get('summary') ?? '')}</textarea></label>`:''}</fieldset>`
    : `<fieldset class="signature-template-picker"><legend>Modelo no DocuSeal</legend><div class="choices">
      ${templates.map(item=>choice('template',item.id,item.name,selected===String(item.id))).join('')}</div></fieldset>`;
  const fields = `<fieldset class="signature-contact"><legend>${official?'Contratante':'Signatário'}</legend><div class="form-grid">${field('Nome do representante','name',official?contract.signer_name:'','maxlength="120" autocomplete="name"')}
    ${field('E-mail do representante','email',official?contract.signer_email:'','type="email" maxlength="254" autocomplete="email"')}</div></fieldset>`
    + (official? `<fieldset class="signature-contact"><legend>Contratada · Átomo Solução e Gestão</legend><div class="form-grid">
      ${field('Nome do representante','company_name',signatures?.companyName,'maxlength="120"')}
      ${field('E-mail do representante','company_email',signatures?.companyEmail,'type="email" maxlength="254"')}</div></fieldset>`:'');
  const mail = !native && signatures?.mail && !signatures.local
    ? `<label class="check-choice"><input type="checkbox" name="mail" value="yes" ${!form || form.get('mail')==='yes'?'checked':''}>Enviar convite por e-mail pelo DocuSeal</label>` : '';
  const request = native ? canPreview : signatures && (official || templates.length);
  const requestForm = request
    ? `<form method="post" action="${e(path)}" class="app-form">${choices}${fields}${mail}<div class="form-actions">${official?'<button class="app-button" type="submit" name="action" value="preview" formnovalidate>Baixar prévia</button>':''}${signatures?button(native?'Enviar convites por e-mail':'Enviar para assinatura',true):''}</div>
      ${native && !signatures?'<p class="subtext">O envio estará disponível quando o e-mail e a selagem estiverem configurados.</p>':''}</form>`
    : blank(native?'A geração do PDF da renovação está indisponível.':signatures?'Cadastre um modelo com um signatário no DocuSeal para enviar.':'Configure a conexão com o DocuSeal para enviar contratos.');
  const files = documents.map(doc=>link(path+'/pdf/'+doc.position,doc.name)).join('');
  const info = current ? `<div class="signature-summary"><strong>${e(current.template_name)}</strong>
    ${current.completed_at ? `<span>Assinado em ${e(stamp.format(new Date(current.completed_at)))}</span>` : ''}</div>` : '';
  const signer = (label,name,email,href) => `<section class="signature-party"><div><strong>${e(label)}</strong><span>${e(name)} · ${e(email)}</span></div>
    ${current.status==='pending' && href ? `<div class="webhook-field"><label>Link para assinatura
    <input class="webhook-value" type="text" readonly value="${e(href)}"></label>
    <button type="button" class="app-button" data-copy-field>Copiar</button>${actionLink(href,'Abrir')}</div>` : ''}</section>`;
  const parties = nativeParties.length ? `<div class="signature-parties">${nativeParties.map(p=>`<section class="signature-party"><div><strong>${e(p.role)}</strong>
    <span>${e(p.name)} · ${e(p.email)}</span></div>${p.accepted_at?pill('Aceite registrado','good'):p.invited_at?pill('Convite enviado','neutral'):pill('Envio pendente','warn')}</section>`).join('')}</div>
    ${signatures && !nativeExpired && nativeParties.some(p=>!p.invited_at)?`<form method="post" action="${e(path)}"><button class="app-button" name="action" value="retry-invites">Tentar os convites pendentes</button></form>`:''}
    ${nativeExpired && current.status!=='completed'?'<p class="subtext">O prazo dos convites terminou.</p>':''}`
    : current ? `<div class="signature-parties">${signer(company?'Contratante':'Signatário',current.signer_name,current.signer_email,current.signing_url)}
    ${company?signer('Contratada',company.signer_name,company.signer_email,company.signing_url):''}</div>` : '';
  const localNotice = !native && signatures?.local ? `<p class="subtext">O DocuSeal está em endereço local. Para o cliente assinar de fora da rede, use uma URL acessível ao signatário.</p>` : '';
  const feedback={pending:'Solicitação criada no DocuSeal.',reconciling:'O ÁtomosHub está conferindo se o DocuSeal recebeu a solicitação.',
    invites:'Convites enviados. Cada representante confirma o acesso com um código por e-mail.',
    'mail-error':'Um ou mais convites ficaram pendentes. Tente o envio novamente.'};
  const body = `${notice(error,true)}${notice(feedback[sent] ?? '',sent==='mail-error')}
    <div data-signature-status="${e(current?.status ?? '')}">${panel('Assinatura do contrato',e(contract.product_name)+' · '+day(contract.start_date),`<div class="panel-controls signature-box">
     ${info}${parties}${files ? `<div class="signature-files"><strong>PDF assinado</strong>${files}</div>` : ''}
    ${configurable ? requestForm : ''}${current?.status==='pending' || configurable ? localNotice : ''}</div>`,state)}</div>`;
  return shell({...ctx,section:'clients',title:contract.customer_name,description:'Contratos e renovações',actions:actionLink(customerPath,'Voltar ao cadastro'),body});
}

function customerDetailsPanel(customer,profile) {
  const value = data => data ? e(data) : '<span class="customer-unavailable">A confirmar</span>';
  const field = (label,data) => `<div><dt>${label}</dt><dd>${value(data)}</dd></div>`;
  const phone = number => {
    const normalized = digits(number).replace(/^55(?=\d{10,11}$)/,'');
    if (!/^\d{10,11}$/.test(normalized)) return e(number);
    const label = `(${normalized.slice(0,2)}) ${normalized.slice(2,-4)}-${normalized.slice(-4)}`;
    return `<a href="tel:+55${normalized}">${label}</a>`;
  };
  const mail = email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? `<a href="mailto:${e(url(email).replace('%40','@'))}">${e(email)}</a>` : value(email);
  const contact = (symbol,label,content) => `<div class="customer-contact"><dt><span>${icon(symbol)}</span>${label}</dt><dd>${content}</dd></div>`;
  const {address} = profile;
  const cep = digits(address.cep);
  const street = [address.street,address.number].filter(Boolean).join(', ');
  const city = [address.city,address.state].filter(Boolean).join(' / ');
  const additionalEmail = profile.billingEmail && profile.billingEmail.toLowerCase()!==profile.email.toLowerCase();
  return panel('Dados do cliente','',`<div class="customer-data">
    <dl class="customer-contacts">
      ${contact('phone','Telefone',profile.phones.map(phone).join('') || value(''))}
      ${contact('mail',profile.billingEmail && !additionalEmail ? 'E-mail de cobrança' : 'E-mail',mail(profile.email))}
    </dl>
    <dl class="customer-fields">
      ${field(customer.document?.length===14?'Razão social':'Nome completo',profile.legalName || customer.name)}
      ${field('CPF/CNPJ',formatDocument(customer.document)?.replace(/^(CPF|CNPJ) /,''))}
      ${field('Contato responsável',profile.contactName)}
      ${additionalEmail ? `<div class="customer-billing-email"><dt>E-mail de cobrança</dt><dd>${mail(profile.billingEmail)}</dd></div>` : ''}
    </dl>
    <div class="customer-address">
      <h3>Endereço</h3>
      <dl class="customer-fields">
        ${field('Logradouro e número',street)}
        ${field('Bairro',address.neighborhood)}
        ${field('Cidade / UF',city)}
        ${field('CEP',cep.length===8 ? cep.slice(0,5)+'-'+cep.slice(5) : address.cep)}
        ${address.complement ? field('Complemento',address.complement) : ''}
      </dl>
    </div>
  </div>`);
}

export function customerPage(ctx,detail,{message,error,history}) {
  const {customer,products,contracts,payers,payments,productPayers=[]} = detail;
  const path = '/clientes/'+url(customer.id);
  const fiscal=detail.fiscal ?? {notes:[],rules:[],enabled:false};
  const byPayment=new Map(fiscal.notes.map(note=>[note.external_id,note]));
  const rows = history ? payments : payments.filter(row=>row.due_date.startsWith(ctx.period)||(row.client_paid_date || row.paid_date)?.startsWith(ctx.period));
  const payerEdit = payers.length>1 ? `<div class="panel-controls">${editForm(path,'payer',`<fieldset><legend>Pagador para novas cobranças</legend><div class="choices">${payers.map(p=>choice('payer',p.external_id,p.display_name+' · '+p.external_id,p.external_id===detail.selectedPayer)).join('')}</div></fieldset>`,'Salvar pagador')}</div>` : '';
  const active = products.filter(product=>product.status==='active');
  const monthly = active.length && active.every(product=>product.monthly_cents!=null)
    ? cash(active.reduce((total,product)=>total+product.monthly_cents,0)) : 'A confirmar';
  const payerName = payers.find(p=>p.external_id===detail.selectedPayer)?.display_name
    || (payers.length===1 ? payers[0].display_name : '');
  const payerStatus = payerName || (payers.length>1 ? 'Selecione um pagador' : productPayers.length ? 'Definido por produto' : 'Sem vínculo');
  const heading = `<div class="customer-heading">
    <a class="customer-back" href="/clientes">${icon('arrow')} Clientes</a>
    <div class="customer-identity">
      <div class="customer-title"><span class="customer-icon">${icon('users')}</span><div>
        <h1 data-product-customer-name>${e(customer.name)}</h1>
        ${detail.collectionProfile ? collectionProfileTag(detail.collectionProfile) : ''}
      </div></div>
      ${financialPill(detail.financialSituation?.situation)}
    </div>
  </div>`;
  const emptyBilling = `<div class="customer-empty"><span>${icon('file')}</span><p><strong>${history ? 'Nenhuma cobrança no histórico' : 'Nenhuma cobrança no período'}</strong>${!payers.length && !productPayers.length ? '<small>O cliente está sem pagador vinculado no Asaas.</small>' : ''}</p></div>`;
  const cancellation = detail.financialSituation?.cancellation_date ? `<div class="app-inline-alert">${icon('file')}<span><strong>Cancelado em ${day(detail.financialSituation.cancellation_date)}.</strong> ${e(detail.financialSituation.cancellation_reason)}</span></div>` : '';
  const body = `<link rel="stylesheet" href="/customer-payments.css"><script type="module" src="/customer-payments.js"></script><div data-customer-feedback>${notice(message)}${notice(error,true)}</div>${cancellation}
    <div class="customer-layout">
      ${customerDetailsPanel(customer,detail.profile)}
      <section class="customer-products" data-product-panel aria-labelledby="products-heading">
        <header><h2 id="products-heading">Produtos contratados</h2></header>
        ${products.length ? products.map(p=>productCard(path,p,contracts,ctx.period,detail.signaturesEnabled,detail.financialSituation?.situation)).join('') : blank('Nenhum produto vinculado.')}
      </section>
      <section id="financeiro" class="customer-finance" aria-labelledby="finance-heading">
        <header><h2 id="finance-heading">Financeiro</h2></header>
        ${detail.profileBatch ? closingBatchPanel(detail.profileBatch,ctx.demo) : ''}
        <div data-profile-payments>${panel('Cobranças',history?'Histórico do Asaas':e(month(ctx.period)),`
          <dl class="customer-finance-facts">
            <div><dt>Mensalidade contratada</dt><dd>${active.length ? monthly : '—'}</dd></div>
            <div><dt>Pagador no Asaas</dt><dd>${e(payerStatus)}</dd></div>
            ${productPayers.map(p=>`<div><dt>Pagador · ${e(p.productName)}</dt><dd>${e(p.display_name || p.external_payer_id)}${p.source_status==='active'?'':' · Indisponível'}</dd></div>`).join('')}
          </dl>${payerEdit}
          ${rows.length ? paymentHistory(path,rows,products,byPayment,history) : emptyBilling}`,
          `<div class="heading-actions">${link(path+(history?'':'?extrato=todos')+'#financeiro',history?'Mês atual':'Ver histórico')}${actionLink(path+'/emitir-boleto','Emitir boleto',true)}</div>`)}</div>
        ${customerFiscalPanel(path,fiscal)}
      </section>
    </div>`;
  return shell({...ctx,section:'clients',title:customer.name,heading,body});
}

export function integrationsPage(ctx,{settings,event,endpoint,external,events}) {
  const path = '/integracoes';
  const field = (label,value,secret=false) => `<div class="webhook-field"><label>${e(label)}<input class="webhook-value" type="${secret?'password':'text'}" readonly value="${e(value)}"></label>
    <button type="button" class="app-button" data-copy-field>Copiar</button></div>`;
  const setup = settings ? `<div class="panel-controls webhook-fields">
    ${field('URL de destino',endpoint)}${field('Token do webhook',settings.secret,true)}${field('Evento no ÁtomosChat',event)}
    <p class="subtext">${settings.last_test_at ? 'Último teste recebido em '+e(stamp.format(settings.last_test_at)) : 'Aguardando o primeiro teste de conexão.'}</p></div>`
    : `<div class="panel-controls"><form method="post" action="${path}">${input('action','generate')}${button('Gerar webhook',true)}</form></div>`;
  const states = {pending:['Aguardando','warn'],prepared:['Start preparado','neutral'],covered:['Start já registrado','neutral'],
    queued:['Na fila de emissão','warn'],issued:['Start emitido','good'],review:['Em revisão','warn'],rejected:['Recusado pelo Asaas','danger']};
  const results = {issued:'Emissão confirmada no Asaas.',review:'Confira as cobranças existentes no Asaas e o histórico do cliente.',
    rejected:'Confira os dados da cobrança antes de tentar novamente.'};
  const rows = events.map(row=>`<tr><td data-label="Empresa"><strong>${e(row.company_name)}</strong><small>Recebido em ${e(stamp.format(row.received_at))} · Vence em ${day(row.due)}</small></td>
    <td data-label="Situação"><div class="activation-status">${pill(...states[row.result || (row.batch_id?'queued':row.stage)])}<small>${e(results[row.result] || row.detail)}</small></div></td><td class="activation-action" data-label="Ação">${row.stage==='pending' && row.next_at==null
      ? `<form method="post" action="${path}">${input('action','retry')}${input('id',row.id)}${button('Tentar novamente')}</form>` : ''}</td></tr>`).join('');
  const statusLink = link('/financeiro/fechamento','Ver fechamento');
  const body = `${!external ? `<div class="app-inline-alert">${icon('alert')}<span>A URL local permite testes. Para cadastrar no ÁtomosChat, publique o HubÁtomos em um endereço HTTPS acessível.</span></div>` : ''}
    ${panel('Webhook do ÁtomosChat','Cadastre estes dados no evento Primeiro canal conectado para preparar o Start.',setup)}
    ${panel('Eventos de primeiro canal','O Start vence cinco dias corridos após o recebimento do evento.',rows
      ? `<div class="table-wrap"><table class="app-table client-table records-table"><thead><tr><th>Empresa</th><th>Situação</th><th><span class="visually-hidden">Ação</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
      : blank('Nenhum evento de ativação recebido.'),statusLink)}`;
  return shell({...ctx,section:'integrations',title:'Integrações',description:'Acompanhe a emissão automática do Start na primeira conexão.',body});
}

export function commercialReviewPage(ctx,{rows,count,query,editor,message,error,index,pages}) {
  const path = '/financeiro/revisao-comercial';
  const queryString = query ? '?q='+url(query) : '';
  const pageHref = page => path+(queryString ? queryString+'&p=' : '?p=')+page;
  const editorForm = editor ? `<div data-review-editor>${panel(e(editor.customer_name)+' · '+e(editor.name),'',
    `<div class="panel-controls">${productTermsForm(pageHref(index),editor,input('selected',editor.id))}</div>`,actionLink(pageHref(index),'Fechar edição'))}</div>` : '';
  const out = rows.map(row=>{
    const missing = [row.monthly_cents==null ? 'Mensalidade' : '',row.due_day==null ? 'Vencimento' : '',!row.approved?'Aprovação':''].filter(Boolean);
    return `<tr><td data-label="Cliente">${clientName(row.customer_name,formatDocument(row.document),'')}</td><td data-label="Produto">${e(row.name)}</td>
      <td data-label="Pendência">${e(missing.join(' · '))}</td><td data-label="Ação"><a class="app-link" data-review-open href="${e(pageHref(index)+'&produto='+url(row.id))}">Revisar condições${icon('chevron')}</a></td></tr>`;
  }).join('');
  const pager = pages>1 ? `<div class="app-pagination"><span>Página ${index} de ${pages}</span><div>${index>1?actionLink(pageHref(index-1),'Anterior'):''}${index<pages?actionLink(pageHref(index+1),'Próxima'):''}</div></div>` : '';
  const results = out ? `<div class="table-wrap"><table class="app-table client-table records-table"><thead><tr><th>Cliente</th><th>Produto</th><th>Pendência</th><th><span class="visually-hidden">Ação</span></th></tr></thead><tbody>${out}</tbody></table></div>`
    : blank(query?'Nenhuma pendência corresponde à busca.':'Todos os produtos ativos estão com as condições comerciais revisadas.');
  const body = `<div data-review-feedback aria-live="polite">${notice(message)}${notice(error,true)}</div>${editorForm}
    <section class="app-panel clients-controls" aria-label="Buscar pendências">${searchForm(query,'',path)}</section>
    <div data-review-results>${panel('Produtos a revisar',count===1?'1 produto pendente':count+' produtos pendentes',results+pager)}</div>
    <dialog class="review-dialog" data-review-dialog aria-labelledby="review-modal-title" aria-describedby="review-modal-product">
      <header><div><h2 id="review-modal-title">Revisar condições</h2><p id="review-modal-product"></p></div>
        <button class="icon-button review-close" type="button" aria-label="Fechar modal" autofocus><span aria-hidden="true">×</span></button>
      </header>
      <div class="review-dialog-body"><p class="app-notice is-error" role="alert" hidden></p><div data-review-form></div></div>
    </dialog>`;
  return shell({...ctx,section:'closing',title:'Revisão comercial',description:'Revise a mensalidade e o vencimento dos produtos ativos.',actions:actionLink('/financeiro/fechamento','Voltar ao fechamento'),body});
}

export function closingBatchPanel(batch,demo) {
  const done = batch.issued+batch.review+batch.rejected;
  const pending = batch.rows.find(row=>!row.result);
  const paused = batch.active && !batch.running && pending?.rate_retries>0 && batch.next_at>Date.now();
  if (batch.individual && batch.rows.length) return individualClosingPanel(batch,demo,paused);
  const flag = batch.active ? (paused?'Aguardando o Asaas':batch.running?'Emitindo':'Em fila') : 'Concluído';
  const title = demo?'Lote de demonstração':'Lote de fechamento';
  const detail = batch.active
    ? paused?'O Asaas atingiu um limite. O lote retoma após a espera.':`Emissão em segundo plano, com ${closingInterval/1000} segundos entre os itens.`
    : 'Resultado da emissão do lote.';
  const classFor = {
    issued:['Emitido ou conciliado','good'],review:['Em revisão','warn'],rejected:['Recusado','danger'],
  };
  const history = batch.rows.length ? `<details class="closing-batch-items" data-closing-batch-items><summary>Ver itens do lote</summary>
    <ul>${batch.rows.map(row=>{
      const status = row.result?classFor[row.result]:row===pending && batch.running?['Em processamento','warn']:['Na fila','neutral'];
      return `<li><div><strong>${e(row.customer_name)}</strong><small>${e(row.product_name)} · ${e(row.type_name)} · ${day(row.due_date)}</small></div>
        <div><span>${cash(row.amount_cents)}</span>${pill(...status)}</div></li>`;
    }).join('')}</ul></details>`:'';
  return `<div data-closing-batch="${e(batch.id)}" data-closing-active="${batch.active?'1':'0'}">${panel(title,
    batch.billing_period ? e(month(batch.billing_period)) : '',`<div class="closing-batch-summary"><p class="subtext">${detail}</p>
    <div class="closing-batch-progress"><strong aria-live="polite">${done} de ${batch.planned} processados</strong>
    <progress aria-label="Progresso do lote" max="${batch.planned || 1}" value="${done}"></progress></div>
    <dl class="closing-batch-totals"><div><dt>Emitidos ou conciliados</dt><dd>${batch.issued}</dd></div><div><dt>Em revisão</dt><dd>${batch.review}</dd></div>
    <div><dt>Recusados</dt><dd>${batch.rejected}</dd></div></dl>${history}</div>`,pill(flag,batch.active?'warn':'good'))}</div>`;
}

function individualClosingPanel(batch,demo,paused) {
  const row = batch.rows[0];
  const result = batch.active ? (paused ? 'Aguardando o Asaas' : batch.running ? 'Emitindo' : 'Na fila')
    : {issued:'Emitido ou conciliado',review:'Em revisão',rejected:'Recusado'}[row.result];
  const tone = {issued:'good',rejected:'danger'}[row.result] ?? 'warn';
  const paymentLink = row.result==='issued' ? safeExternalLink(row.bank_slip_url) : null;
  const detail = batch.active ? (paused ? 'A emissão retoma automaticamente após a espera.' : 'Emissão em segundo plano.')
    : row.result==='review' ? 'Simule novamente para conferir se a cobrança já existe no Asaas.'
    : row.result==='rejected' ? 'Simule novamente antes de tentar outra emissão.' : '';
  return `<div data-closing-batch="${e(batch.id)}" data-closing-active="${batch.active?'1':'0'}" role="status">${panel(
    demo?'Emissão individual de teste':'Emissão individual',e(month(batch.billing_period)),
    `<div class="closing-batch-summary closing-single-result"><div>
      <strong>${e(row.customer_name)}</strong>
      <small>${e(row.product_name)} · ${e(row.type_name)} · ${day(row.due_date)}</small>
      ${detail ? `<p class="subtext">${detail}</p>` : ''}
    </div><div><strong>${cash(row.amount_cents)}</strong>
      ${paymentLink ? `<a class="app-link" href="${e(paymentLink)}" target="_blank" rel="noopener noreferrer">Abrir boleto${icon('chevron')}</a>` : ''}
    </div></div>`,pill(result,tone))}</div>`;
}

const closingReviewPath = '/financeiro/fechamento?f=blocked';

function closingResolution(editor,period,error,demo) {
  const {customer,item} = editor;
  const path = closingReviewPath+'&revisar='+url(editor.key)+(editor.query?'&q='+url(editor.query):'');
  const titles = {payer:'Vincular pagador do Asaas',payments:'Conciliar cobrança',terms:'Revisar condições comerciais'};
  let body;
  if (editor.kind==='payer') {
    const search = `<form method="get" action="/financeiro/fechamento" class="app-search closing-payer-search">
      ${input('f','blocked')}${input('revisar',editor.key)}
      <label class="search-field">${icon('search')}<input type="search" name="q" value="${e(editor.query)}" maxlength="100"
        placeholder="Nome ou CPF/CNPJ" aria-label="Nome ou CPF/CNPJ do pagador"></label>${button('Buscar no Asaas')}</form>`;
    const available = editor.payers.filter(row=>!row.blockedReason);
    const conflicts = editor.payers.filter(row=>row.blockedReason);
    const payerLabel = row=>[row.name,row.company && row.company!==row.name && 'Empresa: '+row.company,
      row.document && formatDocument(row.document)].filter(Boolean).join(' · ');
    const candidates = available.length ? editForm(path,'payer',`<fieldset><legend>Selecione o pagador</legend>
      <div class="choices closing-review-choices">${available.map(row=>choice('payer',row.id,
        payerLabel(row)+' · '+row.id)).join('')}</div></fieldset>`,'Vincular pagador')
      : conflicts.length || error ? '' : blank('Nenhum pagador encontrado. Busque pelo nome ou CPF/CNPJ.');
    const blocked = conflicts.length ? `<section class="closing-payer-conflicts" aria-label="Pagadores encontrados com bloqueio">
      <p class="subtext">Documento no HubÁtomos: ${e(formatDocument(customer.document) || 'pendente')}</p>
      <ul>${conflicts.map(row=>`<li><div>${pill('Vínculo bloqueado','warn')}<strong>${e(payerLabel(row))}</strong></div>
        <p class="subtext">${e(row.blockedReason)}</p></li>`).join('')}</ul></section>` : '';
    const registration = editor.canRegister && editor.registrationLink
      ? actionLink(editor.registrationLink,'Conferir dados para cadastrar no Asaas',true)
      : editor.canRegister ? `<details class="app-details closing-review-option"><summary>Cadastrar pagador no Asaas</summary>
      <div class="detail-inner">${editForm(path,'payer-create',`<p class="subtext">Cadastrar ${e(customer.name)} com o CPF/CNPJ ${e(formatDocument(customer.document))}.${demo?' Operação de demonstração.':''}</p>`,'Cadastrar e vincular')}</div></details>`
      : editor.registration ? '<p class="subtext">Há uma solicitação de cadastro. Consulte pelo CPF/CNPJ para localizar o pagador.</p>' : '';
    body = search+candidates+blocked+registration;
  } else if (editor.kind==='terms') {
    body = productTermsForm(path,editor.product);
  } else {
    const paymentCard = (payment,index) => {
      const boleto = safeExternalLink(payment.bank_slip_url);
      const data = `<div class="closing-review-payment"><strong>${cash(payment.amount_cents)}</strong><span>Vencimento ${day(payment.due_date)}</span>
        ${status(payment.status)}<span>${e({BOLETO:'Boleto',PIX:'Pix',CREDIT_CARD:'Cartão'}[payment.payment_method] ?? 'Forma de pagamento a identificar')}</span></div>${payment.description ? `<p class="subtext">${e(payment.description)}</p>` : ''}`;
      const classify = editor.products.length ? editForm(path,'classify',input('payment',payment.id)+
        `<fieldset><legend>Produto</legend><div class="choices">${editor.products.map(p=>choice('product',p.id,
          p.name+(p.plan_name?' · '+p.plan_name:''),item?.customer_product_id===p.id || editor.products.length===1)).join('')}</div></fieldset>
        <fieldset><legend>Tipo de boleto</legend><div class="choices">
          ${choice('type','monthly','Mensalidade',item?.type_code==='monthly')}${choice('type','setup','Start',item?.type_code==='setup')}
        </div></fieldset><label class="check-choice"><input type="checkbox" name="allow_amount_difference" value="yes">
          Confirmo o vínculo se o valor do Asaas for diferente do previsto</label>`,'Vincular cobrança') : blank('Este cliente precisa de um produto cadastrado para vincular a cobrança.');
      const outside = `<details class="app-details closing-review-option"><summary>Marcar fora da carteira</summary><div class="detail-inner">
        ${editForm(path,'outside',input('payment',payment.id)+formLine('Justificativa','note','','minlength="8" maxlength="300" required'),'Salvar classificação')}</div></details>`;
      return `<details class="app-details closing-review-option"${index===0?' open':''}><summary>Cobrança no Asaas · ${cash(payment.amount_cents)} · ${day(payment.due_date)}</summary>
        <div class="detail-inner">${data}${boleto ? `<a class="app-link" href="${e(boleto)}" target="_blank" rel="noopener noreferrer">Abrir boleto no Asaas</a>` : ''}${classify}${outside}</div></details>`;
    };
    body = (item ? `<p class="closing-review-expected">Previsto no fechamento: <strong>${e(item.product_name)} · ${e(item.type_name)} · ${cash(item.amount_cents)} · ${day(item.due_date)}</strong></p>` : '')
      +editor.payments.map(paymentCard).join('');
  }
  return `<dialog class="review-dialog closing-resolution" data-closing-resolution aria-labelledby="closing-resolution-title">
    <header><div><h2 id="closing-resolution-title">${titles[editor.kind]}</h2><p>${e(customer.name)} · ${e(month(period))}</p></div>
      <a class="app-button review-close" href="${closingReviewPath}" data-closing-resolution-close aria-label="Fechar revisão">×</a></header>
    <div class="review-dialog-body">${notice(error,true)}${body}</div></dialog>`;
}

function closingTable(rows,confirmed,period,signIndividual) {
  if (!rows.length) return '';
  return `<div class="table-wrap"><table class="app-table closing-table" role="table">
    <colgroup><col class="closing-client-col"><col><col class="closing-amount-col"><col><col><col class="closing-status-col"></colgroup>
    <thead role="rowgroup"><tr role="row">${['Cliente','Produto','Valor','Vencimento','Tipo de boleto','Situação'].map(label=>`<th scope="col" role="columnheader">${label}</th>`).join('')}</tr></thead>
    <tbody role="rowgroup">${rows.map(row=>{
      const customer = e(row.customer_name || 'Cliente a identificar');
      const statusLabel = row.payment_status ? status(row.payment_status) : '';
      const reason = row.state==='ready' && row.reason==='Pronto para emitir' ? '' : row.reason;
      const situation = statusLabel || (row.state==='ready' ? pill(confirmed?'Sem boleto':'A conferir',confirmed?'good':'neutral') : '');
      const issue = signIndividual ? `<button type="button" class="app-button closing-row-issue" data-closing-single
        data-receivable="${e(row.id)}" data-signature="${e(signIndividual(row))}" data-customer="${customer}"
        data-description="${e(closingPaymentDescription(row,period))}" data-product="${e(row.product_name)}" data-type="${e(row.type_name)}" data-due="${day(row.due_date)}" data-amount="${cash(row.amount_cents)}"
        aria-label="Emitir boleto de ${customer}, ${e(row.product_name)}, ${e(row.type_name)}">Emitir boleto</button>` : '';
      const review = row.reviewKey ? `<a class="app-button closing-row-issue" data-closing-resolve href="${closingReviewPath}&amp;revisar=${url(row.reviewKey)}">${row.reviewLabel}</a>` : '';
      return `<tr role="row" data-closing-row data-client="${customer}">
        <td role="cell" data-label="Cliente"><strong>${row.customer_id ? `<a href="/clientes/${url(row.customer_id)}">${customer}</a>` : customer}</strong></td>
        <td role="cell" data-label="Produto">${e(row.product_name)}</td>
        <td role="cell" data-label="Valor" class="closing-amount">${cash(row.amount_cents)}</td>
        <td role="cell" data-label="Vencimento" class="closing-date">${day(row.due_date)}</td>
        <td role="cell" data-label="Tipo de boleto">${e(row.type_name)}</td>
        <td role="cell" data-label="Situação"><div class="closing-row-status"><span class="closing-state">${situation}${reason ? `<small>${e(reason)}</small>` : ''}</span>${issue || review}</div></td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

export function closingPage(ctx,plan,{account,message,error,confirm,available,batch,hasActiveBatch,filter,editor,commercial=[],saved}) {
  const path = '/financeiro/fechamento';
  const total = plan.ready.reduce((sum,row)=>sum+row.amount_cents,0);
  const reviewLabels = {payer:'Vincular pagador',payments:'Conciliar cobrança',terms:'Revisar condições'};
  const blocks = plan.items.filter(row=>row.state==='blocked').map(row=>row.resolution
    ? {...row,reviewKey:'item:'+row.id,reviewLabel:reviewLabels[row.resolution]} : row);
  const issued = plan.items.filter(row=>row.state==='issued').flatMap(row=>[
    row,...(row.additional ?? []).map(payment=>({...row,...payment,payment_id:payment.id,payment_status:payment.status,reason:'Outro boleto do mesmo produto e tipo'}))
  ]);
  const existingBoletos = new Map(issued.filter(row=>row.payment_method==='BOLETO').map(row=>[row.payment_id,row.amount_cents]));
  const existingTotal = [...existingBoletos.values()].reduce((sum,amount)=>sum+amount,0);
  const unmatched = plan.unmatched.map(row=>({...row,product_name:'A identificar',type_name:'A identificar',
    state:'blocked',payment_status:row.status,reason:'Produto e tipo ainda não identificados.',
    reviewKey:'payment:'+row.id,reviewLabel:reviewLabels.payments}));
  const commercialRows = commercial.filter(row=>!blocks.some(block=>block.customer_product_id===row.id && block.resolution==='terms'))
    .map(row=>({...row,product_name:row.name,type_name:'Mensalidade',amount_cents:row.monthly_cents,
      due_date:row.due_day ? billingDueDate(ctx.period,row.due_day) : null,state:'blocked',reason:'Condições comerciais precisam de revisão',
      reviewKey:'terms:'+row.id,reviewLabel:reviewLabels.terms}));
  const reviewRows = [...blocks,...unmatched,...commercialRows];
  const groups = [
    ['ready',confirm?'Para emitir':'A conferir',plan.ready,
      confirm?'Emita uma cobrança por vez ou confirme o lote completo.':'Cobranças preparadas para conferência no Asaas.',
      confirm?'Nenhum boleto elegível para emissão.':'Nenhuma cobrança preparada para conferência.'],
    ['issued','Já têm boleto',issued,'Boletos em aberto, vencidos ou pagos ficam fora do lote.',
      'Nenhum boleto identificado para esta competência.'],
    ['blocked','Em revisão',reviewRows,'Confira os motivos e resolva as pendências antes de emitir.',
      'Nenhuma cobrança precisa de revisão.'],
  ];
  const first = groups.find(([key])=>key===filter)?.[0] ?? groups.find(([, ,rows])=>rows.length)?.[0] ?? 'ready';
  const result = batch ? closingBatchPanel(batch,ctx.demo) : hasActiveBatch ? notice('Já existe um lote desta conta em andamento.') : '';
  const canConfirm = confirm && plan.ready.length && !hasActiveBatch;
  const confirmLabel = ctx.demo?'Confirmar lote de teste':'Confirmar lote de fechamento';
  const review = available ? `<form method="post" action="${path}" data-batch-form>${input('action','review')}${button(
    confirm?'Simular novamente':'Simular fechamento',!canConfirm)}</form>` : '';
  const size = plan.ready.length===1 ? '1 boleto' : `${plan.ready.length} boletos`;
  const summary = `<section class="app-panel closing-summary" aria-labelledby="closing-summary-title">
    <div class="closing-summary-copy">
      <span class="closing-summary-icon">${icon(confirm?'check':'wallet')}</span>
      <div><h2 id="closing-summary-title">${confirm?'Prévia do lote':'Conferência do mês'}</h2>
        <p>${confirm ? `${size} ${plan.ready.length===1?'elegível':'elegíveis'} para emissão` : available
          ? 'Simule para consultar o Asaas e identificar os boletos que já existem.'
          : 'Configure a conta do Asaas para simular o fechamento.'}</p></div>
    </div>
    <dl class="closing-summary-values">
      <div class="closing-summary-value"><dt>${confirm?'Total a emitir':'Estimativa do lote'}</dt><dd>${cash(total)}</dd></div>
      <div class="closing-summary-value"><dt>Já têm boleto</dt><dd>${cash(existingTotal)}</dd></div>
    </dl>
    ${review || canConfirm ? `<div class="closing-actions">${review}${canConfirm
      ? `<button type="button" class="app-button app-primary" data-closing-confirm>Revisar e confirmar lote${icon('arrow')}</button>` : ''}</div>` : ''}
  </section>`;
  const dialog = canConfirm ? `<dialog class="review-dialog closing-confirm" data-closing-confirm-dialog aria-labelledby="closing-confirm-title" aria-describedby="closing-confirm-description">
    <header><div><h2 id="closing-confirm-title">${confirmLabel}</h2><p>${e(month(ctx.period))}</p></div></header>
    <div class="review-dialog-body">
      <dl class="closing-confirm-totals"><div><dt>Boletos no lote</dt><dd>${plan.ready.length}</dd></div><div><dt>Total do lote</dt><dd>${cash(total)}</dd></div></dl>
      <p id="closing-confirm-description">A emissão roda em segundo plano, com uma nova consulta ao Asaas antes de cada boleto.</p>
      <form method="post" action="${path}" class="form-actions" data-batch-form>
        ${input('action','issue')}${input('signature',plan.signature)}
        <button class="app-button" type="button" data-closing-cancel autofocus>Voltar à prévia</button>${button(confirmLabel,true)}
      </form>
    </div></dialog>` : '';
  const individualDialog = canConfirm ? `<dialog class="review-dialog closing-confirm" data-closing-single-dialog
    aria-labelledby="closing-single-title" aria-describedby="closing-single-note">
    <header><div><h2 id="closing-single-title">Emitir boleto individual</h2><p data-closing-field="customer"></p></div></header>
    <div class="review-dialog-body">
      <dl class="closing-confirm-totals closing-single-totals">${[
        ['Valor','amount'],['Vencimento','due'],['Produto','product'],['Tipo de boleto','type'],['Descrição no Asaas','description'],
      ].map(([label,field])=>`<div><dt>${label}</dt><dd data-closing-field="${field}"></dd></div>`).join('')}</dl>
      <p id="closing-single-note">${ctx.demo ? 'Emissão de teste com dados fictícios.' : 'O ÁtomosHub confere esta cobrança no Asaas antes de emitir.'}</p>
      <div class="app-notice is-error" role="alert" data-closing-single-error hidden></div>
      <form method="post" action="${path}" class="form-actions" data-closing-single-form>
        ${input('action','issue-single')}${input('receivable','')}${input('signature','')}
        <button class="app-button" type="button" data-closing-cancel autofocus>Voltar à prévia</button>
        ${button(ctx.demo?'Emitir boleto de teste':'Confirmar emissão',true)}
      </form>
    </div></dialog>` : '';
  const workspace = `<section class="app-panel closing-workspace" data-closing-workspace aria-label="Cobranças da competência">
    <div class="closing-toolbar">
      <div class="filter-group clients-filters closing-tabs" role="tablist" aria-label="Situação das cobranças">
        ${groups.map(([key,label,rows])=>`<button type="button" role="tab" id="closing-tab-${key}" aria-controls="closing-${key}"
          aria-selected="${key===first}" tabindex="${key===first?'0':'-1'}">${label}<span class="client-filter-count">${rows.length}</span></button>`).join('')}
      </div>
      <label class="search-field closing-search">${icon('search')}<input type="search" placeholder="Buscar cliente" aria-label="Buscar cliente na lista" data-closing-search></label>
    </div>
    ${groups.map(([key,,rows,description,empty])=>`<div id="closing-${key}" role="tabpanel" aria-labelledby="closing-tab-${key}" tabindex="0"${key===first?'':' hidden'}>
      <p class="closing-tab-detail">${description}</p>
      ${rows.length ? `${closingTable(rows,confirm,ctx.period,canConfirm && key==='ready' ? row=>individualClosingSignature(ctx.period,account,row) : null)}<p class="app-empty" data-closing-no-match role="status" hidden>Nenhum cliente encontrado nesta lista.</p>` : blank(empty)}
    </div>`).join('')}
  </section>`;
  const body = `${editor?'':notice(error,true)}${saved?notice('Alterações salvas. O fechamento foi atualizado.'):''}${result}${summary}
    ${confirm && message ? `<p class="closing-simulation" role="status">${icon('check')}${e(message)}</p>` : ''}
    ${plan.missingTerms ? `<div class="app-inline-alert">${icon('alert')}<span>${plan.missingTerms===1 ? '1 produto ativo ainda precisa de revisão comercial.' : plan.missingTerms+' produtos ativos ainda precisam de revisão comercial.'}</span>${link(closingReviewPath,'Ver pendências')}</div>` : ''}
    ${workspace}${editor?closingResolution(editor,ctx.period,error,ctx.demo):''}${dialog}${individualDialog}`;
  return shell({...ctx,section:'closing',title:'Fechamento financeiro',description:'Confira os boletos do mês e prepare a emissão em lote.',
    actions:`<span class="period-tag">${icon('calendar')}${e(month(ctx.period))}</span>`,body});
}

function financePath(period,view,params={}) {
  return '/financeiro?'+new URLSearchParams({...(period?{mes:period}:{}),visao:view,...params});
}

function financeTable(headers,rows,extra='') {
  return `<div class="table-wrap finance-table"><table class="app-table client-table ${extra}"><thead><tr>${
    headers.map(label=>`<th scope="col">${label}</th>`).join('')
  }</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function financeMetrics(items) {
  return `<div class="metrics finance-metrics">${items.map(([title,value,detail,symbol,tone=''])=>
    `<article class="metric ${tone}"><div class="metric-label"><span>${title}</span><i>${icon(symbol)}</i></div>
      <strong>${cash(value)}</strong><p>${detail}</p></article>`).join('')}</div>`;
}

function cashFlowPanel(flow,center) {
  const {monthly,totals}=flow;
  const chartRows=flow.dates.filter(row=>row.receipts || row.expenses).map(row=>{
    const input=row.received+row.incoming;
    const output=row.paid+row.outgoing;
    const split=(actual,forecast)=>`<div><strong>${cash(actual+forecast)}</strong>${forecast ? `<small>${cash(forecast)} previstos</small>` : ''}</div>`;
    const balance=value=>`<strong class="${value<0?'finance-negative':''}">${cash(value)}</strong>`;
    const query=new URLSearchParams({data:row.date,...(center?{centro:center.id}:{})});
    return `<tr><td><button class="app-link cash-day-trigger" type="button" aria-haspopup="dialog"
      aria-controls="cash-day-dialog" data-cash-day-url="/financeiro/fluxo-diario?${e(query)}">${day(row.date)}${icon('chevron')}</button></td>
      <td data-label="Entradas">${split(row.received,row.incoming)}</td>
      <td data-label="Saídas">${split(row.paid,row.outgoing)}</td><td data-label="Resultado do dia">${balance(input-output)}</td>
      <td data-label="Acumulado do mês">${balance(row.accumulated)}</td></tr>`;
  }).join('');
  const info=[
    totals.carried ? `${cash(totals.carried)} de despesas vencidas foram projetadas para hoje.` : '',
    totals.overdueReceipts ? `${cash(totals.overdueReceipts)} em cobranças vencidas estão fora das entradas previstas.` : '',
    totals.confirmationWithoutDate ? `${cash(totals.confirmationWithoutDate)} em recebimentos confirmados aguardam uma data de crédito atualizada.` : '',
  ].filter(Boolean);
  return financeMetrics([
    ['Entradas do mês',monthly.received+monthly.incoming,`${cash(monthly.incoming)} previstos`,'check','metric-green'],
    ['Saídas do mês',monthly.paid+monthly.outgoing,`${cash(monthly.outgoing)} previstas`,'wallet'],
    ['Contas vencidas no mês',totals.overdue,'Despesas em aberto','alert','metric-amber'],
    ['Resultado do mês',flow.net,'Entradas menos saídas','file',flow.net<0?'metric-amber':'metric-total'],
  ])+panel('Fluxo diário','Acumulado das movimentações do mês.',`${info.length ? `<div class="finance-notes">${info.map(text=>`<p>${e(text)}</p>`).join('')}</div>` : ''}
  ${chartRows ? financeTable(['Dia','Entradas','Saídas','Resultado do dia','Acumulado do mês'],chartRows) : blank('Sem movimentações para este mês.')}`,
  `<span class="period-tag">Resultado realizado ${cash(monthly.received-monthly.paid)}</span>`)+
  (chartRows ? cashDayDialog() : '');
}

function cashDayDialog() {
  return `<link rel="stylesheet" href="/cash-day.css">
    <dialog class="review-dialog daily-charge-dialog cash-day-dialog" id="cash-day-dialog" aria-labelledby="cash-day-title" aria-describedby="cash-day-date">
      <header><div><h2 id="cash-day-title">Movimentações do dia</h2><p id="cash-day-date"></p></div>
        <form method="dialog"><button class="icon-button review-close" type="submit" aria-label="Fechar modal" autofocus>×</button></form></header>
      <div class="review-dialog-body">
        <div data-cash-day-content aria-busy="false"></div>
        <p class="app-notice is-error" role="alert" data-cash-day-error hidden>Não foi possível carregar as movimentações deste dia.</p>
        <button class="app-button" type="button" data-cash-day-retry hidden>Tentar novamente</button>
      </div>
    </dialog><script type="module" src="/cash-day.js?v=3"></script>`;
}

export function cashDayDetails({day:date,entries,exits}) {
  const {received,incoming,paid,outgoing,net}=date;
  const period=date.date.slice(0,7);
  const metrics=`<dl class="cash-day-totals">${[
    ['Entradas',received+incoming],['Saídas',paid+outgoing],['Saldo do dia',net],
  ].map(([title,value])=>`<div><dt>${title}</dt><dd class="${value<0?'finance-negative':''}">${cash(value)}</dd></div>`).join('')}</dl>`;
  const sections=[
    ['Entradas',entries,received,incoming,'Nenhuma entrada neste dia.'],
    ['Saídas',exits,paid,outgoing,'Nenhuma saída neste dia.'],
  ];
  return metrics+sections.map(([title,items,actual,forecast,empty])=>`<section class="cash-day-section">
    <header><h3>${title}</h3><p>${cash(actual)} realizados · ${cash(forecast)} previstos</p></header>
    ${items.length ? `<ul>${items.map(({row,kind,amount,carried})=>{
      const entry=kind==='received' || kind==='incoming';
      const name=entry ? row.customer_name || 'Cliente a identificar' : row.description;
      const href=entry ? row.external_id && '/cobrancas/'+url(row.external_id) : '/financeiro/despesas/'+url(row.id)+'?visao=pagar&mes='+period;
      const detail=entry ? row.description : [row.supplier,row.center].filter(Boolean).join(' · ');
      const label=carried ? 'Vencida projetada' : {received:'Recebido',incoming:'Prevista',paid:'Pago',outgoing:'Prevista'}[kind];
      return `<li><div><strong>${href ? `<a class="app-link" href="${e(href)}">${e(name)}</a>` : e(name)}</strong>
        <small>${e([detail,'Vencimento '+day(row.due_date)].filter(Boolean).join(' · '))}</small></div>
        <div><strong>${cash(amount)}</strong>${pill(label,carried?'warn':kind==='received'||kind==='paid'?'good':'neutral')}</div></li>`;
    }).join('')}</ul>` : blank(empty)}
  </section>`).join('');
}

function ledgerAction(id,label,primary=false) {
  return `<button class="app-button${primary?' app-primary':''}" type="button" data-ledger-open="${id}" aria-haspopup="dialog" aria-controls="${id}">${label}</button>`;
}

function ledgerDialog(id,title,description,content,error) {
  return `<dialog class="review-dialog ledger-dialog" id="${id}" data-ledger-dialog${error?' data-ledger-reopen':''}
    aria-labelledby="${id}-title" aria-describedby="${id}-caption">
    <header><div><h2 id="${id}-title">${title}</h2><p id="${id}-caption">${description}</p></div>
      <button class="icon-button review-close" type="button" data-ledger-close aria-label="Fechar janela"><span aria-hidden="true">×</span></button></header>
    <div class="review-dialog-body">${notice(error,true)}${content}</div>
  </dialog>`;
}

function expenseForm(ctx,centers,form,error,detail,selectedCenter) {
  const defaults=detail ? {...detail,center:detail.product_id?'produto-'+detail.product_id:detail.center_id,
    amount:fieldValue(detail.amount_cents),due:detail.due_date} : {center:selectedCenter?.id};
  const current=key=>form?.get(key) ?? defaults[key] ?? '';
  return ledgerDialog('expense-dialog',detail?'Editar despesa':'Nova despesa','Dados do lançamento em Contas a pagar.',`
    <form method="post" action="${e(detail?'/financeiro/despesas/'+url(detail.id)+'?mes='+url(ctx.period):financePath(ctx.period,'pagar',selectedCenter?{centro:selectedCenter.id}:{}))}" class="app-form ledger-form">
      ${input('action',detail?'edit':'new')}${detail ? input('id',detail.id) : ''}
      <fieldset class="ledger-fieldset"><legend>Dados da despesa</legend><div class="ledger-fields">
        ${formLine('Descrição','description',current('description'),'required maxlength="240"')}
        ${formLine('Valor (R$)','amount',current('amount'),'required inputmode="decimal" maxlength="11" placeholder="0,00"')}
        ${formLine('Fornecedor','supplier',current('supplier'),'required maxlength="160"')}
      </div></fieldset>
      <fieldset class="ledger-fieldset"><legend>Vencimento e competência</legend><div class="ledger-fields ledger-fields-even">
        ${formLine('Vencimento','due',current('due'),'required type="date"')}
        ${formLine('Competência','competence',current('competence') || ctx.period,'required type="month"')}
      </div></fieldset>
      <fieldset class="ledger-fieldset"><legend>Classificação</legend><div class="ledger-fields ledger-fields-even">
        ${formLine('Categoria de custo','category',current('category'),'required maxlength="100" placeholder="Ex. Infraestrutura"')}
        <fieldset><legend>Centro de custo</legend><div class="choices">${centers.map(center=>choice('center',center.id,center.name,current('center')===center.id)).join('')}</div></fieldset>
      </div></fieldset>
      <div class="form-actions"><button class="app-button" type="button" data-ledger-close>Cancelar</button>${button(detail?'Salvar alterações':'Salvar despesa',true)}</div>
    </form>`,error);
}

function liquidateButton(expense) {
  return `<button type="button" class="app-button" aria-haspopup="dialog" aria-controls="liquidate-dialog"
    aria-label="Liquidar ${e(expense.description)}" data-liquidate="${e(expense.id)}"
    data-expense-label="${e(expense.description+' · '+expense.supplier+' · '+cash(expense.amount_cents))}">Liquidar</button>`;
}

function liquidationDialog(path,expense,form,error) {
  const failed=form?.get('action')==='paid';
  const value=key=>failed ? form.get(key) ?? '' : '';
  const caption=expense ? e(expense.description+' · '+expense.supplier+' · '+cash(expense.amount_cents)) : 'Registre um pagamento efetuado.';
  return ledgerDialog('liquidate-dialog','Liquidar despesa',caption,`
    <form class="app-form ledger-form" method="post" action="${e(path)}">
      <p class="finance-footnote liquidation-help">Informe os dados do pagamento já efetuado.</p>
      ${input('action','paid')}${input('id',expense?.id ?? '')}
      <div class="ledger-fields ledger-fields-even">
        ${formLine('Data do pagamento','paid',value('paid') || today(),'type="date" required max="'+today()+'"')}
        ${formLine('Conta de pagamento','payment_account',value('payment_account'),'required maxlength="120" placeholder="Ex. Asaas ou conta bancária"')}
      </div>
      <label>Observação operacional (opcional)<textarea name="observation" rows="3" maxlength="500">${e(value('observation'))}</textarea></label>
      <div class="form-actions"><button type="button" class="app-button" data-ledger-close>Cancelar</button>${button('Confirmar liquidação',true)}</div>
    </form>`,failed ? error : null)+`<link rel="stylesheet" href="/payable-payment.css"><script type="module" src="/payable-payment.js"></script>`;
}

function payablePanel(ctx,data) {
  const {flow,centers,center,filter,detail,form,error,files,query=''}=data;
  const date=today();
  const path=financePath(ctx.period,'pagar');
  if (detail) {
    const href='/financeiro/despesas/'+url(detail.id);
    const detailAction=href+'?mes='+url(ctx.period);
    const paid=detail.paid_date;
    const line=(label,value)=>`<div><dt>${label}</dt><dd>${e(value)}</dd></div>`;
    const payment=paid ? `<div class="panel-form finance-pay-form"><form class="app-form" method="post" action="${detailAction}">${input('action','reopen')}${input('id',detail.id)}
      ${button('Reabrir conta')}</form></div>` : '';
    return panel(e(detail.description),e(detail.supplier),`<dl class="customer-finance-facts finance-facts">
        ${line('Valor',cash(detail.amount_cents))}${line('Centro de custo',detail.center)}${line('Categoria',detail.category)}
        ${line('Competência',month(detail.competence))}${line('Vencimento',day(detail.due_date))}${line('Pagamento',paid?day(paid):'Em aberto')}
        ${paid && detail.payment_account?line('Conta de pagamento',detail.payment_account):''}
      </dl>${paid && detail.observation?`<div class="panel-form"><dl class="customer-data payable-observation">${line('Observação operacional',detail.observation)}</dl></div><link rel="stylesheet" href="/payable-payment.css">`:''}
      ${payment}`,`<div class="ledger-actions">${actionLink(path,'Voltar às contas')}${paid?'':ledgerAction('expense-dialog','Editar despesa')+liquidateButton(detail)}</div>`)+
      (paid ? '' : expenseForm(ctx,centers,form,form?.get('action')==='edit' ? error : null,detail)+liquidationDialog(detailAction,detail,form,error))+
      panel('Comprovantes e arquivos','Até 10 arquivos por envio, somando até 12 MB.',`
        ${files.length ? `<ul class="finance-files">${files.map(file=>`<li>${link(href+'/'+url(file.id),file.name)}</li>`).join('')}</ul>` : blank('Nenhum arquivo anexado.')}
        <form class="app-form panel-form" action="${href}/anexos?mes=${url(ctx.period)}" method="post" enctype="multipart/form-data">
          <label>Selecionar arquivos<input type="file" name="files" multiple required></label>
          <div class="form-actions">${button('Anexar arquivos',true)}</div>
        </form>`);
  }
  const overdue=row=>!row.paid_date && row.due_date<date;
  const normalize=value=>value.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
  const needle=normalize(query || '');
  const matching=flow.rows.filter(row=>!needle || normalize([row.description,row.supplier,row.center,row.category].join(' ')).includes(needle));
  const rows=matching.filter(row=>filter==='vencidas' ? overdue(row) : filter==='abertas' ? !row.paid_date && !overdue(row) : filter==='pagas' ? row.paid_date : true);
  const entries=rows.map(row=>`<tr><td><a class="app-link" href="/financeiro/despesas/${url(row.id)}?mes=${url(ctx.period)}">${e(row.description)}</a><small>${e(row.supplier)}</small></td>
    <td data-label="Centro de custo"><div>${e(row.center)}<small>${e(row.category)}</small></div></td>
    <td data-label="Vencimento">${day(row.due_date)}</td><td data-label="Valor"><strong>${cash(row.amount_cents)}</strong></td>
    <td data-label="Situação">${row.paid_date ? pill('Paga','good') : `<div class="ledger-actions">
      ${overdue(row) ? pill('Vencida','danger') : pill(row.due_date===date?'Vence hoje':'A vencer','warn')}${liquidateButton(row)}</div>`}</td></tr>`).join('');
  const searchParams={...(center?{centro:center.id}:{}),...(query?{q:query}:{})};
  const paymentExpense=data.paymentExpense?.paid_date ? null : data.paymentExpense;
  const paymentAction=financePath(ctx.period,'pagar',{...searchParams,...(filter?{f:filter}:{})});
  const filters=`<nav class="filter-group finance-filters" aria-label="Situação das despesas">${[['','Todas'],['abertas','A vencer'],['vencidas','Vencidas'],['pagas','Pagas']].map(([key,label])=>
    `<a href="${e(financePath(ctx.period,'pagar',{...searchParams,...(key?{f:key}:{})}))}"${filter===key?' aria-current="page"':''}>${label}</a>`).join('')}</nav>`;
  const tools=`<div class="ledger-toolbar"><form class="app-search" method="get" action="/financeiro">
    ${input('mes',ctx.period)}${input('visao','pagar')}${filter?input('f',filter):''}${center?input('centro',center.id):''}
    <label class="search-field">${icon('search')}<input type="search" name="q" value="${e(query)}" placeholder="Buscar lançamentos" aria-label="Buscar por descrição, fornecedor, categoria ou centro de custo" maxlength="120"></label>
    ${button('Buscar')}${query?actionLink(financePath(ctx.period,'pagar',{...(filter?{f:filter}:{}),...(center?{centro:center.id}:{})}),'Limpar'):''}
  </form>${filters}</div>`;
  const total=rows.reduce((sum,row)=>sum+row.amount_cents,0);
  const listing=entries ? financeTable(['Despesa','Centro de custo','Vencimento','Valor','Situação'],entries)+
    `<div class="ledger-footer"><span>${rows.length} ${rows.length===1?'lançamento':'lançamentos'}</span><span>Total da lista <strong>${cash(total)}</strong></span></div>`
    : `<div class="ledger-empty">${icon('file')}<strong>${query?'Nenhum lançamento encontrado':'Nenhuma despesa nesta seleção'}</strong>
      <p>${query || filter ? 'Confira a busca ou os filtros.' : 'Registre uma despesa para acompanhar o vencimento e a baixa.'}</p></div>`;
  return financeMetrics([
    ['A vencer',flow.totals.due,'Em aberto no mês','calendar'],
    ['Vencidas no mês',flow.totals.overdue,'Ainda pendentes','alert','metric-amber'],
    ['Vencidas anteriores',flow.totals.overdueBefore,'Pendências de outros meses','file'],
    ['Pagas no mês',flow.monthly.paid,'Pela data do pagamento','check','metric-green'],
  ])+panel('Lançamentos',e(month(ctx.period)),tools+listing,`<div class="ledger-actions">${ledgerAction('center-dialog','Novo centro de custo')}${ledgerAction('expense-dialog','Nova despesa',true)}</div>`)+
  expenseForm(ctx,centers,form,form?.get('action')==='new' ? error : null,null,center)+
  (paymentExpense || rows.some(row=>!row.paid_date) ? liquidationDialog(paymentAction,paymentExpense,form,paymentExpense?error:null) : '')+
  ledgerDialog('center-dialog','Novo centro de custo','Use centros de custo para acompanhar despesas na DRE.',`
    <form class="app-form ledger-form" method="post" action="${path}">${input('action','center')}
      ${formLine('Nome do centro de custo','name',form?.get('name') || '','required maxlength="100"')}
      <div class="form-actions"><button class="app-button" type="button" data-ledger-close>Cancelar</button>${button('Criar centro',true)}</div>
    </form>`,form?.get('action')==='center' ? error : null);
}

function productComparison(ctx,{comparison,months},range,periodOptions) {
  if (!comparison.length) return '';
  const percent=new Intl.NumberFormat('pt-BR',{style:'percent',maximumFractionDigits:1});
  const shortMonth=new Intl.DateTimeFormat('pt-BR',{month:'short',year:'2-digit',timeZone:'America/Recife'});
  const monthLabel=key=>shortMonth.formatToParts(new Date(key+'-15T12:00:00Z'))
    .filter(part=>part.type==='month' || part.type==='year').map(part=>part.value.replace('.','')).join('/');
  const header=(name,kind='',selected=false)=>`<th scope="col" ${selected?'aria-sort="descending"':''}><button type="button" data-compare-sort class="${kind}">${name}<span aria-hidden="true"></span></button></th>`;
  const value=(amount,label=cash(amount),className='')=>`<td data-sort="${amount ?? ''}" class="${className}">${label}</td>`;
  const amount=(cents,kind)=>value(cents,cash(cents),kind);
  const monthly=values=>values.map(m=>amount(m.revenue,'comparison-income')+amount(m.expenses,'comparison-expense')).join('');
  const totals=(item,ticket=null)=>{
    const result=item.revenue-item.expenses;
    const rate=item.revenue>0 ? item.expenses/item.revenue : null;
    return amount(item.revenue,'comparison-income')+amount(item.expenses,'comparison-expense')+
      amount(result,result<0?'finance-negative':'comparison-income')+value(ticket)+
      value(rate,rate==null?'—':percent.format(rate),rate>1?'finance-negative':'');
  };
  const summary={revenue:0,expenses:0,months:months.map(()=>({revenue:0,expenses:0}))};
  const charges=new Set();
  for (const item of comparison) {
    summary.revenue+=item.revenue;
    summary.expenses+=item.expenses;
    for (const charge of item.charges) charges.add(charge);
    months.forEach(([key],index)=>{
      summary.months[index].revenue+=item.months.get(key).revenue;
      summary.months[index].expenses+=item.months.get(key).expenses;
    });
  }
  const emptyCell='<td></td>';
  const columnCount=6+months.length*2;
  const rows=[...comparison].sort((a,b)=>(b.revenue-b.expenses)-(a.revenue-a.expenses) || a.name.localeCompare(b.name,'pt-BR')).map((item,index)=>{
    const ticket=item.charges.size ? item.revenue/item.charges.size : null;
    const detail=financePath(ctx.period,'dre',{comparar:range,centro:item.id});
    const disclosureId=`comparison-detail-${index}`;
    const detailRows=[`<tr id="${disclosureId}" class="comparison-section" data-comparison-detail hidden>
      <th scope="row" class="comparison-name">DRE consolidada</th><td colspan="${columnCount-1}">${link(detail,'Ver DRE completa')}</td></tr>`,
      `<tr data-comparison-detail hidden><th scope="row" class="comparison-name">Receitas operacionais</th>
      ${amount(item.revenue,'comparison-income')}${emptyCell.repeat(4)}
      ${months.map(([key])=>amount(item.months.get(key).revenue,'comparison-income')+emptyCell).join('')}</tr>`,
      ...[...item.categories.values()].sort((a,b)=>b.total-a.total || a.name.localeCompare(b.name,'pt-BR')).map(category=>
        `<tr data-comparison-detail hidden><th scope="row" class="comparison-name">${e(category.name)}</th>
        ${emptyCell}${amount(category.total,'comparison-expense')}${emptyCell.repeat(2)}
        ${value(item.revenue ? category.total/item.revenue : null,item.revenue ? percent.format(category.total/item.revenue) : '—')}
        ${months.map(([key])=>emptyCell+amount(category.months.get(key) ?? 0,'comparison-expense')).join('')}</tr>`)];
    return `<tbody data-comparison-group><tr><th scope="row" class="comparison-name">
      <button type="button" class="comparison-toggle" data-comparison-toggle aria-expanded="false"
        aria-controls="${detailRows.map((_,i)=>i===0?disclosureId:`${disclosureId}-${i}`).join(' ')}">${icon('chevron')}<span>${e(item.name)}
        ${item.product_id?'':'<small>Centro de custo</small>'}</span></button></th>
      ${totals(item,ticket)}${monthly([...item.months.values()])}</tr>
      ${detailRows.map((row,i)=>i===0?row:row.replace('<tr ',`<tr id="${disclosureId}-${i}" `)).join('')}</tbody>`;
  }).join('');
  return panel('Desempenho por produto','Totais do período e evolução mês a mês por competência.',
    `<p class="comparison-hint">Abra um produto ou centro para ver a DRE por categoria. Clique nos cabeçalhos para ordenar.</p>
    <div class="comparison-scroll" tabindex="0" role="region" aria-label="Tabela de desempenho por produto">
      <table class="app-table comparison-table" data-product-comparison aria-label="Desempenho por produto">
        <colgroup span="1"></colgroup><colgroup span="5"></colgroup>${months.map(()=>'<colgroup span="2"></colgroup>').join('')}
        <thead><tr><th class="comparison-name" rowspan="2" scope="col">Produto ou centro</th><th colspan="5" scope="colgroup">Total do período</th>
          ${months.map(([key])=>`<th class="comparison-month" colspan="2" scope="colgroup">${e(monthLabel(key))}</th>`).join('')}</tr>
        <tr>${header('Receita','comparison-income')}${header('Despesas','comparison-expense')}${header('Resultado','',true)}${header('Ticket médio')}${header('Custo / receita')}
          ${months.map(()=>header('Receita','comparison-income')+header('Despesas','comparison-expense')).join('')}</tr></thead>
        <tbody class="comparison-summary"><tr><th scope="row" class="comparison-name">Total de todos os centros</th>
          ${totals(summary,charges.size ? summary.revenue/charges.size : null)}${monthly(summary.months)}</tr></tbody>
        ${rows}
      </table>
    </div>`,periodOptions);
}

function statementPanel(ctx,{statement,range,center}) {
  const {current,categories,months,unclassified}=statement;
  const formatPercent=new Intl.NumberFormat('pt-BR',{style:'percent',maximumFractionDigits:1});
  const percent=value=>current.revenue>0 ? formatPercent.format(value/current.revenue) : '—';
  const max=Math.max(1,...months.flatMap(([,item])=>[item.revenue,item.expenses]));
  const compare=months.map(([date,item])=>{
    const bars=['revenue','expenses'].map(key=>`<span class="finance-trend-track"><i class="trend-${key}" data-trend="${item[key]/max*100}"></i></span>`).join('');
    return `<tr><td><strong>${e(month(date))}</strong></td><td data-label="Comparativo" class="finance-trend-cell"><div class="finance-trend" aria-hidden="true">${bars}</div></td>
      <td data-label="Receita">${cash(item.revenue)}</td><td data-label="Despesas">${cash(item.expenses)}</td>
      <td data-label="Resultado"><strong class="${item.revenue<item.expenses?'finance-negative':''}">${cash(item.revenue-item.expenses)}</strong></td></tr>`;
  }).join('');
  const breakdown=categories.map(category=>`<details class="app-details finance-breakdown">
    <summary><span>${e(category.name)}</span><strong>${cash(category.total)}<small>${percent(category.total)} da receita</small></strong></summary>
    <ul>${category.rows.map(row=>`<li><div><a class="app-link" href="/financeiro/despesas/${url(row.id)}?mes=${url(ctx.period)}">${e(row.description)}</a>
      <small>${e(row.center)} · ${e(row.supplier)}</small></div><span><strong>${cash(row.amount_cents)}</strong><small>${percent(row.amount_cents)} da receita</small></span></li>`).join('')}</ul>
  </details>`).join('');
  const centerQuery=center?{centro:center.id}:{};
  const ranges=`<nav class="filter-group finance-filters" aria-label="Período do comparativo">${[3,6,12].map(n=>
    `<a href="${e(financePath(ctx.period,'dre',{...centerQuery,comparar:n}))}"${n===range?' aria-current="page"':''}>${n} meses</a>`).join('')}</nav>`;
  const result=current.revenue-current.expenses;
  return financeMetrics([
    ['Receita',current.revenue,'Cobranças por competência','check','metric-green'],
    ['Despesas',current.expenses,`${percent(current.expenses)} da receita`,'wallet'],
    ['Resultado',result,'Receita menos despesas','file',result<0?'metric-amber':'metric-total'],
  ])+productComparison(ctx,statement,range,center?'':ranges)+panel('Comparativo mensal','Receita, despesas e resultado por competência.',
    `<div class="finance-trend-legend"><span><i class="trend-revenue"></i>Receita</span><span><i class="trend-expenses"></i>Despesas</span></div>`+
    financeTable(['Mês','Comparativo','Receita','Despesas','Resultado'],compare),center?ranges:'')+
    panel('Despesas por categoria','Participação de cada categoria sobre a receita do mês.',
      breakdown || blank('Nenhuma despesa lançada nesta competência.'))+
    `<p class="finance-footnote">A receita usa a competência vinculada à cobrança. ${unclassified ?
      e(cash(unclassified))+' a conciliar foram considerados pelo mês de vencimento.' : ''}</p>`;
}

function financeReceipts(ctx,flow,canRefresh) {
  const entries=flow.receipts.map(row=>{
    const name=e(row.customer_name || 'Cliente a identificar');
    const customer=row.customer_id ? `<a class="app-link" href="/clientes/${url(row.customer_id)}">${name}</a>` : name;
    const state=row.status==='PENDING' && row.due_date<today() ? 'OVERDUE' : row.status;
    const settlement=row.credited_on || row.estimated_on || row.paid_date;
    const note=row.note_key && fiscalPreviewButton({
      access_key:row.note_key,number:row.note_number,customer_name:row.customer_name || 'Cliente a identificar',
      competence:row.note_competence,amount_cents:row.note_amount_cents,has_pdf:row.note_has_pdf,
    },`NFS-e ${row.note_number}`,'file');
    return `<tr><td><strong>${customer}</strong></td><td data-label="Vencimento">${day(row.due_date)}</td>
      <td data-label="Crédito ou pagamento">${day(settlement)}</td><td data-label="Valor">${cash(row.status==='RECEIVED_IN_CASH' ? row.amount_cents : row.net_cents ?? row.amount_cents)}</td>
      <td data-label="Situação">${note ? `<span class="receipt-fiscal-status">${status(state)}${note}</span>` : status(state)}</td></tr>`;
  }).join('');
  return financeMetrics([
    ['Recebido',flow.monthly.received,'Entradas registradas no mês','check','metric-green'],
    ['Previsto',flow.monthly.incoming,'A vencer ou aguardando crédito','calendar'],
    ['Vencido',flow.totals.overdueReceipts,'Cobranças em atraso no mês','alert','metric-amber'],
  ])+panel('Cobranças do Asaas',e(month(ctx.period)),
    entries ? financeTable(['Cliente','Vencimento','Crédito ou pagamento','Valor','Situação'],entries) : blank('Nenhuma cobrança neste mês.'),
    canRefresh ? `<form method="post" action="${financePath(ctx.period,'receber')}">${input('action','refresh')}${button('Atualizar do Asaas')}</form>` : '')+
    (flow.receipts.some(row=>row.note_key) ? fiscalPreview() : '');
}

export function financePage(ctx,data) {
  const {view,range,centers,center,detail,error,saved,flow}=data;
  const extra={...(view==='dre'?{comparar:range}:{}),...(center?{centro:center.id}:{})};
  const navigation=`<div class="finance-month">
    <a class="icon-button finance-prev" href="${e(financePath(monthOffset(ctx.period,-1),view,extra))}" aria-label="Mês anterior">${icon('chevron')}</a>
    <form class="finance-month-form" method="get" action="/financeiro">${input('visao',view)}
      ${Object.entries(extra).map(([name,value])=>input(name,value)).join('')}
      <label class="visually-hidden" for="finance-month-input">Mês</label><input id="finance-month-input" name="mes" type="month" value="${e(ctx.period)}" required>
      ${button('Ir')}</form>
    <a class="icon-button" href="${e(financePath(monthOffset(ctx.period,1),view,extra))}" aria-label="Próximo mês">${icon('chevron')}</a></div>`;
  const contents=view==='dre'?statementPanel(ctx,data):view==='pagar'?payablePanel(ctx,data)
    :view==='receber'?financeReceipts(ctx,flow,data.canRefresh):cashFlowPanel(flow,center);
  const centerFilters=detail?'':`<nav class="filter-group finance-filters finance-centers" aria-label="Centro de custo">${[{id:'',name:'Todos os centros'},...centers].map(item=>
    `<a href="${e(financePath(ctx.period,view,{...extra,centro:item.id}))}"${(center?.id ?? '')===item.id?' aria-current="page"':''}>${e(item.name)}</a>`).join('')}</nav>`;
  const action=data.form?.get('action');
  const paymentExpense=detail || data.paymentExpense;
  const dialogError=view==='pagar' && (['new','center','edit'].includes(action) ||
    (action==='paid' && paymentExpense && !paymentExpense.paid_date));
  const body=centerFilters+notice(saved?'Alterações salvas.':'')+notice(dialogError?'':error,true)+
    (!detail && !ctx.demo && ['dre','caixa'].includes(view) && (view==='dre'?!data.statement.current.expenses:!flow.rows.length)
      ? `<div class="app-inline-alert">${icon('alert')}<span>Sem despesas lançadas neste recorte.</span>${view!=='pagar'?link(financePath(ctx.period,'pagar'),'Abrir Contas a pagar'):''}</div>` : '')+contents;
  const title=financeViews.find(([key])=>key===view)?.[1] ?? 'Financeiro';
  return shell({...ctx,section:'closing',financeNav:{view,period:ctx.period,range,center},title,actions:navigation,
    description:'Acompanhe as contas, o caixa e o resultado por centro de custo.',body});
}

function fiscalPreviewButton(note,label,iconName) {
  const file=fiscalPath+'/'+url(note.access_key);
  return `<button class="app-button fiscal-preview-open" type="button" hidden aria-haspopup="dialog"
      aria-label="Visualizar NFS-e ${e(note.number)}" data-fiscal-preview data-note-number="${e(note.number)}"
      data-note-client="${e(note.customer_name)}" data-note-file="${file}/${note.has_pdf?'pdf':'xml'}"
      ${note.has_pdf?'data-note-pdf':`data-note-competence="${day(note.competence)}" data-note-value="${cash(note.amount_cents)}"`}>
      ${icon(iconName)} ${e(label)}</button>`;
}

function fiscalDownloads(note, preview) {
  const file=fiscalPath+'/'+url(note.access_key);
  return `<div class="fiscal-downloads">
    ${preview && note.has_pdf ? fiscalPreviewButton(note,'Visualizar','eye') : ''}
    <a class="app-link" href="${file}/xml" aria-label="Baixar XML da NFS-e ${e(note.number)}">XML</a>
    ${note.has_pdf ? `<a class="app-link" href="${file}/pdf" aria-label="Baixar PDF da NFS-e ${e(note.number)}">PDF</a>` : ''}
  </div>`;
}

function fiscalList(rows,withClient=true) {
  if (!rows.length) return blank('Nenhuma nota fiscal encontrada.');
  return `<ul class="fiscal-list">${rows.map(note=>`<li>
    <div class="fiscal-document"><span class="customer-icon">${icon('file')}</span><div>
      <strong>NFS-e ${e(note.number)}</strong>
      ${withClient ? `<a class="app-link" href="/clientes/${url(note.customer_id)}#notas-fiscais">${e(note.customer_name)}</a>` : ''}
      <small>${e(note.description || note.external_id)}</small>
    </div></div>
    <div class="fiscal-fact">
      <div class="fiscal-fact"><small>Competência</small><strong>${day(note.competence)}</strong></div>
      <div class="fiscal-fact"><small>Data de emissão</small><strong><time datetime="${e(note.issued_on)}">${day(note.issued_on)}</time></strong></div>
    </div>
    <div class="fiscal-fact"><small>Valor da nota</small><strong>${cash(note.amount_cents)}</strong></div>
    <div class="fiscal-note-actions">${pill(note.origin==='sefin'?'Autorizada na SEFIN':note.origin==='demo'?'Demonstração':'XML vinculado','good')}${fiscalDownloads(note,withClient)}</div>
  </li>`).join('')}</ul>`;
}

function fiscalPreview() {
  return `<link rel="stylesheet" href="/fiscal-preview.css?v=3">
  <dialog class="review-dialog fiscal-preview" data-fiscal-dialog aria-labelledby="fiscal-preview-title" aria-describedby="fiscal-preview-client">
    <header>
      <div><h2 id="fiscal-preview-title">Visualizar NFS-e</h2><p id="fiscal-preview-client"></p></div>
      <div class="fiscal-preview-tools">
        <a class="app-button" data-fiscal-download>Baixar PDF</a>
        <form method="dialog"><button type="submit" class="app-button review-close" aria-label="Fechar prévia" autofocus>×</button></form>
      </div>
    </header>
    <div class="fiscal-preview-sheet" data-fiscal-sheet>
      <div class="fiscal-preview-status" data-fiscal-status hidden>
        <span class="fiscal-preview-spinner" aria-hidden="true" hidden></span><p role="status" data-fiscal-message></p>
      </div>
      <canvas data-fiscal-page hidden role="img"></canvas>
      <div class="fiscal-preview-summary" data-fiscal-summary hidden>
        <dl><div><dt>Competência</dt><dd data-fiscal-competence></dd></div>
          <div><dt>Valor da nota</dt><dd data-fiscal-value></dd></div></dl>
        <p>Esta nota está vinculada em XML. O PDF ainda não está disponível.</p>
      </div>
    </div>
    <footer class="fiscal-preview-pages" data-fiscal-pages hidden>
      <button type="button" class="app-button" data-fiscal-prev>Anterior</button>
      <span role="status" data-fiscal-count></span>
      <button type="button" class="app-button" data-fiscal-next>Próxima</button>
    </footer>
  </dialog>
  <script type="module" src="/fiscal-preview.js?v=3"></script>`;
}

function customerFiscalPanel(path,{notes,rules,enabled}) {
  const body=`${fiscalList(notes,false)}
    ${rules.length ? `<div class="fiscal-rules"><h3>Emissão automática</h3>
      <p>${enabled ? 'A data do pagamento no Asaas será usada como competência.' : 'A emissão automática aguarda a ativação da integração com a SEFIN.'}</p>
      ${rules.map(rule=>`<details class="app-details"><summary>${e(rule.name)}${rule.plan_name?' · '+e(rule.plan_name):''}
        ${pill(rule.active?'Regra habilitada':'Emissão manual',rule.active?'good':'neutral')}</summary>
        <div class="detail-inner">${editForm(path,'fiscal-rule',input('product',rule.id)+`
          <fieldset><legend>Modo de emissão</legend><div class="choices">${choice('active','0','Manual',!rule.active)}${choice('active','1','Automática',Boolean(rule.active))}</div></fieldset>
          <div class="form-grid">${formLine('Código de serviço nacional','service',rule.service_code || '','inputmode="numeric" maxlength="8" placeholder="Ex. 010501"')}
          ${formLine('Código NBS','nbs',rule.nbs || '','inputmode="numeric" maxlength="13" placeholder="Ex. 111032200"')}</div>`,'Salvar regra')}</div></details>`).join('')}</div>` : ''}`;
  return `<div id="notas-fiscais">${panel('Notas fiscais','Notas vinculadas às cobranças deste cliente.',body)}</div>`;
}

export function fiscalPage(ctx,{rows,query,payment,error,pending,fiscalEnabled,saved,showImport}) {
  const search=`<div class="ledger-toolbar"><form class="app-search" method="get" action="${fiscalPath}">
    <label class="search-field">${icon('search')}<input type="search" name="q" value="${e(query)}" maxlength="120" placeholder="Cliente, número ou cobrança" aria-label="Buscar nota fiscal"></label>
    ${button('Buscar')}${query?link(fiscalPath,'Limpar'):''}</form></div>`;
  const list=panel('Notas registradas',rows.length===1?'1 nota fiscal':rows.length+' notas fiscais',search+fiscalList(rows));
  const tracking=pending.length ? panel('Emissão automática','Acompanhe o processamento dos pagamentos recebidos.',
    `<ul class="fiscal-queue">${pending.map(job=>`<li><div><strong>${e(job.customer_name || job.external_payment_id)}</strong><small>${e(job.detail || job.external_payment_id)}</small></div>
      ${pill(job.state==='review'?'Em revisão':job.state==='sending'?'Em processamento':'Na fila',job.state==='review'?'warn':'neutral')}</li>`).join('')}</ul>`) : '';
  const importing=`<section id="importar" class="app-panel"><details class="app-details"${showImport || payment || error?' open':''}>
    <summary>Vincular nota autorizada</summary><div class="detail-inner">
      <form class="app-form ledger-form fiscal-import" method="post" action="${fiscalPath}" enctype="multipart/form-data">
        ${formLine('ID da cobrança no Asaas','payment',payment,'required maxlength="80" placeholder="pay_..."')}
        <div class="form-grid"><label>XML da NFS-e<input type="file" name="xml" accept=".xml,application/xml,text/xml" required></label>
        <label>PDF da nota (opcional)<input type="file" name="pdf" accept=".pdf,application/pdf"></label></div>
        <div class="form-actions">${button('Vincular nota fiscal',true)}</div>
      </form></div></details></section>`;
  return shell({...ctx,section:'closing',title:'Notas fiscais',description:'Consulte notas vinculadas às cobranças e acompanhe as emissões.',
    financeNav:{view:'notas'},actions:link(fiscalPath+'?importar=1#importar','Vincular nota'),
    body:`<div class="fiscal-page">${notice(error,true)}${notice(saved?'Nota fiscal vinculada à cobrança.':'')}${list}
    ${tracking}${!fiscalEnabled?'<p class="fiscal-config-status"><span class="app-pill neutral">Emissão automática inativa</span> Aguardando a configuração da SEFIN.</p>':''}${importing}</div>
    ${rows.some(note=>note.has_pdf)?fiscalPreview():''}`});
}

function chargeDateRange(key,title,from,to) {
  return `<fieldset data-charge-range><legend id="${key}-legend">${title}</legend>
      ${input(key+'_de',from)}${input(key+'_ate',to)}
      <button type="button" class="charge-range-trigger" data-range-trigger aria-labelledby="${key}-legend ${key}-value" aria-expanded="false" aria-controls="${key}-calendar">
        <span class="charge-range-value" id="${key}-value"><span data-range-start>${from?day(from):'dd/mm/aaaa'}</span>
        <span aria-hidden="true">→</span><span data-range-end>${to?day(to):'dd/mm/aaaa'}</span></span>${icon('calendar')}</button>
${calendarPanel({id:key+'-calendar',label:key+'-legend',range:true})}
    </fieldset>`;
}

function chargesFilterDialog(advanced,query,filter) {
  const {current,error}=advanced;
  const dateRange=(key,title)=>chargeDateRange(key,title,current.get(key+'_de') ?? '',current.get(key+'_ate') ?? '');
  const choices=(name,options)=>options.map(([value,label])=>
    `<label class="check-choice"><input type="checkbox" name="${name}" value="${value}"${current.getAll(name).includes(value)?' checked':''}>${label}</label>`).join('');
  const clear=clearChargeFilters(query);
  return `<div class="charge-filter-popover" id="charge-filter-panel" popover role="dialog" aria-labelledby="charge-filter-title" data-today="${today()}"${error?' data-reopen':''}>
    <header><h2 id="charge-filter-title">Filtros de cobrança</h2><button type="button" class="icon-button" popovertarget="charge-filter-panel"
      popovertargetaction="hide" aria-label="Fechar filtros"><span aria-hidden="true">×</span></button></header>
    ${notice(error,true)}
    <form class="app-form charge-filter-form" action="/cobrancas" method="get">
    ${input('f',filter)}${query?input('q',query):''}
    <div class="charge-filter-grid">
      <div class="charge-filter-dates">${dateRange('vencimento','Período de vencimento')}${dateRange('recebimento','Período de recebimento')}</div>
      <fieldset><legend>Tipos de cobrança</legend><div class="charge-filter-options">${choices('tipo',chargeKinds)}</div></fieldset>
      <fieldset><legend>Situações das cobranças</legend><div class="charge-filter-options charge-filter-statuses">${choices('situacao',chargeSituations)}</div></fieldset>
    </div>
    <div class="form-actions">${actionLink(clear,'Limpar filtros')}${button('Aplicar',true)}</div>
  </form></div>`;
}

const clearChargeFilters=query=>query ? '/cobrancas?'+new URLSearchParams({q:query}) : '/cobrancas';
const fiscalProgress=row=>['pending','sending'].includes(row.fiscal_state) ? pill('Em emissão','warn')
  : row.fiscal_state==='review' ? pill('Em revisão','warn') : '';

function chargeActions(row,path,slip,canIssue,index) {
  const menu='charge-actions-'+index;
  const entry=(href,label,symbol,extra='')=>`<a href="${e(href)}"${extra}>${icon(symbol)}<span>${label}</span></a>`;
  const canEmit=canIssue && canManuallyIssue(row);
  return `<button class="app-button charge-actions-trigger" type="button" popovertarget="${menu}"
    aria-haspopup="dialog" aria-label="Ações para ${e(row.customer_name)}">${icon('more')}<span>Ações</span></button>
    <div class="status-menu charge-actions-menu" id="${menu}" popover role="dialog" aria-label="Ações da cobrança">
      ${entry(path,'Gerenciar cobrança','chevron',' autofocus')}
      ${slip?entry(slip,'Abrir boleto','file',' target="_blank" rel="noopener noreferrer"'):''}
      ${canEmit?entry(path+'?emitir=1#emitir-nota','Emitir NFS-e','file'):''}
    </div>`;
}

const boletoBatchAssets='<link rel="stylesheet" href="/boleto-batch.css"><script type="module" src="/boleto-batch.js"></script>';

export function boletoBatchPage(ctx,{batch,canSend,error}) {
  const {items,confirmed_at:confirmed}=batch;
  const ready=items.filter(item=>item.state==='ready');
  const stateLabels={
    ready:['Pronto para envio','good'],blocked:['Sem destinatário','warn'],pending:['Na fila','neutral'],
    sending:['Enviando','neutral'],sent:[ctx.demo?'Simulado':'Enviado','good'],
    skipped:['Não enviado','warn'],review:['Entrega a conferir','danger'],
  };
  const pending=items.some(item=>['pending','sending'].includes(item.state));
  const sent=items.filter(item=>item.state==='sent').length;
  const excluded=items.filter(item=>['blocked','skipped','review'].includes(item.state)).length;
  const overdue=ready.filter(item=>item.tone==='overdue').length;
  const summary=confirmed
    ? `${sent} ${ctx.demo?'simulados':'enviados'} · ${excluded} com pendências${pending?' · Envio em andamento':''}`
    : `${overdue} ${overdue===1?'cobrança vencida':'cobranças vencidas'} · ${ready.length-overdue} ${ready.length-overdue===1?'lembrete':'lembretes'}${excluded?` · ${excluded} sem destinatário`:''}`;
  const templates=[['overdue','Cobrança vencida'],['reminder','Lembrete de vencimento']].map(([tone,label])=>{
    const copy=boletoCopy[tone];
    return `<details class="app-details boleto-batch-copy"><summary>${label}</summary><div>
      <p><strong>${copy.title}</strong></p><p>Olá, equipe financeira.</p>
      <p>${e(copy.before)}<strong>[cliente]</strong>${e(copy.after)} ${e(copy.instruction)} consulte o PDF anexo ou use o botão <strong>${e(boletoAction)}</strong>.</p>
      <p>Produto · Valor do boleto · Vencimento<br>${e(boletoAction)} · Pix Copia e Cola, quando disponível</p>${copy.footer?`<p>${e(copy.footer)}</p>`:''}
      <p>Grupo Átomos</p></div></details>`;
  }).join('');
  const table=financeTable(['Cliente e destinatário','Vencimento','Valor','Mensagem','Envio'],items.map(item=>
    `<tr><td><a class="app-link" href="/cobrancas/${url(item.external_payment_id)}">${e(item.customer_name)}</a><small>${e(item.recipient || 'E-mail financeiro ausente')}</small></td>
      <td data-label="Vencimento">${day(item.due_date)}</td><td data-label="Valor"><strong>${cash(item.amount_cents)}</strong></td>
      <td data-label="Mensagem">${item.tone==='overdue'?'Cobrança vencida':'Lembrete'}</td>
      <td data-label="Envio"><div>${pill(...stateLabels[item.state])}${item.note?`<small>${e(item.note)}</small>`:''}</div></td></tr>`).join(''));
  const heading=confirmed?'Acompanhar envio de boletos':'Revisar envio de boletos';
  const controls=confirmed
    ? (pending?actionLink('/cobrancas/envios/'+batch.id,'Atualizar andamento'):'')
    : `<div class="boleto-batch-confirm"><span>${canSend?'Um e-mail por boleto, para o contato financeiro cadastrado.':'Envio em lote aguarda a aprovação dos textos.'}</span>
      ${canSend && ready.length?`<form method="post" action="/cobrancas/envios/${batch.id}" data-boleto-confirm>${button(ctx.demo?'Simular envio':'Confirmar envio',true)}</form>`:''}</div>`;
  return shell({...ctx,section:'charges',title:heading,description:'Remetente Grupo Átomos · financeiro@atomoschat.com.br',
    actions:actionLink(batch.list_url,'Voltar às cobranças'),body:boletoBatchAssets+notice(error,true)+
    panel('Boletos selecionados',summary,table+controls)+(confirmed?'':panel('Mensagens do lote','',templates))});
}

const collectionOffset=(offset)=>offset===0?'D0':offset<0?'D−'+Math.abs(offset):'D+'+offset;

function collectionStepFields(offset='') {
  return `<div class="collection-field" data-collection-step>
    <label>Dia relativo ao vencimento<input name="offset" type="number" inputmode="numeric" min="-30" max="90" step="1" value="${e(offset)}"></label>
    <button class="app-button" type="button" data-collection-remove>Remover</button>
  </div>`;
}

export function collectionRulePage(ctx,{rule,counts,customersByProfile,events,log,date,available,saved,error}) {
  const active=Boolean(rule.activeFrom);
  const feedback={
    save:'Etapas atualizadas.',activate:ctx.demo?'Régua ativada na demonstração.':'Régua ativada.',
    pause:'Régua pausada.',
  };
  const phases=[
    ['before','Antes do vencimento',offset=>offset<0],
    ['due','No vencimento',offset=>offset===0],
    ['after','Após o vencimento',offset=>offset>0],
  ];
  const profiles=Object.entries(collectionProfiles).map(([key,profile])=>{
    const steps=rule.steps[key];
    const count=counts[key];
    const titleId='collection-profile-'+key;
    const editor=titleId+'-editor';
    const members=titleId+'-clients';
    const customers=customersByProfile[key];
    return `<article class="app-panel collection-profile collection-${key}" aria-labelledby="${titleId}">
      <header class="collection-profile-head">
        <span class="collection-symbol">${icon(profile.icon)}</span>
        <div><h3 id="${titleId}">${profile.name}</h3><p>${profile.criteria}</p></div>
        <button class="app-button collection-edit" type="button" aria-haspopup="dialog" aria-controls="${editor}" data-collection-dialog="${editor}">Editar <span class="visually-hidden">${profile.name}</span></button>
        <button class="app-link collection-count" type="button" aria-haspopup="dialog" aria-controls="${members}" data-collection-dialog="${members}"
          aria-label="${e('Ver clientes do perfil '+profile.name)}"><strong>${count}</strong> ${count===1?'cliente com boleto em aberto':'clientes com boletos em aberto'}${icon('chevron')}</button>
      </header>
      <div class="collection-phases">${phases.map(([className,label,matches])=>{
        const offsets=steps.filter(matches);
        return `<section class="collection-phase collection-phase-${className}">
          <h4>${label}</h4>
          ${offsets.length?`<ol>${offsets.map(offset=>`<li><strong>${collectionOffset(offset)}</strong>
            <span class="collection-dot" aria-hidden="true"></span><span>${offset>0?'Cobrança':'Lembrete'}</span></li>`).join('')}</ol>`:
            '<p>Sem etapa</p>'}
        </section>`;
      }).join('')}</div>
      <dialog class="review-dialog collection-dialog" id="${editor}" aria-labelledby="${editor}-title">
        <header><div><h2 id="${editor}-title">${profile.name}</h2><p>Editar etapas de e-mail</p></div>
          <form method="dialog"><button class="icon-button" aria-label="Fechar edição">×</button></form></header>
        <form method="post" action="${collectionRulePath}" class="app-form collection-editor" data-collection-editor>
          ${input('action','save')}${input('revision',rule.revision)}${input('profile',key)}
          <p>Use um número negativo para antes do vencimento, 0 para o dia e um número positivo para depois.</p>
          <div class="collection-fields" data-collection-fields>${steps.map(collectionStepFields).join('')}</div>
          <div class="collection-editor-actions">
            <button class="app-button" data-collection-add type="button">Adicionar etapa</button>${button('Salvar etapas',true)}
          </div>
        </form>
      </dialog>
      <dialog class="review-dialog collection-dialog collection-members" id="${members}" aria-labelledby="${members}-title">
        <header><div><h2 id="${members}-title">${profile.name}</h2><p>${count} ${count===1?'cliente com boleto em aberto':'clientes com boletos em aberto'}</p></div>
          <form method="dialog"><button class="icon-button" aria-label="Fechar lista de clientes">×</button></form></header>
        ${customers.length?`<ul class="collection-member-list">${customers.map(customer=>{
          const path=customer.id?'/clientes/'+url(customer.id):'/cobrancas?q='+url(customer.payer)+'&situacao=pendente&situacao=vencida';
          return `<li><div><a class="app-link" href="${e(path)}">${e(customer.name)}${icon('chevron')}</a>
            ${customer.id?'':'<small>Cadastro no Asaas</small>'}</div>
            <span>${customer.open} ${customer.open===1?'boleto':'boletos'}</span></li>`;
        }).join('')}</ul>`:blank('Nenhum cliente deste perfil tem boleto em aberto.')}
        <footer>${actionLink('/clientes?f=todos&perfil='+url(key),'Ver todos deste perfil')}</footer>
      </dialog>
    </article>`;
  }).join('');
  const scheduleRows=items=>items.map(({row,profile,date:scheduled,offset,recipient})=>`<tr>
    <td><a class="app-link" href="/cobrancas/${url(row.external_id)}">${e(row.customer_name)}</a><small>${e(recipient || 'Sem e-mail financeiro')}</small></td>
    <td data-label="Perfil">${collectionProfiles[profile].name}</td>
    <td data-label="Envio">${day(scheduled)}<small>${collectionOffset(offset)} · ${offset>0?'Cobrança':'Lembrete'}</small></td>
    <td data-label="Valor"><strong>${cash(row.amount_cents)}</strong></td>
    <td data-label="Situação">${recipient ? pill(active?'Previsto':'Em simulação',active?'good':'neutral') : pill('Cadastro pendente','warn')}</td>
  </tr>`).join('');
  const columns=['Cliente e destinatário','Perfil','Envio','Valor','Situação'];
  const recent=log.length ? financeTable(['Cliente','Data','Perfil','Resultado'],log.map(item=>{
    const result={sent:['Enviado','good'],pending:['Na fila','neutral'],sending:['Enviando','neutral'],skipped:['Não enviado','warn'],review:['Entrega a conferir','danger']}[item.state];
    return `<tr><td><a class="app-link" href="/cobrancas/${url(item.external_payment_id)}">${e(item.customer_name)}</a></td>
      <td data-label="Data">${day(item.scheduled_on)}</td><td data-label="Perfil">${collectionProfiles[item.profile].name}</td>
      <td data-label="Resultado"><div>${pill(...result)}${item.note?`<small>${e(item.note)}</small>`:''}</div></td></tr>`;
  }).join('')) : blank('Nenhum envio registrado pela régua.');
  const activate=active ? `<form method="post" action="${collectionRulePath}">${input('revision',rule.revision)}${input('action','pause')}${button('Pausar régua')}</form>`
    : available ? `<button class="app-button app-primary" aria-haspopup="dialog" aria-controls="collection-activation"
        data-collection-dialog="collection-activation">Ativar régua</button>` : '';
  const action=`<div class="ledger-actions">${actionLink('/cobrancas','Ver cobranças')}${activate}</div>`;
  const activation=!active && available ? `<dialog id="collection-activation" class="review-dialog collection-dialog" aria-labelledby="collection-activation-title">
    <header><div><h2 id="collection-activation-title">Ativar régua de cobrança</h2><p>Revise a programação antes de continuar.</p></div>
      <form method="dialog"><button class="icon-button" aria-label="Fechar confirmação">×</button></form></header>
    <form method="post" action="${collectionRulePath}" class="collection-editor">
      ${input('revision',rule.revision)}${input('action','activate')}
      <p>${ctx.demo?'A demonstração exibe a programação com dados fictícios.':'O Hub enviará e-mails automaticamente aos contatos financeiros dos boletos elegíveis de hoje em diante.'}
      A janela diária abre às 9h (Recife).</p>
      <div class="collection-editor-actions">${button(ctx.demo?'Simular ativação':'Confirmar ativação',true)}</div>
    </form>
  </dialog>` : '';
  const body=`<link rel="stylesheet" href="/collection-rule.css?v=2"><script type="module" src="/collection-rule.js"></script>
    <template id="collection-step-template">${collectionStepFields()}</template>
    ${notice(error || feedback[saved],Boolean(error))}
    <section class="app-panel collection-settings" aria-label="Configuração da régua">
      <div>${pill(active?'Régua ativa':'Régua pausada',active?'good':'neutral')}
      <h2>Notificações por e-mail</h2><p>Grupo Átomos · financeiro@atomoschat.com.br</p></div>
      <div class="collection-window">${icon('calendar')}<div><strong>A partir das 9h</strong><p>Horário de Recife · dias corridos</p></div></div>
    </section>
    ${!available?notice('A integração de e-mail ou a leitura do Asaas está indisponível.',true):''}
    <section class="collection-profiles" aria-labelledby="collection-profiles-title">
      <header><h2 id="collection-profiles-title">Perfis por histórico</h2>
      <p>O Hub compara até os 6 últimos pagamentos do Asaas com o vencimento original de cada cobrança. Os números abaixo mostram clientes com boletos em aberto.</p></header>
      ${profiles}
    </section>
    ${panel('Programação dos próximos 7 dias',`${events.length} ${events.length===1?'etapa prevista':'etapas previstas'} · a partir de ${day(date)}`,
      events.length?financeTable(columns,scheduleRows(events.slice(0,12)))+
        (events.length>12?`<details class="app-details"><summary>Ver mais ${events.length-12} etapas</summary>${financeTable(columns,scheduleRows(events.slice(12)))}</details>`:''):
        blank('Sem boletos previstos para este período.'))}
    ${panel('Histórico de envios','Últimos 30 registros da régua.',recent)}
    ${activation}`;
  return shell({...ctx,section:'charges',title:'Régua de cobrança',
    description:'Programe lembretes e cobranças pelo histórico de cada cliente.',actions:action,body});
}

export function chargesPage(ctx,data) {
  const {detail,error,advanced,saved,rows,query,filter,count,page,pages,sync,synced,email,batchEligible,lastBatch,canMail,canEdit,asaasChargeLink,canIssue,draft,form}=data;
  const result={sync:'Cobranças sincronizadas.',editar:'Cobrança conferida no Asaas.','enviar-boleto':'Envio do boleto aceito pelo servidor de e-mail.','enviar-nf':'Envio da NFS-e aceito pelo servidor de e-mail.',
    'emitir-nf':ctx.demo?'Solicitação salva na demonstração.':'Solicitação registrada. Acompanhe o retorno da SEFIN nesta cobrança.'};
  const feedback=notice(error || result[saved],!!error);
  const methods={BOLETO:'Boleto',PIX:'Pix',CREDIT_CARD:'Cartão',DEBIT_CARD:'Cartão de débito',UNDEFINED:'A definir',RECEIVED_IN_CASH:'Dinheiro'};
  if (detail) {
    const path='/cobrancas/'+url(detail.external_id);
    const open=editableCharge(detail);
    const slip=asaasChargeLink(detail.bank_slip_url);
    const note=detail.access_key ? {...detail,amount_cents:detail.note_value} : null;
    const sendAction=(action,label)=>`<form action="${path}" method="post">${input('action',action)}${input('email',email)}${button(label)}</form>`;
    const overview=panel(e(detail.customer_name),e(detail.description || 'Cobrança Asaas'),financeTable(
      ['Forma de pagamento','Vencimento','Pagamento','Crédito','Valor','Situação'],
      `<tr><td>${e(methods[detail.payment_method] ?? detail.payment_method)}</td><td data-label="Vencimento">${day(detail.due_date)}</td>
      <td data-label="Pagamento">${day(detail.paid_date)}</td><td data-label="Crédito">${day(detail.credited_on)}</td>
      <td data-label="Valor"><strong>${cash(detail.amount_cents)}</strong></td><td data-label="Situação">${status(detail.status)}</td></tr>`),
      slip ? `<a class="app-button" href="${e(slip)}" target="_blank" rel="noopener noreferrer">Abrir boleto</a>` : '');
    const edit=canEdit && open ? panel('Editar boleto','Atualiza o valor e o vencimento desta cobrança no Asaas.',
      `<form class="app-form ledger-form charge-edit-form" action="${path}" method="post">${input('action','editar')}${input('original',detail.amount_cents+'|'+detail.due_date)}
      <label>Valor (R$)<input name="valor" inputmode="decimal" value="${fieldValue(detail.amount_cents)}" required maxlength="13"></label>
      <label>Vencimento<input name="vencimento" type="date" value="${e(detail.due_date)}" required></label>
      <div class="form-actions">${button('Salvar alterações',true)}</div></form>`) : '';
    const detailProgress=fiscalProgress(detail);
    const issueAction=canIssue && canManuallyIssue(detail) && !draft ? actionLink(path+'?emitir=1#emitir-nota','Emitir NFS-e',true) : '';
    const fiscal=panel('Nota fiscal',note ? 'NFS-e '+e(note.number)+' · '+day(note.competence) : 'Nenhuma NFS-e vinculada.',
      note ? `<div class="panel-form">${fiscalDownloads(note,true)}</div>` :
        ['RECEIVED','RECEIVED_IN_CASH'].includes(detail.status) ? `<div class="panel-form"><div class="ledger-actions">
          ${detailProgress}${issueAction}${!detail.fiscal_dps && !['pending','sending'].includes(detail.fiscal_state)
            ?actionLink(fiscalPath+'?importar=1&cobranca='+url(detail.external_id),'Vincular nota autorizada'):''}
          ${detailProgress?actionLink(path,'Atualizar situação'):''}</div>
          ${detail.fiscal_detail && detailProgress?`<p>${e(detail.fiscal_detail)}</p>`:''}</div>` : '');
    const issue=draft ? `<section id="emitir-nota">${panel('Emitir NFS-e',
      `Valor original no Asaas <strong>${cash(draft.amount)}</strong> · Pagamento em ${day(draft.receivedOn)}`,
      `<form method="post" action="${path}?emitir=1#emitir-nota" class="app-form ledger-form">
        ${input('action','emitir-nf')}${input('valor',draft.amount)}
        ${formLine('Competência','competencia',form?.get('competencia') ?? draft.receivedOn ?? '','type="date" required')}
        ${formLine('Código de tributação nacional','servico',form?.get('servico') ?? draft.service,'inputmode="numeric" maxlength="8" required')}
        ${formLine('Código NBS','nbs',form?.get('nbs') ?? draft.nbs,'inputmode="numeric" maxlength="13" required')}
        <label class="form-wide">Descrição do serviço<textarea name="descricao" rows="3" maxlength="1700" required>${e(form?.get('descricao') ?? draft.description)}</textarea></label>
        <label class="check-choice form-wide"><input type="checkbox" name="confirmar" value="1" required${form?.get('confirmar')==='1'?' checked':''}>Conferi que ainda não existe nota fiscal para esta cobrança.</label>
        <div class="form-actions form-wide">${actionLink(path,'Cancelar')}${button(ctx.demo?'Simular emissão':'Enviar à SEFIN',true)}</div>
      </form>`)} </section>` : '';
    const sending=panel('Envio avulso por e-mail',email ? 'Destinatário financeiro: '+e(email) : 'O cadastro precisa de um e-mail financeiro.',
      canMail && email && (open || note) ? `<div class="panel-form ledger-actions">${open && slip ? sendAction('enviar-boleto','Enviar boleto') : ''}${note ? sendAction('enviar-nf','Enviar nota fiscal') : ''}</div>` : '');
    return shell({...ctx,section:'charges',title:'Detalhes da cobrança',description:'Origem Asaas · '+detail.external_id,actions:actionLink('/cobrancas','Voltar às cobranças'),
      body:'<link rel="stylesheet" href="/charges-actions.css?v=2">'+feedback+overview+edit+fiscal+issue+sending+(note?.has_pdf?fiscalPreview():'')});
  }
  const {current}=advanced;
  const href=(f,p=1,changingTab=false)=>{
    const params=new URLSearchParams(current);
    if (changingTab) params.delete('situacao');
    params.set('f',f);
    params.set('pagina',String(p));
    if (query) params.set('q',query);
    return '/cobrancas?'+params;
  };
  const filters=`<nav class="filter-group finance-filters" aria-label="Situação das cobranças">${[['todas','Todas'],['abertas','Em aberto'],['vencidas','Vencidas'],['pagas','Pagas']].map(([key,label])=>
    `<a href="${e(href(key,1,true))}"${filter===key && !current.has('situacao')?' aria-current="page"':''}>${label}</a>`).join('')}</nav>`;
  const tools=`<div class="ledger-toolbar charge-filter-toolbar"><div class="ledger-actions">
    <form class="app-search" action="/cobrancas" method="get">${input('f',filter)}${[...current].map(([key,value])=>input(key,value)).join('')}
    <label class="search-field">${icon('search')}<input type="search" name="q" value="${e(query)}" placeholder="Cliente ou cobrança" aria-label="Buscar cobranças" maxlength="120"></label>${button('Buscar')}</form>
    <button class="app-button charge-filter-trigger" type="button" popovertarget="charge-filter-panel" aria-haspopup="dialog">${icon('filter')} Filtros${current.size?' ('+current.size+')':''}</button>
    ${current.size || filter!=='todas'?actionLink(clearChargeFilters(query),'Limpar filtros'):''}</div>${filters}</div>`;
  const batchKey=new URLSearchParams(current);
  batchKey.sort();
  batchKey.set('f',filter);
  if (query) batchKey.set('q',query);
  const bulk=batchEligible || lastBatch ? `<div class="boleto-batch-toolbar">
    ${batchEligible?`<form method="post" action="${e(href(filter,page))}" data-boleto-select
      data-scope="${e(ctx.user.id+':'+batchKey)}" data-total="${batchEligible}">
      ${input('action','revisar-lote')}
      <label class="check-choice boleto-batch-all"><input type="checkbox" data-boleto-all>Marcar todos</label>
      <span class="boleto-batch-count" data-boleto-count role="status">0 selecionados</span>
      <button class="app-button app-primary" type="submit" data-boleto-review disabled>Enviar cobranças por e-mail</button>
    </form>`:''}
    ${lastBatch?link('/cobrancas/envios/'+lastBatch,'Último lote'):''}
  </div>`:'';
  const listing=rows.length ? financeTable(['Cliente','Vencimento','Valor','Situação','Nota fiscal','Último envio','Ações'],rows.map((row,index)=>{
    const path='/cobrancas/'+url(row.external_id);
    const slip=asaasChargeLink(row.bank_slip_url);
    return `<tr><td><div class="boleto-batch-client">
      ${batchEligible && editableCharge(row)?`<label class="boleto-batch-checkbox"><input type="checkbox" data-boleto-row value="${e(row.external_id)}"
        aria-label="${e('Selecionar boleto de '+row.customer_name+' com vencimento em '+day(row.due_date)+' no valor de '+cash(row.amount_cents))}"></label>`:''}
      <div><a class="app-link" href="${path}">${e(row.customer_name)}</a><small>${e(row.description || row.external_id)}</small></div></div></td>
      <td data-label="Vencimento"><div>${day(row.due_date)}<small>${e(methods[row.payment_method] ?? row.payment_method)}</small></div></td>
      <td data-label="Valor"><strong class="charge-amount">${cash(row.amount_cents)}</strong></td>
      <td data-label="Situação"><div>${status(row.status)}${row.paid_date ? `<small>Pago em ${day(row.paid_date)}</small>` : ''}</div></td>
      <td data-label="Nota fiscal">${row.access_key ? (row.has_pdf ? fiscalPreviewButton(row,'NFS-e '+row.number,'file') : `<a class="app-link" href="${fiscalPath}/${url(row.access_key)}/xml">NFS-e ${e(row.number)}</a>`) : fiscalProgress(row) || '—'}</td>
      <td data-label="Último envio">${row.last_boleto_sent_at ? `<div><time datetime="${new Date(Number(row.last_boleto_sent_at)).toISOString()}">${e(stamp.format(Number(row.last_boleto_sent_at)))}</time>
        <small>${row.boleto_opened_at ? 'Abertura detectada · '+e(stamp.format(Number(row.boleto_opened_at))) : row.open_tracking_sent_at ? 'Sem abertura detectada' : 'Abertura indisponível'}</small></div>`:'—'}</td>
      <td data-label="Ações">${chargeActions(row,path,slip,canIssue,index)}</td></tr>`;
  }).join('')) : blank('Nenhuma cobrança nesta seleção.');
  const pagination=`<div class="ledger-footer"><span>${count} ${count===1?'cobrança':'cobranças'}</span>${pages>1?`<nav class="ledger-actions" aria-label="Páginas das cobranças">${page>1?actionLink(href(filter,page-1),'Anterior'):''}<span>${page} de ${pages}</span>${page<pages?actionLink(href(filter,page+1),'Próxima'):''}</nav>`:''}</div>`;
  const syncButton=`<div class="ledger-actions">${actionLink(collectionRulePath,'Régua de cobrança')}${sync?`<form method="post" action="/cobrancas">${input('action','sync')}${button('Sincronizar com Asaas')}</form>`:''}</div>`;
  return shell({...ctx,section:'charges',title:'Cobranças',description:'Acompanhe os pagamentos e gerencie boletos e notas fiscais.',actions:syncButton,
    body:'<link rel="stylesheet" href="/charges-filters.css?v=3"><link rel="stylesheet" href="/charges-actions.css"><script type="module" src="/charges-filters.js?v=3"></script><script type="module" src="/charges-actions.js"></script>'+boletoBatchAssets+feedback+
      panel('Cobranças do Asaas',synced?'Última conciliação em '+e(stamp.format(Number(synced))):'',tools+bulk+listing+pagination)+chargesFilterDialog(advanced,query,filter)+
      (rows.some(row=>row.has_pdf)?fiscalPreview():'')});
}
