import {
  Body, Ecliptic, EclipticGeoMoon, GeoVector, Illumination, MakeTime,
  MoonPhase, RotateVector, Rotation_EQD_ECT, SiderealTime, Vector,
} from "../../vendor/astronomy-engine-2.1.19.js";

export const LOCAIS = {
  indaiatuba: { lat: -23.09, lon: -47.23 },
  saoPaulo: { lat: -23.55, lon: -46.63 },
};
export const SIGNOS = ["Áries", "Touro", "Gêmeos", "Câncer", "Leão", "Virgem", "Libra", "Escorpião", "Sagitário", "Capricórnio", "Aquário", "Peixes"];
export const GLIFOS = [..."♈♉♊♋♌♍♎♏♐♑♒♓"];
export const MODELOS = {
  moderna: "Tropical · casas iguais a partir do Ascendente",
  tradicional: "Tropical · casas por signos inteiros",
  vedica: "Sideral · Lahiri aproximado · casas por signos inteiros",
};

const CORPOS = [
  [Body.Sun, "Sol", "☉"], [Body.Moon, "Lua", "☽"], [Body.Mercury, "Mercúrio", "☿"],
  [Body.Venus, "Vênus", "♀"], [Body.Mars, "Marte", "♂"], [Body.Jupiter, "Júpiter", "♃"],
  [Body.Saturn, "Saturno", "♄"], [Body.Uranus, "Urano", "♅"], [Body.Neptune, "Netuno", "♆"],
  [Body.Pluto, "Plutão", "♇"],
];
const REGENTES = [Body.Mars, Body.Venus, Body.Mercury, Body.Moon, Body.Sun, Body.Mercury, Body.Venus, Body.Mars, Body.Jupiter, Body.Saturn, Body.Saturn, Body.Jupiter];
const FASES = ["Lua nova", "Lua crescente", "Quarto crescente", "Gibosa crescente", "Lua cheia", "Gibosa minguante", "Quarto minguante", "Lua minguante"];
const NAKSHATRAS = ["Ashwini", "Bharani", "Krittika", "Rohini", "Mrigashira", "Ardra", "Punarvasu", "Pushya", "Ashlesha", "Magha", "Purva Phalguni", "Uttara Phalguni", "Hasta", "Chitra", "Swati", "Vishakha", "Anuradha", "Jyeshtha", "Mula", "Purva Ashadha", "Uttara Ashadha", "Shravana", "Dhanishta", "Shatabhisha", "Purva Bhadrapada", "Uttara Bhadrapada", "Revati"];
const ASPECTOS = [
  [0, 7, "Conjunção", "encontro e concentração", "gold"],
  [60, 4, "Sextil", "abertura e cooperação", "green"],
  [90, 6, "Quadratura", "tensão e ajuste", "copper"],
  [120, 6, "Trígono", "fluidez e continuidade", "green"],
  [180, 7, "Oposição", "contraste e equilíbrio", "copper"],
];
const DRISHTIS_ESPECIAIS = { [Body.Mars]: [4, 8], [Body.Jupiter]: [5, 9], [Body.Saturn]: [3, 10] };
const RAD = Math.PI / 180;
const HORA = 3_600_000;

export function normalizar(angulo) {
  return ((angulo % 360) + 360) % 360;
}

export function diferencaAngular(a, b) {
  return normalizar(a - b + 180) - 180;
}

export function signo(longitude) {
  return Math.floor(normalizar(longitude) / 30);
}

export function formatarLongitude(longitude) {
  const minutos = Math.floor(normalizar(longitude) * 60);
  const noSigno = minutos % 1_800;
  return `${Math.floor(noSigno / 60)}°${String(noSigno % 60).padStart(2, "0")}′ ${SIGNOS[Math.floor(minutos / 1_800)]}`;
}

function longitudeDoCorpo(corpo, tempo) {
  return corpo === Body.Moon ? EclipticGeoMoon(tempo).lon : Ecliptic(GeoVector(corpo, tempo, true)).elon;
}

function angulosLocais(tempo, { lat, lon }) {
  const meridiano = (SiderealTime(tempo) * 15 + lon) * RAD;
  const latitude = lat * RAD;
  const rotacao = Rotation_EQD_ECT(tempo);
  const zenite = RotateVector(rotacao, new Vector(
    Math.cos(latitude) * Math.cos(meridiano), Math.cos(latitude) * Math.sin(meridiano), Math.sin(latitude), tempo,
  ));
  const leste = RotateVector(rotacao, new Vector(-Math.sin(meridiano), Math.cos(meridiano), 0, tempo));

  // Cada ponto é a interseção orientada de um plano local com a eclíptica.
  function intersecao(normal, sentido) {
    const candidato = Math.atan2(-normal.x, normal.y);
    const lado = Math.cos(candidato) * sentido.x + Math.sin(candidato) * sentido.y;
    return normalizar(candidato / RAD + (lado < 0 ? 180 : 0));
  }
  return { asc: intersecao(zenite, leste), mc: intersecao(leste, zenite), zenite };
}

