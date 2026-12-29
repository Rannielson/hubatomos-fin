const dialog=document.querySelector('#liquidate-dialog');
const form=dialog.querySelector('form');
const caption=dialog.querySelector('#liquidate-dialog-caption');
const error=dialog.querySelector('.app-notice.is-error');
let trigger;

for (const button of document.querySelectorAll('[data-liquidate]')) {
  button.addEventListener('click',()=>{
    trigger=button;
    caption.textContent=button.dataset.expenseLabel;
    form.elements.id.value=button.dataset.liquidate;
    form.elements.paid.value=form.elements.paid.max;
    form.elements.payment_account.value='';
    form.elements.observation.value='';
    if (error) error.hidden=true;
    dialog.showModal();
    form.elements.payment_account.focus();
  });
}
dialog.addEventListener('close',()=>{
  if (!dialog.open) trigger?.focus({preventScroll:true});
});
