// Regras do semáforo. Funções puras: sem DOM, sem rede, sem relógio.
// Regra única em todo o app: valor >= limite => PARAR; valor >= 80% do limite => ATENÇÃO.

export const STATUS = { LIBERADO: 'LIBERADO', ATENCAO: 'ATENÇÃO', PARAR: 'PARAR', SEM_DADO: 'SEM DADO' };
const PESO = { LIBERADO: 0, 'SEM DADO': 1, 'ATENÇÃO': 2, PARAR: 3 };
export const FAIXA_ATENCAO = 0.8;

// Frentes de obra de rede coletora de esgoto e pavimentação. Limites são sugestões iniciais: ajuste em Ajustes.
export const ATIVIDADES = {
  escavacao: { nome: 'Escavação de vala', curto: 'Vala', icone: 'shovel' },
  tubos: { nome: 'Assentamento de tubo', curto: 'Tubo', icone: 'pipe' },
  compactacao: { nome: 'Compactação / base', curto: 'Base', icone: 'roller' },
  pavimentacao: { nome: 'Pavimentação asfáltica', curto: 'Asfalto', icone: 'asphalt' },
  icamento: { nome: 'Içamento (munck/grua)', curto: 'Içamento', icone: 'crane', opcional: true },
};

// chuva: mm/h na hora · chuva24h: mm acumulados nas últimas 24 h (solo encharcado, vala alagada)
// rajada: km/h · tempMin: °C (asfalto não deve ser aplicado abaixo disso)
export const CAMPOS = {
  chuva: { rotulo: 'Chuva', unidade: 'mm/h', min: 0.1, max: 50 },
  chuva24h: { rotulo: 'Chuva 24 h', unidade: 'mm', min: 1, max: 300 },
  rajada: { rotulo: 'Rajada', unidade: 'km/h', min: 10, max: 150 },
  tempMin: { rotulo: 'Temperatura mínima', unidade: '°C', min: -10, max: 40 },
};

export const LIMITES_PADRAO = {
  escavacao: { chuva: 5, chuva24h: 30 },
  tubos: { chuva: 2, chuva24h: 20 },
  compactacao: { chuva: 1, chuva24h: 10 },
  pavimentacao: { chuva: 0.2, rajada: 40, tempMin: 10 },
  icamento: { rajada: 50 },
  raioKm: 10,          // raio a menos disso => PARAR em tudo
  ventoForte: 60,      // rajada que gera alerta geral (tapumes, sinalização, árvores)
};

// Expediente: 07h–17h (sexta até 16h). Se não houver condições até as 09h, a equipe é liberada e não há produção no dia.
export const EXPEDIENTE_PADRAO = { inicio: 7, fim: 17, fimSexta: 16, decisao: 9 };
/** Hora de fim do expediente no dia 'AAAA-MM-DD' (sexta-feira termina mais cedo). */
export function fimExpediente(exp, ymd) {
  const sexta = ymd && new Date(ymd.slice(0, 10) + 'T12:00:00Z').getUTCDay() === 5;
  return sexta && exp.fimSexta != null ? exp.fimSexta : exp.fim;
}
export const PRODUCAO = { SIM: 'COM PRODUÇÃO', NAO: 'SEM PRODUÇÃO', INDEFINIDO: 'SEM DADO' };

/**
 * decisaoProducao(horasDia, expediente)
 * horasDia: [{ hora: 'AAAA-MM-DDTHH:00', status: [status de cada frente] }] de um dia.
 * Há produção se, em alguma hora entre o início e a hora da decisão (inclusive), pelo menos uma frente não está em PARAR nem SEM DADO.
 */
