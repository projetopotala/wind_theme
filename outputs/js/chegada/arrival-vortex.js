const TURN = Math.PI * 2;
const LEVELS = [0.48, 0.63, 0.77];

export function createArrivalVortex(canvas) {
  const context = canvas.getContext("2d");
  if (!context) return null;

  const grains = Array.from({ length: 235 }, () => ({
    phase: Math.random(),
    angle: Math.random() * TURN,
    radius: Math.sqrt(Math.random()),
    speed: 0.07 + Math.random() * 0.13,
    size: 0.45 + Math.random() * 1.15,
  }));
  const sparks = grains.slice(0, 44);
  let width = 0;
  let height = 0;
  let time = 0;
  let lastPaint = 0;

  function radiusAt(depth) {
    return width * (0.071 + 0.395 * (1 - depth) ** 2.5 + 0.026 * depth ** 9);
  }

  function draw() {
    if (!width || !height) return;
    const center = width * 0.52;
    const top = -height * 0.08;
    const length = height * 0.99;
    const tilt = Math.min(0.25, height / width * 0.24);
    const pulse = 0.62 + Math.sin(time * 0.44) * 0.15;
    const glow = context.createLinearGradient(0, 0, 0, height);
    glow.addColorStop(0, "#e1d8c2");
    glow.addColorStop(pulse - 0.12, "#ded6bd");
    glow.addColorStop(pulse, "#ffbf74");
    glow.addColorStop(pulse + 0.1, "#efc791");
    glow.addColorStop(1, "#efe1c2");

    context.clearRect(0, 0, width, height);
    context.globalCompositeOperation = "lighter";
    context.strokeStyle = glow;

    for (let thread = 0; thread < 50; thread += 1) {
      const angle = thread * TURN / 50 + time * 0.29;
      const twist = thread % 5 === 0 ? -1.25 : 1.48 + (thread % 8) * 0.13;
      const depthScale = 0.84 + (thread % 7) * 0.029;
      context.beginPath();
      for (let step = 0; step <= 72; step += 1) {
        const depth = step / 72;
        const spin = angle + twist * TURN * depth;
        const radius = radiusAt(depth) * depthScale;
        context.lineTo(center + Math.cos(spin) * radius, top + depth * length + Math.sin(spin) * radius * tilt);
      }
      context.globalAlpha = thread % 6 === 0 ? 0.038 : 0.018;
      context.lineWidth = 5;
      context.stroke();
      context.globalAlpha = thread % 6 === 0 ? 0.31 : 0.115;
      context.lineWidth = thread % 6 === 0 ? 1.05 : 0.65;
      context.stroke();
    }

    context.fillStyle = "#f4dfb8";
    for (const grain of grains) {
      const depth = (grain.phase + time * grain.speed) % 1;
      const angle = grain.angle + TURN * 1.6 * depth;
      const radius = radiusAt(depth) * grain.radius;
      const x = center + Math.cos(angle) * radius;
      const y = top + depth * length + Math.sin(angle) * radius * tilt;
      context.globalAlpha = (0.2 + 0.45 * grain.radius) * Math.sin(Math.PI * depth);
      context.fillRect(x, y, grain.size, grain.size);
    }

    // Em cada trecho mais estreito, algumas faíscas escapam da espiral.
    for (const level of LEVELS) {
      const intensity = 0.26 + 0.72 * Math.exp(-90 * (level - pulse) ** 2);
      const radius = radiusAt(level);
      const yAtLevel = top + level * length;
      context.beginPath();
      context.ellipse(center, yAtLevel, radius, radius * tilt, 0, 0, TURN);
      context.strokeStyle = "#e89951";
      context.lineWidth = 3;
      context.globalAlpha = intensity * 0.17;
      context.stroke();
      context.fillStyle = "#ffb76a";
      for (const grain of sparks) {
        const age = (grain.phase + time * grain.speed * 2 + level) % 1;
        const angle = grain.angle + age * 0.8 + time * 0.32;
        const spread = radius + age * width * (0.06 + grain.radius * 0.23);
        const x = center + Math.cos(angle) * spread;
        const y = yAtLevel + Math.sin(angle) * spread * tilt + age * height * 0.08;
        context.globalAlpha = intensity * Math.sin(Math.PI * age) * (1 - age);
        context.fillRect(x, y, grain.size * 1.3, grain.size * 1.3);
      }
    }

    context.strokeStyle = "#ebcc97";
    context.lineWidth = 0.65;
    for (let ring = 1; ring <= 5; ring += 1) {
      const radius = width * (0.06 + ring * 0.037);
      context.globalAlpha = (6 - ring) * 0.037;
      context.beginPath();
      context.ellipse(center, top + length, radius, radius * tilt * 0.48, 0, 0, TURN);
      context.stroke();
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
  }

  canvas.hidden = false;
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  return {
    update(elapsedMs) {
      time += elapsedMs / 1000;
      if (time - lastPaint < 1 / 32) return;
      lastPaint = time;
      draw();
    },
    destroy() {
      observer.disconnect();
    },
  };
}
