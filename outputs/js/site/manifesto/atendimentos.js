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
    texto("apresentacao-p-1", "Apresentação", "Identificação", "#inicio .atlas-eyebrow", "Instituto Potala · Indaiatuba"),
    texto("apresentacao-h1-1", "Apresentação", "Título principal", "#care-title", "Atendimentos"),
    texto("apresentacao-p-2", "Apresentação", "Chamada", "#inicio .atlas-hero__line", "O cuidado começa por onde você está."),
    texto("apresentacao-p-4", "Apresentação", "Descrição", "#inicio .atlas-hero__lead", "Explore práticas corporais, abordagens de escuta e leituras simbólicas. Encontre uma consulta ou converse com quem pode ajudar você a escolher."),
    botao("atlas-abrir-guia", "Apresentação", "Abrir guia", "#inicio .atlas-button--primary", "Encontrar meu caminho", "#caminhos", true),
    botao("apresentacao-botao-1", "Apresentação", "Solicitar atendimento", "#inicio .atlas-button--glass", "Solicitar atendimento", "/meu-potala/atendimentos", true),
    texto("apresentacao-h2-1", "Caminhos", "Título da seção", "#caminhos-title", "Por onde você quer começar?"),
    texto("apresentacao-p-6", "Caminhos", "Descrição", "#caminhos .atlas-section-head > p", "Escolha o que faz sentido para o seu momento e veja por onde começar."),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-h3-1", "Caminhos", "Corpo", "#caminho-corpo h3", "Corpo, toque e movimento"),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-p-1", "Caminhos", "Sobre o corpo", "#caminho-corpo p", "Explore massagens, técnicas manuais e práticas corporais. As fichas explicam como cada atendimento acontece."),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-h3-2", "Caminhos", "Escuta", "#caminho-escuta h3", "Escuta e acolhimento"),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-p-2", "Caminhos", "Sobre a escuta", "#caminho-escuta p", "Conte o que está vivendo. A Recepção pode ajudar a entender as abordagens e a encontrar um primeiro passo."),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-h3-3", "Caminhos", "Energia e presença", "#caminho-presenca h3", "Energia e presença"),
    texto("mais-de-150-possibilidades-sem-uma-resposta-unica-p-3", "Caminhos", "Sobre energia e presença", "#caminho-presenca p", "Conheça práticas contemplativas e energéticas, como Reiki e harmonização. Cada ficha descreve a proposta da prática."),
    texto("atlas-ciclos-titulo", "Caminhos", "Símbolos e ciclos", "#caminho-simbolos h3", "Símbolos e ciclos"),
    texto("atlas-ciclos-texto", "Caminhos", "Sobre símbolos e ciclos", "#caminho-simbolos p", "Conheça leituras que usam cartas, runas e mapas para refletir sobre perguntas e momentos de vida."),
    texto("compreender-vem-antes-de-escolher-p-1", "Acolhimento", "Chamada", "#orientacao .atlas-eyebrow", "A primeira conversa"),
    texto("compreender-vem-antes-de-escolher-h2-1", "Acolhimento", "Título da seção", "#orientation-title", "Compreender vem antes de escolher."),
    texto("compreender-vem-antes-de-escolher-p-2", "Acolhimento", "Descrição", "#orientation-title + p", "Se você ainda tem dúvidas, comece pela Recepção. A equipe apresenta o Instituto, explica como funciona a primeira visita e ajuda a consultar formatos e disponibilidade."),
    botao("compreender-vem-antes-de-escolher-botao-1", "Acolhimento", "Conversar com a Recepção", "#orientacao .atlas-button--primary", "Conversar com a Recepção", "recepcao.html#fale-conosco"),
    texto("apresentacao-h2-3", "Acesso", "Título da seção", "#access-title", "Cuidado que cabe na sua rotina."),
    texto("o-cuidado-precisa-caber-na-vida-real-h3-1", "Acesso", "Modalidades", "#acesso article:nth-child(1) h3", "Presencial e online"),
    texto("o-cuidado-precisa-caber-na-vida-real-p-1", "Acesso", "Sobre as modalidades", "#acesso article:nth-child(1) p", "O formato depende da oferta e do profissional."),
    texto("o-cuidado-precisa-caber-na-vida-real-h3-2", "Acesso", "Ambulatórios", "#acesso article:nth-child(2) h3", "Ambulatórios"),
    texto("o-cuidado-precisa-caber-na-vida-real-p-2", "Acesso", "Sobre os ambulatórios", "#acesso article:nth-child(2) p", "Atendimentos com valores reduzidos vinculados a práticas e programas do Instituto."),
    texto("o-cuidado-precisa-caber-na-vida-real-h3-3", "Acesso", "Atendimento solidário", "#acesso article:nth-child(3) h3", "Atendimento solidário"),
    texto("o-cuidado-precisa-caber-na-vida-real-p-3", "Acesso", "Sobre atendimento solidário", "#acesso article:nth-child(3) p", "A Recepção informa as condições de acesso e as próximas iniciativas."),
    texto("oraculos-e-linguagens-de-autoconhecimento-h2-1", "Oráculos", "Título da seção", "#lista-oraculos-titulo", "Oráculos"),
    texto("atlas-oraculos-intro", "Oráculos", "Introdução", "#lista-oraculos .atlas-territory-intro", "Cartas, tarôs, runas e outras linguagens para refletir sobre perguntas e ciclos."),
    texto("atlas-astrologias-intro", "Astrologias", "Introdução", "#astrologias-titulo + p", "Acompanhe o céu em tempo real e encontre uma leitura a partir da pergunta que você quer explorar."),
    texto("voce-nao-precisa-escolher-sozinho-h2-1", "Primeiro passo", "Título da seção", "#closing-title", "Você não precisa escolher sozinho."),
    texto("voce-nao-precisa-escolher-sozinho-p-2", "Primeiro passo", "Descrição", "#closing-title + p", "Uma conversa pode ajudar a encontrar um atendimento que faça sentido para o seu momento."),
    botao("voce-nao-precisa-escolher-sozinho-botao-1", "Primeiro passo", "Solicitar atendimento", "#primeiro-passo .atlas-button--glass", "Solicitar atendimento", "/meu-potala/atendimentos", true),
    botao("voce-nao-precisa-escolher-sozinho-botao-2", "Primeiro passo", "Falar com a Recepção", "#primeiro-passo .atlas-button--primary", "Falar com a Recepção", "recepcao.html#fale-conosco"),
    {
      chave: "outras-partes-da-pagina-imagem-1", tipo: "imagem", secao: "Primeiro passo",
      rotulo: "Imagem de acolhimento", seletor: "#primeiro-passo > img", original: { src: "media/profissionais-encontro.webp", alt: "" },
    },
    texto("rodape-p-1", "Rodapé", "Identificação", ".care-footer > p", "Instituto Cultural Potala · Indaiatuba, SP"),
    botao("rodape-botao-1", "Rodapé", "Voltar à Travessia", ".care-footer > a", "Voltar à travessia", "travessia.html"),
  ],
});
