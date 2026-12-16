import { EXPERIENCIAS_ORACULARES } from "./conteudo-especialidades.js";

const byId = (id) => document.getElementById(id);
const rooms = [...document.querySelectorAll(".room")];
const entrance = byId("praca");
const cabinet = byId("oraculos");
const pick = byId("oracle-pick");
const other = byId("other");
const compareButton = byId("compare-btn");
const fiche = byId("case");
const institutional = "https://wind-theme.vercel.app/";
let entries = new Map();
let loading;
let restoreFocus;

function activeRoom(moveFocus = false) {
  const selected = rooms.find((room) => room.id === location.hash.slice(1));
  const home = !selected;
  entrance.hidden = !home;
  document.querySelector(".legend").hidden = !home;
  document.querySelector(".inside").hidden = home;
  for (const room of rooms) {
    room.hidden = room !== selected;
    room.classList.toggle("room-active", room === selected);
  }
  if (selected === cabinet) loadOracles();
  if (moveFocus) {
    const heading = selected?.querySelector("h2") || byId("title");
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
    window.scrollTo({top:0,behavior:"instant"});
  }
}
document.documentElement.classList.add("enhanced");
window.addEventListener("hashchange", () => activeRoom(true));

function node(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function renderPair() {
  const pair = byId("pair");
  pair.replaceChildren();
  for (const id of [pick.value, other.value]) {
    const item = entries.get(id);
    if (!item) continue;
    const article = document.createElement("article");
    const family = node("p", item.family);
    family.className = "eyeline";
    const action = node("a", "Abrir ficha e agendamento →");
    action.href = institutional + "oraculos.html#" + item.id;
    action.addEventListener("click", (event) => openFiche(event, item, action));
    article.append(family, node("h4",item.name), node("p",item.summary), action);
    pair.append(article);
  }
}

function renderSelection() {
  const item = entries.get(pick.value);
  if (!item) return;
  byId("oracle-art").src = item.image;
  byId("oracle-family").textContent = item.family;
  byId("oracle-name").textContent = item.name;
  byId("oracle-desc").textContent = item.summary;
  byId("oracle-details").href = institutional + "oraculos.html#" + item.id;
  for (const option of other.options) option.disabled = option.value === pick.value;
  if (other.value === pick.value) other.value = [...other.options].find(option => !option.disabled)?.value || "";
  if (!byId("compare").hidden) renderPair();
}

function openFiche(event, item, source) {
  if (!item || typeof fiche.showModal !== "function" || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  restoreFocus = source;
  byId("case-family").textContent = item.family;
  byId("case-title").textContent = item.name;
  byId("case-desc").textContent = item.summary;
  byId("case-session").textContent = EXPERIENCIAS_ORACULARES[item.id] || "Leve ao encontro a pergunta que deseja explorar e confirme com o profissional como a leitura é conduzida.";
  const destination = new URL("atendimentos.html",institutional);
  destination.searchParams.set("busca",item.name);
  destination.hash = "catalogo";
  byId("case-book").href = destination.href;
  const reception = new URL("https://wa.me/5519997766131");
  reception.searchParams.set("text", "Olá! Gostaria de consultar o agendamento de " + item.name + " no Instituto Potala.");
  byId("case-help").href = reception.href;
  fiche.showModal();
  byId("close-case").focus();
}

async function loadOracles() {
  if (loading) return loading;
  byId("room-status").textContent = "Abrindo o acervo…";
  loading = (async () => {
    const response = await fetch("oraculos.html");
    if (!response.ok) throw new Error("Acervo indisponível");
    const catalogue = new DOMParser().parseFromString(await response.text(),"text/html");
    const items = [...catalogue.querySelectorAll("[data-oraculo]")].map((entry) => {
      const group = entry.closest("[data-oraculo-grupo]");
      return {id:entry.id, name:entry.querySelector("h3").textContent.trim(), summary:entry.querySelector("h3 + p").textContent.trim(), family:catalogue.getElementById(group.getAttribute("aria-labelledby")).textContent.trim(), image:entry.querySelector("img").getAttribute("src")};
    });
    if (!items.length) throw new Error("Acervo vazio");
    entries = new Map(items.map(item => [item.id,item]));
    for (const select of [pick,other]) select.replaceChildren(...items.map(item => new Option(item.name,item.id)));
    pick.value = entries.has("baralho-cigano") ? "baralho-cigano" : items[0].id;
    other.value = entries.has("buzios") ? "buzios" : items[1]?.id || "";
    pick.disabled = false;
    compareButton.hidden = items.length < 2;
    byId("room-status").textContent = "";
    renderSelection();
  })().catch(() => {
    byId("room-status").textContent = "A seleção completa está temporariamente indisponível. A ficha e o acervo do Instituto continuam acessíveis.";
    loading = undefined;
  });
  return loading;
}
pick.addEventListener("change",renderSelection);
other.addEventListener("change",renderPair);
compareButton.addEventListener("click",() => {
  const panel = byId("compare");
  panel.hidden = !panel.hidden;
  compareButton.setAttribute("aria-expanded",String(!panel.hidden));
  compareButton.textContent = panel.hidden ? "Comparar duas leituras" : "Recolher comparação";
  if (!panel.hidden) { renderPair(); other.focus(); }
});
byId("oracle-details").addEventListener("click", (event) => openFiche(event,entries.get(pick.value),event.currentTarget));
byId("close-case").addEventListener("click", () => fiche.close());
fiche.addEventListener("close", () => restoreFocus?.focus());
activeRoom();
