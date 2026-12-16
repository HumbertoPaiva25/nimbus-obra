import { iniciarCeu, pararCeu } from './ceu.js';
import { avaliar, ATIVIDADES, STATUS, CAMPOS, LIMITES_PADRAO, janelaSeca, chuva24h, decisaoProducao, PRODUCAO, raioMaisPerto, haversineKm, tipoChuva, CHUVISCO_MAX_MM, fimExpediente } from './regras.js';
import { previsao, raios, avisos, salvarCache, lerCache, MOCK, radarQuadros, radarRedemet } from './fontes.js';
import { lerObra, salvarObra, validar, NS, CHAVE } from './config.js';
import { SUPERFICIES, chuvaDaPrevisao, chuvaEfetiva } from './escoamento.js';
import { carregarTerreno, montarEscoamento, pararEscoamento, calcular } from './escoamento3d.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (id, cls = 'i') => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
const fmt = (v, d = 0) => (v == null ? '–' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d }));
const CLASSE = { LIBERADO: 'ok', 'ATENÇÃO': 'warn', PARAR: 'stop', 'SEM DADO': 'none' };
const TRES_HORAS = 3 * 3600e3;

const state = {
  obra: lerObra(), dados: null, raios: null, avisos: [], erro: null, carregando: false,
  offline: !navigator.onLine, atualizadoEm: null, deCache: false, erroRedemet: null,
};

// ---------- hora local da obra ----------
function agoraLocal(offsetSeg) { return new Date(Date.now() + offsetSeg * 1000); }
function chaveHoraAtual(offsetSeg) {
  const d = agoraLocal(offsetSeg);
  return `${d.toISOString().slice(0, 13)}:00`;
}
const hh = (iso) => `${iso.slice(11, 13)}h`;
const hhmm = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const dataCurta = (iso) => { const d = new Date(iso.slice(0, 10) + 'T12:00:00Z'); return `${DIAS[d.getUTCDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`; };

function faixa(j) {
  const hoje = chaveHoraAtual(state.dados.offsetSeg).slice(0, 10);
  const dia = (iso) => (iso.slice(0, 10) === hoje ? '' : 'amanhã ');
  return `${dia(j.inicio)}${hh(j.inicio)}–${dia(j.fim) && !dia(j.inicio) ? 'amanhã ' : ''}${hh(j.fim)}`;
}

function atividades() {
  return Object.keys(ATIVIDADES).filter((a) => !ATIVIDADES[a].opcional || state.obra.temIcamento);
}

function indiceAgora() {
  const d = state.dados; if (!d || !d.horas.length) return -1;
  const k = chaveHoraAtual(d.offsetSeg);
  const i = d.horas.findIndex((h) => h.hora === k);
  if (i >= 0) return i;
  const j = d.horas.findIndex((h) => h.hora > k);
  return j > 0 ? j - 1 : j;
}

function dadoVelho() { return !state.atualizadoEm || Date.now() - state.atualizadoEm > TRES_HORAS; }

// leitura da hora de índice i da previsão
function leitura(i, { agora = false } = {}) {
  const h = state.dados?.horas[i];
  return {
    rajada: h?.rajada ?? null, chuva: h?.chuva ?? null, code: h?.code ?? null, temp: h?.temp ?? null, trovoada: !!h?.trovoada,
    chuva24h: chuva24h(state.dados?.horas || [], i),
    raioKm: agora && !state.raios?.simulado ? distRaio() : null, // simulado nunca decide o semáforo
    avisoVento: agora && state.avisos.some((a) => a.tipo === 'vento' && !a.simulado),
    dadoVelho: dadoVelho(),
  };
}

function distRaio() {
  const r = state.raios; if (!r) return null;
  return raioMaisPerto(r.pontos, state.obra.lat, state.obra.lon);
}

function statusAgora(atv) {
  const i = indiceAgora();
  if (i < 0) return { status: STATUS.SEM_DADO, motivo: state.erro ? 'Previsão indisponível' : 'Sem previsão', motivos: [] };
  const res = avaliar(leitura(i, { agora: true }), state.obra.limites, atv);
  // próxima mudança nas próximas 12 h
  for (let k = i + 1; k < Math.min(i + 13, state.dados.horas.length); k++) {
    const r = avaliar(leitura(k, { agora: true }), state.obra.limites, atv); // raio e aviso valem até o próximo dado
    if (r.status !== res.status && r.status !== STATUS.SEM_DADO) { res.proxima = `${r.status} às ${hh(state.dados.horas[k].hora)}`; break; }
  }
  return res;
}

// ---------- carregar dados ----------
async function carregar() {
  state.carregando = true; render();
  const obra = state.obra;
  const [p, r, a] = await Promise.allSettled([previsao(obra), raios(obra), avisos(obra)]);
  state.carregando = false;
  if (p.status === 'fulfilled') {
    state.dados = p.value; state.erro = null; state.deCache = false; state.atualizadoEm = Date.now();
  } else {
    state.erro = p.reason?.status === 'timeout' ? 'A previsão demorou demais para responder.' :
      !navigator.onLine ? 'Sem internet.' : `Não foi possível buscar a previsão (${p.reason?.message || 'erro'}).`;
    const c = lerCache();
    if (c && !state.dados) { state.dados = c.dados; state.raios = c.raios; state.avisos = c.avisos || []; state.atualizadoEm = c.salvoEm; state.deCache = true; }
  }
  if (r.status === 'fulfilled') state.raios = r.value;
  if (a.status === 'fulfilled') state.avisos = a.value;
  const rejR = [r, a].find((x) => x.status === 'rejected');
  state.erroRedemet = rejR ? ([401, 403].includes(rejR.reason?.status) ? 'Chave do REDEMET inválida.' :
    rejR.reason?.status === 429 ? 'REDEMET: limite de uso atingido. Nova tentativa em 15 min.' : 'REDEMET indisponível no momento.') : null;
  if (p.status === 'fulfilled') salvarCache({ dados: state.dados, raios: state.raios, avisos: state.avisos });
  registrarAlertas();
  render();
}

// ---------- alertas (histórico sem duplicar) ----------
function lerAlertas() { try { return JSON.parse(localStorage.getItem(NS + 'alertas')) || []; } catch { return []; } }
export function registrarAlertas() {
  if (!state.dados) return;
  const lista = lerAlertas(); const ids = new Set(lista.map((x) => x.id));
  const novos = []; const L = state.obra.limites; const hoje = chaveHoraAtual(state.dados.offsetSeg).slice(0, 10);
  const d = distRaio();
  if (d != null && d < L.raioKm * 2) {
    novos.push({ id: `raio-${hoje}-${Math.round(d)}`, tipo: 'raio', nivel: d < L.raioKm ? 'stop' : 'warn',
      titulo: `Raio a ${fmt(d, 1)} km da obra`, texto: d < L.raioKm ? 'Parar todas as frentes e sair da vala' : 'Trovoada se aproximando',
      fonte: state.raios.fonte + (state.raios.simulado ? ' · simulado' : '') });
  }
  for (const a of state.avisos) {
    novos.push({ id: `aviso-${a.original}`, tipo: a.tipo === 'vento' ? 'vento' : 'raio', nivel: 'warn', titulo: `${a.tipo === 'vento' ? 'Aviso de vento' : 'Aviso'} no aeródromo`,
      texto: a.legivel, original: a.original, fonte: a.fonte + (a.simulado ? ' · simulado' : '') });
  }
  const i = indiceAgora();
  const prox = state.dados.horas.slice(i, i + 12);
  const chuva = prox.find((h) => h.chuva != null && h.chuva >= L.escavacao.chuva);
  if (chuva) novos.push({ id: `chuva-${chuva.hora}`, tipo: 'chuva', nivel: 'warn', titulo: `Chuva forte prevista às ${hh(chuva.hora)}`,
    texto: `${fmt(chuva.chuva, 1)} mm/h · escorar ou proteger a vala aberta e recolher material`, fonte: 'Previsão no ponto' });
  const acum = chuva24h(state.dados.horas, i);
  if (acum != null && acum >= L.escavacao.chuva24h * 0.8) novos.push({ id: `acum-${hoje}`, tipo: 'chuva', nivel: acum >= L.escavacao.chuva24h ? 'stop' : 'warn',
    titulo: `${fmt(acum)} mm de chuva em 24 h`, texto: 'Solo encharcado: verificar escoramento e talude antes de entrar na vala', fonte: 'Previsão no ponto' });
  const raj = prox.find((h) => h.rajada != null && h.rajada >= L.ventoForte);
  if (raj) novos.push({ id: `rajada-${raj.hora}`, tipo: 'vento', nivel: 'stop', titulo: `Vento forte: rajada de ${fmt(raj.rajada)} km/h às ${hh(raj.hora)}`,
    texto: 'Prender tapumes, placas e sinalização da vala', fonte: 'Previsão no ponto' });
  let mudou = false;
  for (const n of novos) if (!ids.has(n.id)) { lista.unshift({ ...n, em: Date.now(), lido: false }); mudou = true; }
  if (mudou) localStorage.setItem(NS + 'alertas', JSON.stringify(lista.slice(0, 60)));
}

