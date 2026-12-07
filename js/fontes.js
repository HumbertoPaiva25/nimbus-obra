// Todas as chamadas de rede passam por aqui.
// Modo teste: ?mock=calmo|rajada-forte|chuva-forte|limiar-exato|erro  (Open-Meteo)
//             &stsc=raio-5km|raio-15km|vazio   &aviso=vento|vazio
// Sem chave do REDEMET, raios e avisos usam dados de demonstração (marcados como "simulado").
import { ktParaKmh, trovoadaWMO, haversineKm } from './regras.js';
import { NS } from './config.js';

const params = new URLSearchParams(location.search);
export const MOCK = params.get('mock') || localStorage.getItem('nimbus.mock') || null;
const TIMEOUT_MS = 10000;

async function getJSON(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError') { const x = new Error('Tempo esgotado'); x.status = 'timeout'; throw x; }
    throw e;
  } finally { clearTimeout(t); }
}

const fixture = (nome) => getJSON(`fixtures/${nome}.json`);

// ---------- Open-Meteo (previsão no ponto da obra) ----------
export async function previsao(obra) {
  let raw;
  if (MOCK) {
    if (MOCK === 'erro') { const e = new Error('HTTP 500'); e.status = 500; throw e; }
    raw = rebaseParaHoje(await fixture(`om-${MOCK}`));
  } else {
    const q = new URLSearchParams({
      latitude: obra.lat, longitude: obra.lon, timezone: 'auto', forecast_days: 2, past_days: 1,
      current: 'temperature_2m,wind_speed_10m,wind_gusts_10m,precipitation,weather_code',
      hourly: 'temperature_2m,precipitation,precipitation_probability,wind_speed_10m,wind_gusts_10m,weather_code',
    });
    raw = await getJSON(`https://api.open-meteo.com/v1/forecast?${q}`);
  }
  return normalizarOpenMeteo(raw);
}

// Fixtures são gravadas em 03 e 04/12/2026; em modo teste viram "hoje" e "amanhã" (no fuso da obra).
function rebaseParaHoje(raw) {
  const off = (raw.utc_offset_seconds ?? -10800) * 1000;
  const local = new Date(Date.now() + off);
  const ymd = (d) => d.toISOString().slice(0, 10);
  const hoje = ymd(local), amanha = ymd(new Date(local.getTime() + 864e5));
  const troca = (s) => s.replace('2026-12-03', hoje).replace('2026-12-04', amanha);
  raw.hourly.time = (raw.hourly.time || []).map(troca);
  if (raw.current && raw.hourly.time.length) {
    const hh = String(local.getUTCHours()).padStart(2, '0');
    const i = raw.hourly.time.indexOf(`${hoje}T${hh}:00`);
    const H = raw.hourly;
    raw.current = { time: `${hoje}T${hh}:00`, temperature_2m: H.temperature_2m[i], wind_speed_10m: H.wind_speed_10m[i],
      wind_gusts_10m: H.wind_gusts_10m[i], precipitation: H.precipitation[i], weather_code: H.weather_code[i] };
  }
  return raw;
}

const num = (v) => (v == null || isNaN(v) ? null : Number(v));

export function normalizarOpenMeteo(raw) {
  const h = raw.hourly || {};
  const horas = (h.time || []).map((hora, i) => ({
    hora,
    temp: num(h.temperature_2m?.[i]),
    chuva: num(h.precipitation?.[i]),
    prob: num(h.precipitation_probability?.[i]),
    vento: num(h.wind_speed_10m?.[i]),
    rajada: num(h.wind_gusts_10m?.[i]),
    code: num(h.weather_code?.[i]),
    trovoada: trovoadaWMO(num(h.weather_code?.[i])),
  }));
  const c = raw.current || {};
  return {
    fuso: raw.timezone || 'America/Sao_Paulo',
    offsetSeg: raw.utc_offset_seconds ?? -10800,
    atual: {
      hora: c.time, temp: num(c.temperature_2m), vento: num(c.wind_speed_10m),
      rajada: num(c.wind_gusts_10m), chuva: num(c.precipitation), code: num(c.weather_code),
    },
    horas,
  };
}

// ---------- REDEMET (raios STSC e aviso de aeródromo) ----------
const REDEMET = 'https://api-redemet.decea.mil.br';

export async function raios(obra) {
  const nome = params.get('stsc') || (MOCK ? 'vazio' : null);
  if (nome || !obra.redemetKey) {
    const raw = await fixture(`stsc-${nome || 'demo'}`);
    return { simulado: !nome, pontos: deslocar(raw.pontos, obra), fonte: 'REDEMET STSC' };
  }
  const raw = await getJSON(`${REDEMET}/produtos/stsc?api_key=${encodeURIComponent(obra.redemetKey)}`);
  // Formato documentado: lista de pontos com latitude/longitude. Lido de forma tolerante.
  const lista = (raw?.data?.stsc || raw?.data || []).flat?.(2) || [];
  const ultima = raw?.data?.info?.ultima_ocorrencia ? Date.parse(raw.data.info.ultima_ocorrencia.replace(' ', 'T') + 'Z') : null; // UTC
  const pontos = lista.map((p) => ({ lat: num(p.la ?? p.lat ?? p.latitude), lon: num(p.lo ?? p.lon ?? p.longitude), hora: ultima }))
    .filter((p) => p.lat != null && p.lon != null);
  return { simulado: false, pontos, fonte: 'REDEMET STSC' };
}

