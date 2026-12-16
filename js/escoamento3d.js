// Aba Escoamento: relevo 3D da obra com a rede de esgoto e a água correndo conforme os mm de chuva.
// Three.js vem da internet (importmap no index.html); sem internet a aba avisa e não quebra o app.
import { prepararTerreno, simular, cruzamentosRede, limiarEnxurrada, AREA_ENXURRADA } from './escoamento.js';

let cena = null; // { parar, aplicar }

// cores do relevo por altura (verde-sálvia embaixo, areia no meio, terra no alto) e da água
const RAMPA = [[0, [0.56, 0.72, 0.58]], [0.45, [0.90, 0.85, 0.64]], [1, [0.70, 0.52, 0.38]]];
const COR_NATURAL = [0.62, 0.77, 0.94], COR_AGUA = [0.10, 0.42, 0.90], COR_FORTE = [0.02, 0.16, 0.58];
function corAltura(f) {
  for (let k = 1; k < RAMPA.length; k++) if (f <= RAMPA[k][0]) { const [a, ca] = RAMPA[k - 1], [b, cb] = RAMPA[k]; return mix(ca, cb, (f - a) / (b - a)); }
  return RAMPA[RAMPA.length - 1][1];
}
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

let terrenoCache = null;
export async function carregarTerreno() {
  if (terrenoCache) return terrenoCache;
  const r = await fetch('dados/terreno.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error(`terreno.json: HTTP ${r.status}`);
  const t = await r.json();
  terrenoCache = { t, T: prepararTerreno(t) };
  return terrenoCache;
}

export function pararEscoamento() { if (cena) { cena.parar(); cena = null; } }

/** Monta a cena no elemento. Retorna { aplicar(sim) } para trocar a chuva sem refazer o relevo. */
export async function montarEscoamento(el, { t, T }, aoClicar) {
  pararEscoamento();
  const THREE = await import('three');
  const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
  const { LineSegments2 } = await import('three/addons/lines/LineSegments2.js');
  const { LineSegmentsGeometry } = await import('three/addons/lines/LineSegmentsGeometry.js');
  const { LineMaterial } = await import('three/addons/lines/LineMaterial.js');
  if (!el.isConnected) return null;

  const { nx, ny, dx } = T;
  let zmin = Infinity, zmax = -Infinity;
  for (let i = 0; i < T.n; i++) if (T.ok[i]) { zmin = Math.min(zmin, T.z[i]); zmax = Math.max(zmax, T.z[i]); }
  const W = (nx - 1) * dx, H = (ny - 1) * dx;
  // exagero vertical: desnível vira ~8% do tamanho da área (terreno de obra costuma ser plano)
  const ex = Math.min(25, Math.max(1, (0.08 * Math.max(W, H)) / Math.max(zmax - zmin, 0.5)));
  const pos3 = (x, y, z) => [x - W / 2, (z - zmin) * ex, -(y - H / 2)];

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(3, devicePixelRatio || 1)); // tela retina: desenha na resolução real
  el.innerHTML = ''; el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(40, 1, Math.max(W, H) / 500, Math.max(W, H) * 10);
  const ctr = new OrbitControls(cam, renderer.domElement);
  ctr.enableDamping = true; ctr.maxPolarAngle = Math.PI * 0.47; ctr.target.set(0, (zmax - zmin) * ex * 0.3, 0);
  ctr.screenSpacePanning = false;
  let mexeu = false; ctr.addEventListener('start', () => { mexeu = true; });
  // celular: um dedo rola a página; dois dedos giram e dão zoom (senão a página fica presa no 3D)
  ctr.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  renderer.domElement.style.touchAction = 'pan-y';
  // enquadra a área inteira, inclusive na tela em pé do celular
  const enquadrar = () => {
    const R = 0.5 * Math.hypot(W, H); const v = THREE.MathUtils.degToRad(cam.fov) / 2;
    const h = Math.atan(Math.tan(v) * cam.aspect); const dist = (R * (cam.aspect < 1 ? 0.62 : 0.82)) / Math.tan(Math.min(v, h));
    // tela em pé: olha mais de cima, para a área ocupar a altura do quadro
    const dir = (cam.aspect < 1 ? new THREE.Vector3(-0.15, 1.5, 0.45) : new THREE.Vector3(-0.3, 0.95, 0.6)).normalize();
    cam.position.copy(ctr.target).addScaledVector(dir, dist); cam.far = dist * 6; cam.updateProjectionMatrix(); ctr.update();
  };
  scene.add(new THREE.HemisphereLight(0xffffff, 0x9a8fb8, 0.9));
  const sol = new THREE.DirectionalLight(0xffffff, 2.4); sol.position.set(-W, Math.max(W, H) * 0.6, H * 0.4); scene.add(sol);

  // ---- relevo ----
  const n = T.n; const vtx = new Float32Array(n * 3); const cor = new Float32Array(n * 3); const base = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = (i % nx) * dx, y = ((i / nx) | 0) * dx; const z = T.ok[i] ? T.z[i] : zmin;
    vtx.set(pos3(x, y, z), i * 3);
    const c = corAltura((z - zmin) / Math.max(zmax - zmin, 1e-6));
    base.set(c, i * 3); cor.set(c, i * 3);
  }
  const idx = [];
  for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    const a = y * nx + x, b = a + 1, c = a + nx, d = c + 1;
    if (T.ok[a] && T.ok[b] && T.ok[c]) idx.push(a, c, b);
    if (T.ok[b] && T.ok[c] && T.ok[d]) idx.push(b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(vtx, 3)); geo.setAttribute('color', new THREE.BufferAttribute(cor, 3));
  geo.setIndex(idx); geo.computeVertexNormals();
  // polygonOffset empurra o relevo um pouco para trás, para as linhas por cima não piscarem
  const terreno = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
  scene.add(terreno);

  // ---- linhas nítidas (curvas de nível, água) ----
  const materiais = [];
  const linhas = (cor, largura, opac = 1) => {
    const g = new LineSegmentsGeometry(); const m = new LineMaterial({ color: cor, linewidth: largura, transparent: opac < 1, opacity: opac });
    const o = new LineSegments2(g, m); o.visible = false; materiais.push(m); scene.add(o);
    return { o, g, m, set(pos) { if (pos.length) { g.setPositions(pos); o.visible = true; } else o.visible = false; } };
  };
  const ergue = dx * 0.08;
  // curvas de nível por marching squares: fina a cada 1 m, forte a cada 5 m
  const c1 = linhas(0x6b5440, 1, 0.38), c5 = linhas(0x4e3a2a, 1.7, 0.7);
  {
    const p1 = [], p5 = [];
    const P = (x, y, L) => pos3(x * dx, y * dx, L).map((v, q) => (q === 1 ? v + ergue : v));
    for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
      const a = y * nx + x, b = a + 1, c = a + nx, d = c + 1; if (!(T.ok[a] && T.ok[b] && T.ok[c] && T.ok[d])) continue;
      const za = T.z[a], zb = T.z[b], zc = T.z[c], zd = T.z[d];
      const lo = Math.min(za, zb, zc, zd), hi = Math.max(za, zb, zc, zd);
      for (let L = Math.ceil(lo); L <= hi; L++) {
        const pts = []; const ar = [[x, y, za, x + 1, y, zb], [x + 1, y, zb, x + 1, y + 1, zd], [x + 1, y + 1, zd, x, y + 1, zc], [x, y + 1, zc, x, y, za]];
        for (const [x0, y0, z0, x1, y1, z1] of ar) if ((z0 < L) !== (z1 < L)) { const f = (L - z0) / (z1 - z0); pts.push(P(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, L)); }
        const alvo = L % 5 === 0 ? p5 : p1;
        for (let k = 0; k + 1 < pts.length; k += 2) alvo.push(...pts[k], ...pts[k + 1]);
      }
    }
    c1.set(p1); c5.set(p5);
  }
  // caminhos da água como linhas, da célula para a célula de baixo (largura pelo volume)
  const aNat = linhas(0x7fb2ee, 1.6, 0.9), aFraca = linhas(0x2a7bea, 2.4), aMedia = linhas(0x1257d6, 3.6), aForte = linhas(0x07308f, 5);
  const borda = new Uint8Array(n);
  for (let i = 0; i < n; i++) { if (!T.ok[i]) continue; const x = i % nx, y = (i / nx) | 0;
    for (let b = -2; b <= 2 && !borda[i]; b++) for (let a = -2; a <= 2; a++) { const xx = x + a, yy = y + b; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny || !T.ok[yy * nx + xx]) { borda[i] = 1; break; } } }
  const centro = (i) => pos3((i % nx) * dx, ((i / nx) | 0) * dx, T.z[i]).map((v, q) => (q === 1 ? v + ergue * 1.5 : v));

  // ---- lâmina d'água nas depressões ----
  const aguaV = new Float32Array(n * 3); const aguaGeo = new THREE.BufferGeometry();
  aguaGeo.setAttribute('position', new THREE.BufferAttribute(aguaV, 3));
  const agua = new THREE.Mesh(aguaGeo, new THREE.MeshStandardMaterial({ color: 0x2f7be0, transparent: true, opacity: 0.72, roughness: 0.15, metalness: 0.1, side: THREE.DoubleSide }));
  scene.add(agua);

  // ---- rede de esgoto sobre o relevo ----
  const zEm = (x, y) => { const cx = Math.min(nx - 1, Math.max(0, Math.round(x / dx))), cy = Math.min(ny - 1, Math.max(0, Math.round(y / dx))); const i = cy * nx + cx; return T.ok[i] ? T.z[i] : null; };
  const segs = [];
  for (const linha of t.rede || []) {
    const pts = [];
    for (let k = 0; k < linha.length - 1; k++) {
      const [x0, y0] = linha[k], [x1, y1] = linha[k + 1]; const passos = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (dx / 2)));
      for (let s = 0; s <= passos; s++) { const x = x0 + (x1 - x0) * s / passos, y = y0 + (y1 - y0) * s / passos; const z = zEm(x, y); if (z != null) { const q = pos3(x, y, z); q[1] += dx * 0.15; pts.push(q); } }
    }
    for (let k = 0; k < pts.length - 1; k++) segs.push(...pts[k], ...pts[k + 1]);
  }
  const redeGeo = new LineSegmentsGeometry(); if (segs.length) redeGeo.setPositions(segs);
  const matRede = new LineMaterial({ color: 0x3a1f86, linewidth: 1.8, transparent: true, opacity: 0.85 }); materiais.push(matRede);
  if (segs.length) scene.add(new LineSegments2(redeGeo, matRede));
  const marcas = new THREE.Group(); scene.add(marcas);
  const geoMarca = new THREE.ConeGeometry(Math.max(W, H) / 110, Math.max(W, H) / 35, 12); geoMarca.rotateX(Math.PI); geoMarca.translate(0, Math.max(W, H) / 70, 0);
  const matMarca = new THREE.MeshStandardMaterial({ color: 0xff7a2f, emissive: 0x7a2a00, roughness: 0.4 });

  // ---- gotas correndo morro abaixo ----
  const NP = 2600; const pPos = new Float32Array(NP * 3); const pCel = new Int32Array(NP).fill(-1); const pT = new Float32Array(NP);
  const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pontos = new THREE.Points(pGeo, new THREE.PointsMaterial({ color: 0x0b4fe0, size: Math.max(4, dx * 1.3), sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false }));
  scene.add(pontos);
  let ativos = 0; let sorteio = []; // células de onde as gotas saem (peso pela vazão)
  const celXYZ = (i, f = 0) => {
    const j = T.dir[i]; const x = (i % nx) * dx, y = ((i / nx) | 0) * dx; const z = T.z[i];
    if (j < 0 || f === 0) return pos3(x, y, z);
    const x2 = (j % nx) * dx, y2 = ((j / nx) | 0) * dx; return pos3(x + (x2 - x) * f, y + (y2 - y) * f, z + (T.z[j] - z) * f);
  };
  const nascer = (k) => { pCel[k] = sorteio.length ? sorteio[(Math.random() * sorteio.length) | 0] : -1; pT[k] = Math.random(); };

  let sim = null;
  function aplicar(S) {
    sim = S;
    const lim = limiarEnxurrada(T, S); const corA = geo.attributes.color;
    const pn = [], pf = [], pm = [], pF = [];
    for (let i = 0; i < n; i++) {
      const j = T.dir[i]; if (!T.ok[i] || j < 0 || (borda[i] && borda[j])) continue; // na beirada a interpolação é reta e a água corre em linha falsa
      const v = S.vol[i];
      const alvo = S.efetiva > 0 && v >= lim * 8 ? pF : S.efetiva > 0 && v >= lim * 1.5 ? pm : S.efetiva > 0 && v >= lim * 0.25 ? pf : T.acc[i] * T.area >= AREA_ENXURRADA ? pn : null;
      if (alvo) alvo.push(...centro(i), ...centro(j));
    }
    aNat.set(pn); aFraca.set(pf); aMedia.set(pm); aForte.set(pF);
    // força da água em cada célula (0 a 1) e caminho natural; alarga 1 célula para aparecer de longe
    const forca = new Float32Array(n), nat = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (!T.ok[i]) continue;
      if (T.acc[i] * T.area >= AREA_ENXURRADA) nat[i] = 1;
      if (S.efetiva > 0 && S.vol[i] >= lim * 0.25) forca[i] = Math.min(1, 0.35 + Math.log10(S.vol[i] / (lim * 0.25)) / 2);
    }
    const forca2 = forca.slice(), nat2 = nat.slice();
    for (let i = 0; i < n; i++) {
      if (!T.ok[i]) continue; const x = i % nx;
      for (const j of [i - 1, i + 1, i - nx, i + nx]) {
        if (j < 0 || j >= n || (j === i - 1 && x === 0) || (j === i + 1 && x === nx - 1)) continue;
        if (forca[j] * 0.75 > forca2[i]) forca2[i] = forca[j] * 0.75; if (nat[j]) nat2[i] = 1;
      }
    }
    for (let i = 0; i < n; i++) {
      let c = [base[i * 3], base[i * 3 + 1], base[i * 3 + 2]];
      if (nat2[i]) c = mix(c, COR_NATURAL, 0.25);
      if (forca2[i] > 0) c = mix(c, COR_AGUA, 0.2 + 0.3 * forca2[i]);
      corA.setXYZ(i, c[0], c[1], c[2]);
    }
    corA.needsUpdate = true;
    // lâmina
    for (let i = 0; i < n; i++) { const x = (i % nx) * dx, y = ((i / nx) | 0) * dx; aguaV.set(pos3(x, y, (T.ok[i] ? T.z[i] : zmin) + S.lamina[i]), i * 3); }
    const ai = [];
    for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) { const a = y * nx + x, b = a + 1, c = a + nx, d = c + 1; if (S.lamina[a] > 0 && S.lamina[b] > 0 && S.lamina[c] > 0 && S.lamina[d] > 0) ai.push(a, c, b, b, c, d); }
    aguaGeo.setIndex(ai); aguaGeo.attributes.position.needsUpdate = true; aguaGeo.computeVertexNormals(); agua.visible = ai.length > 0;
    // marcas onde a enxurrada cruza a rede
    marcas.clear();
    for (const p of S.cruzamentos.slice(0, 12)) { const z = zEm(p.x, p.y); if (z == null) continue; const m = new THREE.Mesh(geoMarca, matMarca); m.position.set(...pos3(p.x, p.y, z)); marcas.add(m); }
    // gotas: quantidade pela chuva efetiva, saindo das células com mais água
    sorteio = [];
    if (S.efetiva > 0) for (let i = 0; i < n; i++) if (T.ok[i] && T.dir[i] >= 0) { const w = S.vol[i] >= lim * 0.25 ? 4 : 1; for (let k = 0; k < w; k++) sorteio.push(i); }
    ativos = S.efetiva <= 0 ? 0 : Math.round(NP * Math.min(1, 0.3 + S.efetiva / 30));
    for (let k = 0; k < NP; k++) nascer(k);
    pGeo.setDrawRange(0, ativos);
  }

  // ---- clique: cota e água no ponto ----
  const ray = new THREE.Raycaster(); const mouse = new THREE.Vector2(); let baixou = null;
  const onDown = (e) => { baixou = [e.clientX, e.clientY]; };
  const onUp = (e) => {
    if (!baixou || Math.hypot(e.clientX - baixou[0], e.clientY - baixou[1]) > 5) return;
    const r = renderer.domElement.getBoundingClientRect(); mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, cam); const hit = ray.intersectObject(terreno)[0]; if (!hit || !sim) return;
    const x = hit.point.x + W / 2, y = -hit.point.z + H / 2; const cx = Math.round(x / dx), cy = Math.round(y / dx); const i = cy * nx + cx;
    if (T.ok[i]) aoClicar?.({ cota: T.z[i], vol: sim.vol[i], lamina: sim.lamina[i], x: x + t.origem[0], y: y + t.origem[1] });
  };
  renderer.domElement.addEventListener('pointerdown', onDown); renderer.domElement.addEventListener('pointerup', onUp);

  // ---- joystick (celular): gira a vista; botões de zoom e de recentralizar ----
  const joy = document.createElement('div'); joy.className = 'esc-joy';
  joy.innerHTML = `<div class="jb" role="application" aria-label="Joystick: arraste para girar a vista"><div class="jk"></div></div>
    <button type="button" class="jz" data-z="in" aria-label="Aproximar">+</button><button type="button" class="jz" data-z="out" aria-label="Afastar">−</button>
    <button type="button" class="jz" data-z="centro" aria-label="Recentralizar">⟲</button>`;
  el.appendChild(joy);
  const jb = joy.querySelector('.jb'), jk = joy.querySelector('.jk'); let jx = 0, jy = 0, jid = null;
  const mover = (e) => {
    const r = jb.getBoundingClientRect(); const R = r.width / 2; let ox = e.clientX - r.left - R, oy = e.clientY - r.top - R;
    const d = Math.hypot(ox, oy), m = R * 0.62; if (d > m) { ox *= m / d; oy *= m / d; }
    jx = ox / m; jy = oy / m; jk.style.transform = `translate(${ox}px, ${oy}px)`;
  };
  jb.addEventListener('pointerdown', (e) => { e.preventDefault(); jid = e.pointerId; jb.setPointerCapture(jid); mexeu = true; mover(e); });
  jb.addEventListener('pointermove', (e) => { if (e.pointerId === jid) mover(e); });
  const soltar = (e) => { if (e.pointerId !== jid) return; jid = null; jx = jy = 0; jk.style.transform = ''; };
  jb.addEventListener('pointerup', soltar); jb.addEventListener('pointercancel', soltar);
  const R0 = 0.5 * Math.hypot(W, H); const esf = new THREE.Spherical(); const off = new THREE.Vector3();
  const zoom = (f) => { off.copy(cam.position).sub(ctr.target); esf.setFromVector3(off); esf.radius = Math.min(R0 * 5, Math.max(R0 * 0.12, esf.radius * f)); off.setFromSpherical(esf); cam.position.copy(ctr.target).add(off); mexeu = true; };
  joy.addEventListener('click', (e) => { const z = e.target.closest('[data-z]')?.dataset.z; if (z === 'in') zoom(0.75); if (z === 'out') zoom(1.33); if (z === 'centro') { mexeu = false; enquadrar(); } });
  const girar = (dt) => {
    off.copy(cam.position).sub(ctr.target); esf.setFromVector3(off);
    esf.theta -= jx * dt * 1.6; esf.phi = Math.min(ctr.maxPolarAngle, Math.max(0.08, esf.phi + jy * dt * 1.1));
    off.setFromSpherical(esf); cam.position.copy(ctr.target).add(off);
  };

  // ---- laço de desenho ----
  let vivo = true, ultimo = performance.now();

  const tamanho = () => { const w = el.clientWidth || 600, h = el.clientHeight || 420; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); for (const m of materiais) m.resolution.set(w, h); if (!mexeu) enquadrar(); };
  const ro = new ResizeObserver(tamanho); ro.observe(el); tamanho();
  let lentos = 0, quadros = 0; // aparelho fraco: baixa a resolução para não travar
  function quadro(agora) {
    if (!vivo) return;
    const bruto = agora - ultimo; const dt = Math.min(0.05, bruto / 1000); ultimo = agora;
    if (quadros++ > 20 && quadros < 200) { if (bruto > 45) lentos++; if (lentos > 40 && renderer.getPixelRatio() > 1.5) { renderer.setPixelRatio(1.5); tamanho(); lentos = 0; } }
    if (ativos) {
      const vel = 2.2 + Math.min(4, (sim?.efetiva || 0) / 10); // células por segundo
      for (let k = 0; k < ativos; k++) {
        let i = pCel[k]; if (i < 0) { nascer(k); continue; }
        pT[k] += dt * vel;
        while (pT[k] >= 1) { pT[k] -= 1; i = T.dir[i]; if (i < 0 || (sim.lamina[i] > 0.02 && Math.random() < 0.3)) { nascer(k); i = pCel[k]; break; } pCel[k] = i; }
        if (i >= 0) pPos.set(celXYZ(i, pT[k]).map((v, q) => (q === 1 ? v + 0.4 : v)), k * 3);
      }
      pGeo.attributes.position.needsUpdate = true;
    }
    if (jx || jy) girar(dt);
    ctr.update(); renderer.render(scene, cam);
    requestAnimationFrame(quadro);
  }
  requestAnimationFrame(quadro);

  cena = {
    aplicar, enquadrar() { mexeu = false; enquadrar(); },
    parar() { vivo = false; ro.disconnect(); ctr.dispose(); renderer.dispose(); geo.dispose(); aguaGeo.dispose(); pGeo.dispose(); redeGeo.dispose(); for (const m of materiais) m.dispose(); renderer.domElement.remove(); joy.remove(); },
  };
  return cena;
}

/** Junta tudo para uma chuva: simulação + cruzamentos com a rede. */
export function calcular({ t, T }, P, cn) {
  const S = simular(T, P, cn); S.cruzamentos = cruzamentosRede(T, S, t.rede || [], t.ruas || []); return S;
}
