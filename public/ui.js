const root = document.documentElement;
try {
  const theme = localStorage.getItem('carteira-theme');
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
} catch {
  // The default theme remains available when storage is disabled.
}

document.addEventListener('DOMContentLoaded', () => {
  const theme = document.querySelector('#theme');
  const updateThemeLabel = () => {
    theme?.setAttribute('aria-label', root.dataset.theme === 'light' ? 'Ativar tema escuro' : 'Ativar tema claro');
  };
  updateThemeLabel();
  theme?.addEventListener('click', () => {
    root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
    updateThemeLabel();
    try { localStorage.setItem('carteira-theme', root.dataset.theme); } catch {}
  });

  for (const segment of document.querySelectorAll('[data-width]')) {
    segment.style.flexGrow = Number(segment.dataset.width);
  }
  for (const bar of document.querySelectorAll('[data-trend]')) {
    bar.style.width = Number(bar.dataset.trend)+'%';
  }
  for (const bar of document.querySelectorAll('[data-height]')) {
    bar.style.height = Number(bar.dataset.height) + '%';
  }
  initAccountBalance();
  initDueTooltip();
  initDailyCharges();
  initProductComparison();
  initLedgerDialogs();
  const financeToggle = document.querySelector('[data-finance-nav-toggle]');
  if (financeToggle) {
    const submenu = document.getElementById(financeToggle.getAttribute('aria-controls'));
    financeToggle.addEventListener('click',()=>{
      submenu.hidden = !submenu.hidden;
      financeToggle.setAttribute('aria-expanded',String(!submenu.hidden));
    });
  }
  document.addEventListener('click',async event => {
    const button = event.target.closest('[data-copy-field]');
    if (!button) return;
    const field = button.closest('.webhook-field').querySelector('input');
    try {
      await navigator.clipboard.writeText(field.value);
      button.textContent = 'Copiado';
    } catch {
      field.type = 'text';
      field.select();
      button.textContent = 'Copie o campo';
    }
  });

  initReviewDialog();
  initProductDialog();
  trackSignature();
  initClosingControls();
  initContractAddress();


  const toggle = document.querySelector('#password-toggle');
  if (!toggle) return;
  const password = document.querySelector('#password');
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    const visible = password.type === 'password';
    password.type = visible ? 'text' : 'password';
    toggle.dataset.visible = String(visible);
    toggle.setAttribute('aria-label', visible ? 'Ocultar senha' : 'Mostrar senha');
  });

  const form = document.querySelector('#login-form');
  const submit = form.querySelector('button[type=submit]');
  const label = document.querySelector('#submit-label');
  form.addEventListener('submit', () => {
    submit.disabled = true;
    label.textContent = 'Entrando…';
  });
  window.addEventListener('pageshow', () => {
    submit.disabled = false;
    label.textContent = 'Entrar';
  });
});

function initAccountBalance() {
  const button = document.querySelector('[data-account-balance]');
  if (!button) return;
  const value = document.getElementById(button.getAttribute('aria-controls'));
  const show = button.querySelector('.balance-show');
  const hide = button.querySelector('.balance-hide');
  const currency = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  button.addEventListener('click',async()=>{
    if (!hide.hidden) {
      value.textContent = '••••••';
      show.hidden = false;
      hide.hidden = true;
      button.setAttribute('aria-label','Mostrar saldo');
      return;
    }
    if (button.getAttribute('aria-disabled')==='true') return;
    button.setAttribute('aria-disabled','true');
    value.textContent = 'Consultando…';
    try {
      const response = await fetch('/carteira/saldo',{redirect:'error',cache:'no-store'});
      if (!response.ok) throw new Error();
      const {cents} = await response.json();
      if (!Number.isSafeInteger(cents)) throw new Error();
      value.textContent = currency.format(cents/100);
      show.hidden = true;
      hide.hidden = false;
      button.setAttribute('aria-label','Ocultar saldo');
    } catch {
      value.textContent = 'Saldo indisponível';
      button.setAttribute('aria-label','Tentar consultar saldo novamente');
    } finally {
      button.removeAttribute('aria-disabled');
    }
  });
}