export async function avisos(obra) {
  const nome = params.get('aviso') || (MOCK ? 'vazio' : null);
  let raw, simulado = false;
  if (nome || !obra.redemetKey || !obra.icao) {
    raw = await fixture(`redemet-aviso-${nome || 'demo'}`);
    simulado = !nome;
  } else {
    raw = await getJSON(`${REDEMET}/mensagens/aviso/${encodeURIComponent(obra.icao)}?api_key=${encodeURIComponent(obra.redemetKey)}`);
  }
  const lista = raw?.data?.data || raw?.data || [];
  return lista.map((m) => traduzirAviso(m.mens || m.mensagem || '', m.validade_inicial || m.hora || null, simulado));
}

/** "SFC WSPD 15KT MAX 25" -> texto legível em km/h, mantendo o original. */
export function traduzirAviso(original, hora, simulado = false) {
  const txt = original.toUpperCase();
  const vento = /WSPD\s+(\d+)KT(?:\s+MAX\s+(\d+))?/.exec(txt);
  const trov = /\bTS\b|TSRA|TROVOADA/.test(txt);
  let tipo = 'aviso', legivel = 'Aviso de aeródromo';
  if (vento) {
    tipo = 'vento';
    const med = ktParaKmh(+vento[1]); const max = vento[2] ? ktParaKmh(+vento[2]) : null;
    legivel = `Vento ${Math.round(med)} km/h` + (max ? `, rajada até ${Math.round(max)} km/h` : '');
  } else if (trov) { tipo = 'trovoada'; legivel = 'Trovoada prevista no aeródromo'; }
  return { tipo, legivel, original, hora, fonte: 'Aviso de aeródromo', simulado };
}

// Pontos de demonstração ficam relativos à obra (em graus), para fazer sentido em qualquer local.
function deslocar(pontos = [], obra) {
  return pontos.map((p) => (p.dLat != null ? { lat: obra.lat + p.dLat, lon: obra.lon + p.dLon, hora: p.hora } : p));
}

// ---------- cache do último dado bom (offline) ----------
export function salvarCache(dados) { localStorage.setItem(NS + 'cache', JSON.stringify({ ...dados, salvoEm: Date.now() })); }
export function lerCache() { try { return JSON.parse(localStorage.getItem(NS + 'cache')); } catch { return null; } }

// ---------- radar de chuva ao vivo (RainViewer, uso pessoal com crédito) ----------
// Quadros dos últimos ~2 h, a cada 10 min. Cache de 5 min para não sobrecarregar o serviço.
let radarCache = null;
export async function radarQuadros() {
  if (MOCK) return { quadros: [], indisponivel: 'Radar ao vivo desligado no modo de teste.' };
  if (radarCache && Date.now() - radarCache.em < 5 * 60e3) return radarCache.dados;
  const raw = await getJSON('https://api.rainviewer.com/public/weather-maps.json');
  const quadros = (raw.radar?.past || []).map((q) => ({ hora: q.time * 1000, url: `${raw.host}${q.path}/256/{z}/{x}/{y}/2/1_1.png` }));
  const dados = { quadros };
  radarCache = { em: Date.now(), dados };
  return dados;
}

// ---------- radar oficial do REDEMET (PNG georreferenciado por radar, até 10 quadros) ----------
let redemetRadarCache = null;
export async function radarRedemet(obra) {
  if (MOCK || !obra.redemetKey) return null;
  if (redemetRadarCache && Date.now() - redemetRadarCache.em < 5 * 60e3 && redemetRadarCache.chave === `${obra.lat},${obra.lon}`) return redemetRadarCache.dados;
  const raw = await getJSON(`${REDEMET}/produtos/radar/maxcappi?anima=10&api_key=${encodeURIComponent(obra.redemetKey)}`);
  const quadros = (raw?.data?.radar || []).map((lista) => {
    const imgs = lista.filter((r) => r.path && haversineKm(obra.lat, obra.lon, +r.lat_center, +r.lon_center) <= (+r.raio || 400))
      .map((r) => ({ url: r.path, nome: r.nome, bounds: [[+r.lat_min, +r.lon_min], [+r.lat_max, +r.lon_max]], hora: Date.parse(r.data.replace(' ', 'T') + 'Z') }));
    return { hora: Math.max(0, ...imgs.map((x) => x.hora)), imagens: imgs };
  }).filter((q) => q.imagens.length).sort((a, b) => a.hora - b.hora);
  const cobertura = (raw?.data?.radar?.[0] || []).some((r) => haversineKm(obra.lat, obra.lon, +r.lat_center, +r.lon_center) <= (+r.raio || 400));
  const dados = { quadros, cobertura, radares: [...new Set(quadros.flatMap((q) => q.imagens.map((x) => x.nome)))] };
  redemetRadarCache = { em: Date.now(), chave: `${obra.lat},${obra.lon}`, dados };
  return dados;
}
