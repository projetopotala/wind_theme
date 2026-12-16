import { editorialDaTecnica } from "./tecnicas-editorial.js";
import { TECNICAS } from "./conteudo-especialidades.js";
import { revelarElemento } from "./movimento.js";

const secao = document.getElementById("tecnicas");
const galeria = secao.querySelector("[data-tecnicas-circulos]");
const palco = galeria.querySelector("[data-circulos-palco]");
const orbita = galeria.querySelector("[data-circulos-orbita]");
const familias = galeria.querySelector("[data-circulos-familia]");
const titulo = galeria.querySelector("[data-circulos-titulo]");
const resumo = galeria.querySelector("[data-circulos-resumo]");
const imagem = galeria.querySelector("[data-circulos-imagem]");
const detalhes = galeria.querySelector("[data-circulos-abrir]");
const pausa = galeria.querySelector("[data-circulos-pausa]");
const status = galeria.querySelector("[data-circulos-status]");
const indice = galeria.querySelector("[data-circulos-indice]");
const passos = [...galeria.querySelectorAll("[data-circulos-pagina]")];
const grupos = [...secao.querySelectorAll(".care-tecnicas-grupo")];
const reduzir = matchMedia("(prefers-reduced-motion: reduce)");
const estreito = matchMedia("(max-width: 650px)");
let pagina = 0;
let atual;
let chave;
let parada = false;

function itensDoGrupo(grupo) {
  return [...grupo.querySelectorAll("li:not([hidden])")]
    .map(item => {
      const botao = item.querySelector(".care-elenco-detalhe");
      const nome = botao?.textContent.trim() || item.textContent.trim();
      return { nome, imagem: editorialDaTecnica(nome, grupo.id).imagem };
    });
}

function mostrar(item) {
  if (item === atual) return;
  atual = item;
  imagem.src = item.imagem;
  titulo.textContent = item.nome;
  resumo.textContent = TECNICAS.get(item.nome)?.resumo || "";
  for (const botao of orbita.children) botao.toggleAttribute("data-tecnica-em-foco", botao.dataset.nome === atual.nome);
  revelarElemento(titulo, 6);
}

function abrir(item, acionador, superficie) {
  document.dispatchEvent(new CustomEvent("potala:abrir-tecnica", {detail:{nome:item.nome, acionador, superficie}}));
}

function criarCirculo(item, posicao, total) {
  const internos = total <= 4 ? 0 : Math.min(4, total - 4);
  const interno = posicao < internos;
  const quantidade = interno ? internos : total - internos;
  const ordem = interno ? posicao : posicao - internos;
  const graus = ordem * 360 / quantidade - (interno ? 98 : 126);
  const botao = document.createElement("button");
  botao.type = "button";
  botao.className = "tecnicas-circulos__botao";
  botao.dataset.nome = item.nome;
  botao.toggleAttribute("data-anel-interno", interno);
  botao.setAttribute("aria-label", item.nome);
  botao.title = item.nome;
  botao.style.setProperty("--posicao", `${graus}deg`);
  const foto = document.createElement("img");
  foto.alt = "";
  foto.width = foto.height = 128;
  foto.decoding = "async";
  foto.loading = "lazy";
  foto.src = item.imagem;
  botao.append(foto);
  botao.addEventListener("focus", () => mostrar(item));
  botao.addEventListener("pointerenter", () => mostrar(item));
  botao.addEventListener("click", () => abrir(item, botao, foto));
  return botao;
}

function pintar() {
  const disponiveis = grupos.filter(grupo => !grupo.hidden);
  galeria.hidden = !disponiveis.length;
  if (!disponiveis.length) return;
  const opcao = disponiveis.find(grupo => grupo.id === familias.value) || disponiveis[0];
  for (const item of familias.options) item.disabled = !disponiveis.some(grupo => grupo.id === item.value);
  if (opcao.id !== familias.value) {
    familias.value = opcao.id;
    pagina = 0;
  }
  const itens = itensDoGrupo(opcao);
  const tamanho = estreito.matches ? 6 : 9;
  const paginas = Math.max(1, Math.ceil(itens.length / tamanho));
  pagina = Math.min(pagina, paginas - 1);
  passos[0].disabled = pagina === 0;
  passos[1].disabled = pagina === paginas - 1;
  indice.textContent = `${pagina + 1} / ${paginas}`;
  const visiveis = itens.slice(pagina * tamanho, (pagina + 1) * tamanho);
  const selecionados = JSON.stringify([opcao.id, tamanho, visiveis.map(item => item.nome)]);
  if (selecionados === chave) return;
  chave = selecionados;
  orbita.replaceChildren(...visiveis.map((item, i) => criarCirculo(item, i, visiveis.length)));
  if (!visiveis.length) {
    galeria.hidden = true;
    return;
  }
  mostrar(visiveis.find(item => item.nome === atual?.nome) || visiveis[0]);
  status.textContent = `${opcao.querySelector("summary span").textContent}. ${itens.length} técnicas. Página ${pagina + 1} de ${paginas}.`;
  const capa = opcao.querySelector("summary img").getAttribute("src");
  secao.style.setProperty("--tecnicas-capa", `url("${capa}")`);
}

function escolherFamilia(id) {
  const grupo = grupos.find(grupo => grupo.id === id && !grupo.hidden);
  if (!grupo) return;
  familias.value = id;
  pagina = 0;
  pintar();
}

for (const grupo of grupos) {
  familias.add(new Option(grupo.querySelector("summary span").textContent, grupo.id));
  grupo.querySelector("summary").addEventListener("click", () => escolherFamilia(grupo.id));
}
familias.addEventListener("change", () => escolherFamilia(familias.value));
detalhes.addEventListener("click", () => abrir(atual, detalhes, imagem));
document.addEventListener("praca:familia", evento => escolherFamilia(evento.detail));
document.addEventListener("click", evento => {
  const link = evento.target.closest('a[href^="#categoria-"]');
  if (link) escolherFamilia(link.hash.slice(1));
});
for (const botao of passos) {
  botao.addEventListener("click", () => { pagina += Number(botao.dataset.circulosPagina); pintar(); });
}
pausa.addEventListener("click", () => {
  parada = !parada;
  pausa.textContent = parada ? "Retomar círculos" : "Pausar círculos";
  pausa.setAttribute("aria-pressed", String(parada));
  palco.toggleAttribute("data-pausado", parada);
});
function respeitarPreferencia() { pausa.hidden = reduzir.matches; }
reduzir.addEventListener("change", respeitarPreferencia);
estreito.addEventListener("change", pintar);
new MutationObserver(pintar).observe(secao.querySelector(".care-tecnicas-grupos"), {
  subtree:true, attributes:true, attributeFilter:["hidden"],
});
if ("IntersectionObserver" in window) {
  new IntersectionObserver(([entrada]) => {
    palco.toggleAttribute("data-fora", !entrada.isIntersecting);
  }).observe(palco);
}
respeitarPreferencia();
pintar();