// ---------- componentes ----------
function statusTile(atv) {
  const s = statusAgora(atv); const a = ATIVIDADES[atv];
  return `<a class="frente ${CLASSE[s.status]}" href="#/horas/${atv}" aria-label="${esc(`${a.nome}: ${s.status}, ${s.motivo}`)}">
    <span class="f-top"><span class="ic">${ic(a.icone)}</span><span class="pill">${s.status}</span></span>
    <b>${a.nome}</b><small>${esc(s.motivo)}</small>${s.proxima ? `<small class="f-prox">${esc(s.proxima)}</small>` : ''}</a>`;
}

function statusCard(atv) {
  const s = statusAgora(atv); const a = ATIVIDADES[atv];
  const label = `${a.nome}: ${s.status}, ${s.motivo}`;
  return `<a class="card ${CLASSE[s.status]}" href="#/horas/${atv}" aria-label="${esc(label)}">
    <span class="ic">${ic(a.icone)}</span>
    <span class="t"><b>${a.nome}</b><span>${esc(s.motivo)}${s.proxima ? ` · ${esc(s.proxima)}` : ''}</span></span>
    <span class="pill">${s.status}</span></a>`;
}

// Céu do cartão "agora": sol, parcial, nublado, chuva, trovoada (e versões de noite).
function tipoCeu(h) {
  if (!h) return 'nublado';
  const hora = Number(h.hora.slice(11, 13)); const noite = hora < 6 || hora >= 18;
  if (h.trovoada) return 'trovoada';
  if ((h.chuva ?? 0) >= 0.2 || (h.code >= 51 && h.code <= 82)) return noite ? 'chuva noite' : 'chuva';
  const c = h.code ?? 3;
  if (c <= 1) return noite ? 'limpo noite' : 'sol';
  if (c === 2) return noite ? 'parcial noite' : 'parcial';
  return noite ? 'nublado noite' : 'nublado';
}

// céu desenhado em tempo real (js/ceu.js); o canvas é ligado depois que a tela entra na página
function ceuAnimado(ceu, h) {
  return `<canvas class="ceu ceu-canvas" aria-hidden="true" data-tipo="${ceu}" data-chuva="${h?.chuva ?? 0}" data-vento="${h?.vento ?? 10}"></canvas>`;
}

function hero() {
  const d = state.dados; const i = indiceAgora();
  const h = i >= 0 ? d.horas[i] : null;
  const t = d?.atual?.temp ?? h?.temp; const dr = distRaio();
  const chuvaFut = i >= 0 ? d.horas.slice(i + 1, i + 13).find((x) => x.chuva >= 0.5) : null;
  const cond = h ? (h.trovoada ? 'Risco de trovoada' : h.chuva >= 0.5 ? 'Chovendo' : tipoChuva(h.code, h.chuva) === 'chuvisco' ? 'Chuvisco agora' : chuvaFut ? `Chuva a partir de ${hh(chuvaFut.hora)}` : 'Sem chuva nas próximas 12 h') : 'Sem previsão';
  const ceu = tipoCeu(h);
  return `<section class="hero" data-ceu="${ceu}" aria-label="Agora na obra">
    ${ceuAnimado(ceu, h)}
    <div class="now"><div class="temp">${t == null ? '–' : fmt(t)}°</div><div class="cond">${esc(cond)}</div></div>
    <div class="metrics">
      <div class="metric"><small>Vento</small><b class="mono">${fmt(d?.atual?.vento ?? h?.vento)} <em>km/h</em></b></div>
      <div class="metric"><small>Rajada</small><b class="mono">${fmt(d?.atual?.rajada ?? h?.rajada)} <em>km/h</em></b></div>
      <div class="metric"><small>Raio +perto${state.raios?.simulado ? ' (simulado)' : ''}</small><b class="mono">${dr == null ? 'nenhum' : `${fmt(dr)} <em>km</em>`}</b></div>
    </div></section>`;
}

// ---------- expediente e decisão de produção ----------
const pad2 = (n) => String(n).padStart(2, '0');
function exped() { return state.obra.expediente || { inicio: 7, fim: 17, fimSexta: 16, decisao: 9 }; }
const rotuloExp = (e, ymd) => `expediente ${pad2(e.inicio)}h–${pad2(fimExpediente(e, ymd))}h`;
function diasDaPrevisao() {
  const d = state.dados; const agora = chaveHoraAtual(d.offsetSeg);
  const hoje = agora.slice(0, 10);
  const amanha = d.horas.map((h) => h.hora.slice(0, 10)).find((x) => x > hoje) || null;
  return { hoje, amanha, horaAgora: Number(agora.slice(11, 13)) };
}
function statusDoDia(dia) {
  const d = state.dados; const iAgora = indiceAgora(); const L = state.obra.limites;
  return d.horas.map((h, i) => ({ h, i })).filter(({ h }) => h.hora.startsWith(dia))
    .map(({ h, i }) => ({ hora: h.hora, status: atividades().map((a) => avaliar(leitura(i, { agora: i === iAgora }), L, a).status) }));
}
const CLASSE_PROD = { [PRODUCAO.SIM]: 'ok', [PRODUCAO.NAO]: 'stop', [PRODUCAO.INDEFINIDO]: 'none' };
function producaoCard() {
  const d = state.dados; if (!d || indiceAgora() < 0) return '';
  const e = exped(); const { hoje, amanha, horaAgora } = diasDaPrevisao();
  const depoisDoExpediente = horaAgora >= fimExpediente(e, hoje);
  const dia = depoisDoExpediente && amanha ? amanha : hoje;
  const r = decisaoProducao(statusDoDia(dia), e);
  const titulo = depoisDoExpediente ? 'Produção amanhã' : 'Produção hoje';
  const quando = depoisDoExpediente ? `previsão · decisão às ${pad2(e.decisao)}h`
    : horaAgora < e.inicio ? `previsão · decisão às ${pad2(e.decisao)}h`
    : horaAgora <= e.decisao ? `decisão até as ${pad2(e.decisao)}h` : `decidido às ${pad2(e.decisao)}h`;
  let extra = '';
  if (!depoisDoExpediente && amanha) {
    const r2 = decisaoProducao(statusDoDia(amanha), e);
    extra = `<p class="prod-amanha">Amanhã: <b class="${CLASSE_PROD[r2.decisao]}">${r2.decisao === PRODUCAO.SIM ? 'provável produção' : r2.decisao === PRODUCAO.NAO ? 'provavelmente sem produção' : 'sem previsão'}</b></p>`;
  }
  return `<section class="prod ${CLASSE_PROD[r.decisao]}" aria-label="${titulo}: ${r.decisao}. ${esc(r.motivo)}">
    <div class="prod-top"><span>${titulo}</span><small>${quando} · ${rotuloExp(e, dia)}</small></div>
    <div class="prod-dec"><span class="pill">${r.decisao}</span><span>${esc(r.motivo)}</span></div>${extra}</section>`;
}

