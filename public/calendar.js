const compact = matchMedia('(max-width: 640px)');
const monthLabel = new Intl.DateTimeFormat('pt-BR', {month:'long',year:'numeric',timeZone:'UTC'});
const monthOnly = new Intl.DateTimeFormat('pt-BR', {month:'short',timeZone:'UTC'});
const dateLabel = new Intl.DateTimeFormat('pt-BR', {dateStyle:'full',timeZone:'UTC'});
const today = new Intl.DateTimeFormat('sv-SE', {
  year:'numeric',month:'2-digit',day:'2-digit',timeZone:'America/Recife',
}).format(new Date());
const iso = date => date.toISOString().slice(0,10);
const asDate = value => new Date((value.length === 7 ? value+'-01' : value)+'T12:00:00Z');
const shortDate = value => value ? value.split('-').reverse().join('/') : 'dd/mm/aaaa';
let active;
let fieldCount = 0;

export function positionPopover(element, anchor, preferAbove = false) {
  const rect = anchor.getBoundingClientRect();
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  const left = Math.max(12, Math.min(rect.left, document.documentElement.clientWidth - width - 12));
  const below = rect.bottom + 8;
  const above = rect.top - height - 8;
  const top = below + height <= innerHeight - 12 ? below :
    preferAbove && above >= 12 ? above : Math.max(12, Math.min(below, innerHeight - height - 12));
  element.style.left = left+'px';
  element.style.top = top+'px';
}

function close(focus = false) {
  if (!active) return;
  const {calendar,trigger,to} = active;
  active = undefined;
  if (to) calendar.hidden = true;
  else calendar.hidePopover();
  trigger.setAttribute('aria-expanded','false');
  if (focus) trigger.focus({preventScroll:true});
}

export function closeCalendarWithin(container) {
  if (active && container.contains(active.trigger)) close();
}

function refresh(field) {
  const {trigger,from,to,mode} = field;
  const value = from.value;
  trigger.querySelector('[data-range-start]').textContent = mode === 'month'
    ? (value ? value.split('-').reverse().join('/') : 'mm/aaaa') : shortDate(value);
  trigger.classList.toggle('has-range', Boolean(value || to?.value));
  if (to) {
    trigger.querySelector('[data-range-end]').textContent = shortDate(to.value);
  } else {
    trigger.disabled = from.matches(':disabled') || from.readOnly;
    if (from.validity.valid) {
      trigger.removeAttribute('aria-invalid');
      field.error.hidden = true;
    }
  }
}

function isAllowed(field, value) {
  if (field.to) return true;
  const {validator,from} = field;
  validator.min = from.min;
  validator.max = from.max;
  validator.step = from.step;
  validator.value = value;
  return validator.validity.valid;
}

function choice(field, value, text, label) {
  const {from,to,mode} = field;
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.day = value;
  button.textContent = text;
  button.disabled = !isAllowed(field,value);
  button.setAttribute('aria-label',label);
  button.setAttribute('aria-pressed', String(value === from.value || value === to?.value));
  if (value === today.slice(0,mode === 'month' ? 7 : 10)) {
    button.setAttribute('aria-current',mode === 'month' ? 'true' : 'date');
  }
  if (to && from.value && to.value && value > from.value && value < to.value) {
    button.classList.add('in-range');
  }
  return button;
}

function dayMonth(field, month) {
  const section = document.createElement('div');
  section.className = 'charge-calendar-month';
  const title = document.createElement('h3');
  title.textContent = monthLabel.format(month);
  const grid = document.createElement('div');
  grid.className = 'charge-calendar-days';
  for (const label of ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb']) {
    const name = document.createElement('span');
    name.className = 'charge-weekday';
    name.textContent = label;
    grid.append(name);
  }
  for (let i=0; i<month.getUTCDay(); i++) grid.append(document.createElement('span'));
  const date = new Date(month);
  while (date.getUTCMonth() === month.getUTCMonth()) {
    grid.append(choice(field,iso(date),String(date.getUTCDate()),dateLabel.format(date)));
    date.setUTCDate(date.getUTCDate()+1);
  }
  section.append(title,grid);
  return section;
}

