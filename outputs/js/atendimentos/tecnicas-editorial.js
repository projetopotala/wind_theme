const colecoes = {
  "categoria-massagens": {
    foto: "massagens",
    imagens: [[/pedras quentes|relaxante|modeladora/, "oleos-e-pedras"], [/p[eé]s|podal|calatonia|palmar/, "toque-nos-pes"], [/drenagem|ayurv[eé]dica|rosto|facial/, "oleos-e-pedras"], [/massagem|miofascial|shiatsu|seitai|osteopatia/, "toque-manual"]],
    leituras: [["atendimentos.html#leitura-caminhos-de-cuidado", "Os caminhos de cuidado no Instituto"]],
  },
  "categoria-movimento": {
    foto: "movimento",
    imagens: [[/pilates|postur|equil[ií]brio|fisioterapia/, "movimento-guiado"], [/yoga|alongamento/, "yoga"]],
    leituras: [["biblioteca.html#tai-chi-equilibrio", "Estudo sobre Tai Chi e equilíbrio"], ["revista.html#tai-chi-patrimonio", "Tai Chi como patrimônio vivo"]],
  },
  "categoria-escuta": {
    foto: "escuta",
    imagens: [[/arte|desenh|expressiv|musicoter/, "oficina-expressiva"], [/psic|terapia|an[aá]lise|abordagem|aconselhamento/, "escuta-individual"]],
    leituras: [["atendimentos.html#leitura-dores-humanas", "As dores do mundo"], ["revista.html#vinculos-oms", "Conexão social e cuidado"]],
  },
  "categoria-medicina-chinesa": {
    foto: "medicina-chinesa",
    imagens: [[/cup|ventosa|gua sha/, "recursos-manuais"], [/acupuntura|auriculo|moxabust/, "instrumentos-integrativos"], [/medicina|terapia|chinesa/, "sala-integrativa"]],
    leituras: [["biblioteca.html#acupuntura-dor", "Pesquisa sobre acupuntura"], ["revista.html#brasil-pics", "Práticas integrativas na atenção primária"]],
  },
  "categoria-florais": {
    foto: "florais",
    imagens: [[/nutri[cç]|alimenta|diet/, "alimentos"], [/flor|aroma|ess[eê]ncia/, "florais"], [/erva|fitoter|natural|ayurved|naturopat/, "botanica"]],
    leituras: [["atendimentos.html#leitura-prevencao", "Prevenção e escolhas no cotidiano"]],
  },
  "categoria-reiki": {
    foto: "reiki",
    imagens: [[/crist|pedra|gem/, "cristais"], [/reiki|harmoni|energia/, "reiki"]],
    leituras: [["atendimentos.html#leitura-caminhos-de-cuidado", "Como o Instituto apresenta as práticas integrativas"]],
  },
  "categoria-radiestesia": {
    foto: "radiestesia",
    imagens: [[/radiest|p[eê]ndulo/, "pendulo"], [/radi[oô]nic|instrument|geobio/, "instrumentos-radiestesia"], [/energ|vibr|dimens|qu[aâ]nt|theta/, "geometria"]],
    leituras: [["atendimentos.html#leitura-caminhos-de-cuidado", "Tradições e diferentes formas de cuidar"]],
  },
  "categoria-espirituais": {
    foto: "espirituais",
    imagens: [[/benz|chama|vela|escuta|espiritual/, "ervas-e-luz"], [/xam[aâ]n|apometr|tambor/, "instrumento-ritual"], [/mandala|ascens|sagrad|merkabah/, "mandala"]],
    leituras: [["atendimentos.html#leitura-caminhos-de-cuidado", "Tradições culturais e caminhos de cuidado"]],
  },
  "categoria-leituras": {
    foto: "leituras",
    imagens: [[/numer|cabala/, "caderno-simbolico"], [/astrol|onda|kin|gua|quiro/, "cartas-e-graficos"], [/humano|alma|regist|leitura/, "mesa-de-leitura"]],
    leituras: [["oraculos.html", "Acervo de Oráculos do Instituto"], ["atendimentos.html#astrologias", "Astrologias e Céu de Agora"]],
  },
};

export function editorialDaTecnica(nome, familia) {
  const grupo = colecoes[familia];
  if (!grupo) return {imagem:"media/atendimentos-sala-viva.webp", leituras:[]};
  const ilustracao = grupo.imagens.find(([palavras]) => palavras.test(nome.toLowerCase()))?.[1];
  return {
    imagem: ilustracao ? `media/tecnicas-circulos/${ilustracao}.webp` : `media/tecnicas/${grupo.foto}.webp`,
    leituras: grupo.leituras,
  };
}