export function calcularCeu(data, local) {
  const tempo = MakeTime(data);
  const antes = MakeTime(new Date(+data - HORA));
  const depois = MakeTime(new Date(+data + HORA));
  const planetas = CORPOS.map(([id, nome, glifo]) => {
    const grau = longitudeDoCorpo(id, tempo);
    const retrogrado = id !== Body.Sun && id !== Body.Moon
      && diferencaAngular(longitudeDoCorpo(id, depois), longitudeDoCorpo(id, antes)) < 0;
    return { id, nome, glifo, grau, retrogrado };
  });
  const { asc, mc, zenite } = angulosLocais(tempo, local);
  const sol = Ecliptic(GeoVector(Body.Sun, tempo, true)).vec;
  const diurno = sol.x * zenite.x + sol.y * zenite.y + sol.z * zenite.z > 0;
  const ciclo = MoonPhase(tempo);
  const seculos = tempo.tt / 36_525;
  const nodoMedio = normalizar(125.0445479 - 1934.1362891 * seculos + .0020754 * seculos ** 2
    + seculos ** 3 / 467441 - seculos ** 4 / 60616000);
  // Âncora Lahiri J2000 da IAE e precessão secular, para o intervalo moderno da interface.
  const lahiri = (23 * 3600 + 51 * 60 + 25.5324 + 5028.796195 * seculos + 1.1054348 * seculos ** 2) / 3600;
  return {
    planetas, asc, mc, diurno, ciclo, nodoMedio, lahiri,
    fase: FASES[Math.round(ciclo / 45) % FASES.length],
    iluminacao: Illumination(Body.Moon, tempo).phase_fraction,
  };
}

function aspectosOcidentais(planetas) {
  const aspectos = [];
  for (const [indice, origem] of planetas.entries()) {
    for (const destino of planetas.slice(indice + 1)) {
      const separacao = Math.abs(diferencaAngular(origem.grau, destino.grau));
      for (const [angulo, limite, nome, tema, cor] of ASPECTOS) {
        const orbe = Math.abs(separacao - angulo);
        if (orbe <= limite) aspectos.push({ origem, destino, nome, tema, cor, orbe, detalhe: `Orbe ${orbe.toFixed(1).replace(".", ",")}°` });
      }
    }
  }
  return aspectos.sort((a, b) => a.orbe - b.orbe);
}

function aspectosVedicos(planetas) {
  const relacoes = [];
  for (const origem of planetas) {
    const alcances = [7, ...(DRISHTIS_ESPECIAIS[origem.id] || [])];
    for (const destino of planetas) {
      const alcance = (signo(destino.grau) - signo(origem.grau) + 12) % 12 + 1;
      if (alcances.includes(alcance)) relacoes.push({ origem, destino, nome: "Drishti", cor: "gold", detalhe: `${alcance}º signo a partir de ${origem.nome}` });
    }
  }
  return relacoes;
}

export function aplicarLeitura(ceu, linha) {
  const vedica = linha === "vedica";
  const moderna = linha === "moderna";
  const converter = (grau) => normalizar(grau - (vedica ? ceu.lahiri : 0));
  const asc = converter(ceu.asc);
  const mc = converter(ceu.mc);
  const inicioCasa = moderna ? asc : 30 * signo(asc);
  const casas = Array.from({ length: 12 }, (_, i) => normalizar(inicioCasa + i * 30));
  const planetas = (moderna ? ceu.planetas : ceu.planetas.slice(0, 7)).map((planeta) => ({ ...planeta, grau: converter(planeta.grau) }));
  const aspectos = vedica ? aspectosVedicos(planetas) : aspectosOcidentais(planetas);
  if (moderna || vedica) planetas.push({ id: "node", nome: vedica ? "Rahu (nodo médio)" : "Nodo norte médio", glifo: "☊", grau: converter(ceu.nodoMedio) });
  if (vedica) planetas.push({ id: "southNode", nome: "Ketu (nodo médio)", glifo: "☋", grau: converter(ceu.nodoMedio + 180) });
  const lua = planetas[1];
  const ascendente = SIGNOS[signo(asc)];
  const signoLunar = SIGNOS[signo(lua.grau)];
  let titulo = `${ceu.fase} em ${signoLunar}`;
  let texto = `O Sol está em ${SIGNOS[signo(planetas[0].grau)]}.`;
  if (moderna && aspectos.length) {
    const { origem, destino, nome, tema } = aspectos[0];
    texto += ` O aspecto mais próximo da exatidão é ${nome.toLowerCase()} entre ${origem.nome} e ${destino.nome}, lido simbolicamente como ${tema}.`;
  }
  if (linha === "tradicional") {
    const regente = planetas.find(({ id }) => id === REGENTES[signo(asc)]);
    const casa = Math.floor(normalizar(regente.grau - inicioCasa) / 30) + 1;
    titulo = `Mapa ${ceu.diurno ? "diurno" : "noturno"} · Ascendente em ${ascendente}`;
    texto = `${regente.nome} rege o signo ascendente e ocupa a casa ${casa}, em ${SIGNOS[signo(regente.grau)]}. Nessa tradição, ${ceu.diurno ? "o Sol orienta a leitura diurna" : "a Lua orienta a leitura noturna"}.`;
  }
  if (vedica) {
    const trecho = lua.grau / (360 / 27);
    const pada = Math.floor((trecho % 1) * 4) + 1;
    const tithi = Math.floor(ceu.ciclo / 12);
    titulo = `Lua em ${NAKSHATRAS[Math.floor(trecho)]}`;
    texto = `A Lua ocupa o pada ${pada} dessa mansão lunar. O tithi ${tithi % 15 + 1} pertence à quinzena ${tithi < 15 ? "crescente (Shukla Paksha)" : "minguante (Krishna Paksha)"}. O Ascendente sideral está em ${ascendente}.`;
  }
  return { planetas, aspectos, casas, asc, mc, titulo, texto, signoLunar, metodo: MODELOS[linha] };
}