function initDueTooltip() {
  const plot = document.querySelector('.due-bars');
  if (!plot) return;
  const tooltip = plot.querySelector('.due-tooltip');
  const [date,amount] = tooltip.children;
  const days = [...plot.querySelectorAll('[data-day]')];
  let selected;
  const clear = () => {
    selected?.classList.remove('is-current');
    selected = null;
    tooltip.hidden = true;
  };
  const display = day => {
    clear();
    if (!day) return;
    selected = day;
    selected.classList.add('is-current');
    date.textContent = day.dataset.day;
    amount.textContent = day.dataset.amount;
    tooltip.hidden = false;
    const width = tooltip.offsetWidth;
    const center = day.offsetLeft + day.offsetWidth/2;
    tooltip.style.left = Math.max(0,Math.min(plot.clientWidth-width,center-width/2))+'px';
    const height = day.firstElementChild.offsetHeight;
    const above = plot.clientHeight-height-tooltip.offsetHeight-8;
    tooltip.style.top = (above>=0 ? above : 8)+'px';
  };
  plot.addEventListener('pointerover',event=>{
    if (event.pointerType==='mouse') display(event.target.closest('[data-day]'));
  });
  plot.addEventListener('pointerleave',event=>{
    if (event.pointerType==='mouse') display(document.activeElement.closest('[data-day]:focus-visible'));
  });
  plot.addEventListener('focusin',event=>display(event.target.closest('[data-day]')));
  plot.addEventListener('focusout',event=>{if (!plot.contains(event.relatedTarget)) clear();});
  document.addEventListener('pointerdown',event=>{if (!plot.contains(event.target)) clear();});
  plot.addEventListener('keydown',event=>{
    if (event.key==='Escape') return clear();
    const index = days.indexOf(event.target);
    const target = {ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:days.length-1}[event.key];
    if (index<0 || target===undefined) return;
    event.preventDefault();
    const next = days[Math.max(0,Math.min(days.length-1,target))];
    plot.querySelector('[tabindex="0"]').tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
}

function initDailyCharges() {
  const dialog = document.querySelector('#daily-charge-dialog');
  if (!dialog) return;
  const content = dialog.querySelector('[data-daily-content]');
  const date = dialog.querySelector('#daily-charge-date');
  const error = dialog.querySelector('[data-daily-error]');
  const retry = dialog.querySelector('[data-daily-retry]');
  let trigger;
  let pending;
  async function load() {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    error.hidden = retry.hidden = true;
    content.setAttribute('aria-busy','true');
    content.textContent = 'Carregando cobranças…';
    try {
      const query = new URLSearchParams({data:trigger.dataset.dueDate});
      const response = await fetch('/carteira/cobrancas-do-dia?'+query,{signal:request.signal,redirect:'error'});
      if (!response.ok) throw new Error();
      const markup = await response.text();
      if (!request.signal.aborted) content.innerHTML = markup;
    } catch {
      if (!request.signal.aborted) {
        content.textContent = '';
        error.hidden = retry.hidden = false;
      }
    } finally {
      if (!request.signal.aborted) content.setAttribute('aria-busy','false');
    }
  }
  document.addEventListener('click',event=>{
    const button = event.target.closest('[data-due-date]');
    if (!button) return;
    trigger = button;
    date.textContent = 'Vencimento em '+button.dataset.day;
    dialog.showModal();
    void load();
  });
  retry.addEventListener('click',load);
  dialog.querySelector('.review-close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    if (dialog.open) return;
    pending?.abort();
    if (document.activeElement===document.body || dialog.contains(document.activeElement)) trigger?.focus({preventScroll:true});
  });
}

function initLedgerDialogs() {
  for (const dialog of document.querySelectorAll('[data-ledger-dialog]')) {
    const trigger=document.querySelector('[data-ledger-open="'+dialog.id+'"]');
    trigger?.addEventListener('click',()=>dialog.showModal());
    for (const close of dialog.querySelectorAll('[data-ledger-close]')) {
      close.addEventListener('click',()=>dialog.close());
    }
    dialog.addEventListener('close',()=>{
      if (!dialog.open && document.activeElement===document.body) trigger?.focus();
    });
    if (dialog.hasAttribute('data-ledger-reopen')) dialog.showModal();
  }
}

function initProductComparison() {
  const table=document.querySelector('[data-product-comparison]');
  if (!table) return;
  table.addEventListener('click',event=>{
    const button=event.target.closest('[data-comparison-toggle]');
    if (!button) return;
    const expanded=button.getAttribute('aria-expanded')==='true';
    button.setAttribute('aria-expanded',String(!expanded));
    for (const row of button.closest('tbody').querySelectorAll('[data-comparison-detail]')) {
      row.hidden=expanded;
    }
  });
  table.tHead.addEventListener('click',event=>{
    const button=event.target.closest('[data-compare-sort]');
    if (!button) return;
    const column=button.parentElement;
    const index=column.cellIndex+1;
    const direction=column.getAttribute('aria-sort')==='descending' ? 'ascending' : 'descending';
    table.tHead.querySelector('[aria-sort]')?.removeAttribute('aria-sort');
    column.setAttribute('aria-sort',direction);
    const entries=[...table.querySelectorAll('[data-comparison-group]')];
    entries.sort((first,second)=>{
      const a=first.rows[0].cells[index].dataset.sort;
      const b=second.rows[0].cells[index].dataset.sort;
      if (a==='' || b==='') return Number(a==='')-Number(b==='');
      return (Number(a)-Number(b))*(direction==='ascending'?1:-1);
    });
    table.append(...entries);
  });
}

function initReviewDialog() {
  const dialog = document.querySelector('[data-review-dialog]');
  if (!dialog || typeof dialog.showModal !== 'function') return;

  const results = document.querySelector('[data-review-results]');
  const feedback = document.querySelector('[data-review-feedback]');
  const title = dialog.querySelector('#review-modal-product');
  const formSlot = dialog.querySelector('[data-review-form]');
  const error = dialog.querySelector('[role=alert]');
  const close = dialog.querySelector('.review-close');
  let opener;
  let loading = false;
  let saving = false;

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function showEditor(editor, trigger) {
    opener = trigger;
    title.textContent = editor.querySelector('h2').textContent;
    formSlot.replaceChildren(editor.querySelector('form'));
    showError('');
    dialog.showModal();
  }

  const initial = document.querySelector('[data-review-editor]');
  if (initial) {
    showEditor(initial, undefined);
    const initialError = feedback.querySelector('[role=alert]');
    if (initialError) {
      showError(initialError.textContent);
      initialError.remove();
    }
    const listUrl = initial.querySelector('a').getAttribute('href');
    history.replaceState(history.state, '', listUrl);
    initial.remove();
  }

  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener('close', () => opener?.focus({preventScroll:true}));

  results.addEventListener('click', async event => {
    const trigger = event.target.closest('[data-review-open]');
    if (!trigger || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (loading) return;
    loading = true;
    trigger.setAttribute('aria-busy','true');
    try {
      const response = await fetch(trigger.href);
      const page = new DOMParser().parseFromString(await response.text(),'text/html');
      const editor = page.querySelector('[data-review-editor]');
      if (!response.ok || !editor) {
        location.assign(trigger.href);
        return;
      }
      showEditor(editor, trigger);
    } catch {
      location.assign(trigger.href);
    } finally {
      loading = false;
      trigger.removeAttribute('aria-busy');
    }
  });

  formSlot.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const form = event.target;
    const button = form.querySelector('button[type=submit]');
    const label = button.textContent;
    const rowIndex = [...results.querySelectorAll('[data-review-open]')].indexOf(opener);
    saving = true;
    button.disabled = true;
    close.disabled = true;
    button.textContent = 'Salvando…';
    showError('');
    try {
      const response = await fetch(form.getAttribute('action'),{method:'POST',body:new URLSearchParams(new FormData(form))});
      const page = new DOMParser().parseFromString(await response.text(),'text/html');
      const nextResults = page.querySelector('[data-review-results]');
      if (!response.ok) {
        showError(page.querySelector('[data-review-feedback] [role=alert]')?.textContent || 'Não foi possível salvar as condições. Tente novamente.');
        return;
      }
      if (!nextResults) {
        location.assign(response.url);
        return;
      }
      const scroll = window.scrollY;
      const href = opener?.href;
      results.replaceChildren(...nextResults.childNodes);
      feedback.replaceChildren(...page.querySelector('[data-review-feedback]').childNodes);
      const links = [...results.querySelectorAll('[data-review-open]')];
      opener = links.find(link => link.href === href) || links[Math.min(Math.max(rowIndex,0),links.length-1)];
      dialog.close();
      window.scrollTo(0,scroll);
      if (!opener) document.querySelector('main input[type=search]')?.focus({preventScroll:true});
    } catch {
      showError('Não foi possível confirmar o salvamento. Confira a conexão e tente novamente.');
    } finally {
      saving = false;
      button.disabled = false;
      close.disabled = false;
      button.textContent = label;
    }
  });
}

