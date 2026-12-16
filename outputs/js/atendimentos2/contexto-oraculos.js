const acervoTarot = ["https://www.metmuseum.org/perspectives/tarot-2", "The Met · História e estrutura do tarô"];
const colecaoTarot = ["https://www.vam.ac.uk/articles/tarot-cards", "Victoria and Albert Museum · História do tarô"];
const warburg = ["https://warburg.sas.ac.uk/news-events/blogs/tarot-origins-afterlives-conversation-director-co-curator-bill-sherman", "Warburg Institute · Tarô e suas releituras"];

const historias = {
  "baralho-do-ze-pelintra": {
    historia: "Na Jurema Sagrada e no Catimbó nordestino, Seu Zé Pelintra é reconhecido como mestre. Em vertentes da Umbanda, também é conhecido na linha dos malandros. O papel de Seu Zé e os sentidos atribuídos à sua figura variam conforme a casa e a tradição. Na edição de Eliane Arthman, esse repertório religioso e cultural inspira as imagens de um baralho autoral.",
    passos: [
      "Comece com uma situação concreta. Por exemplo: “Que limites preciso considerar antes de aceitar essa proposta?”",
      "Na tiragem, o oraculista observa as imagens e a relação entre as cartas. Pode explicar como associações como astúcia, negociação e cuidado com os próprios limites entram na leitura.",
      "Ao final, retome a pergunta e converse sobre quais escolhas estão ao seu alcance. Peça que o oraculista esclareça uma imagem ou associação que tenha ficado em aberto.",
    ],
    fontes: [
      ["https://pavaobranco.com.br/produto/ze-pelintra-versao-classica/", "Pavão Branco · Edição de Eliane Arthman"],
      ["https://periodicos.ufpe.br/revistas/revistaanthropologicas/article/download/23714/19369#page=20", "Revista Anthropológicas · Jurema e Umbanda"],
    ],
  },
  "baralho-cigano": {
    historia: "O nome Baralho Cigano é usado no Brasil para o sistema conhecido como Petit Lenormand. Ele leva o sobrenome de Marie-Anne Lenormand, cartomante francesa. Sua linguagem recorre a imagens familiares, como casa, chave e carta, que adquirem sentidos diferentes conforme as combinações.",
    passos: [
      "Escolha uma questão concreta ou uma decisão que gostaria de observar por mais de um ângulo.",
      "O oraculista pode dispor poucas cartas em sequência ou fazer uma leitura mais ampla. Uma casa ao lado de uma carta, por exemplo, pode dar margem a uma conversa sobre notícias ligadas ao lar.",
      "Peça uma leitura da combinação como um todo e observe o que muda quando ela é relacionada à sua pergunta.",
    ],
    fontes: [["https://www.horniman.ac.uk/object/1970.18/", "Horniman Museum · Cartas Lenormand"]],
  },
  "taro-de-marselha": {
    historia: "O Tarô de Marselha é uma família de baralhos impressos que se consolidou na França. Entre seus traços estão as figuras de cores marcadas e os arcanos menores numerados pela repetição dos símbolos do naipe. A disposição dessas cartas oferece outro caminho de leitura em relação aos baralhos cujos arcanos menores são ilustrados com cenas.",
    passos: [
      "Formule uma pergunta e combine o sentido de cada posição da tiragem.",
      "Observe para onde as figuras olham, como as cores reaparecem e quantos símbolos de cada naipe estão presentes.",
      "Leia as cartas em relação umas com as outras e volte à pergunta para comparar as interpretações que a tiragem abriu.",
    ],
    fontes: [colecaoTarot, acervoTarot],
  },
  "taro-de-waite": {
    historia: "Publicado em 1909, o baralho hoje chamado Rider–Waite–Smith reúne o trabalho de Arthur Edward Waite e da ilustradora Pamela Colman Smith. Suas cenas ilustradas nos arcanos menores dão papel central aos personagens, aos gestos e às paisagens, além dos números e dos naipes.",
    fontes: [colecaoTarot],
  },
  "taro-de-thoth": {
    historia: "O Tarô de Thoth nasceu da colaboração entre Aleister Crowley e a artista Frieda Harris. As pinturas de Harris, preservadas no Warburg Institute, traduzem para cor e forma um sistema de correspondências que aproxima astrologia, cabala e alquimia.",
    fontes: [warburg],
  },
  "taro-visconti-sforza": {
    historia: "Há cartas Visconti e Sforza preservadas desde o século XV. Produzidas para famílias da corte italiana, com pintura à mão e detalhes dourados, elas documentam o tarô como jogo renascentista. Quem lê com esse repertório hoje costuma trabalhar com uma edição que reproduz ou reconstitui as cartas.",
    fontes: [acervoTarot, warburg],
  },
  "runas-nordicas": {
    historia: "As runas foram sistemas de escrita usados por povos germânicos. O Elder Futhark contém 24 sinais e aparece em inscrições antigas. Hoje, alguns intérpretes usam esses sinais em leituras oraculares, atribuindo a eles sentidos que variam conforme o repertório adotado.",
    passos: [
      "Combine a pergunta e peça que o praticante diga qual alfabeto e qual repertório interpretativo usará.",
      "As peças podem ser sorteadas ou dispostas em posições combinadas. O nome da runa e seu lugar na leitura orientam a conversa.",
      "Relacione as associações apresentadas à situação trazida e pergunte como o praticante lê os sinais em conjunto.",
    ],
    fontes: [["https://historiska.se/en/explore-history/history-hub/the-first-runes/", "Museu Histórico Sueco · As primeiras runas"]],
  },
  "ogham-celta": {
    historia: "O ogham é um sistema de escrita preservado em inscrições de pedra, com forte presença na Irlanda. Sua aplicação oracular é uma releitura em que o sinal inscrito num bastão pode ser posto em relação com árvores e outros símbolos, conforme a escola que conduz a leitura.",
    fontes: [["https://data.gov.ie/dataset/ogham-in-3d", "Ogham in 3D · Inventário de inscrições"]],
  },
  "geomancia-leitura-da-terra": {
    historia: "Há registros de geomancia sob o nome ‘ilm al-raml em manuscritos do mundo islâmico. O método descrito aqui trabalha com pontos ou traços que formam 16 figuras. O suporte pode variar, da areia ao papel, conforme a prática.",
    fontes: [["https://doi.org/10.1017/irn.2023.69", "Journal of the Royal Asiatic Society · Manuscrito com tratado de geomancia"]],
  },
  "buzios": {
    historia: "A consulta com conchas de cauri está presente em tradições religiosas africanas e afro-diaspóricas. No Brasil, o jogo de búzios tem lugar em diferentes casas de Candomblé. As regras de leitura, quem tem autorização para consultar e o significado de uma configuração pertencem à linhagem que conduz o jogo.",
    passos: [
      "Na abertura, converse com a pessoa responsável pela consulta sobre sua questão e a forma de condução adotada pela casa.",
      "O praticante lança as conchas e interpreta sua configuração segundo as regras de sua tradição. O número de conchas voltadas de cada lado pode compor a leitura.",
      "Pergunte como as orientações se relacionam com a sua questão e o que pertence ao contexto religioso da casa.",
    ],
    fontes: [["https://www.metmuseum.org/met-publications/art-and-oracle-african-art-and-rituals-of-divination", "The Met · Arte e práticas divinatórias africanas"]],
  },
  "i-ching": {
    historia: "O I Ching, ou Livro das Mutações, é um clássico chinês em que 64 hexagramas organizam imagens e comentários sobre mudança. Cada figura tem seis linhas, inteiras ou partidas. Há edições com diferentes camadas de comentário e diferentes traduções dos textos.",
    passos: [
      "Formule uma pergunta sobre a mudança ou a escolha que deseja explorar.",
      "O praticante usa moedas ou outro método para formar seis linhas. A combinação permite localizar o hexagrama e ler seus textos.",
      "Quando aparecem linhas mutáveis, observe os comentários relacionados a elas e como ajudam a pensar a passagem entre configurações.",
    ],
    fontes: [["https://www.loc.gov/exhibits/world/heavens.html#obj79.1", "Biblioteca do Congresso · Cosmologia e Livro das Mutações"]],
  },
  "taro-egipcio-de-kier": {
    historia: "A versão de Kier pertence à vertente dos tarôs que incorporaram imagens e temas egípcios à cartomancia. A associação esotérica entre tarô e Egito ganhou força na Europa no fim do século XVIII. O repertório visual dessa escola pode ser entendido a partir dessa releitura histórica.",
    fontes: [colecaoTarot, warburg],
  },
  "taro-junguiano": {
    historia: "Na abordagem junguiana, as figuras do tarô são lidas à luz do conceito de arquétipo. A leitura aproxima imagens recorrentes, como jornadas e conflitos, de temas que aparecem na experiência de quem consulta. O repertório pode ser trabalhado com diferentes baralhos.",
  },
  "taro-atlante": {
    historia: "O nome alude ao imaginário da Atlântida. A referência funciona como tema da edição e organiza suas imagens, personagens e situações simbólicas. O tarô, enquanto formato de cartas, tem uma história documentada na Europa renascentista.",
    fontes: [acervoTarot],
  },
  "oraculo-de-kwan-yin": {
    historia: "Kwan Yin, também grafada Guanyin, é o nome pelo qual o bodisatva Avalokiteshvara, associado à compaixão, é conhecido na tradição budista chinesa. O oráculo descrito no acervo parte desse repertório de imagens para explorar o cuidado consigo e com outras pessoas.",
    fontes: [["https://www.metmuseum.org/perspectives/virgin-mary-guanyin", "The Met · Guanyin e as imagens da compaixão"]],
  },
  "maha-lilah-o-grande-jogo-divino": {
    historia: "Maha Lilah pertence à tradição indiana dos jogos de conhecimento. Harish Johari publicou uma versão comentada do Leela, na qual o caminho pelo tabuleiro põe em relação diferentes experiências e estados de consciência.",
    passos: [
      "Escolha um tema para acompanhar ao longo da partida e combine as regras da edição utilizada.",
      "Use os dados para avançar. Observe o significado atribuído a cada casa e as passagens que alteram o percurso.",
      "Ao final, retome alguns momentos da partida e converse sobre o que eles ajudam a perceber na questão inicial.",
    ],
    fontes: [["https://www.yoga.pro.br/wp-content/uploads/2019/11/Mahalila-Manual.pdf", "Harish Johari · Manual do Mahalila em português"]],
  },
  "runas-das-bruxas": {
    historia: "As Runas das Bruxas são um conjunto oracular de símbolos, como figuras e motivos naturais, que variam conforme a edição. O nome reúne uma prática de sorteio e um repertório próprio de imagens. O conjunto tem outra função e outra composição que o Elder Futhark, documentado em inscrições germânicas.",
    fontes: [["https://historiska.se/en/explore-history/history-hub/the-first-runes/", "Museu Histórico Sueco · Contexto das runas germânicas"]],
  },
  "dados": {
    historia: "Dados têm longa história como objetos de jogo e sorteio. Entre os exemplares antigos há dados com números e com letras, como um dado de vinte faces preservado no Metropolitan Museum. Na leitura do acervo, o resultado do lançamento é associado a um repertório de interpretações.",
    fontes: [["https://www.metmuseum.org/art/collection/search/551071", "The Met · Dado antigo de vinte faces"]],
  },
  "leitura-oracular-contextual": {
    rotulo: "Contexto da prática",
    historia: "No acervo do Instituto, este nome reúne leituras que podem combinar instrumentos como runas, dados, búzios ou cristais. Cada um traz um repertório próprio. A escolha e a sequência dos instrumentos são orientadas pela questão apresentada na sessão.",
  },
  "mandala-da-vida": {
    rotulo: "Contexto da prática",
    historia: "Nesta abordagem, a mandala é o desenho da tiragem. As cartas ocupam pontos do círculo ligados a áreas da vida. Essa disposição permite observar relações entre temas diferentes, como a vida no lar e as decisões de trabalho.",
  },
  "oraculo-de-mu": {
    historia: "A apresentação do Instituto aproxima o oráculo da leitura de fissuras em ossos e carapaças. Na China da dinastia Shang, esses suportes eram aquecidos para produzir rachaduras. Exemplares preservados também trazem inscrições ligadas às questões consultadas. A referência histórica ajuda a entender o motivo visual da prática apresentada no acervo.",
    fontes: [["https://collections.penn.museum/collections/object/76960", "Penn Museum · Osso oracular da dinastia Shang"]],
  },
  "oraculoterapia-sistemica": {
    rotulo: "Contexto da prática",
    historia: "No acervo, a abordagem sistêmica usa imagens para representar vínculos e situações que a pessoa percebe como recorrentes. A atenção à posição e às relações entre símbolos ajuda a fazer perguntas sobre o conjunto da situação.",
  },
  "quiromancia-leitura-das-maos": {
    rotulo: "Contexto da prática",
    historia: "Quiromancia é o nome dado a práticas de interpretação simbólica das mãos. Há repertórios que dão mais atenção às linhas da palma e outros que incluem a forma da mão, os dedos e suas proporções. O sentido das marcas depende da escola usada na consulta.",
  },
  "sunakas-oraculo-das-moedas-ciganas": {
    rotulo: "Contexto da prática",
    historia: "O Instituto apresenta Sunakas como uma leitura com pequenas moedas associada a tradições romani. As relações entre as peças formam o repertório visual da consulta. O praticante pode explicar de onde vem a versão utilizada e o que cada posição representa.",
  },
  "teimancia-leitura-da-borra-do-cha": {
    historia: "A leitura de folhas de chá deixou registros em manuais e em xícaras fabricadas para esse fim. Algumas peças trazem símbolos impressos na louça para orientar a associação com as folhas que ficam no fundo e nas paredes da xícara.",
    fontes: [["https://museumofwitchcraftandmagic.co.uk/object/cup-and-saucer-9/", "Museum of Witchcraft and Magic · Xícara de leitura"]],
  },
  "cafeomancia-leitura-da-borra-do-cafe": {
    rotulo: "Contexto da prática",
    historia: "Assim como a leitura de folhas de chá, a cafeomancia pertence ao conjunto de práticas que interpretam marcas deixadas na xícara. O material muda o desenho disponível para a leitura. No café, linhas, áreas de concentração e espaços vazios podem orientar a descrição das figuras.",
  },
  "ceromancia-leitura-da-cera-derretida": {
    rotulo: "Contexto da prática",
    historia: "Na forma descrita pelo Instituto, a ceromancia toma como referência os contornos que surgem quando a cera se solidifica na água. A conversa parte do que pode ser visto na forma e das associações usadas pelo praticante.",
  },
  "moksha-patam-o-jogo-da-libertacao": {
    historia: "O Moksha Patam é apresentado no acervo entre os jogos indianos ligados à história de Serpentes e Escadas. As casas e as mudanças de percurso têm um sentido moral ou espiritual, conforme a versão do tabuleiro.",
    fontes: [["https://curis.ku.dk/ws/portalfiles/portal/261451034/10.2478_bgs_2021_0003.pdf", "Board Game Studies Journal · Jogos indianos de percurso e conhecimento"]],
  },
  "oraculo-dos-cristais": {
    rotulo: "Contexto da prática",
    historia: "Neste oráculo, as pedras são tratadas como símbolos. O repertório usado na consulta pode associá-las a cores, texturas, nomes e temas. A leitura depende de como as peças são escolhidas, reunidas e interpretadas na abordagem apresentada.",
  },
  "podomancia-leitura-dos-pes": {
    rotulo: "Contexto da prática",
    historia: "Podomancia é a denominação usada no acervo para a leitura simbólica do formato e das marcas dos pés. Cada abordagem define quais aspectos observa e que sentidos atribui a eles. A descrição do que é visível vem antes da associação com a questão trazida.",
  },
};

