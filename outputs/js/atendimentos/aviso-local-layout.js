// Preserve the security warning; reserve its measured height so it cannot hide content.
function measure() {
  const warning = document.getElementById('erro-ambiente');
  if (!warning || warning.dataset.layoutObserved) return;
  warning.dataset.layoutObserved = 'true';
  const update = () => document.documentElement.style.setProperty('--care-warning-height', `${warning.getBoundingClientRect().height}px`);
  update();
  if ('ResizeObserver' in window) new ResizeObserver(update).observe(warning);
}
measure();
new MutationObserver(measure).observe(document.body, { childList: true });