function initProductDialog() {
  const dialog = document.querySelector('[data-product-dialog]');
  if (!dialog || typeof dialog.showModal !== 'function') return;
  const results = document.querySelector('[data-client-results]');
  const customer = dialog.querySelector('#product-modal-customer');
  const content = dialog.querySelector('[data-product-content]');
  const feedback = dialog.querySelector('[data-product-feedback]');
  const close = dialog.querySelector('[data-product-close]');
  let opener;
  let loading;
  let saving = false;

  function report(text, error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('is-error',error);
    feedback.hidden = !text;
  }
  function render(page) {
    const panel = page.querySelector('[data-product-panel]');
    const name = page.querySelector('[data-product-customer-name]');
    if (!panel || !name) return false;
    customer.textContent = name.textContent;
    content.replaceChildren(panel);
    return true;
  }
  async function html(response) {
    return new DOMParser().parseFromString(await response.text(),'text/html');
  }

  results.addEventListener('click',async event=>{
    const trigger = event.target.closest('[data-product-open]');
    if (!trigger || event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const request = new AbortController();
    loading = request;
    opener = trigger;
    customer.textContent = '';
    content.replaceChildren();
    report('Carregando produtos…');
    dialog.showModal();
    try {
      const response = await fetch(trigger.href,{signal:request.signal});
      const page = await html(response);
      if (request.signal.aborted) return;
      if (!response.ok || !render(page)) throw new Error();
      report('');
    } catch {
      if (!request.signal.aborted) report('Não foi possível carregar os produtos. Feche o modal e tente novamente.',true);
    }
  });
  close.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if (saving) event.preventDefault();});
  dialog.addEventListener('close',()=>{
    loading?.abort();
    opener?.focus({preventScroll:true});
  });

  content.addEventListener('submit',async event=>{
    event.preventDefault();
    if (saving) return;
    const form = event.target;
    const params = new URLSearchParams(new FormData(form));
    const button = form.querySelector('button[type=submit]');
    saving = true;
    button.disabled = true;
    close.disabled = true;
    report('Salvando…');
    try {
      const response = await fetch(form.getAttribute('action'),{method:'POST',body:params});
      const page = await html(response);
      const message = page.querySelector('[data-customer-feedback] .app-notice')?.textContent;
      if (!response.ok) {
        report(message || 'Não foi possível salvar as alterações.',true);
        return;
      }
      if (response.url.endsWith('/login')) { location.assign(response.url); return; }
      const scroll = dialog.scrollTop;
      if (!render(page)) throw new Error();
      const fresh = [...content.querySelectorAll('form')].find(item=>
        item.elements.namedItem('action')?.value===params.get('action') && item.elements.namedItem('product')?.value===params.get('product'));
      const accordion = fresh?.closest('details');
      if (accordion) accordion.open = true;
      dialog.scrollTop = scroll;
      accordion?.querySelector('summary')?.focus({preventScroll:true});
      report(message || 'Alterações salvas.');
      if (params.get('action')==='terms') {
        try {
          const list = await html(await fetch(location.pathname+location.search));
          const next = list.querySelector('[data-client-results]');
          const href = opener.href;
          if (next) {
            results.replaceChildren(...next.childNodes);
            opener = [...results.querySelectorAll('[data-product-open]')].find(link=>link.href===href);
          }
        } catch {}
      }
    } catch { report('Não foi possível confirmar o salvamento. Confira a conexão.',true); }
    finally { saving = false; button.disabled = false; close.disabled = false; }
  });
}

