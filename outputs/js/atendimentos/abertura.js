const origem = document.querySelector(".mesa__oraculo");
const destino = document.querySelector(".acervo-capa img");
const reduzir = matchMedia("(prefers-reduced-motion: reduce)");

origem.addEventListener("click", (evento) => {
  if (evento.ctrlKey || evento.metaKey || evento.altKey || evento.shiftKey) return;
  document.querySelector("[data-oracle-sample=buzios]")?.click();
  if (reduzir.matches || !document.startViewTransition || document.querySelector("#lista-oraculos").hidden) return;
  evento.preventDefault();
  const conchas = origem.querySelector("img");
  conchas.style.viewTransitionName = "conchas-potala";
  const transicao = document.startViewTransition(() => {
    conchas.style.viewTransitionName = "";
    destino.style.viewTransitionName = "conchas-potala";
    location.hash = "lista-oraculos";
    document.querySelector("#lista-oraculos").scrollIntoView({behavior:"instant"});
    document.querySelector("#lista-oraculos-titulo").focus({preventScroll:true});
  });
  transicao.finished.finally(() => { destino.style.viewTransitionName = ""; conchas.style.viewTransitionName = ""; });
});
