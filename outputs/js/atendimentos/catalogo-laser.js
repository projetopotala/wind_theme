import { iniciarLaserFlow } from "./laser-flow.js";

const secao = document.querySelector("[data-care-catalog]");
const palco = secao?.querySelector("[data-laser-palco]");
const canvas = palco?.querySelector("canvas");
const cartao = secao?.querySelector("[data-laser-cartao]");

if (palco && canvas && cartao) {
  try {
    iniciarLaserFlow(palco, canvas, {
      surfaceRef: { current: cartao },
      beamPosition: 0.6,
      color: "#3847ff",
      intensity: 1.8,
      beamWidth: 1.5,
      flare: 1.5,
      spread: 1.5,
      spill: 1,
      fog: 0.2,
      dust: 1.6,
      streaks: 1.5,
      dots: 1,
      pulse: 1.5,
      speed: 1.5,
      seed: 3,
      mouseInteraction: true,
      intro: true,
    });
  } catch {
    /* Sem WebGL2 a seção permanece como cartão escuro estático. */
  }
}
