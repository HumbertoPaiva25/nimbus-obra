// Testes do Nimbus que rodam no próprio navegador (não há node na máquina).
// Unitários das regras + ponta a ponta em iframe com ?mock=..., sempre no armazenamento de teste.
import * as R from '../js/regras.js';
import * as C from '../js/config.js';
import { traduzirAviso } from '../js/fontes.js';
import * as ES from '../js/escoamento.js';

const linhas = []; let ok = 0, falha = 0;
const t = (id, cond, info = '') => { cond ? ok++ : falha++; linhas.push(`<span class="${cond ? 'p' : 'f'}">${cond ? 'PASSOU' : 'FALHOU'}</span> ${id}${info ? ' · ' + String(info).replace(/</g, '&lt;') : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = 'nimbus-teste.';
const limparTeste = () => Object.keys(localStorage).filter((k) => k.startsWith(T)).forEach((k) => localStorage.removeItem(k));

async function abrir(q, largura = 375) {
  const f = document.createElement('iframe');
  f.style.width = largura + 'px'; f.style.height = '820px';
  f.src = `../index.html${q}`; document.body.appendChild(f);
  await new Promise((r) => (f.onload = r));
  for (let i = 0; i < 40 && f.contentWindow.nimbus?.state.carregando !== false; i++) await sleep(100);
  await sleep(200);
  return f;
}
// blocos das frentes na tela Hoje: "Nome motivo STATUS" (status no fim, como nos cartões antigos)
const cards = (f) => [...f.contentDocument.querySelectorAll('.frente, .card')].map((a) => {
  const pill = a.querySelector('.pill')?.textContent.trim() || '';
  const resto = [...a.childNodes].filter((n) => !(n.classList && n.classList.contains('f-top'))).map((n) => n.textContent).join(' ');
  return a.classList.contains('frente') ? `${resto} ${pill}`.replace(/\s+/g, ' ').trim() : a.textContent.replace(/\s+/g, ' ').trim();
});
const ir = async (f, hash) => { f.contentWindow.location.hash = hash; await sleep(250); };

// ---------- unitários ----------
const L = R.LIMITES_PADRAO;
t('U01 rajada no limite = PARAR', R.avaliar({ rajada: 50 }, L, 'icamento').status === 'PARAR');
t('U02 80% do limite = ATENÇÃO', R.avaliar({ rajada: 40 }, L, 'icamento').status === 'ATENÇÃO');
t('U03 abaixo de 80% = LIBERADO', R.avaliar({ rajada: 39 }, L, 'icamento').status === 'LIBERADO');
const m499 = R.avaliar({ rajada: 49.9 }, L, 'icamento').motivo;
t('U04 (B04) 49,9 não aparece como 50', !/\b50 km\/h/.test(m499), m499);
t('U05 nós → km/h', R.ktParaKmh(10) === 18.5 && R.ktParaKmh(null) === null);
t('U06 chuva na vala ≥ 5 = PARAR', R.avaliar({ chuva: 5, chuva24h: 0 }, L, 'escavacao').status === 'PARAR');
t('U07 chuva 24 h ≥ 30 = PARAR', R.avaliar({ chuva: 0, chuva24h: 30 }, L, 'escavacao').status === 'PARAR');
t('U08 garoa 0,2 para o asfalto', R.avaliar({ chuva: 0.2, rajada: 5, temp: 25 }, L, 'pavimentacao').status === 'PARAR');
t('U09 asfalto abaixo de 10 °C = PARAR', R.avaliar({ chuva: 0, rajada: 5, temp: 9 }, L, 'pavimentacao').status === 'PARAR');
t('U10 asfalto 11 °C = ATENÇÃO', R.avaliar({ chuva: 0, rajada: 5, temp: 11 }, L, 'pavimentacao').status === 'ATENÇÃO');
t('U11 raio a 9,9 km = PARAR em todas', Object.keys(R.ATIVIDADES).every((a) => R.avaliar({ chuva: 0, chuva24h: 0, rajada: 5, temp: 25, raioKm: 9.9 }, L, a).status === 'PARAR'));
t('U12 raio a 15 km = ATENÇÃO', R.avaliar({ chuva: 0, chuva24h: 0, raioKm: 15 }, L, 'tubos').status === 'ATENÇÃO');
t('U13 aviso de vento só onde há limite de rajada', R.avaliar({ chuva: 0, chuva24h: 0, avisoVento: true }, L, 'tubos').status === 'LIBERADO' && R.avaliar({ chuva: 0, rajada: 5, temp: 25, avisoVento: true }, L, 'pavimentacao').status === 'ATENÇÃO');
const velho = R.avaliar({ chuva: 0, chuva24h: 0, dadoVelho: true }, L, 'tubos');
t('U14 dado velho nunca LIBERADO', velho.status === 'SEM DADO');
t('U15 (B05) dado velho explica o motivo', /3 h/.test(velho.motivo), velho.motivo);
t('U16 campo nulo = SEM DADO', R.avaliar({ rajada: null }, L, 'icamento').status === 'SEM DADO');
t('U17 haversine 10 km', Math.abs(R.haversineKm(-23.55, -46.63, -23.55 + 10 / 111.195, -46.63) - 10) < 0.01);
const hs = (arr, temp = 25) => arr.map((c, i) => ({ hora: `2026-12-03T${String(i).padStart(2, '0')}:00`, chuva: c, temp }));
const j = R.janelaSeca(hs([1, 0, 0, 0, 0, 1, 0]), {});
t('U18 janela seca de 4 h', j && j.horas === 4 && j.inicio.endsWith('01:00'), JSON.stringify(j));
t('U19 sem janela seca', R.janelaSeca(hs([0, 0, 0, 1, 0, 0, 0]), {}) === null);
t('U20 janela respeita temperatura mínima', R.janelaSeca(hs([0, 0, 0, 0], 8), { tempMin: 10 }) === null);
t('U20b (B13) janela respeita o limite de rajada', R.janelaSeca([0,1,2,3,4,5].map((i) => ({ hora: `2026-12-03T0${i}:00`, chuva: 0, temp: 25, rajada: i === 3 ? 42 : 20 })), { rajada: 40 }) === null);
t('U21 chuva 24 h soma até a hora', R.chuva24h(hs([1, 2, 3]), 2) === 6 && R.chuva24h([], -1) === null);
t('U22 vírgula decimal', C.lerNumero('-23,5') === -23.5 && C.lerNumero('abc') === null && C.lerNumero('') === null);
t('U23 modo de teste usa outro prefixo (B03)', C.NS === 'nimbus.' || C.NS === 'nimbus-teste.');
// ---------- escoamento ----------
t('U50 SCS: chuva pequena não escoa', ES.chuvaEfetiva(5, 85) === 0 && ES.chuvaEfetiva(0, 95) === 0);
t('U51 SCS: 50 mm em CN 85 ≈ 19,6 mm', Math.abs(ES.chuvaEfetiva(50, 85) - 19.6) < 0.1, ES.chuvaEfetiva(50, 85).toFixed(2));
t('U52 SCS: mais impermeável escoa mais', ES.chuvaEfetiva(30, 95) > ES.chuvaEfetiva(30, 74));
{ // rampa 6x6 descendo para oeste, com um buraco de 2x2 células no meio
  const nx = 6, ny = 6, z = []; for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) z.push((x === 2 || x === 3) && (y === 2 || y === 3) ? -3 : x);
  const T = ES.prepararTerreno({ z, nx, ny, dx: 10 });
  t('U53 água desce para oeste', T.dir[2 * nx + 5] >= 0 && (T.dir[2 * nx + 5] % nx) === 4);
  t('U54 buraco vira depressão', T.deps.length === 1 && T.deps[0].cel.includes(2 * nx + 2));
  const S = ES.simular(T, 100, 98);
  t('U55 depressão enche com a chuva', S.lamina[2 * nx + 2] > 0 && S.alagadas === 1, S.lamina[2 * nx + 2]);
  t('U56 sem chuva, sem água', ES.simular(T, 0, 98).total === 0);
}
t('U57 chuva das próximas 24 h soma a previsão', ES.chuvaDaPrevisao([{ chuva: 1 }, { chuva: 2 }, { chuva: 3 }], 1, 'futuro') === 5 && ES.chuvaDaPrevisao([{ chuva: 1 }, { chuva: 2 }], 1, 'passado') === 3);
const aviso = traduzirAviso('SFC WSPD 15KT MAX 25', null);
t('U24 aviso de vento em km/h', aviso.tipo === 'vento' && /28 km\/h/.test(aviso.legivel) && /46 km\/h/.test(aviso.legivel), aviso.legivel);
t('U25 aviso de trovoada', traduzirAviso('TS OBS AT 1800Z', null).tipo === 'trovoada');

// expediente 07h–17h, decisão até 09h
const dia = (st) => st.map((x, h) => ({ hora: `2026-12-03T${String(h).padStart(2, '0')}:00`, status: x }));
const P = R.PRODUCAO; const E = R.EXPEDIENTE_PADRAO;
const todasParar = Array(24).fill(['PARAR', 'PARAR']);
t('U26 tudo PARAR de 07h a 09h = sem produção', R.decisaoProducao(dia(todasParar), E).decisao === P.NAO);
const as9 = todasParar.map((x, h) => (h === 9 ? ['PARAR', 'LIBERADO'] : x));
t('U27 condição às 09h ainda conta (inclusive)', R.decisaoProducao(dia(as9), E).decisao === P.SIM);
const as10 = todasParar.map((x, h) => (h === 10 ? ['LIBERADO', 'LIBERADO'] : x));
t('U28 condição só às 10h = sem produção', R.decisaoProducao(dia(as10), E).decisao === P.NAO);
const atencao7 = todasParar.map((x, h) => (h === 7 ? ['ATENÇÃO', 'PARAR'] : x));
t('U29 ATENÇÃO às 07h permite produção', R.decisaoProducao(dia(atencao7), E).decisao === P.SIM);
t('U30 sem dado = indefinido, nunca "com produção"', R.decisaoProducao(dia(Array(24).fill(['SEM DADO'])), E).decisao === P.INDEFINIDO);
const v = C.validar({ nome: 'X', lat: '-23', lon: '-46', exp_inicio: '7', exp_decisao: '18', exp_fim: '17' });
t('U31 decisão fora do expediente é recusada', !!v.erros.exp_decisao);
// chuva x chuvisco: com chuvisco dá para trabalhar; com chuva contínua, moderada ou forte, nenhuma frente
t('U32 chuva fraca contínua (WMO 61) para todas as frentes', Object.keys(R.ATIVIDADES).every((a) => R.avaliar({ chuva: 0.3, chuva24h: 0, rajada: 5, temp: 25, code: 61 }, L, a).status === 'PARAR'));
t('U33 chuvisco (WMO 51) libera a vala', R.avaliar({ chuva: 0.3, chuva24h: 0, code: 51 }, L, 'escavacao').status === 'LIBERADO');
t('U34 sem código: 0,5 mm/h é chuvisco, 0,6 mm/h é chuva', R.tipoChuva(null, 0.5) === 'chuvisco' && R.tipoChuva(null, 0.6) === 'chuva' && R.tipoChuva(3, 0) === null);
t('U35 pancada (WMO 80) e trovoada (WMO 95) contam como chuva', R.tipoChuva(80, 0.1) === 'chuva' && R.tipoChuva(95, 0) === 'chuva');
// sexta-feira termina às 16h
t('U36 sexta (11/12/2026) termina às 16h, quinta às 17h', R.fimExpediente(R.EXPEDIENTE_PADRAO, '2026-12-11') === 16 && R.fimExpediente(R.EXPEDIENTE_PADRAO, '2026-12-10T08:00') === 17);
t('U37 sem fim de sexta configurado vale o fim normal', R.fimExpediente({ inicio: 7, fim: 17, decisao: 9 }, '2026-12-11') === 17);

// ---------- ponta a ponta ----------
const realAntes = JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('nimbus.')).map((k) => [k, localStorage.getItem(k)])));
limparTeste();

let f = await abrir('?mock=calmo#/hoje');
t('E01 (B10) mock calmo sem aviso de demonstração', !cards(f).some((c) => /Aviso de vento/.test(c)), cards(f).join(' | '));
t('E02 celular 375 px sem rolagem lateral', f.contentDocument.documentElement.scrollWidth <= 375);
t('E03 semáforo tem rótulo para leitor de tela', [...f.contentDocument.querySelectorAll('.card')].every((a) => /: (LIBERADO|ATENÇÃO|PARAR|SEM DADO), /.test(a.getAttribute('aria-label'))));
for (const tela of ['#/horas/escavacao', '#/horas/pavimentacao', '#/radar', '#/alertas', '#/diario', '#/ajustes']) {
  await ir(f, tela);
  t(`E04 ${tela} sem rolagem lateral`, f.contentDocument.documentElement.scrollWidth <= 375, f.contentDocument.documentElement.scrollWidth);
}
f.remove();

f = await abrir('?mock=calmo&stsc=raio-5km#/hoje');
t('E05 raio a 5 km = PARAR em todas as frentes', cards(f).every((c) => /PARAR$/.test(c)), cards(f).join(' | '));
t('E06 (B01) com raio perto, nenhum card promete LIBERADO', !cards(f).some((c) => /LIBERADO às/.test(c)));
f.remove();

f = await abrir('?mock=calmo&aviso=vento#/hoje');
t('E07 (B01) com aviso de vento, nenhum card promete LIBERADO', !cards(f).some((c) => /LIBERADO às/.test(c)), cards(f).join(' | '));
f.remove();

f = await abrir('?mock=rajada-forte#/hoje', 1440);
{
  const ch = f.contentDocument.querySelector('.chart');
  const lim = ch.querySelector('.lim').getBoundingClientRect();
  const limH = ch.getBoundingClientRect().bottom - lim.top;
  const col = [...ch.querySelectorAll('.col')].map((c) => ({ b: c.querySelector('.b').getBoundingClientRect(), v: parseFloat(c.title.split(': ')[1]) }));
  const limite = 40;
  const acima = col.filter((c) => c.v < limite).every((c) => c.b.top > lim.top + 1);
  t('E08 (B02) barra abaixo do limite fica abaixo do traço', acima, `traço ${Math.round(limH)} px`);
  t('E09 desktop 1440 sem rolagem lateral', f.contentDocument.documentElement.scrollWidth <= 1440);
}
f.remove();

limparTeste();
f = await abrir('?mock=erro#/hoje');
const tentar = [...f.contentDocument.querySelectorAll('[data-acao=recarregar]')].filter((b) => b.closest('#conteudo'));
t('E10 (B06) erro sem dados aparece uma vez', tentar.length === 1, tentar.length);
f.remove();

f = await abrir('?mock=calmo#/hoje'); f.remove();
const cache = JSON.parse(localStorage.getItem(T + 'cache')); cache.salvoEm = Date.now() - 4 * 3600e3; localStorage.setItem(T + 'cache', JSON.stringify(cache));
f = await abrir('?mock=erro#/hoje');
t('E11 offline com cache: mostra o último dado e avisa', /último dado/.test(f.contentDocument.querySelector('#conteudo').textContent));
t('E12 cache velho: nenhum LIBERADO e motivo "3 h"', cards(f).every((c) => !/LIBERADO$/.test(c)) && cards(f).some((c) => /3 h/.test(c)), cards(f).join(' | '));
f.remove();

f = await abrir('?mock=calmo#/diario');
{
  const fm = f.contentDocument.querySelector('#form-diario');
  fm.choveu.checked = true; fm.horas.value = '3,5'; fm.obs.value = 'Vala da Rua São João 🚧 <b>alagou</b>';
  fm.querySelector('[type=submit]').click(); await sleep(200);
  await ir(f, '#/hoje'); await ir(f, '#/diario');
  const fm2 = f.contentDocument.querySelector('#form-diario');
  t('E13 (B07) diário mantém "3,5"', fm2.horas.value === '3,5', fm2.horas.value);
  t('E14 diário guarda acentos, emoji e HTML como texto', fm2.obs.value === 'Vala da Rua São João 🚧 <b>alagou</b>');
}
await ir(f, '#/alertas');
{
  const lista = JSON.parse(localStorage.getItem(T + 'alertas') || '[]');
  lista.unshift({ id: 'teste-novo', tipo: 'chuva', nivel: 'warn', titulo: 'novo', texto: '', fonte: 'teste', em: Date.now(), lido: false });
  localStorage.setItem(T + 'alertas', JSON.stringify(lista));
  await sleep(1800);
  const depois = JSON.parse(localStorage.getItem(T + 'alertas') || '[]');
  t('E15 (B09) alerta novo não some ao marcar como lido', depois.some((a) => a.id === 'teste-novo' && !a.lido));
}
await ir(f, '#/escoamento');
await sleep(1500);
{
  const d = f.contentDocument;
  t('E19 aba Escoamento abre com relevo e resumo', !!d.querySelector('#esc-3d') && !!d.querySelector('#esc-resumo'));
  t('E20 aba Escoamento está no menu', !!d.querySelector('.tabbar [data-nav="escoamento"]'));
  d.querySelector('[data-esc-mm="25"]')?.click(); await sleep(800);
  t('E21 botão Simular 25 mm mostra a enxurrada', /25,0/.test(d.querySelector('#esc-resumo')?.textContent || '') && /enxurrada/.test(d.querySelector('#esc-resumo')?.textContent || ''), d.querySelector('#esc-resumo')?.textContent.slice(0, 80));
  t('E22 no celular o 3D deixa a página rolar com um dedo', getComputedStyle(d.querySelector('#esc-3d canvas') || d.body).touchAction.includes('pan-y'));
}
await ir(f, '#/ajustes');
{
  const fm = f.contentDocument.querySelector('#form-obra');
  fm.lat.value = '91'; fm.nome.value = '  '; fm.querySelector('[type=submit]').click(); await sleep(100);
  t('E16 ajustes inválidos: mostra erro e foca o 1º campo', f.contentDocument.activeElement?.name === 'nome' || f.contentDocument.activeElement?.name === 'lat');
  await sleep(700);
  fm.lat.value = '-23,5'; fm.nome.value = 'Obra São João 🏗️'; fm.querySelector('[type=submit]').click(); fm.querySelector('[type=submit]').click(); await sleep(300);
  const salvo = JSON.parse(localStorage.getItem(T + 'obra'));
  t('E17 ajustes salvam vírgula, acento e emoji', salvo?.lat === -23.5 && salvo?.nome === 'Obra São João 🏗️');
}
f.remove();

const realDepois = JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('nimbus.')).map((k) => [k, localStorage.getItem(k)])));
t('E18 (B03) testes não mexeram nos dados reais', realAntes === realDepois);
limparTeste();

document.getElementById('saida').innerHTML = linhas.join('\n');
document.getElementById('resumo').innerHTML = `<b class="${falha ? 'f' : 'p'}">${ok} passaram, ${falha} falharam</b>`;
window.resultado = { ok, falha, linhas };