function janela24() {
  const d = state.dados; const i = indiceAgora(); if (i < 0) return '';
  const e = exped(); const { hoje, amanha, horaAgora } = diasDaPrevisao();
  const dia = horaAgora >= fimExpediente(e, hoje) && amanha ? amanha : hoje;
  const fimD = fimExpediente(e, dia);
  const L = state.obra.limites;
  const doDia = d.horas.map((h, k) => ({ h, k })).filter(({ h }) => h.hora.startsWith(dia) && +h.hora.slice(11, 13) >= e.inicio && +h.hora.slice(11, 13) < fimD);
  const cel = doDia.map(({ h, k }) => {
    const st = avaliar(leitura(k), L, 'pavimentacao').status;
    return `<i class="${CLASSE[st]}${k === i ? ' agora' : ''}" title="${hh(h.hora)}: ${st}"></i>`;
  }).join('');
  const restantes = doDia.filter(({ k }) => k >= i).map(({ h }) => h);
  const j = janelaSeca(restantes, L.pavimentacao);
  const rot = dia === hoje ? 'hoje' : 'amanhã';
  return `<section class="panel"><h3><span>Janela para pavimentar · ${rot}</span><a href="#/horas/pavimentacao">Detalhes</a></h3>
    <div><p class="jtxt">${j ? `Melhor janela: <b>${faixa(j)}</b> (${j.horas} h secas)` : `Nenhuma janela de 4 h secas no expediente de ${rot}`}</p>
    <div class="bar24" role="img" aria-label="Status da pavimentação por hora no expediente de ${rot}">${cel}</div>
    <div class="ticks"><span>${pad2(e.inicio)}h</span><span>${pad2(Math.round((e.inicio + fimD) / 2))}h</span><span>${pad2(fimD)}h</span></div></div></section>`;
}

function avisosTopo(tela) {
  const out = [];
  if (MOCK) out.push(`<div class="note info">Modo de teste: dados simulados (“${esc(MOCK)}”).</div>`);
  if (!state.obra.configurada && tela !== 'ajustes') out.push(`<a class="note accent" href="#/ajustes">${ic('pin')} Configure o local da obra para a previsão ficar precisa. <b>Ajustes</b></a>`);
  if (state.offline) out.push(`<div class="note warn">Offline${state.atualizadoEm ? `, atualizado às ${hhmm(state.atualizadoEm)}` : ''}.</div>`);
  if (state.erro && (state.dados || !['hoje', 'horas'].includes(tela))) out.push(`<div class="note stop" role="alert">${esc(state.erro)} ${state.dados ? `Mostrando o último dado (${hhmm(state.atualizadoEm)}).` : ''} <button class="link" data-acao="recarregar">Tentar de novo</button></div>`);
  else if (state.dados && dadoVelho()) out.push(`<div class="note warn">Dados com mais de 3 h. Status em “SEM DADO” até atualizar.</div>`);
  if (state.erroRedemet) out.push(`<div class="note warn">${esc(state.erroRedemet)}</div>`);
  return out.join('');
}

function alertaItem(a) {
  return `<div class="alert ${a.nivel}${a.lido ? '' : ' new'}"><span class="ic">${ic(a.tipo === 'raio' ? 'bolt' : a.tipo === 'chuva' ? 'rain' : 'wind')}</span>
    <div><b>${esc(a.titulo)}</b><span>${esc(a.texto)}</span>${a.original ? `<code class="orig">${esc(a.original)}</code>` : ''}
    <div class="src">${a.em ? hhmm(a.em) + ' · ' : ''}${esc(a.fonte)}</div></div></div>`;
}

function graficoRajada() {
  const d = state.dados; const i = indiceAgora(); if (i < 0) return '';
  const lim = state.obra.limites.pavimentacao.rajada;
  const horas = d.horas.slice(i, i + 12);
  const max = Math.max(lim * 1.3, ...horas.map((h) => h.rajada || 0));
  const cols = horas.map((h, k) => {
    const r = h.rajada; const s = r == null ? STATUS.SEM_DADO : r >= lim ? STATUS.PARAR : r >= lim * 0.8 ? STATUS.ATENCAO : STATUS.LIBERADO;
    return `<div class="col" title="${hh(h.hora)}: ${fmt(h.rajada)} km/h"><div class="b ${CLASSE[s]}" style="height:${((h.rajada || 0) / max) * 86}%"></div><span>${h.hora.slice(11, 13)}</span></div>`;
  }).join('');
  return `<div class="panel"><h3><span>Rajada nas próximas 12 h (km/h)</span><span>limite pavimentação ${lim}</span></h3>
    <div class="chart" role="img" aria-label="Gráfico de rajada por hora"><div class="lim" style="bottom:calc(${(lim / max) * 100}% * .86 + 18px)"></div>${cols}</div></div>`;
}

// ---------- telas ----------
function telaHoje() {
  if (!state.dados) return state.carregando ? skeleton() : erroTotal();
  const alertas = lerAlertas().slice(0, 3);
  return `<div class="painel">
    <div class="p-hero">${hero()}</div>
    <div class="p-prod">${producaoCard()}</div>
    <section class="panel p-frentes"><h3><span>Frentes de trabalho · agora</span><a href="#/horas/escavacao">Hora a hora</a></h3>
      <div class="frentes">${atividades().map(statusTile).join('')}</div></section>
    <div class="p-graf">${graficoRajada()}</div>
    <div class="p-jan">${janela24()}</div>
    <section class="panel p-alertas"><h3><span>Alertas recentes</span><a href="#/alertas">Ver todos</a></h3>
      ${alertas.length ? `<div class="alertas-grid">${alertas.map(alertaItem).join('')}</div>` : '<p class="empty">Nenhum alerta.</p>'}</section>
  </div>`;
}

