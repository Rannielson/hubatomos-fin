const dialog=document.querySelector('#dashboard-summary-dialog');
const title=dialog.querySelector('#dashboard-summary-title');
const caption=dialog.querySelector('#dashboard-summary-caption');
const content=dialog.querySelector('[data-summary-content]');
const loading=dialog.querySelector('[data-summary-loading]');
const error=dialog.querySelector('[data-summary-error]');
const retry=dialog.querySelector('[data-summary-retry]');
const month=new Intl.DateTimeFormat('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'});
const money=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
let trigger,request;

async function load(){
  request?.abort();
  const pending=new AbortController();
  request=pending;
  const {summaryKind,summaryPeriod,summaryFilters}=trigger.dataset;
  const card=trigger;
  content.replaceChildren();
  content.setAttribute('aria-busy','true');
  loading.hidden=false;
  error.hidden=retry.hidden=true;
  try {
    const query=new URLSearchParams(summaryFilters);
    query.set('tipo',summaryKind);
    query.set('mes',summaryPeriod);
    const response=await fetch('/carteira/detalhe-resumo?'+query,{redirect:'error',signal:pending.signal});
    if (!response.ok) throw new Error();
    const html=await response.text();
    if (pending.signal.aborted) return;
    content.innerHTML=html;
    const total=content.querySelector('[data-summary-total]')?.dataset.summaryTotal;
    if (total!==undefined && total!==card.dataset.summaryCents) {
      const value=money.format(Number(total)/100);
      card.dataset.summaryCents=total;
      card.querySelector('strong').textContent=value;
      card.setAttribute('aria-label',card.dataset.summarySource+': '+card.dataset.summaryLabel+', '+value);
    }
  } catch {
    if (!pending.signal.aborted) error.hidden=retry.hidden=false;
  } finally {
    if (!pending.signal.aborted) {
      content.setAttribute('aria-busy','false');
      loading.hidden=true;
    }
  }
}

for (const card of document.querySelectorAll('[data-summary-kind]')){
  card.addEventListener('click',()=>{
    trigger=card;
    title.textContent=card.dataset.summaryLabel==='Total' ? 'Total · '+card.dataset.summarySource : card.dataset.summaryLabel;
    const {summarySource,summaryRange,summaryPeriod,summaryBasis,summaryMethod}=card.dataset;
    caption.textContent=[summarySource,summaryRange || month.format(new Date(summaryPeriod+'-01T12:00:00Z')),
      summaryBasis,summaryMethod].filter(Boolean).join(' · ');
    dialog.showModal();
    void load();
  });
}
retry.addEventListener('click',load);
dialog.addEventListener('close',()=>{
  if (dialog.open) return;
  request?.abort();
  if (document.activeElement===document.body || dialog.contains(document.activeElement)) trigger?.focus({preventScroll:true});
});