function trackSignature() {
  let section = document.querySelector('[data-signature-status]');
  const waiting = new Set(['creating','pending','reconciling']);
  if (!waiting.has(section?.dataset.signatureStatus)) return;
  let checking = false;
  const timer = setInterval(async()=>{
    if (checking || document.hidden) return;
    checking = true;
    try {
      const response = await fetch(location.pathname);
      if (!response.ok) return;
      const page = new DOMParser().parseFromString(await response.text(),'text/html');
      const next = page.querySelector('[data-signature-status]');
      if (!next || next.dataset.signatureStatus===section.dataset.signatureStatus) return;
      section.replaceWith(next);
      section = next;
      if (!waiting.has(section.dataset.signatureStatus)) clearInterval(timer);
    } catch {} finally { checking = false; }
  },10000);
}


function initContractAddress() {
  const group = document.querySelector('[data-contract-address]');
  if (!group) return;
  const address = group.querySelector('input[name=address]');
  const cep = group.querySelector('input[name=cep]');
  const message = group.querySelector('[data-address-status]');
  const actions = group.querySelectorAll('[data-address-lookup]');
  let editCount = 0;
  let request;
  for (const field of [address,cep]) field.addEventListener('input',()=>{editCount++;});

  async function search(kind,automatic=false) {
    request?.abort();
    const url = new URL(group.dataset.contractAddress,location.origin);
    if (kind==='cep') {
      const code = cep.value.replace(/\D/g,'');
      if (code.length!==8) {
        message.textContent = 'Informe um CEP com oito dígitos.';
        cep.focus();
        return;
      }
      url.searchParams.set('cep',code);
    }
    const active = new AbortController();
    request = active;
    const atStart = editCount;
    message.textContent = kind==='cep'?'Buscando CEP…':'Consultando endereço pelo CNPJ…';
    group.setAttribute('aria-busy','true');
    for (const action of actions) action.disabled = true;
    try {
      const response = await fetch(url,{signal:active.signal,headers:{Accept:'application/json'}});
      const result = await response.json();
      if (active.signal.aborted) return;
      if (!response.ok) throw new Error(result.message);
      if (atStart!==editCount) {
        message.textContent = 'Sua edição foi mantida. Use a busca para consultar novamente.';
        return;
      }
      address.value = result.address;
      cep.value = result.cep;
      message.textContent = kind==='cnpj'
        ? 'Endereço consultado pelo CNPJ.'
        : 'Endereço encontrado pelo CEP. Complete o número e o complemento.';
      if (kind==='cep' && !automatic) address.focus({preventScroll:true});
    } catch (error) {
      if (!active.signal.aborted) message.textContent = error.message || 'Não foi possível consultar o endereço.';
    } finally {
      if (request===active) {
        group.removeAttribute('aria-busy');
        for (const action of actions) action.disabled = false;
      }
    }
  }
  for (const action of actions) action.addEventListener('click',()=>search(action.dataset.addressLookup));
  if (group.hasAttribute('data-lookup-on-open')) void search('cnpj',true);
}


