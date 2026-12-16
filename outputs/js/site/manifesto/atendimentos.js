function texto(chave, secao, rotulo, seletor, text) {
  return { chave, tipo: "texto", secao, rotulo, seletor, original: { text } };
}

function botao(chave, secao, rotulo, seletor, text, href, destinoFixo = false) {
  return { chave, tipo: "botao", secao, rotulo, seletor, original: { text, href }, ...(destinoFixo ? { fixo: ["href"] } : {}) };
}

export default Object.freeze({
  slug: "atendimentos",
  arquivo: "atendimentos.html",
  titulo: "Atendimentos",
  elementos: [
    texto("apresentacao-h1-1", "Apresentação", "Primeira linha do título", "#inicio-titulo", "Todo cuidado"),
    texto("apresentacao-p-2", "Apresentação", "Chamada", "#inicio .p2-deck", "Você chegou à página de atendimentos do Instituto Potala."),
    texto("apresentacao-p-4", "Acolhimento", "Orientação para a primeira visita", "#abertura-conversar p", "Os Caminhos de Cuidado são vastos. No Potala, eles se traduzem em atendimentos de saúde, terapias complementares, práticas integrativas, sistemas tradicionais, atividades corporais, abordagens holísticas e jornadas de autoconhecimento."),
    botao("apresentacao-botao-1", "Apresentação", "Solicitar atendimento", ".p2-header-book", "Agendamento", "#atendimento", true),
    texto("apresentacao-h2-1", "Caminhos", "Título da seção", "#caminhos-title", "Qual é o seu caminho hoje?"),
    texto("apresentacao-p-6", "Caminhos", "Descrição", "#caminhos .p2-sectiondesc", "Chegou a hora de conhecer as modalidades do Potala. Explore por nome, categoria ou formato, conheça suas propostas e aprofunde a descoberta em cada ficha. A escolha de uma técnica não substitui a avaliação de um profissional habilitado quando ela é necessária."),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-h3-1", "Caminhos", "Corpo", "#caminho-corpo h3", "Corpo, toque e movimento"),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-p-1", "Caminhos", "Sobre o corpo", "#caminho-corpo p", "Explore massagens, técnicas manuais e práticas corporais. As fichas explicam como cada atendimento acontece."),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-h3-2", "Caminhos", "Escuta", "#caminho-escuta h3", "Escuta e acolhimento"),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-p-2", "Caminhos", "Sobre a escuta", "#caminho-escuta p", "Conte o que está vivendo. A Recepção pode ajudar a entender as abordagens e a encontrar um primeiro passo."),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-h3-3", "Caminhos", "Energia e presença", "#caminho-presenca h3", "Energia e presença"),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-p-3", "Caminhos", "Sobre energia e presença", "#caminho-presenca p", "Conheça práticas contemplativas e energéticas, como Reiki e harmonização. Cada ficha descreve a proposta da prática."),
    texto("atlas-ciclos-titulo", "Caminhos", "Símbolos e ciclos", "#caminho-simbolos h3", "Símbolos e ciclos"),
    texto("atlas-ciclos-texto", "Caminhos", "Sobre símbolos e ciclos", "#caminho-simbolos p", "Conheça leituras que usam cartas, runas e mapas para refletir sobre perguntas e momentos de vida."),
    texto("compreender-vem-antes-de-escolher-p-1", "Acolhimento", "Chamada", "#recepcao .p2-eyebrow", "Recepção"),
    texto("compreender-vem-antes-de-escolher-h2-1", "Acolhimento", "Título da seção", "#recepcao-titulo", "Vamos conversar"),
    texto("compreender-vem-antes-de-escolher-p-2", "Acolhimento", "Descrição", "#recepcao .p2-sectiondesc", "A seção Recepção representa o principal ambiente de orientação do Ecossistema Potala. Sua finalidade é acolher o visitante, compreender suas necessidades, esclarecer dúvidas e conduzi-lo, de maneira simples e natural, aos diferentes ambientes do Portal."),
    botao("compreender-vem-antes-de-escolher-botao-1", "Acolhimento", "Conversar com a Recepção", "#inicio .p2-hero-copy .p2-actions a:nth-child(2)", "Conversar com a Recepção", "#recepcao"),
    texto("apresentacao-h2-3", "Acesso", "Título da seção", "#access-title", "O cuidado começa por onde você está."),
    texto("o-cuidado-precisa-caber-na-vida-real-h3-1", "Acesso", "Modalidades", "#acesso article:nth-child(1) h3", "Presencial e online"),
    texto("o-cuidado-precisa-caber-na-vida-real-p-1", "Acesso", "Sobre as modalidades", "#acesso article:nth-child(1) p", "O formato depende da oferta e do profissional."),
    texto("o-cuidado-precisa-caber-na-vida-real-h3-2", "Acesso", "Ambulatórios", "#acesso article:nth-child(2) h3", "Ambulatórios"),
    texto("o-cuidado-precisa-caber-na-vida-real-p-2", "Acesso", "Sobre os ambulatórios", "#acesso article:nth-child(2) p", "Programas que podem oferecer atendimentos com valores reduzidos. A Recepção informa quais estão abertos, os critérios e quando há formação supervisionada."),
    texto("o-cuidado-precisa-caber-na-vida-real-h3-3", "Acesso", "Atendimento solidário", "#acesso article:nth-child(3) h3", "Atendimento solidário"),
    texto("o-cuidado-precisa-caber-na-vida-real-p-3", "Acesso", "Sobre atendimento solidário", "#acesso article:nth-child(3) p", "Ações solidárias e comunitárias têm condições próprias. Confirme as próximas iniciativas, a disponibilidade e como participar."),
    texto("oraculos-e-linguagens-de-autoconhecimento-h2-1", "Oráculos", "Título da seção", "#oraculos-titulo", "Oráculos"),
    texto("atlas-oraculos-intro", "Oráculos", "Introdução", "#oraculos .p2-sectiondesc", "Tarôs, Runas, Baralhos e outros sistemas oraculares têm histórias, imagens e linguagens próprias. Neste território, eles são apresentados como práticas simbólicas e interpretativas, distintas de diagnósticos e tratamentos de saúde. Conheça as tradições, compare as abordagens e descubra quais leituras despertam sua curiosidade."),
    texto("atlas-astrologias-intro", "Astrologias", "Introdução", "#astrologias .p2-sectiondesc", "Observe o céu em outra cidade ou horário e compare as leituras moderna, tradicional e védica. Use o guia abaixo do mapa para conhecer as escolas de astrologia."),
    texto("voce-nao-precisa-escolher-sozinho-h2-1", "Primeiro passo", "Título da seção", "#closing-title", "Você não precisa sair daqui com todas as respostas"),
    texto("voce-nao-precisa-escolher-sozinho-p-2", "Primeiro passo", "Descrição", "#closing-title + p", "Talvez baste ter encontrado uma pergunta melhor, um caminho possível, uma técnica que merece ser conhecida ou alguém com quem conversar."),
    botao("voce-nao-precisa-escolher-sozinho-botao-1", "Primeiro passo", "Solicitar atendimento", "#primeiro-passo .p2-actions .p2-textlink", "Solicitar atendimento", "/meu-potala/atendimentos", true),
    botao("voce-nao-precisa-escolher-sozinho-botao-2", "Primeiro passo", "Falar com a Recepção", "#primeiro-passo .p2-actions .p2-primary", "Falar com a Recepção", "#recepcao"),
    {
      chave: "outras-partes-da-pagina-imagem-1", tipo: "imagem", secao: "Primeiro passo",
      rotulo: "Imagem de acolhimento", seletor: "#primeiro-passo > img", original: { src: "media/profissionais-encontro.webp", alt: "" },
    },
    texto("rodape-p-1", "Rodapé", "Identificação", ".p2-footer > a:first-child", "Instituto Cultural Potala · Indaiatuba, SP"),
    botao("rodape-botao-1", "Rodapé", "Voltar à Travessia", ".p2-footer > a:last-child", "Voltar à Travessia ↗", "travessia.html"),
  ],
});