export function decisaoProducao(horasDia, exp = EXPEDIENTE_PADRAO) {
  const hora = (h) => Number(h.hora.slice(11, 13));
  const janela = horasDia.filter((h) => hora(h) >= exp.inicio && hora(h) <= exp.decisao);
  const pad = (n) => String(n).padStart(2, '0');
  if (!janela.length || janela.every((h) => h.status.every((s) => s === STATUS.SEM_DADO))) {
    return { decisao: PRODUCAO.INDEFINIDO, motivo: `Sem previsão para ${pad(exp.inicio)}h–${pad(exp.decisao)}h` };
  }
  const ok = janela.find((h) => h.status.some((s) => s === STATUS.LIBERADO || s === STATUS.ATENCAO));
  if (ok) return { decisao: PRODUCAO.SIM, desde: ok.hora, motivo: `Condições de trabalho a partir das ${pad(hora(ok))}h` };
  return { decisao: PRODUCAO.NAO, motivo: `Sem condições entre ${pad(exp.inicio)}h e ${pad(exp.decisao)}h: equipe liberada` };
}

// Chuva x chuvisco (regra da obra): com chuvisco ainda dá para trabalhar, dentro dos limites de cada frente;
// com chuva contínua, moderada ou forte, nenhuma frente trabalha.
const WMO_CHUVISCO = [51, 53, 55, 56, 57];
export const CHUVISCO_MAX_MM = 0.5; // sem código do tempo, até 0,5 mm/h conta como chuvisco
export function tipoChuva(code, mm) {
  if (code != null && ((code >= 61 && code <= 67) || (code >= 80 && code <= 82) || code >= 95)) return 'chuva';
  if (code != null && WMO_CHUVISCO.includes(code)) return 'chuvisco';
  if (mm == null || isNaN(mm) || mm <= 0) return null;
  return mm > CHUVISCO_MAX_MM ? 'chuva' : 'chuvisco';
}

export const ktParaKmh = (kt) => (kt == null || isNaN(kt) ? null : Math.round(kt * 1.852 * 10) / 10);

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const pior = (...st) => st.reduce((a, b) => (PESO[b] > PESO[a] ? b : a), STATUS.LIBERADO);

function porLimite(valor, limite, rotulo, unidade) {
  if (limite == null) return null;
  if (valor == null || isNaN(valor)) return { status: STATUS.SEM_DADO, motivo: `${rotulo}: sem dado` };
  let casas = valor < 10 ? 1 : 0;
  // não arredondar até o limite: 49,9 não pode aparecer como "50 ≥ limite 50"
  while (casas < 3 && valor < limite && Math.round(valor * 10 ** casas) / 10 ** casas >= limite) casas++;
  const v = (Math.round(valor * 10 ** casas) / 10 ** casas).toLocaleString('pt-BR');
  const lt = Number(limite).toLocaleString('pt-BR');
  if (valor >= limite) return { status: STATUS.PARAR, motivo: `${rotulo} ${v} ${unidade} ≥ limite ${lt}` };
  if (valor >= limite * FAIXA_ATENCAO) return { status: STATUS.ATENCAO, motivo: `${rotulo} ${v} ${unidade} perto do limite ${lt}` };
  return { status: STATUS.LIBERADO, motivo: `${rotulo} ${v} ${unidade}` };
}

/**
 * avaliar(leitura, limites, atividade)
 * leitura: { rajada (km/h), chuva (mm/h), code (código WMO do tempo), chuva24h (mm), temp (°C), trovoada (bool), raioKm (km até o raio mais perto | null), avisoVento (bool), dadoVelho (bool) }
 * retorna { status, motivo, motivos[] }
 */