function initClosingControls() {
  for (const batch of document.querySelectorAll('[data-batch-form]')) {
    const commit = batch.querySelector('button[type=submit]');
    const initial = commit.textContent;
    batch.addEventListener('submit', () => {
      commit.disabled = true;
      commit.textContent = {
        review:'Simulando fechamento…',issue:'Colocando lote na fila…',
      }[batch.elements.namedItem('action').value];
    });
    window.addEventListener('pageshow', () => {
      commit.disabled = false;
      commit.textContent = initial;
    });
  }

  initClosingReview();
  initClosingResolution();
  trackClosingBatch();
}

function replaceClosingView(page) {
  const main = document.querySelector('.app-main');
  const next = page.querySelector('.app-main');
  if (!next?.querySelector('[data-closing-workspace]')) return false;
  const search = main.querySelector('[data-closing-search]');
  const active = main.querySelector('[role=tab][aria-selected=true]')?.id;
  const scroll = window.scrollY;
  const restoreFocus = main.contains(document.activeElement);
  main.replaceChildren(...next.childNodes);
  initClosingControls();
  const tab = active && document.getElementById(active);
  tab?.click();
  const nextSearch = main.querySelector('[data-closing-search]');
  nextSearch.value = search.value;
  nextSearch.dispatchEvent(new Event('input'));
  if (restoreFocus) tab?.focus({preventScroll:true});
  window.scrollTo(0,scroll);
  return true;
}

