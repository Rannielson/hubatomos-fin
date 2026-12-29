const dialog = document.querySelector('#cash-day-dialog');
const caption = dialog.querySelector('#cash-day-date');
const content = dialog.querySelector('[data-cash-day-content]');
const error = dialog.querySelector('[data-cash-day-error]');
const retry = dialog.querySelector('[data-cash-day-retry]');
let trigger;
let pending;

async function load() {
  pending?.abort();
  const request = new AbortController();
  pending = request;
  error.hidden = retry.hidden = true;
  content.setAttribute('aria-busy','true');
  content.textContent = 'Carregando movimentações…';
  try {
    const response = await fetch(trigger.dataset.cashDayUrl,{signal:request.signal,redirect:'error'});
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

for (const button of document.querySelectorAll('[data-cash-day-url]')) {
  button.addEventListener('click',()=>{
    trigger = button;
    caption.textContent = button.dataset.cashDayDate || button.textContent.trim();
    dialog.showModal();
    void load();
  });
}
retry.addEventListener('click',load);
dialog.addEventListener('close',()=>{
  if (dialog.open) return;
  pending?.abort();
  trigger?.focus({preventScroll:true});
});