function render(field) {
  const {calendar,mode,selectingEnd,month,from} = field;
  const range = mode === 'range';
  const year = month.getUTCFullYear();
  const root = calendar.querySelector('[data-range-months]');
  const instruction = calendar.querySelector('[data-range-instruction]');
  if (mode === 'month') {
    instruction.textContent = String(year);
    const grid = document.createElement('div');
    grid.className = 'charge-calendar-days charge-calendar-year';
    for (let index=0; index<12; index++) {
      const date = new Date(Date.UTC(year,index,1,12));
      grid.append(choice(field,iso(date).slice(0,7),monthOnly.format(date).replace('.',''),monthLabel.format(date)));
    }
    root.replaceChildren(grid);
  } else {
    instruction.textContent = range ? (selectingEnd ? 'Selecione a data final' : 'Selecione a data inicial') : 'Selecione uma data';
    const months = [dayMonth(field,month)];
    if (range && !compact.matches) {
      const next = new Date(month);
      next.setUTCMonth(next.getUTCMonth()+1);
      months.push(dayMonth(field,next));
    }
    root.replaceChildren(...months);
  }
  const prev = calendar.querySelector('[data-month-step="-1"]');
  const next = calendar.querySelector('[data-month-step="1"]');
  const min = from.min || '1900-01';
  const max = from.max || '2199-12';
  const key = iso(month).slice(0,7);
  prev.disabled = mode === 'month' ? year <= Number(min.slice(0,4)) : key <= min.slice(0,7);
  next.disabled = mode === 'month' ? year >= Number(max.slice(0,4))
    : key >= (range && !compact.matches ? '2199-11' : max.slice(0,7));
  if (!range || !compact.matches) positionPopover(calendar,field.trigger,true);
}

function setMonth(field, value) {
  const month = asDate(value);
  month.setUTCDate(1);
  if (field.to && !compact.matches && iso(month).startsWith('2199-12')) month.setUTCMonth(10);
  field.month = month;
}

function toggle(field) {
  if (active === field) { close(true); return; }
  if (field.trigger.disabled) return;
  close();
  active = field;
  const {calendar,trigger,from,to} = field;
  const fallback = from.min && today < from.min ? from.min : from.max && today > from.max ? from.max : today;
  setMonth(field,from.value || to?.value || calendar.closest('[data-today]')?.dataset.today || fallback);
  field.selectingEnd = Boolean(to && from.value && !to.value);
  if (to) calendar.hidden = false;
  else calendar.showPopover({source:trigger});
  trigger.setAttribute('aria-expanded','true');
  render(field);
  const focus = calendar.querySelector('[aria-pressed=true]:enabled, [aria-current]:enabled') ??
    calendar.querySelector('[data-day]:enabled') ?? calendar.querySelector('[data-range-close]');
  focus.focus({preventScroll:true});
}

function select(field, value) {
  const {from,to,calendar} = field;
  if (!to) {
    from.value = value;
    from.dispatchEvent(new Event('input',{bubbles:true}));
    from.dispatchEvent(new Event('change',{bubbles:true}));
    close(true);
    return;
  }
  if (field.selectingEnd) {
    [from.value,to.value] = [from.value,value].sort();
    refresh(field);
    close(true);
    return;
  }
  from.value = value;
  to.value = '';
  field.selectingEnd = true;
  refresh(field);
  render(field);
  calendar.querySelector('[data-day="'+value+'"]')?.focus({preventScroll:true});
}

function bind(field) {
  const {calendar,trigger,mode,from,to} = field;
  refresh(field);
  trigger.addEventListener('click', () => toggle(field));
  calendar.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-range-close')) { close(true); return; }
    if (button.hasAttribute('data-range-clear')) {
      if (to) {
        from.value = to.value = '';
        refresh(field);
        close(true);
      } else select(field,'');
      return;
    }
    if (button.dataset.monthStep) {
      field.month.setUTCMonth(field.month.getUTCMonth()+Number(button.dataset.monthStep)*(mode==='month'?12:1));
      render(field);
      if (button.disabled) calendar.querySelector('[data-day]:enabled')?.focus();
      return;
    }
    if (button.dataset.day) select(field,button.dataset.day);
  });
  calendar.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const rowSize = mode === 'month' ? 3 : 7;
    const step = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-rowSize,ArrowDown:rowSize}[event.key];
    const value = event.target.dataset.day;
    if (!step || !value) return;
    event.preventDefault();
    const next = asDate(value);
    if (mode === 'month') next.setUTCMonth(next.getUTCMonth()+step);
    else next.setUTCDate(next.getUTCDate()+step);
    if (next.getUTCFullYear() < 1900 || next.getUTCFullYear() > 2199) return;
    const target = iso(next).slice(0,mode === 'month' ? 7 : 10);
    if (!isAllowed(field,target)) return;
    const selector = '[data-day="'+target+'"]';
    if (!calendar.querySelector(selector)) {
      setMonth(field,target);
      render(field);
    }
    calendar.querySelector(selector)?.focus();
  });
}