function initClosingReview() {
  const workspace = document.querySelector('[data-closing-workspace]');
  if (!workspace) return;
  const tabs = [...workspace.querySelectorAll('[role=tab]')];
  const search = workspace.querySelector('[data-closing-search]');
  let active = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
  const normalize = value => value.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  const panelFor = tab => document.getElementById(tab.getAttribute('aria-controls'));
  const filterRows = () => {
    const panel = panelFor(active);
    const query = normalize(search.value);
    const rows = [...panel.querySelectorAll('[data-closing-row]')];
    for (const row of rows) row.hidden = !normalize(row.dataset.client).includes(query);
    const empty = panel.querySelector('[data-closing-no-match]');
    if (!empty) return;
    const none = rows.every(row => row.hidden);
    panel.querySelector('.table-wrap').hidden = none;
    empty.hidden = !none;
  };
  const select = tab => {
    active.setAttribute('aria-selected','false');
    active.tabIndex = -1;
    panelFor(active).hidden = true;
    active = tab;
    active.setAttribute('aria-selected','true');
    active.tabIndex = 0;
    panelFor(active).hidden = false;
    filterRows();
  };
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', event => {
      const next = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
        Home: 0, End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(tabs[next]);
      tabs[next].focus();
    });
  }
  search.addEventListener('input',filterRows);
  filterRows();

  const dialog = document.querySelector('[data-closing-confirm-dialog]');
  if (!dialog) return;
  const opener = document.querySelector('[data-closing-confirm]');
  opener.addEventListener('click',() => dialog.showModal());
  dialog.querySelector('[data-closing-cancel]').addEventListener('click',() => dialog.close());
  dialog.addEventListener('close',() => opener.focus({preventScroll:true}));

  const individual = document.querySelector('[data-closing-single-dialog]');
  if (!individual) return;
  const form = individual.querySelector('form');
  let rowOpener;
  workspace.addEventListener('click',event=>{
    const button = event.target.closest('[data-closing-single]');
    if (!button) return;
    rowOpener = button;
    for (const field of individual.querySelectorAll('[data-closing-field]')) {
      field.textContent = button.dataset[field.dataset.closingField];
    }
    form.elements.namedItem('receivable').value = button.dataset.receivable;
    form.elements.namedItem('signature').value = button.dataset.signature;
    individual.showModal();
  });
  individual.querySelector('[data-closing-cancel]').addEventListener('click',()=>individual.close());
  individual.addEventListener('close',()=>rowOpener?.focus({preventScroll:true}));
  const feedback = individual.querySelector('[data-closing-single-error]');
  let submitting = false;
  individual.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (submitting) return;
    submitting = true;
    const commit = form.querySelector('button[type=submit]');
    const cancel = form.querySelector('[data-closing-cancel]');
    const label = commit.textContent;
    commit.disabled = cancel.disabled = true;
    commit.textContent = 'Enviando para emissão…';
    feedback.hidden = true;
    try {
      const response = await fetch(form.getAttribute('action'),{method:'POST',body:new URLSearchParams(new FormData(form))});
      const page = new DOMParser().parseFromString(await response.text(),'text/html');
      if (!response.ok) throw new Error(page.querySelector('.app-main>.app-notice.is-error')?.textContent.trim()
        || 'Não foi possível enviar para emissão. Atualize a prévia antes de tentar novamente.');
      if (!new URL(response.url).searchParams.has('lote')) throw new Error('Não foi possível confirmar o envio. Confira o fechamento antes de tentar novamente.');
      individual.close();
      history.replaceState(history.state,'',response.url);
      if (!replaceClosingView(page)) location.assign(response.url);
    } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
    } finally {
      submitting = false;
      commit.disabled = cancel.disabled = false;
      commit.textContent = label;
    }
  });
}

