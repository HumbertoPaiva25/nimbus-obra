// Escoamento superficial sobre a grade de cotas (funções puras, sem tela).
// Modelo simplificado: chuva efetiva pelo método SCS (Curve Number), direção de maior
// declive (D8) sobre o terreno com as depressões preenchidas, e lâmina nas depressões
// conforme o volume que chega nelas. Não considera galerias, bocas de lobo nem o tempo da chuva.

export const SUPERFICIES = {
  pavimentada: { nome: 'Rua pavimentada', cn: 95 },
  urbana: { nome: 'Bairro (misto)', cn: 88 },
  obra: { nome: 'Terra da obra', cn: 85 },
  grama: { nome: 'Gramado', cn: 74 },
};

/** Chuva efetiva (mm) que vira enxurrada, método SCS. P em mm. */
export function chuvaEfetiva(P, cn) {
  if (!(P > 0)) return 0;
  const S = 25400 / cn - 254; const Ia = 0.2 * S;
  return P <= Ia ? 0 : (P - Ia) ** 2 / (P - Ia + S);
}

const VIZ = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** Fila de prioridade (menor cota primeiro). */
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v; const top = v[0]; const lk = k.pop(), lv = v.pop(); const n = k.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

/**
 * Prepara o terreno: preenche depressões (priority-flood com epsilon), direções D8 e ordem de processamento.
 * z: array com cota por célula (linha 0 = sul), null/NaN = fora da área. Retorna objeto reutilizável.
 */
export function prepararTerreno({ z, nx, ny, dx }) {
  const n = nx * ny; const zf = new Float64Array(n); const ok = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const v = z[i]; ok[i] = v != null && !Number.isNaN(v) ? 1 : 0; zf[i] = ok[i] ? v : NaN; }
  const borda = (i) => { const x = i % nx, y = (i / nx) | 0;
    if (x === 0 || y === 0 || x === nx - 1 || y === ny - 1) return true;
    for (const [a, b] of VIZ) if (!ok[(y + b) * nx + x + a]) return true; return false; };
  const h = new Heap(); const visto = new Uint8Array(n); const ordem = new Int32Array(n); let m = 0;
  for (let i = 0; i < n; i++) if (ok[i] && borda(i)) { visto[i] = 1; h.push(zf[i], i); }
  const EPS = 1e-4;
  while (h.size) {
    const i = h.pop(); ordem[m++] = i; const x = i % nx, y = (i / nx) | 0;
    for (const [a, b] of VIZ) {
      const xx = x + a, yy = y + b; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
      const j = yy * nx + xx; if (!ok[j] || visto[j]) continue;
      visto[j] = 1; if (zf[j] <= zf[i]) zf[j] = zf[i] + EPS; h.push(zf[j], j);
    }
  }
  // D8 sobre o terreno preenchido: maior declive; -1 = sai da área
  const dir = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue; const x = i % nx, y = (i / nx) | 0; let best = 0, bj = -1;
    for (const [a, b] of VIZ) {
      const xx = x + a, yy = y + b; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
      const j = yy * nx + xx; if (!ok[j]) continue;
      const s = (zf[i] - zf[j]) / (a && b ? Math.SQRT2 : 1); if (s > best) { best = s; bj = j; }
    }
    dir[i] = bj;
  }
  // área de contribuição (nº de células) — processa da mais alta para a mais baixa
  const acc = new Float64Array(n);
  for (let k = m - 1; k >= 0; k--) { const i = ordem[k]; acc[i] += 1; if (dir[i] >= 0) acc[dir[i]] += acc[i]; }
  // depressões: células onde o preenchimento subiu a cota
  const dep = new Int32Array(n).fill(-1); const deps = [];
  for (let i = 0; i < n; i++) {
    if (!ok[i] || dep[i] >= 0 || zf[i] - z[i] < 0.01) continue;
    const id = deps.length; const cel = []; const pilha = [i]; dep[i] = id;
    while (pilha.length) {
      const c = pilha.pop(); cel.push(c); const x = c % nx, y = (c / nx) | 0;
      for (const [a, b] of VIZ) {
        const xx = x + a, yy = y + b; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
        const j = yy * nx + xx; if (ok[j] && dep[j] < 0 && zf[j] - z[j] >= 0.01) { dep[j] = id; pilha.push(j); }
      }
    }
    let contrib = 0, spill = -Infinity, zmin = Infinity;
    for (const c of cel) { contrib = Math.max(contrib, acc[c]); spill = Math.max(spill, zf[c]); zmin = Math.min(zmin, z[c]); }
    deps.push({ cel, contrib, spill, zmin });
  }
  return { z, zf, ok, dir, acc, dep, deps, nx, ny, dx, area: dx * dx, n };
}

