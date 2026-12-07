// Céu animado do cartão "agora", desenhado em canvas: nuvens volumosas com luz e sombra,
// chuva em camadas de profundidade com respingos, relâmpagos ramificados, sol com brilho e noite estrelada.
// Uma instância por vez; para sozinha quando o cartão sai da tela ou a aba fica escondida.

let atual = null;

export function pararCeu() { if (atual) { atual.parar(); atual = null; } }

/**
 * iniciarCeu(canvas, { tipo, chuva, vento })
 * tipo: 'sol' | 'parcial' | 'nublado' | 'chuva' | 'trovoada', com ' noite' quando for o caso
 * chuva: mm/h (define a densidade das gotas) · vento: km/h (define a inclinação e a deriva das nuvens)
 */
export function iniciarCeu(canvas, { tipo = 'nublado', chuva = 0, vento = 10 } = {}) {
  pararCeu();
  const ctx = canvas.getContext('2d');
  const tem = (x) => tipo.includes(x);
  const noite = tem('noite');
  const chove = tem('chuva') || tem('trovoada');
  const lento = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.45 : 1;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  let W = 0, H = 0, raf = 0, ativo = true, ultimo = performance.now();

  // ---------- nuvens: cada nuvem é um conjunto de "bolhas" pré-desenhadas com luz em cima e sombra embaixo
  const qtdNuvens = tem('sol') ? 0 : tem('parcial') ? 3 : chove ? 7 : 5;
  const escura = chove || tem('trovoada');
  function spriteNuvem(w, h) {
    // muitas bolhas pequenas e macias (sem borda), depois um desfoque leve: parece vapor, não bolas
    const tmp = document.createElement('canvas'); tmp.width = w * dpr; tmp.height = h * dpr;
    const g = tmp.getContext('2d'); g.scale(dpr, dpr);
    const cor = noite ? (escura ? [110, 105, 150] : [165, 160, 205]) : escura ? [175, 175, 200] : [255, 255, 255];
    const sombra = noite ? [45, 40, 80] : escura ? [70, 68, 100] : [170, 165, 205];
    const bolhas = 34 + Math.floor(Math.random() * 16);
    for (let k = 0; k < bolhas; k++) {
      const t = Math.random();
      const corpo = 1 - Math.pow(Math.abs(t - 0.5) * 2, 1.6);          // mais alto no meio
      const r = h * (0.12 + Math.random() * 0.16) * (0.55 + corpo * 0.6);
      const x = w * (0.1 + t * 0.8);
      const y = h * 0.66 - corpo * h * (0.18 + Math.random() * 0.22) - Math.random() * r * 0.5;
      const luz = Math.max(0, Math.min(1, 1 - (y / h - 0.25) * 1.6));   // topo iluminado, base sombreada
      const c = cor.map((v, n) => Math.round(sombra[n] + (v - sombra[n]) * luz));
      const op = noite ? 0.5 : escura ? 0.62 : 0.6;
      const gr = g.createRadialGradient(x - r * 0.2, y - r * 0.3, 0, x, y, r);
      gr.addColorStop(0, `rgba(${c},${op})`); gr.addColorStop(0.55, `rgba(${c},${op * 0.7})`); gr.addColorStop(1, `rgba(${c},0)`);
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    const out = document.createElement('canvas'); out.width = tmp.width; out.height = tmp.height;
    const o = out.getContext('2d'); o.filter = `blur(${3 * dpr}px)`; o.drawImage(tmp, 0, 0);
    return out;
  }
  let nuvens = [];
  function criarNuvens() {
    nuvens = Array.from({ length: qtdNuvens }, (_, k) => {
      const prof = 0.4 + Math.random() * 0.6; // 1 = perto
      const w = (escura ? 320 : 240) * (0.6 + prof * 0.7), h = w * 0.42;
      return { img: spriteNuvem(w, h), w, h, prof, x: Math.random() * (W + w) - w, y: -h * 0.15 + Math.random() * H * (escura ? 0.35 : 0.5) * (1.2 - prof) };
    }).sort((a, b) => a.prof - b.prof);
  }

  // ---------- chuva: gotas em três profundidades, inclinadas pelo vento, com respingos no chão
  const densidade = chove ? Math.min(420, 90 + (chuva || 0.5) * 55) : 0;
  const incl = Math.min(0.45, (vento || 0) / 120); // inclinação dx/dy
  let gotas = [], respingos = [];
  function novaGota(topo = false) {
    const z = Math.random(); // 0 longe · 1 perto
    return { x: Math.random() * (W + H * incl) - H * incl, y: topo ? -20 - Math.random() * 40 : Math.random() * H, z,
      v: (520 + z * 680), len: 8 + z * 18, a: 0.18 + z * 0.4, w: 0.6 + z * 0.9 };
  }

  // ---------- estrelas
  const estrelas = noite && !chove ? Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random() * 0.7, r: Math.random() * 1.2 + 0.3, f: Math.random() * Math.PI * 2, s: 0.6 + Math.random() * 1.6 })) : [];

  // ---------- relâmpago
  let raio = null, flash = 0, proxRaio = 2 + Math.random() * 4;
  function gerarRaio() {
    const segs = []; let x = W * (0.25 + Math.random() * 0.6), y = 0;
    const ramo = (x0, y0, ang, comp, larg, prof) => {
      let px = x0, py = y0;
      for (let i = 0; i < comp; i++) {
        const nx = px + Math.sin(ang) * 14 + (Math.random() - 0.5) * 22, ny = py + Math.cos(ang) * 14 + Math.random() * 8;
        segs.push([px, py, nx, ny, larg]); px = nx; py = ny;
        if (prof < 2 && Math.random() < 0.12) ramo(px, py, ang + (Math.random() - 0.5) * 1.4, comp * 0.4 | 0, larg * 0.5, prof + 1);
        if (py > H) break;
      }
    };
    ramo(x, y, (Math.random() - 0.5) * 0.4, Math.ceil(H / 14) + 4, 2.4, 0);
    return { segs, vida: 0.35 };
  }

  function redimensionar() {
    const r = canvas.getBoundingClientRect(); W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    criarNuvens();
    gotas = Array.from({ length: Math.round(densidade * (W / 600)) }, () => novaGota());
  }

  function desenhar(dt) {
    ctx.clearRect(0, 0, W, H);
    const t = performance.now() / 1000;

    // sol
    if ((tem('sol') || tem('parcial')) && !noite) {
      const sx = W - 70, sy = 46, pul = 1 + Math.sin(t * 0.8) * 0.03;
      let g = ctx.createRadialGradient(sx, sy, 0, sx, sy, 190 * pul);
      g.addColorStop(0, 'rgba(255,244,200,.85)'); g.addColorStop(0.12, 'rgba(255,214,120,.55)'); g.addColorStop(0.4, 'rgba(255,170,80,.16)'); g.addColorStop(1, 'rgba(255,170,80,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.save(); ctx.translate(sx, sy); ctx.rotate(t * 0.04); ctx.globalCompositeOperation = 'lighter';
      for (let k = 0; k < 10; k++) { ctx.rotate(Math.PI / 5); const gr = ctx.createLinearGradient(0, 0, 160, 0); gr.addColorStop(0, 'rgba(255,230,170,.16)'); gr.addColorStop(1, 'rgba(255,230,170,0)'); ctx.fillStyle = gr; ctx.beginPath(); ctx.moveTo(0, -4); ctx.lineTo(160, -14); ctx.lineTo(160, 14); ctx.lineTo(0, 4); ctx.fill(); }
      ctx.restore();
      g = ctx.createRadialGradient(sx, sy, 0, sx, sy, 26); g.addColorStop(0, '#fffdf2'); g.addColorStop(0.7, '#ffe9a8'); g.addColorStop(1, 'rgba(255,220,140,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(sx, sy, 26, 0, Math.PI * 2); ctx.fill();
    }

    // noite: estrelas cintilando e lua
    if (noite) {
      for (const s of estrelas) { ctx.globalAlpha = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.s + s.f)); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(s.x * W, s.y * H, s.r, 0, Math.PI * 2); ctx.fill(); }
      ctx.globalAlpha = 1;
      if (!chove) {
        const mx = W - 64, my = 48;
        const halo = ctx.createRadialGradient(mx, my, 10, mx, my, 90); halo.addColorStop(0, 'rgba(220,215,255,.35)'); halo.addColorStop(1, 'rgba(220,215,255,0)');
        ctx.fillStyle = halo; ctx.fillRect(mx - 90, my - 90, 180, 180);
        ctx.fillStyle = '#f4f1ff'; ctx.beginPath(); ctx.arc(mx, my, 20, 0, Math.PI * 2); ctx.fill();
        ctx.globalCompositeOperation = 'destination-out'; ctx.beginPath(); ctx.arc(mx + 9, my - 6, 18, 0, Math.PI * 2); ctx.fill(); ctx.globalCompositeOperation = 'source-over';
      }
    }

    // nuvens com paralaxe (as de perto andam mais rápido)
    const deriva = (6 + (vento || 0) * 0.5) * lento;
    for (const n of nuvens) {
      n.x += deriva * (0.35 + n.prof) * dt;
      if (n.x > W + 10) { n.x = -n.w - Math.random() * 120; }
      ctx.globalAlpha = 0.7 + n.prof * 0.3;
      ctx.drawImage(n.img, n.x, n.y, n.w, n.h);
    }
    ctx.globalAlpha = 1;

    // clarão do relâmpago ilumina tudo
    if (tem('trovoada')) {
      proxRaio -= dt;
      if (proxRaio <= 0) { raio = gerarRaio(); flash = 1; proxRaio = 3 + Math.random() * 6; }
      if (flash > 0) {
        const f = flash * (0.6 + Math.random() * 0.4);
        ctx.fillStyle = `rgba(230,225,255,${0.35 * f})`; ctx.fillRect(0, 0, W, H);
        flash = Math.max(0, flash - dt * 2.6);
      }
      if (raio && raio.vida > 0) {
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
        const a = Math.min(1, raio.vida / 0.2) * (Math.random() > 0.15 ? 1 : 0.3);
        for (const [x1, y1, x2, y2, l] of raio.segs) {
          ctx.strokeStyle = `rgba(190,170,255,${0.35 * a})`; ctx.lineWidth = l * 5; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          ctx.strokeStyle = `rgba(255,255,255,${a})`; ctx.lineWidth = l; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        }
        ctx.restore(); raio.vida -= dt;
      }
    }

    // chuva
    if (chove) {
      ctx.lineCap = 'round';
      for (const g of gotas) {
        g.y += g.v * dt * lento; g.x += g.v * incl * dt * lento;
        if (g.y > H) {
          if (g.z > 0.55 && Math.random() < 0.5) respingos.push({ x: g.x, y: H - 2 - Math.random() * 6, r: 0, a: 0.5 * g.z });
          Object.assign(g, novaGota(true));
        }
        ctx.strokeStyle = `rgba(225,230,255,${g.a})`; ctx.lineWidth = g.w;
        ctx.beginPath(); ctx.moveTo(g.x, g.y); ctx.lineTo(g.x - g.len * incl, g.y - g.len); ctx.stroke();
      }
      for (let k = respingos.length - 1; k >= 0; k--) {
        const r = respingos[k]; r.r += 40 * dt; r.a -= 1.6 * dt;
        if (r.a <= 0) { respingos.splice(k, 1); continue; }
        ctx.strokeStyle = `rgba(225,230,255,${r.a})`; ctx.lineWidth = 0.8;
        ctx.beginPath(); ctx.ellipse(r.x, r.y, r.r, r.r * 0.3, 0, Math.PI, Math.PI * 2); ctx.stroke();
      }
      // névoa de chuva perto do chão
      const nev = ctx.createLinearGradient(0, H * 0.6, 0, H); nev.addColorStop(0, 'rgba(200,205,235,0)'); nev.addColorStop(1, 'rgba(200,205,235,.14)');
      ctx.fillStyle = nev; ctx.fillRect(0, H * 0.6, W, H * 0.4);
    }
  }

  function quadro(agora) {
    if (!ativo) return;
    const dt = Math.min(0.05, (agora - ultimo) / 1000); ultimo = agora;
    if (!canvas.isConnected) return parar();
    desenhar(dt);
    raf = requestAnimationFrame(quadro);
  }
  const ro = new ResizeObserver(() => redimensionar()); ro.observe(canvas);
  const io = new IntersectionObserver(([e]) => { const vis = e.isIntersecting && !document.hidden; if (vis && !ativo) { ativo = true; ultimo = performance.now(); raf = requestAnimationFrame(quadro); } else if (!vis) { ativo = false; cancelAnimationFrame(raf); } });
  io.observe(canvas);
  const onVis = () => { if (document.hidden) { ativo = false; cancelAnimationFrame(raf); } else if (!ativo) { ativo = true; ultimo = performance.now(); raf = requestAnimationFrame(quadro); } };
  document.addEventListener('visibilitychange', onVis);
  function parar() { ativo = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', onVis); }

  redimensionar();
  raf = requestAnimationFrame(quadro);
  atual = { parar };
  return atual;
}
