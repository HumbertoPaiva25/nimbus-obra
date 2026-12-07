// Configuração da obra (salva no navegador).
// A chave do REDEMET fica num arquivo só deste computador (não vai para a versão online).
// Sem o arquivo, a chave é a que você salvar em Ajustes, guardada só no seu aparelho.
let REDEMET_KEY = '';
try { ({ REDEMET_KEY } = await import('./chave-local.js')); } catch { /* versão online: sem chave embutida */ }
import { LIMITES_PADRAO, ATIVIDADES, CAMPOS, EXPEDIENTE_PADRAO } from './regras.js';

// Modo de teste (?mock=...) usa outro prefixo para não misturar com o uso real.
export const MODO_TESTE = !!(new URLSearchParams(location.search).get('mock') || localStorage.getItem('nimbus.mock'));
export const NS = MODO_TESTE ? 'nimbus-teste.' : 'nimbus.';
export const CHAVE = NS + 'obra';
const VERSAO = 2; // v2: frentes de esgoto e pavimentação

export const OBRA_PADRAO = {
  configurada: false,
  nome: 'Minha obra',
  lat: -23.5505, lon: -46.6333, // São Paulo, até o usuário informar o local
  temIcamento: false,
  icao: 'SBMT',
  redemetKey: REDEMET_KEY,
  limites: structuredClone(LIMITES_PADRAO),
  expediente: { ...EXPEDIENTE_PADRAO },
};

export function lerObra() {
  try {
    const o = JSON.parse(localStorage.getItem(CHAVE));
    if (!o) return structuredClone(OBRA_PADRAO);
    if (o.versao !== VERSAO) { delete o.limites; delete o.temGrua; }
    return { ...structuredClone(OBRA_PADRAO), ...o, limites: { ...structuredClone(LIMITES_PADRAO), ...o.limites }, expediente: { ...EXPEDIENTE_PADRAO, ...o.expediente }, redemetKey: o.redemetKey || REDEMET_KEY };
  } catch { return structuredClone(OBRA_PADRAO); }
}

export function salvarObra(obra) {
  localStorage.setItem(CHAVE, JSON.stringify({ ...obra, versao: VERSAO, configurada: true, salvoEm: Date.now() }));
}

/** Aceita vírgula decimal ("-23,5"). Retorna número ou null. */
export function lerNumero(txt) {
  if (txt == null) return null;
  const s = String(txt).trim().replace(',', '.');
  if (s === '' || !/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

/** Valida o formulário. Retorna { obra, erros: {campo: msg} }. */
export function validar(form) {
  const erros = {};
  const lat = lerNumero(form.lat), lon = lerNumero(form.lon);
  if (lat == null || lat < -90 || lat > 90) erros.lat = 'Latitude entre -90 e 90 (ex.: -23,55)';
  if (lon == null || lon < -180 || lon > 180) erros.lon = 'Longitude entre -180 e 180 (ex.: -46,63)';
  const nome = String(form.nome || '').trim();
  if (!nome) erros.nome = 'Dê um nome para a obra';
  const lim = (campo, min, max) => {
    const v = lerNumero(form[campo]);
    if (v == null || v < min || v > max) { erros[campo] = `Valor entre ${min} e ${max}`; return null; }
    return v;
  };
  const icao = String(form.icao || '').trim().toUpperCase();
  if (icao && !/^[A-Z]{4}$/.test(icao)) erros.icao = 'Código ICAO tem 4 letras (ex.: SBMT)';
  const limites = {};
  for (const atv of Object.keys(ATIVIDADES)) {
    limites[atv] = {};
    for (const c of Object.keys(LIMITES_PADRAO[atv])) { const k = `lim_${atv}_${c}`; limites[atv][c] = lim(k, CAMPOS[c].min, CAMPOS[c].max); }
  }
  limites.raioKm = lim('lim_raio', 1, 50);
  limites.ventoForte = lim('lim_ventoForte', 20, 200);
  const hora = (campo) => { const v = lerNumero(form[campo]); if (v == null || !Number.isInteger(v) || v < 0 || v > 23) { erros[campo] = 'Hora cheia entre 0 e 23'; return null; } return v; };
  const expediente = { inicio: hora('exp_inicio'), decisao: hora('exp_decisao'), fim: hora('exp_fim'), fimSexta: form.exp_fimSexta == null || String(form.exp_fimSexta).trim() === '' ? null : hora('exp_fimSexta') };
  if (expediente.inicio != null && expediente.decisao != null && expediente.fim != null && !(expediente.inicio <= expediente.decisao && expediente.decisao < expediente.fim)) {
    erros.exp_decisao = 'A decisão precisa ficar entre o início e o fim do expediente';
  }
  if (expediente.fimSexta != null && expediente.decisao != null && !(expediente.decisao < expediente.fimSexta)) erros.exp_fimSexta = 'O fim da sexta precisa ser depois da hora da decisão';
  return {
    erros,
    obra: { nome, lat, lon, temIcamento: !!form.temIcamento, icao, redemetKey: String(form.redemetKey || '').trim(), limites, expediente },
  };
}
