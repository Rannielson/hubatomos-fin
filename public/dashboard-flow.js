const plot = document.querySelector('.dashboard-flow-plot');

if (plot) {
  for (const label of document.querySelectorAll('[data-flow-y]')) {
    label.style.top = label.dataset.flowY + '%';
  }
  const points = [...plot.querySelectorAll('[data-flow-point]')];
  const tooltip = plot.querySelector('[data-flow-tooltip]');
  function showTooltip(point) {
    const {cashDayDate,income,expense,net} = point.dataset;
    tooltip.textContent = [cashDayDate, 'Entradas '+income, 'Saídas '+expense, 'Saldo do dia '+net].join('\n');
    tooltip.hidden = false;
    const center = point.offsetLeft + point.offsetWidth / 2;
    const rightLimit = plot.clientWidth - tooltip.offsetWidth - 4;
    tooltip.style.left = Math.max(4, Math.min(rightLimit, center - tooltip.offsetWidth / 2)) + 'px';
  }
  for (const [index,point] of points.entries()) {
    point.addEventListener('focus', () => showTooltip(point));
    point.addEventListener('blur', () => { tooltip.hidden = true; });
    point.addEventListener('pointerenter', () => showTooltip(point));
    point.addEventListener('pointerleave', () => { tooltip.hidden = true; });
    point.addEventListener('keydown', event => {
      const indexByKey = {ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:points.length-1};
      const target = points[indexByKey[event.key]];
      if (!target) return;
      event.preventDefault();
      point.tabIndex = -1;
      target.tabIndex = 0;
      target.focus();
    });
  }
}