function telaHoras(atv) {
  if (!atividades().includes(atv)) atv = 'escavacao';
  if (!state.dados) return state.carregando ? skeleton() : erroTotal();
  const d = state.dados; const i = indiceAgora();
  const L = state.obra.limites;
  const seg = atividades().map((a) => `<a href="#/horas/${a}" class="${a === atv ? 'on' : ''}" aria-current="${a === atv}">${ATIVIDADES[a].curto}</a>`).join('');
  if (i < 0) return `<div class="seg" role="tablist">${seg}</div><p class="empty">Sem previsão disponível para as próximas horas.</p>`;
  const horas = d.horas.slice(i, i + 24);
  const la = L[atv]; const e = exped();
  const st = horas.map((h, k) => avaliar(leitura(i + k, { agora: k === 0 }), L, atv));

  // regras desta frente em palavras
  const regras = [];
  if (la.chuva != null && la.chuva < CHUVISCO_MAX_MM) regras.push(`chuvisco a partir de <b>${fmt(la.chuva, 1)} mm/h</b>`);
  if (la.chuva24h != null) regras.push(`<b>${fmt(la.chuva24h)} mm</b> acumulados em 24 h`);
  if (la.rajada != null) regras.push(`rajada a partir de <b>${fmt(la.rajada)} km/h</b>`);
  if (la.tempMin != null) regras.push(`temperatura abaixo de <b>${fmt(la.tempMin)} °C</b>`);
  regras.unshift('<b>chuva contínua, moderada ou forte</b> (com chuvisco dá para trabalhar)');
  regras.push(`raio a menos de <b>${fmt(L.raioKm)} km</b>`);

  // resumo: agora e próxima mudança
  const agora = st[0];
  const kMuda = st.findIndex((r, k) => k > 0 && r.status !== agora.status && r.status !== STATUS.SEM_DADO);
  const proxima = kMuda > 0
    ? `Muda para <span class="pill sm ${CLASSE[st[kMuda].status]}">${st[kMuda].status}</span> às <b>${hh(horas[kMuda].hora)}</b>: ${esc(st[kMuda].motivo)}.`
    : 'Sem mudança prevista nas próximas 24 h.';
  let extra = '';
  if (la.chuva24h != null) {
    const acum = chuva24h(d.horas, i);
    extra = `<li>Chuva nas últimas 24 h: <b class="${acum >= la.chuva24h ? 'txt-stop' : acum >= la.chuva24h * 0.8 ? 'txt-warn' : ''}">${fmt(acum, 1)} mm</b> de ${fmt(la.chuva24h)} mm permitidos (solo encharcado, vala alagada).</li>`;
  }
  if (atv === 'pavimentacao') {
    const j = janelaSeca(horas.filter((h) => +h.hora.slice(11, 13) >= e.inicio && +h.hora.slice(11, 13) < fimExpediente(e, h.hora)), la);
    extra = `<li>${j ? `Melhor janela para pavimentar: <b>${faixa(j)}</b> (${j.horas} h seguidas sem chuva, acima de ${la.tempMin} °C e sem rajada forte).` : 'Nenhuma janela de 4 h seguidas boa para pavimentar no expediente.'}</li>`;
  }
  const resumo = `<section class="panel resumo-h">
    <div class="rh-top"><span class="ic">${ic(ATIVIDADES[atv].icone)}</span><div><b>${ATIVIDADES[atv].nome}</b><small>Para quando houver ${regras.join(', ')}.</small></div></div>
    <ul class="rh-lista">
      <li>Agora: <span class="pill sm ${CLASSE[agora.status]}">${agora.status}</span> ${esc(agora.motivo)}.</li>
      <li>${proxima}</li>${extra}
    </ul>
    <p class="rh-leg"><span class="pill sm ok">LIBERADO</span> pode trabalhar · <span class="pill sm warn">ATENÇÃO</span> perto do limite (80%) · <span class="pill sm stop">PARAR</span> no limite ou acima</p>
  </section>`;

  const ceuTxt = (h) => { const tc = tipoChuva(h.code, h.chuva); return h.trovoada ? 'Trovoada' : tc === 'chuva' ? ((h.chuva ?? 0) >= 4 ? 'Chuva forte' : (h.chuva ?? 0) >= 1 ? 'Chuva moderada' : 'Chuva contínua')
    : tc === 'chuvisco' ? 'Chuvisco' : h.code === 45 || h.code === 48 ? 'Neblina' : (h.code ?? 3) <= 1 ? 'Céu limpo' : h.code === 2 ? 'Poucas nuvens' : 'Nublado'; };
  const ceuIc = (h) => h.trovoada ? 'bolt' : tipoChuva(h.code, h.chuva) ? 'rain' : 'wind';
  const nivel = (v, lim) => (v == null || lim == null ? '' : v >= lim ? ' estoura' : v >= lim * 0.8 ? ' perto' : '');

  let diaAnt = horas[0].hora.slice(0, 10);
  const linhas = horas.map((h, k) => {
    const r = st[k];
    const hr = +h.hora.slice(11, 13);
    const fora = hr < e.inicio || hr >= fimExpediente(e, h.hora);
    const troca = h.hora.slice(0, 10) !== diaAnt ? `<li class="dia">${dataCurta(h.hora)}</li>` : '';
    diaAnt = h.hora.slice(0, 10);
    const dados = [
      `<span class="dado${nivel(h.chuva, la.chuva)}"><small>Chuva</small>${fmt(h.chuva, 1)} mm${h.prob != null ? ` <em>${h.prob}%</em>` : ''}</span>`,
      `<span class="dado${nivel(h.rajada, la.rajada)}"><small>Rajada</small>${fmt(h.rajada)} km/h</span>`,
      `<span class="dado${la.tempMin != null && h.temp != null && h.temp < la.tempMin ? ' estoura' : ''}"><small>Temp.</small>${fmt(h.temp)}°</span>`,
    ].join('');
    return `${troca}<li class="hr2 ${CLASSE[r.status]}${k === 0 ? ' now' : ''}${fora ? ' fora' : ''}" aria-label="${hh(h.hora)}: ${r.status}. ${esc(r.motivos.join('. '))}">
      <div class="h-hora"><b class="mono">${k === 0 ? 'Agora' : hh(h.hora)}</b>${fora ? '<small>fora do expediente</small>' : ''}</div>
      <div class="h-ceu">${ic(ceuIc(h))}<span>${ceuTxt(h)}</span></div>
      <div class="h-dados">${dados}</div>
      <div class="h-st"><span class="pill sm">${r.status}</span></div>
      <p class="h-motivo">${r.status === STATUS.LIBERADO ? 'Dentro dos limites' : esc(r.motivo)}</p></li>`;
  }).join('');
  return `<div class="horas-layout"><aside class="h-lado"><div class="seg" role="tablist" aria-label="Frente de serviço">${seg}</div>${resumo}
    <p class="foot">Chuva em mm na hora e chance de chover (%). Número em <b class="txt-warn">amarelo</b> está perto do limite; em <b class="txt-stop">vermelho</b>, passou. Expediente ${pad2(e.inicio)}h–${pad2(e.fim)}h (sexta até ${pad2(e.fimSexta ?? e.fim)}h). Previsão no ponto da obra (Open-Meteo).</p></aside>
    <section class="panel h-tabela"><h3><span>Hora a hora · 24 h</span><span>${ATIVIDADES[atv].nome}</span></h3>
      <div class="h-cab" aria-hidden="true"><span>Hora</span><span>Céu</span><span>Chuva · Rajada · Temperatura</span><span>Status</span></div>
      <ul class="hours">${linhas}</ul></section></div>`;
}

let mapa = null;
let radarAnim = null; // timer da animação do radar (sempre limpo ao sair da tela)

const CAMADAS = {
  chuva: { nome: 'Chuva ao vivo', icone: 'rain', padrao: true },
  raios: { nome: 'Raios', icone: 'bolt', padrao: true },
  satelite: { nome: 'Satélite (nuvens)', icone: 'radar', padrao: false },
  aneis: { nome: 'Distâncias', icone: 'pin', padrao: true },
  avisos: { nome: 'Avisos', icone: 'bell', padrao: true },
};
function camadasAtivas() {
  try { const c = JSON.parse(localStorage.getItem(NS + 'camadas')); if (c) return { ...Object.fromEntries(Object.entries(CAMADAS).map(([k, v]) => [k, v.padrao])), ...c }; } catch {}
  return Object.fromEntries(Object.entries(CAMADAS).map(([k, v]) => [k, v.padrao]));
}

