const form=document.querySelector('[data-boleto-select]');
if (form) {
  const rows=[...document.querySelectorAll('[data-boleto-row]')];
  const markAll=form.querySelector('[data-boleto-all]');
  const counter=form.querySelector('[data-boleto-count]');
  const submit=form.querySelector('[data-boleto-review]');
  const total=Number(form.dataset.total);
  const key='boleto-selection:'+form.dataset.scope;
  let all=false;
  let ids=new Set();
  try {
    const saved=JSON.parse(sessionStorage.getItem(key));
    all=saved?.all===true;
    if (Array.isArray(saved?.ids)) ids=new Set(saved.ids);
  } catch {
    // Selection is still available for the current page.
  }
  function refresh() {
    const count=Math.max(0,Math.min(total,all ? total-ids.size : ids.size));
    markAll.checked=count===total;
    markAll.indeterminate=count>0 && count<total;
    for (const row of rows) {
      row.checked=all ? !ids.has(row.value) : ids.has(row.value);
      row.closest('tr').classList.toggle('boleto-batch-selected',row.checked);
    }
    counter.textContent=`${count} de ${total} selecionados`;
    submit.disabled=!count;
    try { sessionStorage.setItem(key,JSON.stringify({all,ids:[...ids]})); }
    catch { /* Storage is optional for the current page. */ }
  }
  markAll.addEventListener('change',()=>{
    all=markAll.checked;
    ids.clear();
    refresh();
  });
  for (const row of rows) row.addEventListener('change',()=>{
    if (row.checked!==all) ids.add(row.value);
    else ids.delete(row.value);
    refresh();
  });
  form.addEventListener('formdata',event=>{
    event.formData.set('modo',all?'todos':'selecionados');
    for(const id of ids) event.formData.append('boleto',id);
  });
  form.addEventListener('submit',()=>{ submit.disabled=true; submit.textContent='Preparando revisão…'; });
  window.addEventListener('pageshow',()=>{ submit.textContent='Enviar cobranças por e-mail'; refresh(); });
  refresh();
}
const confirm=document.querySelector('[data-boleto-confirm]');
confirm?.addEventListener('submit',()=>{
  const submit=confirm.querySelector('button');
  submit.disabled=true;
  submit.textContent='Confirmando…';
});
