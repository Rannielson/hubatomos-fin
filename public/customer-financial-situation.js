function initCustomerFinancialSituations() {
  const menu = document.querySelector('#customer-financial-status-menu');
  if (!menu || typeof menu.showPopover !== 'function') return;

  const results = document.querySelector('[data-client-results]');
  const feedback = document.querySelector('[data-customer-situation-feedback]');
  const dialog = document.querySelector('.customer-cancel-dialog');
  const form = dialog.querySelector('form');
  const error = form.querySelector('[role=alert]');
  const options = [...menu.querySelectorAll('[data-situation]')];
  let trigger;
  let saving = false;

  function showFeedback(message, failure) {
    const line = document.createElement('p');
    line.className = 'app-notice'+(failure?' is-error':'');
    line.setAttribute('role',failure?'alert':'status');
    line.textContent = message;
    feedback.replaceChildren(line);
  }

  function restoreFocus() {
    trigger?.focus({preventScroll:true});
  }

  function dismissMenu() {
    if (menu.matches(':popover-open')) menu.hidePopover();
    trigger?.setAttribute('aria-expanded','false');
  }

  results.addEventListener('click',event => {
    const button = event.target.closest('[data-customer-situation]');
    if (!button || saving) return;
    const wasOpen = menu.matches(':popover-open') && trigger===button;
    dismissMenu();
    if (wasOpen) return;
    trigger = button;
    const current = options.find(option=>option.dataset.situation===trigger.dataset.status);
    for (const option of options) option.setAttribute('aria-checked',String(option===current));
    const rect = trigger.getBoundingClientRect();
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.showPopover();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const availableWidth = document.documentElement.clientWidth;
    const left = Math.max(8,Math.min(rect.left,availableWidth-width-8));
    const above = rect.bottom+height+12>innerHeight && rect.top>height+12;
    const top = above ? rect.top-height-6 : Math.min(rect.bottom+6,innerHeight-height-8);
    menu.style.left = left+'px';
    menu.style.top = Math.max(8,top)+'px';
    trigger.setAttribute('aria-expanded','true');
    (current ?? options[0]).focus({preventScroll:true});
  });

  menu.addEventListener('toggle',event => {
    if (event.newState==='closed') trigger?.setAttribute('aria-expanded','false');
  });
  menu.addEventListener('keydown',event => {
    if (event.key==='Escape' || event.key==='Tab') {
      dismissMenu();
      restoreFocus();
      if (event.key==='Escape') event.preventDefault();
      return;
    }
    const index = options.indexOf(document.activeElement);
    const offset = {ArrowDown:1,ArrowUp:-1}[event.key];
    const next = event.key==='Home' ? 0 : event.key==='End' ? options.length-1
      : offset ? (index+offset+options.length)%options.length : null;
    if (next!==null) {
      event.preventDefault();
      options[next].focus({preventScroll:true});
    }
  });
  window.addEventListener('resize',dismissMenu);

  menu.addEventListener('click',event => {
    const option = event.target.closest('[data-situation]');
    if (!option || !trigger || saving) return;
    const situation = option.dataset.situation;
    dismissMenu();
    restoreFocus();
    if (situation!=='cancelled') {
      updateSituation(new URLSearchParams({situation}));
      return;
    }
    form.reset();
    const {name,date,reason} = trigger.dataset;
    dialog.querySelector('#cancel-client').textContent = name;
    if (date) form.elements.namedItem('date').value = date;
    if (reason) form.elements.namedItem('reason').value = reason;
    error.hidden = true;
    dialog.showModal();
  });

  dialog.addEventListener('click',event => {
    if (event.target.closest('[data-cancel-close]') && !saving) dialog.close();
  });
  dialog.addEventListener('cancel',event => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener('close',restoreFocus);

  form.addEventListener('submit',event => {
    event.preventDefault();
    const data = new URLSearchParams(new FormData(form));
    data.set('situation','cancelled');
    updateSituation(data);
  });

  async function updateSituation(data) {
    if (saving || !trigger) return;
    const customer = trigger.dataset.id;
    const cancelOpen = dialog.open;
    const controls = [...dialog.querySelectorAll('button')];
    data.set('customer',customer);
    saving = true;
    trigger.setAttribute('aria-busy','true');
    if (cancelOpen) for (const control of controls) control.disabled = true;
    try {
      const response = await fetch(form.action+location.search,{method:'POST',body:data});
      const text = await response.text();
      if (!response.ok) throw new Error(response.status===400?text:'Não foi possível atualizar a situação.');
      const parsed = new DOMParser().parseFromString(text,'text/html');
      const next = parsed.querySelector('[data-client-results]');
      if (!next) {
        location.assign(response.url);
        return;
      }
      const scroll = window.scrollY;
      results.replaceChildren(...next.childNodes);
      trigger = [...results.querySelectorAll('[data-customer-situation]')].find(button=>button.dataset.id===customer);
      if (dialog.open) dialog.close();
      showFeedback('Situação financeira atualizada.',false);
      window.scrollTo(0,scroll);
      restoreFocus();
      if (!trigger) document.querySelector('.clients-controls input[type=search]')?.focus({preventScroll:true});
    } catch(errorResponse) {
      if (cancelOpen) {
        error.textContent = errorResponse.message;
        error.hidden = false;
      } else showFeedback(errorResponse.message,true);
    } finally {
      saving = false;
      trigger?.removeAttribute('aria-busy');
      for (const control of controls) control.disabled = false;
    }
  }
}

initCustomerFinancialSituations();