function telaRadar() {
  const dr = distRaio(); const L = state.obra.limites; const cam = camadasAtivas();
  const banner = dr != null && dr < L.raioKm * 2
    ? `<div class="note ${dr < L.raioKm ? 'stop' : 'warn'}" role="alert">${ic('bolt')} <b>Raio a ${fmt(dr, 1)} km</b> da obra${state.raios?.simulado ? ' (simulado)' : ''}</div>`
    : `<div class="note ok">${ic('bolt')} Sem trovoadas a menos de ${L.raioKm * 2} km</div>`;
  const semMapa = window.L ? '' : '<div class="note warn">Mapa indisponível sem internet. Os raios e a distância acima continuam valendo.</div>';
  const chips = Object.entries(CAMADAS).map(([k, v]) =>
    `<button type="button" class="chip${cam[k] ? ' on' : ''}" data-camada="${k}" aria-pressed="${!!cam[k]}">${ic(v.icone, 'i sm')}${v.nome}</button>`).join('');
  const avisos = cam.avisos && state.avisos.length
    ? state.avisos.map((a) => `<div class="note warn">${ic('wind')} <b>${esc(a.legivel)}</b> · aeródromo ${esc(state.obra.icao)}${a.simulado ? ' (simulado)' : ''}</div>`).join('')
    : '';
  return `<div class="radar-layout"><section class="r-mapa"><div class="chips" role="group" aria-label="O que mostrar no mapa">${chips}</div>${semMapa}
    <div class="map-wrap"><div id="mapa" class="map" aria-label="Mapa com a obra, chuva e raios"></div>
      <div class="player${cam.chuva ? '' : ' oculto'}" id="player">
        <button type="button" class="play" data-acao="radar-play" aria-label="Pausar animação">${ic('pause')}</button>
        <input type="range" id="radar-pos" min="0" max="0" value="0" aria-label="Momento do radar">
        <span class="mono" id="radar-hora">--:--</span>
      </div></div>
    <div class="legend">
      ${cam.chuva ? `<span class="escala" aria-label="Intensidade da chuva"><b>Chuva</b><i style="background:#88ddee"></i>fraca<i style="background:#0099cc"></i><i style="background:#005588"></i>moderada<i style="background:#ffee00"></i><i style="background:#ffaa00"></i>forte<i style="background:#ff4400"></i><i style="background:#c10000"></i>muito forte</span>` : ''}
      ${cam.aneis ? '<span><i class="ring-l"></i>5 · 10 · 20 km</span>' : ''}${cam.raios ? `<span>${ic('bolt', 'i sm')} Raio</span>` : ''}<span><i class="dot-o"></i>Obra</span></div>
    </section><aside class="r-lado">${banner}${avisos}
    <section class="panel r-info"><h3><span>Fonte do radar</span></h3><p class="foot" id="radar-status"></p>
    <p class="foot">Fontes: radar do REDEMET/DECEA quando a obra está na cobertura; senão <a href="https://www.rainviewer.com" target="_blank" rel="noopener">Weather data by RainViewer</a> (uso pessoal).
    Satélite: NASA GIBS (GOES-East, infravermelho). Raios e avisos: REDEMET/DECEA${state.raios?.simulado ? ' (<b>simulados</b> até cadastrar a chave em Ajustes)' : ''}.</p></section></aside></div>`;
}

function pararRadar() { if (radarAnim) { clearInterval(radarAnim); radarAnim = null; } }

function montarMapa() {
  pararRadar();
  const el = $('#mapa'); if (!el || !window.L) return;
  if (mapa) { mapa.remove(); mapa = null; }
  const { lat, lon } = state.obra; const cam = camadasAtivas();
  mapa = L.map(el, { zoomControl: true, attributionControl: true }).setView([lat, lon], 8);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, className: 'tiles-escuros', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(mapa);
  if (cam.satelite) {
    L.tileLayer('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_Band13_Clean_Infrared/default/default/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png', {
      maxNativeZoom: 6, maxZoom: 18, opacity: 0.55, className: 'sat', attribution: 'NASA GIBS',
    }).addTo(mapa);
  }
  if (cam.aneis) [5, 10, 20].forEach((km) => L.circle([lat, lon], { radius: km * 1000, color: '#5c5078', weight: 1.4, dashArray: '5 6', fill: false }).addTo(mapa));
  L.marker([lat, lon], { icon: L.divIcon({ className: 'pin-obra', iconSize: [18, 18] }), title: state.obra.nome }).addTo(mapa);
  if (cam.raios) for (const p of state.raios?.pontos || []) {
    const km = haversineKm(lat, lon, p.lat, p.lon);
    L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'pin-raio', html: '<svg><use href="#bolt"/></svg>', iconSize: [20, 20] }), title: `Raio a ${fmt(km, 1)} km` }).addTo(mapa);
  }
  if (cam.chuva) iniciarRadar(mapa);
}

async function iniciarRadar(m) {
  const status = $('#radar-status');
  let camadas = [], horas = [], fonte = '';
  // 1º REDEMET (oficial, radares do DECEA); se não houver, RainViewer
  try {
    const r = await radarRedemet(state.obra);
    if (m !== mapa) return;
    if (r && r.quadros.length) {
      camadas = r.quadros.map((q) => L.layerGroup(q.imagens.map((img) => L.imageOverlay(img.url, img.bounds, { opacity: 0, zIndex: 5, className: 'radar', attribution: 'Radar REDEMET/DECEA' }))).addTo(m));
      horas = r.quadros.map((q) => q.hora);
      fonte = `Radar REDEMET/DECEA (${r.radares.map((n) => n.replace('Radar - ', '')).join(', ')}), a cada ~10 min.`;
    } else if (r && !r.cobertura) fonte = 'A obra está fora da cobertura dos radares do REDEMET; usando RainViewer.';
  } catch { /* cai para o RainViewer */ }
  if (!camadas.length) {
    let dados;
    try { dados = await radarQuadros(); } catch { if (status) status.textContent = 'Radar de chuva indisponível agora. O mapa e os raios continuam valendo.'; return; }
    if (m !== mapa) return;
    if (!dados.quadros.length) { if (status) status.textContent = dados.indisponivel || 'Radar de chuva indisponível agora.'; $('#player')?.classList.add('oculto'); return; }
    camadas = dados.quadros.map((q) => L.tileLayer(q.url, { maxNativeZoom: 7, maxZoom: 18, opacity: 0, zIndex: 5, className: 'radar',
      attribution: '<a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a>' }).addTo(m));
    horas = dados.quadros.map((q) => q.hora);
    fonte = (fonte ? fonte + ' ' : '') + 'Chuva ao vivo: RainViewer.';
  }
  if (status) status.textContent = fonte;
  const setOp = (c, o) => (c.setOpacity ? c.setOpacity(o) : c.eachLayer((l) => l.setOpacity(o)));
  const pos = $('#radar-pos'); const hora = $('#radar-hora'); const play = $('[data-acao="radar-play"]');
  let i = camadas.length - 1;
  const mostrar = (k) => {
    camadas.forEach((c, j) => setOp(c, j === k ? 0.78 : 0));
    i = k; if (pos) pos.value = k;
    if (hora) hora.textContent = hhmm(horas[k]) + (k === camadas.length - 1 ? ' · último' : '');
  };
  if (pos) { pos.max = camadas.length - 1; pos.oninput = () => { pararRadar(); play && (play.innerHTML = ic('playi'), play.setAttribute('aria-label', 'Tocar animação')); mostrar(+pos.value); }; }
  const tocar = () => { pararRadar(); radarAnim = setInterval(() => { if (m !== mapa) return pararRadar(); mostrar((i + 1) % camadas.length); }, 700);
    if (play) { play.innerHTML = ic('pause'); play.setAttribute('aria-label', 'Pausar animação'); } };
  if (play) play.onclick = () => { if (radarAnim) { pararRadar(); play.innerHTML = ic('playi'); play.setAttribute('aria-label', 'Tocar animação'); } else tocar(); };
  mostrar(0); tocar();
}

