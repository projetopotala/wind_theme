import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const endpoint = process.env.CHROME_CDP_URL || "http://127.0.0.1:9333";
const site = process.env.PIX_DEMO_URL || "http://127.0.0.1:4173/pix-demo-harness.html";
const output = path.resolve(process.env.PIX_DEMO_OUTPUT || "evidencias/pix-demo-01");
const widths = [320, 390, 768, 1366];

const target = await fetch(`${endpoint}/json/new?${encodeURIComponent(site)}`, { method: "PUT" }).then((response) => {
  if (!response.ok) throw new Error(`Chrome CDP indisponível: HTTP ${response.status}`);
  return response.json();
});
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let nextId = 0;
const pending = new Map();
socket.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  if (!message.id || !pending.has(message.id)) return;
  const { resolve, reject } = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) reject(new Error(message.error.message));
  else resolve(message.result);
});

function command(method, params = {}) {
  const id = ++nextId;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function esperarCarregamento(tipo = "atendimento") {
  for (let tentativa = 0; tentativa < 50; tentativa += 1) {
    const { result } = await command("Runtime.evaluate", {
      expression: `document.readyState === 'complete' && Boolean(document.querySelector('[data-pix-demo=${tipo}]:not([hidden])'))`,
      returnByValue: true,
    });
    if (result.value) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("A página demonstrativa não concluiu a montagem.");
}

await mkdir(output, { recursive: true });
await command("Page.enable");
await command("Runtime.enable");

for (const width of widths) {
  const height = width <= 390 ? 900 : 1000;
  await command("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 768,
    screenWidth: width,
    screenHeight: height,
  });
  await command("Page.navigate", { url: `${site}?abrir=atendimento&viewport=${width}` });
  await esperarCarregamento();
  const { result: metrics } = await command("Runtime.evaluate", {
    expression: "({ innerWidth, scrollWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth })",
    returnByValue: true,
  });
  if (metrics.value.scrollWidth > width || metrics.value.bodyWidth > width) {
    throw new Error(`Overflow horizontal em ${width}px: ${JSON.stringify(metrics.value)}`);
  }
  const screenshot = await command("Page.captureScreenshot", { format: "png", fromSurface: true });
  await writeFile(path.join(output, `pix-demo-${width}.png`), Buffer.from(screenshot.data, "base64"));
  console.log(`${width}px: viewport real, sem overflow horizontal`);
}

await command("Emulation.setDeviceMetricsOverride", {
  width: 390,
  height: 900,
  deviceScaleFactor: 1,
  mobile: true,
  screenWidth: 390,
  screenHeight: 900,
});
await command("Page.navigate", { url: `${site}?abrir=curso&viewport=390` });
await esperarCarregamento("curso");
const courseScreenshot = await command("Page.captureScreenshot", { format: "png", fromSurface: true });
await writeFile(path.join(output, "pix-demo-curso-390.png"), Buffer.from(courseScreenshot.data, "base64"));

socket.close();
await fetch(`${endpoint}/json/close/${target.id}`);
