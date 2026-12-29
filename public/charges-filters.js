import { closeCalendarWithin, positionPopover } from './calendar.js';

const panel = document.querySelector('#charge-filter-panel');
const opener = document.querySelector('[popovertarget="charge-filter-panel"]:not([popovertargetaction])');
const compact = matchMedia('(max-width: 640px)');

function place() {
  if (!panel.matches(':popover-open')) return;
  if (compact.matches) {
    panel.style.removeProperty('top');
    panel.style.removeProperty('left');
  } else positionPopover(panel,opener);
}

panel.addEventListener('toggle', event => {
  opener.setAttribute('aria-expanded',String(event.newState === 'open'));
  if (event.newState === 'open') place();
  else closeCalendarWithin(panel);
});
window.addEventListener('resize',place);
window.addEventListener('scroll',place,{passive:true});
if (panel.hasAttribute('data-reopen')) panel.showPopover();