// ---------- escoamento da chuva (relevo 3D) ----------
const MODOS_CHUVA = { futuro: 'Próximas 24 h', passado: 'Últimas 24 h', agora: 'Esta hora', manual: 'Manual' };
function lerEsc() { try { return { modo: 'futuro', mm: 25, sup: 'urbana', ...JSON.parse(localStorage.getItem(NS + 'escoamento')) }; } catch { return { modo: 'futuro', mm: 25, sup: 'urbana' }; } }
function salvarEsc(e) { localStorage.setItem(NS + 'escoamento', JSON.stringify(e)); }
function mmEscolhido(e = lerEsc()) {
  if (e.modo === 'manual') return e.mm;
  const v = chuvaDaPrevisao(state.dados?.horas, indiceAgora(), e.modo);
  return v == null ? null : Math.round(v * 10) / 10;
}
let esc3d = null; // cena montada (null fora da aba)
function telaEscoamento() {
  const e = lerEsc();
  const modos = Object.entries(MODOS_CHUVA).map(([k, v]) => `<button type="button" class="chip${e.modo === k ? ' on' : ''}" data-esc-modo="${k}" aria-pressed="${e.modo === k}">${v}</button>`).join('');
  const sups = Object.entries(SUPERFICIES).map(([k, v]) => `<option value="${k}"${e.sup === k ? ' selected' : ''}>${v.nome}</option>`).join('');
  return `<div class="radar-layout esc-layout"><section class="r-mapa">
    <div class="esc-topo"><div class="chips" role="group" aria-label="Chuva usada na simulação">${modos}</div>
    <div class="chips esc-sim" role="group" aria-label="Simular uma chuva"><span class="esc-sim-r">Simular</span>${[10, 25, 50, 100].map((v) => `<button type="button" class="chip${e.modo === 'manual' && e.mm === v ? ' on' : ''}" data-esc-mm="${v}">${v} mm</button>`).join('')}</div></div>
    <div class="map-wrap"><div id="esc-3d" class="map esc-3d" aria-label="Relevo 3D da obra com o caminho da água"><p class="esc-carregando">Carregando o relevo…</p></div>
      <div class="player esc-mm${e.modo === 'manual' ? '' : ' oculto'}"><span class="mono">0</span><input type="range" id="esc-mm" min="0" max="150" step="1" value="${e.mm}" aria-label="Milímetros de chuva"><span class="mono" id="esc-mm-v">${e.mm} mm</span></div></div>
    <div class="legend"><span><i class="esc-leg agua"></i>Água correndo (mais escuro = mais volume)</span><span><i class="esc-leg poca"></i>Água parada</span><span><i class="esc-leg rede"></i>Rede de esgoto</span><span><i class="esc-leg marca"></i>Enxurrada cruza a rede</span><span><i class="esc-leg natural"></i>Caminho natural da água</span><span class="only-touch">Joystick ao lado: gira, + e − dão zoom, ⟲ recentraliza</span><span class="no-touch">Arraste para girar · role para zoom</span></div>
    </section><aside class="r-lado" id="esc-lado">${painelEscoamento(null)}
    <section class="panel"><h3><span>Superfície</span></h3><select id="esc-sup" class="esc-sel" aria-label="Tipo de superfície">${sups}</select>
    <p class="foot">Quanto mais impermeável, mais da chuva vira enxurrada.</p></section>
    <section class="panel"><h3><span>Como ler</span></h3><p class="foot" id="esc-fonte"></p>
    <p class="foot">Modelo simplificado: parte da chuva que escoa pelo método SCS e caminho pela maior descida do terreno. Não conta galerias, bocas de lobo nem a duração da chuva. Serve para ver por onde a água passa e onde junta, não para dimensionar drenagem.</p><p class="foot mono" id="esc-ponto">Toque no relevo para ver a cota e a água no ponto.</p></section></aside></div>`;
}
function painelEscoamento(S) {
  const e = lerEsc(); const P = mmEscolhido(e);
  const semPrev = P == null ? '<div class="note warn">Sem previsão carregada. Toque em Simular (10, 25, 50 ou 100 mm) para ver o caminho da água.</div>'
    : e.modo !== 'manual' && P < 1 ? `<div class="note ok">${ic('rain')} <b>Sem chuva ${e.modo === 'passado' ? 'nas últimas 24 h' : e.modo === 'agora' ? 'nesta hora' : 'prevista nas próximas 24 h'}.</b> As linhas azul-claras mostram o caminho natural da água. Toque em Simular para ver uma chuva.</div>` : '';
  if (!S) return `<div id="esc-resumo">${semPrev}<div class="a-resumo esc-kpis"><div class="kpi"><b>${P == null ? '–' : fmt(P, 1)}</b><span>mm de chuva</span></div><div class="kpi"><b>–</b><span>mm que escoam</span></div></div></div>`;
  const nivel = S.efetiva <= 0 ? 'ok' : S.cruzamentos.length || S.alagadas ? 'warn' : 'ok';
  const vistos = {};
  const lista = S.cruzamentos.slice(0, 6).map((p, k) => { const nome = p.rua || `Ponto ${k + 1}`; vistos[nome] = (vistos[nome] || 0) + 1; return `<div class="alert warn"><span class="ic">${ic('rain')}</span><div><b>${esc(nome)}${vistos[nome] > 1 ? ` · ${vistos[nome]}º ponto` : ''}</b><span>${fmt(p.vol)} m³ passam aqui${p.lamina > 0.02 ? ` · água parada ${fmt(p.lamina * 100)} cm` : ''}</span></div></div>`; }).join('');
  return `<div id="esc-resumo">${semPrev}
    ${semPrev && S.P < 1 ? '' : `<div class="note ${nivel}">${ic('rain')} ${S.efetiva <= 0 ? `<b>Com ${fmt(S.P, 1)} mm o solo absorve quase tudo.</b> Não forma enxurrada.` : `<b>${fmt(S.efetiva, 1)} mm viram enxurrada</b> de ${fmt(S.P, 1)} mm de chuva.`}</div>`}
    <div class="a-resumo esc-kpis"><div class="kpi"><b>${fmt(S.P, 1)}</b><span>mm de chuva</span></div><div class="kpi"><b>${fmt(S.total)}</b><span>m³ escoados</span></div>
    <div class="kpi${S.cruzamentos.length ? ' warn' : ''}"><b>${S.cruzamentos.length}</b><span>pontos na rede</span></div><div class="kpi${S.alagadas ? ' warn' : ''}"><b>${S.maiorLamina ? fmt(S.maiorLamina * 100) : 0}</b><span>cm na maior poça</span></div></div>
    ${lista ? `<section class="panel esc-lista"><h3><span>Onde a vala aberta recebe água</span><span>maior volume primeiro</span></h3>${lista}</section>` : ''}</div>`;
}
function atualizarEscoamento() {
  if (!esc3d) return;
  const e = lerEsc(); const P = mmEscolhido(e) ?? 0;
  const S = calcular(esc3d.dados, P, SUPERFICIES[e.sup]?.cn ?? 88);
  esc3d.cena.aplicar(S);
  const r = $('#esc-resumo'); if (r) r.outerHTML = painelEscoamento(S);
}
async function iniciarEscoamento() {
  const el = $('#esc-3d'); if (!el) return;
  let dados;
  try { dados = await carregarTerreno(); } catch { el.innerHTML = '<p class="esc-carregando">Não achei o relevo da obra (dados/terreno.json).</p>'; return; }
  const f = $('#esc-fonte'); if (f) f.innerHTML = dados.t.exemplo ? '<b>Terreno de exemplo.</b> Troque pelo relevo da obra gerando dados/terreno.json a partir do DWG/DXF (ferramentas/terreno_app.py).' : dados.t.satelite ? `<b>Relevo de satélite</b> (Copernicus 30 m, inclui prédios e árvores) · ${esc(dados.t.fonte)}.` : `Relevo: ${esc(dados.t.nome)} · célula de ${fmt(dados.t.dx, 1)} m.`;
  let cena;
  try {
    cena = await montarEscoamento(el, dados, (p) => { const q = $('#esc-ponto'); if (q) q.textContent = `Cota ${fmt(p.cota, 2)} m · passam ${fmt(p.vol, 1)} m³${p.lamina > 0.005 ? ` · água parada ${fmt(p.lamina * 100)} cm` : ''}`; });
  } catch { el.innerHTML = '<p class="esc-carregando">O 3D precisa de internet na primeira vez (biblioteca Three.js) e de um navegador com WebGL.</p>'; return; }
  if (!cena || rota().tela !== 'escoamento') { cena?.parar(); return; }
  esc3d = { cena, dados };
  atualizarEscoamento();
}
function sairEscoamento() { if (esc3d) { pararEscoamento(); esc3d = null; } }

