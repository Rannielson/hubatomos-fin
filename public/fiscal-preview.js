const dialog = document.querySelector('[data-fiscal-dialog]');
const title = dialog.querySelector('h2');
const client = dialog.querySelector('#fiscal-preview-client');
const download = dialog.querySelector('[data-fiscal-download]');
const sheet = dialog.querySelector('[data-fiscal-sheet]');
const canvas = dialog.querySelector('[data-fiscal-page]');
const summary = dialog.querySelector('[data-fiscal-summary]');
const status = dialog.querySelector('[data-fiscal-status]');
const message = status.querySelector('[data-fiscal-message]');
const spinner = status.querySelector('.fiscal-preview-spinner');
const pages = dialog.querySelector('[data-fiscal-pages]');
const previous = dialog.querySelector('[data-fiscal-prev]');
const next = dialog.querySelector('[data-fiscal-next]');
const count = dialog.querySelector('[data-fiscal-count]');
let active;

function showStatus(text='',loading=false) {
  status.hidden=!text;
  message.textContent=text;
  spinner.hidden=!loading;
  canvas.setAttribute('aria-busy',String(loading));
}

async function render(state, number) {
  previous.disabled = next.disabled = true;
  canvas.hidden = true;
  showStatus('Carregando prévia…',true);
  try {
    const page = await state.pdf.getPage(number);
    if (active !== state) return;
    const original = page.getViewport({scale:1});
    const viewport = page.getViewport({scale:Math.min(1320 / original.width, 2000 / original.height)});
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    state.rendering = page.render({canvas, viewport});
    await state.rendering.promise;
    if (active !== state) return;
    state.number = number;
    canvas.setAttribute('aria-label', title.textContent + ', página ' + number);
    count.textContent = number + ' de ' + state.pdf.numPages;
    previous.disabled = number === 1;
    next.disabled = number === state.pdf.numPages;
    pages.hidden = state.pdf.numPages === 1;
    sheet.scrollTop = 0;
    showStatus();
    canvas.hidden = false;
  } catch {
    showError(state);
  } finally {
    state.rendering = null;
  }
}

function showError(state) {
  if (active !== state) return;
  pages.hidden = true;
  showStatus('Não foi possível abrir a prévia. Use Baixar PDF para consultar a nota.');
}

async function open(trigger) {
  const state = {trigger};
  active = state;
  title.textContent = 'NFS-e ' + trigger.dataset.noteNumber;
  client.textContent = trigger.dataset.noteClient;
  const hasPdf = trigger.hasAttribute('data-note-pdf');
  download.href = trigger.dataset.noteFile;
  download.textContent = hasPdf ? 'Baixar PDF' : 'Baixar XML';
  canvas.hidden = pages.hidden = true;
  summary.hidden = hasPdf;
  showStatus(hasPdf ? 'Carregando prévia…' : '',hasPdf);
  if (!hasPdf) {
    summary.querySelector('[data-fiscal-competence]').textContent = trigger.dataset.noteCompetence;
    summary.querySelector('[data-fiscal-value]').textContent = trigger.dataset.noteValue;
  }
  dialog.showModal();
  if (!hasPdf) return;
  try {
    const pdfjs = await import('/fiscal-pdf/pdf.min.mjs');
    if (active !== state) return;
    pdfjs.GlobalWorkerOptions.workerSrc = '/fiscal-pdf/pdf.worker.min.mjs';
    state.loading = pdfjs.getDocument({url:download.href, useWasm:false, isEvalSupported:false});
    state.pdf = await state.loading.promise;
    if (active === state) await render(state,1);
  } catch {
    showError(state);
  }
}

for (const trigger of document.querySelectorAll('[data-fiscal-preview]')) {
  trigger.addEventListener('click',()=>open(trigger));
  trigger.hidden = false;
}
previous.addEventListener('click',()=>render(active,active.number - 1));
next.addEventListener('click',()=>render(active,active.number + 1));
dialog.addEventListener('close',()=>{
  if (dialog.open || !active) return;
  const state = active;
  active = null;
  state.rendering?.cancel();
  state.loading?.destroy().catch(()=>{});
  canvas.width = canvas.height = 0;
  showStatus();
  state.trigger.focus({preventScroll:true});
});