export function avaliar(leitura, limites, atividade) {
  const L = { ...LIMITES_PADRAO, ...limites };
  const lim = L[atividade] || {};
  const checks = [];

  if (tipoChuva(leitura.code, leitura.chuva) === 'chuva') checks.push({ status: STATUS.PARAR, motivo: 'Chuva (não é chuvisco): nenhuma frente trabalha' });

  if (lim.rajada != null) checks.push(porLimite(leitura.rajada, lim.rajada, 'Rajada', 'km/h'));
  if (lim.chuva != null) checks.push(porLimite(leitura.chuva, lim.chuva, 'Chuva', 'mm/h'));
  if (lim.chuva24h != null) checks.push(porLimite(leitura.chuva24h, lim.chuva24h, 'Chuva em 24 h', 'mm'));
  if (lim.tempMin != null) {
    const t = leitura.temp;
    if (t == null || isNaN(t)) checks.push({ status: STATUS.SEM_DADO, motivo: 'Temperatura: sem dado' });
    else if (t < lim.tempMin) checks.push({ status: STATUS.PARAR, motivo: `${Math.round(t)} °C abaixo do mínimo ${lim.tempMin}` });
    else if (t < lim.tempMin + 2) checks.push({ status: STATUS.ATENCAO, motivo: `${Math.round(t)} °C perto do mínimo ${lim.tempMin}` });
  }

  if (leitura.raioKm != null) {
    const d = Math.round(leitura.raioKm * 10) / 10;
    if (leitura.raioKm < L.raioKm) checks.push({ status: STATUS.PARAR, motivo: `Raio a ${d} km` });
    else if (leitura.raioKm < L.raioKm * 2) checks.push({ status: STATUS.ATENCAO, motivo: `Raio a ${d} km` });
  }
  if (leitura.trovoada) checks.push({ status: STATUS.ATENCAO, motivo: 'Risco de trovoada' });
  if (leitura.avisoVento && lim.rajada != null) checks.push({ status: STATUS.ATENCAO, motivo: 'Aviso de vento no aeródromo' });

  const validos = checks.filter(Boolean);
  if (!validos.length) return { status: STATUS.SEM_DADO, motivo: 'Sem dados', motivos: [] };
  let status = pior(...validos.map((c) => c.status));
  // nunca LIBERADO só com dado velho
  if (leitura.dadoVelho && status === STATUS.LIBERADO) return { status: STATUS.SEM_DADO, motivo: 'Dados com mais de 3 h', motivos: validos.map((c) => c.motivo) };
  const relevantes = validos.filter((c) => c.status === status);
  const motivo = (relevantes[0] || validos[0]).motivo;
  return { status, motivo, motivos: validos.map((c) => c.motivo) };
}

/** Janela seca: maior sequência de horas sem chuva (< 0,2 mm/h), sem trovoada e, se houver, acima da temperatura mínima e com rajada abaixo do limite. */
export function janelaSeca(horas, { tempMin = null, rajada = null } = {}, minHoras = 4) {
  let melhor = null, ini = null;
  const ok = (h) => h.chuva != null && h.chuva < 0.2 && !h.trovoada && (tempMin == null || (h.temp != null && h.temp >= tempMin)) && (rajada == null || (h.rajada != null && h.rajada < rajada));
  horas.forEach((h, i) => {
    if (ok(h)) { if (ini === null) ini = i; } else ini = null;
    if (ini !== null) {
      const len = i - ini + 1;
      if (len >= minHoras && (!melhor || len > melhor.len)) melhor = { ini, fim: i, len };
    }
  });
  return melhor ? { inicio: horas[melhor.ini].hora, fim: horas[melhor.fim].hora, horas: melhor.len } : null;
}

/** Soma da chuva nas 24 h até a hora i (inclusive). */
export function chuva24h(horas, i) {
  if (i < 0) return null;
  const janela = horas.slice(Math.max(0, i - 23), i + 1);
  if (!janela.length || janela.every((h) => h.chuva == null)) return null;
  return Math.round(janela.reduce((s, h) => s + (h.chuva || 0), 0) * 10) / 10;
}

/** Ponto de raio mais próximo da obra a partir dos pontos do STSC. */
export function raioMaisPerto(pontos, lat, lon) {
  if (!pontos || !pontos.length) return null;
  let min = Infinity;
  for (const p of pontos) min = Math.min(min, haversineKm(lat, lon, p.lat, p.lon));
  return min;
}

export const trovoadaWMO = (code) => code != null && code >= 95;
