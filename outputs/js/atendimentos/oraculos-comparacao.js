const form = document.querySelector('[data-comparador]');
const status = document.querySelector('[data-comparador-status]');
const results = document.querySelector('[data-comparador-resultados]');

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

async function initialize() {
  try {
    // The existing institutional fiches are the single source of truth.
    const items = [...document.querySelectorAll('[data-oraculo]')].map((node) => ({
      id: node.id,
      name: node.querySelector('h3').textContent.trim(),
      description: node.querySelector('h3 + p').textContent.trim(),
    }));
    const fields = form.querySelector('.comparador-campos');
    for (let index = 0; index < 3; index += 1) {
      const label = element('label', `Modalidade ${index + 1}${index === 2 ? ' (opcional)' : ''}`);
      const select = document.createElement('select');
      select.name = `modalidade-${index}`;
      select.append(new Option('Selecione uma modalidade', ''));
      for (const item of items) select.append(new Option(item.name, item.id));
      label.append(select);
      fields.append(label);
    }
    const restored = new URLSearchParams(location.search).getAll('comparar').slice(0, 3);
    [...fields.querySelectorAll('select')].forEach((select, index) => {
      if (items.some((item) => item.id === restored[index])) select.value = restored[index];
    });
    document.addEventListener('oraculo-comparar', (event) => {
      if (!items.some((item) => item.id === event.detail)) return;
      const selects = [...fields.querySelectorAll('select')];
      if (selects.some((select) => select.value === event.detail)) {
        status.textContent = 'Esta modalidade já está selecionada.';
      } else {
        const available = selects.find((select) => !select.value);
        if (available) {
          available.value = event.detail;
          status.textContent = 'Modalidade adicionada. Selecione outra ou compare suas escolhas.';
        } else status.textContent = 'Já há três modalidades selecionadas. Altere uma escolha para incluir outra.';
      }
      fields.querySelector('select').focus();
      form.scrollIntoView({ block: 'center', behavior: 'auto' });
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const ids = [...new FormData(form).values()].filter(Boolean);
      const unique = [...new Set(ids)];
      if (unique.length < 2 || unique.length !== ids.length) {
        status.textContent = 'Escolha duas ou três modalidades diferentes para comparar.';
        return;
      }
      results.replaceChildren();
      for (const id of unique) {
        const item = items.find((entry) => entry.id === id);
        if (!item) continue;
        const article = document.createElement('article');
        article.append(element('h3', item.name), element('p', item.description));
        article.append(element('h4', 'Formato, duração e profissionais'));
        article.append(element('p', 'Dependem da oferta publicada. Consulte a ficha e confirme disponibilidade antes de solicitar.'));
        article.append(element('h4', 'Limites'));
        article.append(element('p', 'Leitura simbólica e interpretativa; não oferece diagnóstico nem certeza sobre o futuro.'));
        const link = element('a', 'Conhecer a ficha e consultar o próximo passo ↗');
        link.href = `#${item.id}`;
        article.append(link);
        results.append(article);
      }
      status.textContent = `${unique.length} modalidades em comparação.`;
      const url = new URL(location.href);
      url.searchParams.delete('comparar');
      unique.forEach((id) => url.searchParams.append('comparar', id));
      history.replaceState(null, '', url);
    });
    form.addEventListener('reset', () => {
      results.replaceChildren();
      status.textContent = 'Escolhas limpas. Você pode começar outra comparação.';
      const url = new URL(location.href);
      url.searchParams.delete('comparar');
      history.replaceState(null, '', url);
    });
    if (restored.length >= 2) form.requestSubmit();
  } catch {
    form.hidden = true;
    status.textContent = 'Não foi possível carregar a comparação. As fichas abaixo continuam disponíveis. Recarregue a página para tentar novamente.';
  }
}

if (form) initialize();
