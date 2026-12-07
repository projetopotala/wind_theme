import './aviso-local-layout.js';
const fiches = [...document.querySelectorAll('[data-oraculo]')];
for (const fiche of fiches) {
  const title = fiche.querySelector('h3');
  const description = fiche.querySelector('h3 + p');
  const action = fiche.querySelector('.oraculos-oferta');
  if (!title || !description || !action) continue;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'modalidade-expandir';
  button.textContent = 'Entender esta leitura';
  button.setAttribute('aria-expanded', 'false');
  description.id ||= `descricao-${fiche.id}`;
  button.setAttribute('aria-controls', description.id);
  button.setAttribute('aria-label', `Entender ${title.textContent.trim()}`);
  description.hidden = action.hidden = true;
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Recolher explicação' : 'Entender esta leitura';
    button.setAttribute('aria-label', `${open ? 'Recolher' : 'Entender'} ${title.textContent.trim()}`);
    description.hidden = action.hidden = !open;
    fiche.classList.toggle('modalidade-aberta', open);
  });
  description.after(button);
  const compare = document.createElement('button');
  compare.type = 'button';
  compare.className = 'modalidade-comparar';
  compare.textContent = 'Adicionar à comparação';
  compare.setAttribute('aria-label', `Comparar ${title.textContent.trim()}`);
  compare.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('oraculo-comparar', { detail: fiche.id }));
  });
  button.after(compare);
  // Accessible naming avoids visually repeating the modality after every action.
  const link = action.querySelector('a');
  const sr = link?.querySelector('.sr-only');
  if (sr) sr.textContent = ` sobre ${title.textContent.trim()}`;
}

function openHash() {
  const fiche = fiches.find((item) => `#${item.id}` === location.hash);
  const button = fiche?.querySelector('.modalidade-expandir');
  if (button?.getAttribute('aria-expanded') === 'false') button.click();
}
window.addEventListener('hashchange', openHash);
openHash();

// Comparison uses the same original descriptive paragraphs after controls are inserted.
document.dispatchEvent(new Event('oraculos-editorial-ready'));
