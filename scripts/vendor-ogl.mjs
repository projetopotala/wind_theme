/**
 * Copia só o pedaço do ogl que a seda da abertura usa.
 *
 * O site publicado serve `outputs/` estático. Importar `ogl` pelo npm no
 * navegador não resolve. A lista também não é escrita à mão: sai das
 * importações relativas de Renderer, Program, Mesh, Texture, RenderTarget
 * e Triangle, para uma versão nova não deixar um irmão de fora.
 *
 *   node scripts/vendor-ogl.mjs
 */
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "node_modules", "ogl", "src");
const vendorDir = path.join(root, "outputs", "vendor", "ogl", "src");

const ENTRADAS = [
  "core/Renderer.js",
  "core/Program.js",
  "core/Mesh.js",
  "core/RenderTarget.js",
  "core/Texture.js",
  "extras/Triangle.js",
];

function irmaosDe(codigo, arquivo) {
  const pasta = path.posix.dirname(arquivo);
  const encontrados = [];
  for (const [, alvo] of codigo.matchAll(/from\s*["'](\.[^"']+)["']/g)) {
    let relativo = path.posix.normalize(path.posix.join(pasta, alvo));
    if (!relativo.endsWith(".js")) relativo += ".js";
    encontrados.push(relativo);
  }
  return encontrados;
}

await rm(vendorDir, { recursive: true, force: true });

const pendentes = [...ENTRADAS];
const copiados = new Set();

while (pendentes.length) {
  const arquivo = pendentes.pop();
  if (copiados.has(arquivo)) continue;
  copiados.add(arquivo);

  const codigo = await readFile(path.join(srcDir, arquivo), "utf8");
  const destino = path.join(vendorDir, arquivo);
  await mkdir(path.dirname(destino), { recursive: true });
  await copyFile(path.join(srcDir, arquivo), destino);
  for (const irmao of irmaosDe(codigo, arquivo)) pendentes.push(irmao);
}

const entry = `export { Renderer } from "./src/core/Renderer.js";
export { Program } from "./src/core/Program.js";
export { Mesh } from "./src/core/Mesh.js";
export { RenderTarget } from "./src/core/RenderTarget.js";
export { Texture } from "./src/core/Texture.js";
export { Triangle } from "./src/extras/Triangle.js";
`;
await mkdir(path.dirname(path.join(root, "outputs", "vendor", "ogl", "entry.js")), { recursive: true });
const { writeFile } = await import("node:fs/promises");
await writeFile(path.join(root, "outputs", "vendor", "ogl", "entry.js"), entry);

console.log(`ogl copiado para outputs/vendor/ogl/: ${[...copiados].sort().join(", ")}.`);
