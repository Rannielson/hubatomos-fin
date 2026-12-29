const openers=new WeakMap();

document.addEventListener('click',event=>{
  const button=event.target.closest('[data-profile-payment-review]');
  if (!button) return;
  const dialog=document.getElementById(button.dataset.profilePaymentReview);
  if (!(dialog instanceof HTMLDialogElement)) return;
  openers.set(dialog,button);
  dialog.showModal();
});

document.addEventListener('close',event=>{
  const button=openers.get(event.target);
  if (!button) return;
  openers.delete(event.target);
  if (button.isConnected) button.focus({preventScroll:true});
},true);
