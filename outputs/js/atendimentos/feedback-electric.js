// Adaptação leve do ElectricBorder para o formulário estático de Atendimentos.
// O traço acompanha o contorno; canvas é decorativo e não interfere nos campos.
export function iniciarBordaEletrica(doc = document, win = window) {
  const form = doc.querySelector("[data-care-feedback]");
  const canvas = form?.querySelector("[data-care-feedback-electric]");
  if (!form || !canvas || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return () => {};
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  const pad = 12;
  const radius = 18;
  let width = 0;
  let height = 0;
  let visible = true;
  let active = false;
  let frame = 0;

  function resize() {
    const box = form.getBoundingClientRect();
    const ratio = Math.min(win.devicePixelRatio || 1, 2);
    width = box.width;
    height = box.height;
    canvas.width = Math.max(1, Math.round((width + pad * 2) * ratio));
    canvas.height = Math.max(1, Math.round((height + pad * 2) * ratio));
    ctx.setTransform(ratio, 0, 0, ratio, pad, pad);
    wake();
  }

  function perimeterPoint(distance) {
    const r = Math.min(radius, width / 2, height / 2);
    const horizontal = width - 2 * r;
    const vertical = height - 2 * r;
    const quarter = Math.PI * r / 2;
    const perimeter = 2 * (horizontal + vertical) + 4 * quarter;
    let d = ((distance % perimeter) + perimeter) % perimeter;
    if (d < horizontal) return [r + d, 0];
    d -= horizontal;
    if (d < quarter) return [width - r + r * Math.cos(-Math.PI / 2 + d / r), r + r * Math.sin(-Math.PI / 2 + d / r)];
    d -= quarter;
    if (d < vertical) return [width, r + d];
    d -= vertical;
    if (d < quarter) return [width - r + r * Math.cos(d / r), height - r + r * Math.sin(d / r)];
    d -= quarter;
    if (d < horizontal) return [width - r - d, height];
    d -= horizontal;
    if (d < quarter) return [r + r * Math.cos(Math.PI / 2 + d / r), height - r + r * Math.sin(Math.PI / 2 + d / r)];
    d -= quarter;
    if (d < vertical) return [0, height - r - d];
    d -= vertical;
    return [r + r * Math.cos(Math.PI + d / r), r + r * Math.sin(Math.PI + d / r)];
  }

  function draw(now) {
    frame = 0;
    if (!visible || doc.hidden || !width || !height) return;
    ctx.clearRect(-pad, -pad, width + pad * 2, height + pad * 2);
    ctx.beginPath();
    ctx.roundRect(.75, .75, width - 1.5, height - 1.5, radius);
    ctx.strokeStyle = "rgba(171, 121, 62, .72)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const perimeter = 2 * (width + height - 4 * radius) + 2 * Math.PI * radius;
    const speed = active ? .15 : .07;
    for (let strand = 0; strand < 3; strand++) {
      const start = now * speed + strand * perimeter / 3;
      ctx.beginPath();
      for (let step = 0; step <= 28; step++) {
        const d = start + step * 3.5;
        const [x, y] = perimeterPoint(d);
        const [beforeX, beforeY] = perimeterPoint(d - .4);
        const [afterX, afterY] = perimeterPoint(d + .4);
        const length = Math.hypot(afterX - beforeX, afterY - beforeY) || 1;
        const flicker = Math.sin(step * 2.8 + now * .009 + strand * 3) * (active ? 2.2 : 1.3);
        const px = x - (afterY - beforeY) / length * flicker;
        const py = y + (afterX - beforeX) / length * flicker;
        if (step === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = active ? "rgba(255, 237, 190, .96)" : "rgba(237, 193, 116, .85)";
      ctx.lineWidth = active ? 2 : 1.5;
      ctx.shadowColor = "#e8b25e";
      ctx.shadowBlur = active ? 16 : 9;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    frame = win.requestAnimationFrame(draw);
  }

  function wake() { if (!frame && visible && !doc.hidden) frame = win.requestAnimationFrame(draw); }
  const enter = () => { active = true; wake(); };
  const leave = () => { active = false; };
  const observer = new win.IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) wake(); });
  const resizer = new win.ResizeObserver(resize);
  observer.observe(form);
  resizer.observe(form);
  form.addEventListener("pointerenter", enter);
  form.addEventListener("pointerleave", leave);
  form.addEventListener("focusin", enter);
  form.addEventListener("focusout", leave);
  doc.addEventListener("visibilitychange", wake);
  resize();
  return () => {
    win.cancelAnimationFrame(frame);
    observer.disconnect();
    resizer.disconnect();
    form.removeEventListener("pointerenter", enter);
    form.removeEventListener("pointerleave", leave);
    form.removeEventListener("focusin", enter);
    form.removeEventListener("focusout", leave);
    doc.removeEventListener("visibilitychange", wake);
  };
}

if (typeof document !== "undefined") iniciarBordaEletrica();
