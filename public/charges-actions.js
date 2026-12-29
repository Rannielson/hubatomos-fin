let positionMenu;
for (const menu of document.querySelectorAll('.charge-actions-menu')) {
  const trigger=document.querySelector('[popovertarget="'+menu.id+'"]');
  const links=[...menu.querySelectorAll('a')];
  function position(){
    const rect=trigger.getBoundingClientRect();
    const left=Math.max(8,Math.min(rect.right-menu.offsetWidth,innerWidth-menu.offsetWidth-8));
    const top=rect.bottom+menu.offsetHeight+8<=innerHeight ? rect.bottom+4 : Math.max(8,rect.top-menu.offsetHeight-4);
    menu.style.left=left+'px';
    menu.style.top=top+'px';
  }
  menu.addEventListener('toggle',event=>{
    const open=event.newState==='open';
    trigger.setAttribute('aria-expanded',String(open));
    if (open) {
      positionMenu=position;
      position();
    } else if (positionMenu===position) positionMenu=undefined;
  });
  menu.addEventListener('keydown',event=>{
    const index=links.indexOf(document.activeElement);
    const next=event.key==='ArrowDown' ? (index+1)%links.length :
      event.key==='ArrowUp' ? (index+links.length-1)%links.length : null;
    if (next===null) return;
    event.preventDefault();
    links[next].focus();
  });
}
window.addEventListener('scroll',()=>positionMenu?.(),{passive:true});
window.addEventListener('resize',()=>positionMenu?.());
