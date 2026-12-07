import './aviso-local-layout.js';
// One open intention at a time keeps the editorial list readable.
const intentions = [...document.querySelectorAll('.care-intencoes details')];
for (const current of intentions) {
  current.addEventListener('toggle', () => {
    if (current.open) for (const other of intentions) if (other !== current) other.open = false;
  });
}

// Pause decorative scene animation outside the viewport; no scroll interception.
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) entry.target.classList.toggle('care-cena-pausada', !entry.isIntersecting);
  });
  document.querySelectorAll('.care-cena-escuta').forEach((scene) => observer.observe(scene));
}