/** Nível d'água numa depressão para um volume V (m³), por bisseção. */
function nivel(T, d, V) {
  let lo = d.zmin, hi = d.spill;
  const vol = (L) => d.cel.reduce((s, c) => s + Math.max(0, L - T.z[c]), 0) * T.area;
  if (vol(hi) <= V) return { L: hi, cheia: true };
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; vol(mid) > V ? (hi = mid) : (lo = mid); }
  return { L: lo, cheia: false };
}

/**
 * Simula uma chuva de P mm sobre o terreno preparado.
 * Retorna: efetiva (mm), volume por célula que passa (m³), lâmina por célula (m), resumo.
 */
export function simular(T, P, cn) {
  const ef = chuvaEfetiva(P, cn); const porCel = (ef / 1000) * T.area; // m³ gerados por célula
  const vol = new Float64Array(T.n); const lamina = new Float32Array(T.n);
  for (let i = 0; i < T.n; i++) vol[i] = T.ok[i] ? T.acc[i] * porCel : 0;
  let alagadas = 0, maiorLamina = 0;
  const poças = [];
  for (const d of T.deps) {
    const V = d.contrib * porCel; if (V <= 0) continue;
    const { L, cheia } = nivel(T, d, V); let maxH = 0, cels = 0, cx = 0, cy = 0;
    for (const c of d.cel) { const hh = L - T.z[c]; if (hh > 0.005) { lamina[c] = hh; cels++; cx += c % T.nx; cy += (c / T.nx) | 0; if (hh > maxH) maxH = hh; } }
    // poças de 1 a 3 células costumam ser imprecisão do levantamento: aparecem no 3D, mas não entram no resumo
    if (cels >= 4) { if (maxH >= 0.05) alagadas++; maiorLamina = Math.max(maiorLamina, maxH); poças.push({ x: cx / cels, y: cy / cels, prof: maxH, area: cels * T.area, cheia }); }
  }
  let total = 0, maior = 0;
  for (let i = 0; i < T.n; i++) if (T.ok[i]) { total += porCel; if (vol[i] > maior) maior = vol[i]; }
  poças.sort((a, b) => b.prof - a.prof);
  return { P, cn, efetiva: ef, vol, lamina, total, maior, alagadas, maiorLamina, poças };
}

/** Limiar de "enxurrada" em m³: volume que passa num ponto a partir do qual a água concentra. */
export const AREA_ENXURRADA = 20000; // m²: a partir de 2 ha de contribuição a água corre concentrada
export function limiarEnxurrada(T, S) { return Math.max(1e-6, S.efetiva / 1000 * Math.max(AREA_ENXURRADA, T.area * 30)); }

/** Nome de rua mais perto do ponto (até 200 m), ou null. */
export function ruaMaisPerto(ruas, x, y, max = 200) {
  let best = null, d = max;
  for (const r of ruas || []) { const k = Math.hypot(r.x - x, r.y - y); if (k < d) { d = k; best = r.nome; } }
  return best;
}

/** Pontos onde a enxurrada cruza a rede de esgoto (vala aberta enche aqui). */
export function cruzamentosRede(T, S, rede, ruas = []) {
  const lim = limiarEnxurrada(T, S); const vistos = new Map();
  rede.forEach((linha, li) => {
    for (let k = 0; k < linha.length - 1; k++) {
      const [x0, y0] = linha[k], [x1, y1] = linha[k + 1]; const L = Math.hypot(x1 - x0, y1 - y0); const passos = Math.max(1, Math.ceil(L / (T.dx / 2)));
      for (let s = 0; s <= passos; s++) {
        const x = x0 + (x1 - x0) * s / passos, y = y0 + (y1 - y0) * s / passos;
        const cx = Math.round(x / T.dx), cy = Math.round(y / T.dx); if (cx < 0 || cy < 0 || cx >= T.nx || cy >= T.ny) continue;
        const i = cy * T.nx + cx; const v = S.vol[i];
        if (T.ok[i] && v >= lim && (!vistos.has(i) || vistos.get(i).vol < v)) vistos.set(i, { i, x, y, vol: v, linha: li + 1, lamina: S.lamina[i] });
      }
    }
  });
  // junta pontos vizinhos (mesmo talvegue) e fica com o maior
  const lista = [...vistos.values()].sort((a, b) => b.vol - a.vol); const fica = [];
  for (const p of lista) if (!fica.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < Math.max(T.dx * 6, 60))) fica.push(p);
  for (const p of fica) p.rua = ruaMaisPerto(ruas, p.x, p.y);
  return fica;
}

/** Chuva (mm) a usar conforme a escolha: últimas 24 h, próximas 24 h ou hora atual. */
export function chuvaDaPrevisao(horas, i, modo) {
  if (!horas?.length || i < 0) return null;
  const soma = (a, b) => horas.slice(Math.max(0, a), Math.max(0, b)).reduce((s, h) => s + (h.chuva || 0), 0);
  if (modo === 'agora') return horas[i]?.chuva ?? 0;
  if (modo === 'passado') return soma(i - 23, i + 1);
  return soma(i, i + 24);
}