for (const field of document.querySelectorAll('[data-charge-range]')) {
  bind({mode:'range',trigger:field.querySelector('[data-range-trigger]'),
    calendar:field.querySelector('[data-range-calendar]'),
    from:field.querySelector('[name$="_de"]'),to:field.querySelector('[name$="_ate"]')});
}

const inputSelector = 'input:is([type=date],[type=month]):not([data-hub-calendar])';
const template = document.querySelector('#hub-calendar-template');
const fields = new WeakMap();

function enhance(from) {
  if (!from.matches(inputSelector)) return;
  const mode = from.type;
  const {firstElementChild:calendar,lastElementChild:icon} = template.content.cloneNode(true);
  const id = 'hub-calendar-'+(++fieldCount);
  calendar.id = id;
  calendar.classList.add('hub-calendar-single');
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'charge-range-trigger hub-calendar-trigger';
  trigger.setAttribute('aria-expanded','false');
  trigger.setAttribute('aria-controls',id);
  trigger.setAttribute('aria-haspopup','dialog');
  const label = [...from.labels].map(item=>item.textContent.trim()).join(' ');
  const value = document.createElement('span');
  value.dataset.rangeStart = '';
  value.className = 'charge-range-value';
  value.id = id+'-value';
  const name = document.createElement('span');
  name.hidden = true;
  name.id = id+'-label';
  name.textContent = label || (mode === 'month' ? 'Mês' : 'Data');
  trigger.setAttribute('aria-labelledby',name.id+' '+value.id);
  trigger.append(name,value,icon);
  const error = document.createElement('small');
  error.hidden = true;
  error.className = 'hub-calendar-error';
  error.id = id+'-error';
  trigger.setAttribute('aria-describedby',error.id);
  from.after(trigger,error);
  // Keep the popover inside its form so a dynamically replaced form also removes its calendar.
  (from.form ?? from.closest('dialog') ?? document.body).append(calendar);
  from.dataset.hubCalendar = '';
  from.tabIndex = -1;
  from.setAttribute('aria-hidden','true');
  if (from.autofocus) {
    from.autofocus = false;
    trigger.autofocus = true;
    if (document.activeElement === from) trigger.focus();
  }
  if (mode === 'month') {
    calendar.querySelector('[data-month-step="-1"]').ariaLabel = 'Ano anterior';
    calendar.querySelector('[data-month-step="1"]').ariaLabel = 'Próximo ano';
  }
  const validator = from.cloneNode();
  validator.required = false;
  if (from.hasAttribute('value')) validator.defaultValue = from.defaultValue;
  const field = {mode,from,trigger,calendar,error,validator};
  fields.set(from,field);
  bind(field);
  from.addEventListener('click', event => { event.preventDefault(); toggle(field); });
  from.addEventListener('input', () => refresh(field));
  from.addEventListener('change', () => refresh(field));
  from.addEventListener('invalid', event => {
    event.preventDefault();
    trigger.setAttribute('aria-invalid','true');
    error.textContent = from.validationMessage;
    error.hidden = false;
    if (!document.activeElement?.matches('.hub-calendar-trigger[aria-invalid]')) trigger.focus();
  });
  calendar.addEventListener('toggle', event => {
    if (event.newState === 'closed' && active === field && !calendar.matches(':popover-open')) close();
  });
  from.form?.addEventListener('reset', () => requestAnimationFrame(() => refresh(field)));
}

document.querySelectorAll(inputSelector).forEach(enhance);
document.addEventListener('beforetoggle', event => {
  if (event.newState !== 'open' || !(event.target instanceof HTMLDialogElement)) return;
  for (const input of event.target.querySelectorAll('[data-hub-calendar]')) {
    refresh(fields.get(input));
  }
}, true);
new MutationObserver(records => {
  for (const record of records) {
    if (record.type === 'attributes') {
      const field = fields.get(record.target);
      if (field) refresh(field);
      continue;
    }
    for (const node of record.addedNodes) {
      if (!(node instanceof Element)) continue;
      if (node.matches(inputSelector)) enhance(node);
      node.querySelectorAll(inputSelector).forEach(enhance);
    }
  }
}).observe(document.body,{childList:true,subtree:true,attributeFilter:['disabled','readonly','min','max','value']});

document.addEventListener('click', event => {
  if (!active?.to || event.composedPath().includes(active.trigger) || event.composedPath().includes(active.calendar)) return;
  close();
});
function placeActive() {
  if (active?.trigger.isConnected && (!active.to || !compact.matches)) positionPopover(active.calendar,active.trigger,true);
}
window.addEventListener('resize',placeActive);
window.addEventListener('scroll',placeActive,{passive:true,capture:true});
compact.addEventListener('change', () => { if (active) render(active); });
