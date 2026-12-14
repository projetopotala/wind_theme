// Adaptação local do CursorGrid: o canvas reage ao cursor sem introduzir React na página estática.
export function iniciarEncontroGrid(doc = document, win = window) {
  const canvas = doc.querySelector("[data-care-encontro-grid]");
  if (!canvas || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return () => {};
  const frame = canvas.closest(".section-transition-photo");
  const ctx = canvas.getContext("2d");
  if (!frame || !ctx) return () => {};

  const cell = 60;
  const radius = 140;
  const hold = 400;
  const fade = 800;
  let width = 0;
  let height = 0;
  let pointer = null;
  let pulse = null;
  let raf = 0;
  let visible = true;
  const lit = new Map();

  const resize = () => {
    const rect = frame.getBoundingClientRect();
    const ratio = Math.min(win.devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    wake();
  };

  const draw = (now) => {
    raf = 0;
    if (!visible || doc.hidden) return;
    ctx.clearRect(0, 0, width, height);
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const pulseRadius = pulse ? Math.max(0, (now - pulse.time) * .55) : -1;
    let active = false;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = col * cell;
        const y = row * cell;
        const cx = x + cell / 2;
        const cy = y + cell / 2;
        const distance = pointer ? Math.hypot(cx - pointer.x, cy - pointer.y) : Infinity;
        const key = row * cols + col;
        if (distance < radius) lit.set(key, { value: Math.pow(1 - distance / radius, 2), time: now });
        const entry = lit.get(key);
        const age = entry ? now - entry.time : Infinity;
        const glow = entry ? entry.value * Math.min(1, Math.max(0, (hold + fade - age) / fade)) : 0;
        if (entry && age > hold + fade) lit.delete(key);
        const ring = pulse && Math.abs(Math.hypot(cx - pulse.x, cy - pulse.y) - pulseRadius) < cell * .8 ? .35 : 0;
        const strength = Math.max(glow, ring);
        if (strength > .005) active = true;
        ctx.strokeStyle = `rgba(255, 248, 237, ${.08 + strength * .35})`;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + .5, y + .5, cell, cell);
        if (strength > .005) {
          ctx.fillStyle = `rgba(255, 248, 237, ${strength * .06})`;
          ctx.fillRect(x + 1, y + 1, cell - 1, cell - 1);
        }
      }
    }
    if (pulse && pulseRadius > Math.hypot(width, height)) pulse = null;
    if (pointer || pulse || active) wake();
  };

  function wake() { if (!raf && visible && !doc.hidden) raf = win.requestAnimationFrame(draw); }
  const locate = (event) => {
    const rect = frame.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const move = (event) => { pointer = locate(event); wake(); };
  const leave = () => { pointer = null; wake(); };
  const down = (event) => { const pos = locate(event); pulse = { ...pos, time: win.performance.now() }; wake(); };
  const observer = new win.IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) wake(); });
  const resizer = new win.ResizeObserver(resize);
  observer.observe(frame);
  resizer.observe(frame);
  frame.addEventListener("pointermove", move, { passive: true });
  frame.addEventListener("pointerleave", leave);
  frame.addEventListener("pointerdown", down, { passive: true });
  resize();
  return () => {
    win.cancelAnimationFrame(raf);
    observer.disconnect();
    resizer.disconnect();
    frame.removeEventListener("pointermove", move);
    frame.removeEventListener("pointerleave", leave);
    frame.removeEventListener("pointerdown", down);
  };
}

if (typeof document !== "undefined") iniciarEncontroGrid();