function telaAlertas() {
  const lista = lerAlertas();
  const vistos = new Set(lista.map((a) => a.id));
  setTimeout(() => localStorage.setItem(NS + 'alertas', JSON.stringify(lerAlertas().map((a) => (vistos.has(a.id) ? { ...a, lido: true } : a)))), 1500);
  const cont = (n) => lista.filter((a) => a.nivel === n).length;
  return lista.length ? `<div class="alertas-tela"><div class="a-resumo">
      <div class="kpi stop"><b>${cont('stop')}</b><span>Parar</span></div><div class="kpi warn"><b>${cont('warn')}</b><span>Atenção</span></div><div class="kpi"><b>${lista.length}</b><span>Total</span></div></div>
    <section class="panel a-lista"><h3><span>Histórico de alertas</span><span>mais recentes primeiro</span></h3>${lista.map(alertaItem).join('')}</section></div>`
    : '<p class="empty">Nenhum alerta ainda. Quando houver raio perto, aviso de vento ou chuva forte prevista, ele aparece aqui.</p>';
}

function lerDiario() { try { return JSON.parse(localStorage.getItem(NS + 'diario')) || {}; } catch { return {}; } }
function telaDiario() {
  const d = state.dados; const diario = lerDiario();
  const hoje = chaveHoraAtual(d?.offsetSeg ?? -10800).slice(0, 10);
  const e = diario[hoje] || {};
  const dia = d ? d.horas.filter((h) => h.hora.startsWith(hoje)) : [];
  const chuvaTot = dia.reduce((s, h) => s + (h.chuva || 0), 0); const rajMax = Math.max(0, ...dia.map((h) => h.rajada || 0));
  const outros = Object.keys(diario).filter((k) => k !== hoje).sort().reverse();
  return `<div class="diario-layout"><form class="panel form" id="form-diario">
    <h3><span>Hoje · ${dataCurta(hoje + 'T00')}</span><span>Chuva prevista ${fmt(chuvaTot, 1)} mm · rajada máx. ${fmt(rajMax)} km/h</span></h3>
    <label class="check"><input type="checkbox" name="choveu" ${e.choveu ? 'checked' : ''}> Choveu na obra</label>
    <label class="check"><input type="checkbox" name="paralisou" ${e.paralisou ? 'checked' : ''}> Obra parou por causa do tempo</label>
    <label>Horas perdidas<input name="horas" inputmode="decimal" value="${esc(String(e.horas ?? '').replace('.', ','))}" placeholder="0"></label>
    <label>Observação<textarea name="obs" rows="3" maxlength="5000" placeholder="Ex.: vala da Rua A alagou, assentamento parado 3 h">${esc(e.obs ?? '')}</textarea></label>
    <button class="btn" type="submit">${ic('book')} Salvar o dia</button><span class="salvo" aria-live="polite"></span></form>
    <section class="panel d-hist"><h3><span>Dias anteriores</span><span>${outros.length} registrado${outros.length === 1 ? '' : 's'}</span></h3>
    ${outros.length ? outros.map((k) => { const x = diario[k]; return `<div class="alert ${x.paralisou ? 'stop' : x.choveu ? 'warn' : 'ok'}"><span class="ic">${ic('book')}</span><div><b>${dataCurta(k + 'T00')}</b><span>${x.choveu ? 'Choveu' : 'Sem chuva'}${x.paralisou ? ` · parou ${fmt(x.horas, 1)} h` : ''} · ${fmt(x.chuvaPrev, 1)} mm · rajada máx. ${fmt(x.rajMax)} km/h</span>${x.obs ? `<p class="obs">${esc(x.obs)}</p>` : ''}</div></div>`; }).join('') : '<p class="empty">Nenhum dia registrado ainda. Salve o dia de hoje ao lado e ele aparece aqui.</p>'}</section></div>`;
}

function campo(nome, rotulo, valor, dica = '', extra = '') {
  return `<label>${rotulo}<input name="${nome}" value="${esc(valor)}" ${extra} aria-describedby="e-${nome}">${dica ? `<small>${dica}</small>` : ''}<em class="erro" id="e-${nome}"></em></label>`;
}
function telaAjustes() {
  const o = state.obra; const L = o.limites; const v = (n) => String(n).replace('.', ',');
  return `<form class="form ajustes" id="form-obra" novalidate>
    <section class="panel aj-obra"><h3><span>Obra</span></h3>
    ${campo('nome', 'Nome', o.nome, '', 'maxlength="80"')}
    <div class="duo">${campo('lat', 'Latitude', v(o.lat), '', 'inputmode="decimal"')}${campo('lon', 'Longitude', v(o.lon), '', 'inputmode="decimal"')}</div>
    <button type="button" class="btn alt" data-acao="gps">${ic('pin')} Usar minha localização</button>
    <label class="check"><input type="checkbox" name="temIcamento" ${o.temIcamento ? 'checked' : ''}> Tem içamento (munck ou grua)</label></section>
    <section class="panel aj-exp"><h3><span>Expediente</span><span>sem condições até a hora da decisão = sem produção no dia</span></h3>
    <div class="trio">${campo('exp_inicio', 'Início (h)', exped().inicio, '', 'inputmode="numeric"')}${campo('exp_decisao', 'Decisão até (h)', exped().decisao, '', 'inputmode="numeric"')}${campo('exp_fim', 'Fim (h)', exped().fim, '', 'inputmode="numeric"')}</div>
    <div class="trio">${campo('exp_fimSexta', 'Fim na sexta (h)', exped().fimSexta ?? exped().fim, '', 'inputmode="numeric"')}</div></section>
    <section class="panel aj-lim"><h3><span>Limites por frente</span><span>≥ limite = PARAR · ≥ 80% = ATENÇÃO · chuva contínua para tudo</span></h3>
    <div class="lims-grid">${Object.keys(ATIVIDADES).map((atv) => `<fieldset class="lims"><legend>${ATIVIDADES[atv].nome}</legend><div class="duo">${
      Object.keys(LIMITES_PADRAO[atv]).map((c) => campo(`lim_${atv}_${c}`, `${CAMPOS[c].rotulo} (${CAMPOS[c].unidade})`, v(L[atv]?.[c] ?? LIMITES_PADRAO[atv][c]), '', 'inputmode="decimal"')).join('')}</div></fieldset>`).join('')}</div>
    <div class="duo">${campo('lim_raio', 'Raio: parar tudo a menos de (km)', v(L.raioKm))}${campo('lim_ventoForte', 'Alerta de vento forte (km/h)', v(L.ventoForte ?? 60), 'Tapumes, placas e sinalização')}</div></section>
    <section class="panel aj-red"><h3><span>REDEMET (raios, avisos e radar)</span></h3>
    <div class="duo">${campo('icao', 'Aeródromo mais perto (ICAO)', o.icao, 'Ex.: SBMT, SBSP', 'maxlength="4" autocapitalize="characters"')}
    ${campo('redemetKey', 'Chave da API', o.redemetKey, '<a href="https://api-redemet.decea.mil.br/cadastro-api/" target="_blank" rel="noopener">Pedir chave grátis</a>', 'autocomplete="off" type="password"')}</div></section>
    <div class="aj-acoes"><button class="btn" type="submit">Salvar ajustes</button><span class="salvo" aria-live="polite"></span></div></form>`;
}

