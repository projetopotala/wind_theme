export function conectarConsultas({ abertura, campo, atualizar }) {
  const aplicar = (consulta, origem = "diretorio") => {
    campo.value = consulta;
    if (origem !== "abertura") abertura?.dispatchEvent(new CustomEvent("resource-hero:set-query", { detail: { query: consulta } }));
    atualizar();
  };
  campo.addEventListener("input", () => aplicar(campo.value));
  abertura?.addEventListener("resource-hero:query-change", (evento) => aplicar(evento.detail.query, "abertura"));
  return aplicar;
}