const contextosPorGrupo = {
  "grupo-1": {
    historia: "A cartomancia tornou-se uma prática reconhecível na Europa dos séculos XVIII e XIX, quando circularam baralhos impressos para leitura. O acervo reúne também criações contemporâneas de outras origens, com imagens, autoria e repertório próprios.",
    fontes: [colecaoTarot],
  },
  "grupo-2": {
    historia: "Os baralhos de tarô documentados na Itália do século XV eram usados em jogos. A leitura divinatória ganhou circulação mais tarde. Muitas edições e escolas retomaram essa estrutura de naipes e trunfos e a reinterpretaram com outros repertórios visuais e simbólicos.",
    fontes: [acervoTarot, colecaoTarot],
  },
};

export function contextoOracular(id, grupo) {
  const cartas = grupo === "grupo-1" || grupo === "grupo-2";
  const contexto = historias[id] || contextosPorGrupo[grupo] || {};
  return {
    rotulo: contexto.rotulo || (historias[id] ? "História e origem" : "História da tradição"),
    historia: contexto.historia,
    passos: contexto.passos || [
      "Comece pela situação que trouxe você à consulta. Combine com quem conduz a leitura qual pergunta ou tema será explorado.",
      cartas
        ? "Combine a tiragem e observe como cada carta se relaciona com sua posição, com as demais imagens e com o tema da consulta."
        : "Peça que o praticante apresente o material usado e explique como interpreta as formas, os sinais ou as posições que surgem.",
      "Retome a pergunta inicial. Use a conversa para distinguir as associações simbólicas e as possibilidades que fazem sentido para você.",
    ],
    fontes: contexto.fontes || [],
  };
}
