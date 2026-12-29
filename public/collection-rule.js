const template=document.querySelector('#collection-step-template');
for (const trigger of document.querySelectorAll('[data-collection-dialog]')) {
  const dialog=document.getElementById(trigger.dataset.collectionDialog);
  trigger.addEventListener('click',()=>dialog.showModal());
  dialog.addEventListener('close',()=>trigger.focus({preventScroll:true}));
}

for (const form of document.querySelectorAll('[data-collection-editor]')) {
  const fields=form.querySelector('[data-collection-fields]');
  const add=form.querySelector('[data-collection-add]');
  const refresh=()=>{ add.disabled=fields.childElementCount>=12; };
  add.addEventListener('click',()=>{
    const field=template.content.firstElementChild.cloneNode(true);
    fields.append(field);
    refresh();
    field.querySelector('input').focus();
  });
  fields.addEventListener('click',event=>{
    const button=event.target.closest('[data-collection-remove]');
    if (!button) return;
    const field=button.closest('[data-collection-step]');
    const next=field.nextElementSibling ?? field.previousElementSibling;
    field.remove();
    refresh();
    (next?.querySelector('input') ?? add).focus();
  });
  refresh();
}