function skeleton() { return `<div class="skel" aria-busy="true" aria-label="Carregando"><div></div><div></div><div></div><div></div></div>`; }
function erroTotal() {
  return `<div class="panel erro-total" role="alert">${ic('rain')}<h3>Não deu para carregar a previsão</h3><p>${esc(state.erro || 'Sem dados.')}</p>
    <button class="btn" data-acao="recarregar">Tentar de novo</button></div>`;
}

// ---------- roteamento e render ----------
const TITULOS = { hoje: ['Hoje na obra', null], horas: ['Próximas horas', null], radar: ['Radar e raios', null], escoamento: ['Escoamento da chuva', null], alertas: ['Alertas', null], diario: ['Diário do tempo', null], ajustes: ['Ajustes da obra', null] };
function rota() { const [, tela = 'hoje', arg] = location.hash.split('/'); return { tela: TITULOS[tela] ? tela : 'hoje', arg }; }

function render() {
  const { tela, arg } = rota();
  document.querySelectorAll('[data-nav]').forEach((a) => { const on = a.dataset.nav === tela; a.classList.toggle('on', on); on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); });
  $('#obra-nome').textContent = state.obra.nome;
  $('#titulo').textContent = tela === 'hoje' ? state.obra.nome : TITULOS[tela][0];
  $('#subtitulo').textContent = tela === 'hoje' ? (state.carregando ? 'Atualizando…' : state.atualizadoEm ? `Atualizado às ${hhmm(state.atualizadoEm)}${state.deCache ? ' (salvo)' : ''}` : '') : (tela === 'horas' ? ATIVIDADES[arg]?.nome || '' : state.obra.nome);
  const corpo = { hoje: telaHoje, horas: () => telaHoras(arg || 'escavacao'), radar: telaRadar, escoamento: telaEscoamento, alertas: telaAlertas, diario: telaDiario, ajustes: telaAjustes }[tela]();
  const main = $('#conteudo');
  // não reescrever o formulário enquanto o usuário digita
  if ((tela === 'ajustes' || tela === 'diario') && main.dataset.tela === tela && main.contains(document.activeElement)) return;
  if (tela === 'escoamento' && main.dataset.tela === tela && esc3d) { atualizarEscoamento(); return; }
  main.dataset.tela = tela;
  main.innerHTML = avisosTopo(tela) + corpo;
  if (tela === 'radar') montarMapa(); else { pararRadar(); if (mapa) { mapa.remove(); mapa = null; } }
  sairEscoamento(); if (tela === 'escoamento') iniciarEscoamento();
  const ceu = main.querySelector('.ceu-canvas');
  if (ceu) iniciarCeu(ceu, { tipo: ceu.dataset.tipo, chuva: +ceu.dataset.chuva, vento: +ceu.dataset.vento }); else pararCeu();
}

document.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-camada]');
  if (chip) { const c = camadasAtivas(); c[chip.dataset.camada] = !c[chip.dataset.camada]; localStorage.setItem(NS + 'camadas', JSON.stringify(c)); render(); return; }
  const sm = e.target.closest('[data-esc-mm]');
  if (sm) { const x = lerEsc(); x.modo = 'manual'; x.mm = +sm.dataset.escMm; salvarEsc(x);
    document.querySelectorAll('[data-esc-modo]').forEach((c) => { const on = c.dataset.escModo === 'manual'; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
    document.querySelectorAll('[data-esc-mm]').forEach((c) => c.classList.toggle('on', c === sm));
    const r = $('#esc-mm'); if (r) r.value = x.mm; const v = $('#esc-mm-v'); if (v) v.textContent = `${x.mm} mm`;
    $('.esc-mm')?.classList.remove('oculto'); atualizarEscoamento(); return; }
  const em = e.target.closest('[data-esc-modo]');
  if (em) { const x = lerEsc(); x.modo = em.dataset.escModo; salvarEsc(x);
    document.querySelectorAll('[data-esc-modo]').forEach((c) => { const on = c === em; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
    document.querySelectorAll('[data-esc-mm]').forEach((c) => c.classList.toggle('on', x.modo === 'manual' && +c.dataset.escMm === x.mm));
    $('.esc-mm')?.classList.toggle('oculto', x.modo !== 'manual'); atualizarEscoamento(); return; }
  const b = e.target.closest('[data-acao]'); if (!b) return;
  if (b.dataset.acao === 'recarregar') carregar();
  if (b.dataset.acao === 'gps' && navigator.geolocation) {
    b.disabled = true; b.textContent = 'Localizando…';
    navigator.geolocation.getCurrentPosition((p) => {
      const f = $('#form-obra'); f.lat.value = p.coords.latitude.toFixed(5).replace('.', ','); f.lon.value = p.coords.longitude.toFixed(5).replace('.', ',');
      b.disabled = false; b.textContent = 'Localização preenchida';
    }, () => { b.disabled = false; b.textContent = 'Não foi possível localizar'; }, { enableHighAccuracy: true, timeout: 10000 });
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'esc-mm') { const x = lerEsc(); x.mm = +e.target.value; salvarEsc(x); $('#esc-mm-v').textContent = `${x.mm} mm`;
    document.querySelectorAll('[data-esc-mm]').forEach((c) => c.classList.toggle('on', +c.dataset.escMm === x.mm)); atualizarEscoamento(); }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'esc-sup') { const x = lerEsc(); x.sup = e.target.value; salvarEsc(x); atualizarEscoamento(); }
});

let salvando = false;
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target; if (salvando) return; salvando = true;
  setTimeout(() => (salvando = false), 600);
  if (f.id === 'form-obra') {
    const dados = Object.fromEntries(new FormData(f)); dados.temIcamento = f.temIcamento.checked;
    const { obra, erros } = validar(dados);
    f.querySelectorAll('.erro').forEach((el) => (el.textContent = ''));
    f.querySelectorAll('input').forEach((el) => el.removeAttribute('aria-invalid'));
    const chaves = Object.keys(erros);
    if (chaves.length) {
      chaves.forEach((k) => { const el = f.querySelector(`#e-${k}`); if (el) el.textContent = erros[k]; f[k]?.setAttribute('aria-invalid', 'true'); });
      f[chaves[0]]?.focus(); return;
    }
    salvarObra(obra); state.obra = lerObra();
    f.querySelector('.salvo').textContent = 'Salvo. Atualizando a previsão…';
    carregar();
  }
  if (f.id === 'form-diario') {
    const fd = new FormData(f); const d = state.dados; const hoje = chaveHoraAtual(d?.offsetSeg ?? -10800).slice(0, 10);
    const dia = d ? d.horas.filter((h) => h.hora.startsWith(hoje)) : [];
    const diario = lerDiario();
    diario[hoje] = { choveu: fd.has('choveu'), paralisou: fd.has('paralisou'), horas: Number(String(fd.get('horas') || '0').replace(',', '.')) || 0,
      obs: String(fd.get('obs') || ''), chuvaPrev: dia.reduce((s, h) => s + (h.chuva || 0), 0), rajMax: Math.max(0, ...dia.map((h) => h.rajada || 0)), em: Date.now() };
    localStorage.setItem(NS + 'diario', JSON.stringify(diario));
    f.querySelector('.salvo').textContent = `Salvo às ${hhmm(Date.now())}`;
  }
});

window.addEventListener('hashchange', render);
window.addEventListener('online', () => { state.offline = false; carregar(); });
window.addEventListener('offline', () => { state.offline = true; render(); });
window.addEventListener('storage', (e) => { if (e.key === CHAVE) { state.obra = lerObra(); carregar(); } });
setInterval(carregar, 10 * 60e3);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // versão nova do app: o service worker novo assume e a página recarrega uma vez sozinha
  const tinhaControle = !!navigator.serviceWorker.controller; let recarregou = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (tinhaControle && !recarregou) { recarregou = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
}

render();
carregar();

// exposto para testes
window.nimbus = { state, carregar, escoamento: () => esc3d };