function initClosingResolution() {
  const workspace = document.querySelector('[data-closing-workspace]');
  if (!workspace) return;
  let dialog = document.querySelector('[data-closing-resolution]');
  let opener;
  let loading = false;

  const show = next => {
    dialog?.remove();
    dialog = next;
    workspace.after(dialog);
    dialog.addEventListener('click',event=>{
      const close = event.target.closest('[data-closing-resolution-close]');
      if (!close) return;
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener('close',()=>{
      dialog.remove();
      dialog = null;
      const current = new URL(location.href);
      if (current.searchParams.has('revisar')) {
        current.searchParams.delete('revisar');
        current.searchParams.delete('q');
        history.replaceState(history.state,'',current);
      }
      (opener ?? workspace.querySelector('[aria-selected="true"]'))?.focus({preventScroll:true});
    });
    dialog.addEventListener('submit',event=>{
      const submit = event.submitter;
      if (!submit) return;
      const label = submit.textContent;
      submit.disabled = true;
      submit.textContent = event.target.method==='get' ? 'Buscando…' : 'Salvando…';
      window.addEventListener('pageshow',()=>{
        submit.disabled = false;
        submit.textContent = label;
      },{once:true});
    });
    dialog.showModal();
  };

  if (dialog) show(dialog);
  workspace.addEventListener('click',async event=>{
    const link = event.target.closest('[data-closing-resolve]');
    if (!link || event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (loading) return;
    loading = true;
    opener = link;
    link.setAttribute('aria-busy','true');
    try {
      const response = await fetch(link.href);
      const page = new DOMParser().parseFromString(await response.text(),'text/html');
      const next = page.querySelector('[data-closing-resolution]');
      if (next) show(next);
      else location.assign(link.href);
    } catch {
      location.assign(link.href);
    } finally {
      loading = false;
      link.removeAttribute('aria-busy');
    }
  });
}

function trackClosingBatch() {
  let panel = document.querySelector('[data-closing-batch][data-closing-active="1"]');
  if (!panel) return;
  const status = new URL('/financeiro/fechamento',location.origin);
  status.searchParams.set('lote',panel.dataset.closingBatch);
  status.searchParams.set('status','1');
  let fetching = false;
  const timer = setInterval(async()=>{
    if (!panel.isConnected) {
      clearInterval(timer);
      return;
    }
    if (fetching || document.hidden) return;
    fetching = true;
    try {
      const response = await fetch(status);
      if (!response.ok) return;
      const next = new DOMParser().parseFromString(await response.text(),'text/html').querySelector('[data-closing-batch]');
      if (next?.dataset.closingBatch!==panel.dataset.closingBatch) return;
      const items = next.querySelector('[data-closing-batch-items]');
      if (items) items.open = Boolean(panel.querySelector('[data-closing-batch-items]')?.open);
      if (next.outerHTML!==panel.outerHTML) {
        const focused = panel.contains(document.activeElement);
        panel.replaceWith(next);
        panel = next;
        if (focused) panel.querySelector('summary')?.focus({preventScroll:true});
      }
      if (panel.dataset.closingActive==='0') {
        if (new URLSearchParams(location.search).get('lote')!==panel.dataset.closingBatch) {
          clearInterval(timer);
          return;
        }
        const profile = document.querySelector('[data-profile-payments]');
        if (profile) {
          const fresh = await fetch(location.href);
          if (!fresh.ok) return;
          const charges = new DOMParser().parseFromString(await fresh.text(),'text/html').querySelector('[data-profile-payments]');
          if (charges) profile.replaceWith(charges);
          clearInterval(timer);
          return;
        }
        if (document.querySelector('.app-main dialog[open]')) return;
        const fresh = await fetch(location.href);
        if (fresh.ok && replaceClosingView(new DOMParser().parseFromString(await fresh.text(),'text/html'))) clearInterval(timer);
      }
    } catch {} finally { fetching = false; }
  },3000);
}
