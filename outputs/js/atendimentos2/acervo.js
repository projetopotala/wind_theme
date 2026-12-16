import { ASTROLOGIAS, EXPERIENCIAS_ORACULARES, FONTES, TECNICAS } from "../atendimentos/conteudo-especialidades.js";
import { editorialDaTecnica } from "../atendimentos/tecnicas-editorial.js";
import { contextoOracular } from "./contexto-oraculos.js";

export const grupos = new Map([
  ["Massagens e técnicas manuais", "categoria-massagens"],
  ["Movimento e postura", "categoria-movimento"],
  ["Psicologia, escuta e relações", "categoria-escuta"],
  ["Medicina chinesa e práticas integrativas", "categoria-medicina-chinesa"],
  ["Nutrição, florais e cuidados naturais", "categoria-florais"],
  ["Reiki, cristais e harmonização energética", "categoria-reiki"],
  ["Radiestesia e outras práticas energéticas", "categoria-radiestesia"],
  ["Práticas espirituais e xamânicas", "categoria-espirituais"],
  ["Leituras simbólicas e numerologia", "categoria-leituras"],
]);
const fontesEspecificas = {
  "Massagem Terapêutica": "https://www.institutopotala.com/massagemterapeutica",
  "Leitura do Desenho Humano": "https://www.institutopotala.com/leituradodesenhohumano",
  "Leitura do Kin Maia": "https://www.institutopotala.com/leituradokinmaia",
  "Astrologia Moderna": "https://www.institutopotala.com/astrologiamoderna",
};
const fotografiasAstro = [
  "01-astrocartografia.jpg", "02-cabalistica.jpg", "03-chinesa-da-yun.jpg", "04-relacional.jpg", "05-vocacional.jpg", "06-vedica.png",
  "07-chinesa-ming-shu.jpg", "08-cigana.jpg", "09-investimento.jpg", "10-eletiva.jpg", "11-esoterica.jpg", "12-humanista.jpg",
  "13-medica.jpg", "14-preditiva.jpg", "15-transpessoal.jpg", "16-arquetipica.jpg", "17-carmica.jpg", "18-chinesa-ming-gua.jpg",
  "19-chinesa-zi-ping.jpg", "20-classica.jpg", "21-draconiana.jpg", "22-empresarial.jpg", "23-horaria.jpg", "24-infantil.jpg",
  "25-moderna.jpg", "26-pre-natal.jpg", "27-tradicional.jpg",
];
export const normalizar = texto => texto.normalize("NFD").replace(/\p{Mark}/gu,"").toLowerCase();
const slug = texto => normalizar(texto).replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");

export const contextoPorFamilia = {
  "Massagens e técnicas manuais": "Práticas com diferentes formas de toque e percepção corporal. Nas fichas você pode ver como cada sessão costuma ser conduzida.",
  "Movimento e postura": "Explore práticas de movimento, postura e mobilidade e confira como cada uma é orientada.",
  "Psicologia, escuta e relações": "Esta família reúne abordagens de escuta, métodos psicológicos e recursos expressivos. Consulte a formação exigida para a prática que procura.",
  "Medicina chinesa e práticas integrativas": "Conheça práticas com origens distintas, entre elas tradições chinesas de cuidado. Cada ficha apresenta o recurso usado na sessão.",
  "Nutrição, florais e cuidados naturais": "As fichas explicam a proposta de cada prática e ajudam a preparar perguntas sobre orientação profissional, preparos e materiais.",
  "Reiki, cristais e harmonização energética": "Práticas de bem-estar e espiritualidade. A ficha descreve como o encontro acontece e quais recursos podem fazer parte dele.",
  "Radiestesia e outras práticas energéticas": "Conheça os instrumentos e as linguagens que cada abordagem emprega. Pergunte como a interpretação é apresentada durante a sessão.",
  "Práticas espirituais e xamânicas": "As fichas ajudam a situar as práticas em suas tradições e a entender se a experiência é individual ou coletiva.",
  "Leituras simbólicas e numerologia": "Linguagens interpretativas para refletir sobre perguntas pessoais. Algumas usam nome ou data de nascimento como ponto de partida.",
};
const fotosProprias = new Set(["calatonia", "drenagem-linfatica", "massagem-ayurvedica-abhyanga", "massagem-calmaria", "massagem-chinesa-tui-na", "massagem-com-liberacao-miofascial", "massagem-com-pedras-quentes", "massagem-desportiva", "massagem-facial"]);

export const tecnicas = [...TECNICAS].map(([nome, tecnica]) => {
  const { imagem, leituras } = editorialDaTecnica(nome, grupos.get(tecnica.categoria));
  const id = slug(nome);
  return {
    ...tecnica, nome, id, tipo: "tecnicas",
    imagem: fotosProprias.has(id) ? `media/atendimentos2/${id}.webp` : imagem,
    fonte: fontesEspecificas[nome] || FONTES.tecnicas,
    leituras: leituras.map(([href,titulo]) => [href.replace("atendimentos.html#leitura-", "#leitura-").replace("atendimentos.html#astrologias", "#astrologias"),titulo]),
  };
});
export const astrologias = Object.entries(ASTROLOGIAS).map(([nome,[resumo,experiencia]],i) => ({
  id: slug(nome), tipo: "astrologias", nome, resumo, experiencia, categoria: "Astrologias",
  imagem: `media/astrologias/${fotografiasAstro[i]}`,
  fonte: fontesEspecificas[nome] || FONTES.astrologias,
  leituras: [],
}));

let requisicao;
export function lerOraculos() {
  requisicao ??= fetch("oraculos.html").then(async resposta => {
    if (!resposta.ok) throw new Error("Acervo de oráculos indisponível.");
    const acervo = new DOMParser().parseFromString(await resposta.text(), "text/html");
    return [...acervo.querySelectorAll("[data-oraculo][id]")].map(item => {
      const nome = item.querySelector("h3").textContent.trim();
      const grupo = item.closest("[data-oraculo-grupo]")?.getAttribute("aria-labelledby");
      const categoria = acervo.getElementById(grupo)?.textContent.trim() || "Oráculos";
      return {
        id: item.id, tipo: "oraculos", nome, grupo, categoria, contexto: contextoOracular(item.id, grupo),
        resumo: item.querySelector("h3 + p")?.textContent.trim(),
        experiencia: EXPERIENCIAS_ORACULARES[item.id] || "Leve a pergunta que deseja explorar e confirme com o profissional como a leitura é conduzida.",
        imagem: item.querySelector("img")?.getAttribute("src") || "media/atendimentos-editorial/oraculos.webp",
        fonte: item.id === "baralho-cigano" ? "https://www.institutopotala.com/baralhocigano" : FONTES.oraculos,
        leituras: [[`oraculos.html#${item.id}`, "Ler no acervo de Oráculos"]],
      };
    });
  }).catch(erro => { requisicao = undefined; throw erro; });
  return requisicao;
}
