// Aba Escoamento: relevo 3D da obra com a rede de esgoto e a água correndo conforme os mm de chuva.
// Three.js vem da internet (importmap no index.html); sem internet a aba avisa e não quebra o app.
import { prepararTerreno, simular, cruzamentosRede, limiarEnxurrada } from './escoamento.js';

let cena = null; // { parar, aplicar }

const COR_BAIXO = [0.80, 0.78, 0.86], COR_ALTO = [0.93, 0.87, 0.76], COR_AGUA = [0.16, 0.45, 0.86], COR_FORTE = [0.05, 0.22, 0.62];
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
  if (!el.isConnected) return null;

  const { nx, ny, dx } = T;
  let zmin = Infinity, zmax = -Infinity;
  for (let i = 0; i < T.n; i++) if (T.ok[i]) { zmin = Math.min(zmin, T.z[i]); zmax = Math.max(zmax, T.z[i]); }
  const W = (nx - 1) * dx, H = (ny - 1) * dx;
  // exagero vertical: desnível vira ~8% do tamanho da área (terreno de obra costuma ser plano)
  const ex = Math.min(25, Math.max(1, (0.08 * Math.max(W, H)) / Math.max(zmax - zmin, 0.5)));
  const pos3 = (x, y, z) => [x - W / 2, (z - zmin) * ex, -(y - H / 2)];

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  el.innerHTML = ''; el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(40, 1, Math.max(W, H) / 500, Math.max(W, H) * 10);
  cam.position.set(-W * 0.45, Math.max(W, H) * 0.55, H * 0.75);
  const ctr = new OrbitControls(cam, renderer.domElement);
  ctr.enableDamping = true; ctr.maxPolarAngle = Math.PI * 0.47; ctr.target.set(0, (zmax - zmin) * ex * 0.3, 0);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8c7fb0, 1.6));
  const sol = new THREE.DirectionalLight(0xffffff, 1.6); sol.position.set(-W, Math.max(W, H), H * 0.6); scene.add(sol);

  // ---- relevo ----
  const n = T.n; const vtx = new Float32Array(n * 3); const cor = new Float32Array(n * 3); const base = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = (i % nx) * dx, y = ((i / nx) | 0) * dx; const z = T.ok[i] ? T.z[i] : zmin;
    vtx.set(pos3(x, y, z), i * 3);
    const c = mix(COR_BAIXO, COR_ALTO, (z - zmin) / Math.max(zmax - zmin, 1e-6)); base.set(c, i * 3); cor.set(c, i * 3);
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
  const terreno = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide }));
  scene.add(terreno);

  // ---- lâmina d'água nas depressões ----
  const aguaV = new Float32Array(n * 3); const aguaGeo = new THREE.BufferGeometry();
  aguaGeo.setAttribute('position', new THREE.BufferAttribute(aguaV, 3));
  const agua = new THREE.Mesh(aguaGeo, new THREE.MeshStandardMaterial({ color: 0x2f7be0, transparent: true, opacity: 0.72, roughness: 0.15, metalness: 0.1, side: THREE.DoubleSide }));
  scene.add(agua);

  // ---- rede de esgoto sobre o relevo ----
  const zEm = (x, y) => { const cx = Math.min(nx - 1, Math.max(0, Math.round(x / dx))), cy = Math.min(ny - 1, Math.max(0, Math.round(y / dx))); const i = cy * nx + cx; return T.ok[i] ? T.z[i] : null; };
  const redeGrp = new THREE.Group(); const matRede = new THREE.LineBasicMaterial({ color: 0x3a1f86 });
  for (const linha of t.rede || []) {
    const pts = [];
    for (let k = 0; k < linha.length - 1; k++) {
      const [x0, y0] = linha[k], [x1, y1] = linha[k + 1]; const passos = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (dx / 2)));
      for (let s = 0; s <= passos; s++) { const x = x0 + (x1 - x0) * s / passos, y = y0 + (y1 - y0) * s / passos; const z = zEm(x, y); if (z != null) pts.push(new THREE.Vector3(...pos3(x, y, z)).add(new THREE.Vector3(0, 0.6, 0))); }
    }
    if (pts.length > 1) redeGrp.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), matRede));
  }
  scene.add(redeGrp);
  const marcas = new THREE.Group(); scene.add(marcas);
  const geoMarca = new THREE.ConeGeometry(Math.max(W, H) / 110, Math.max(W, H) / 35, 12); geoMarca.rotateX(Math.PI); geoMarca.translate(0, Math.max(W, H) / 70, 0);
  const matMarca = new THREE.MeshStandardMaterial({ color: 0xff7a2f, emissive: 0x7a2a00, roughness: 0.4 });

  // ---- gotas correndo morro abaixo ----
  const NP = 2600; const pPos = new Float32Array(NP * 3); const pCel = new Int32Array(NP).fill(-1); const pT = new Float32Array(NP);
  const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pontos = new THREE.Points(pGeo, new THREE.PointsMaterial({ color: 0x1d5fd0, size: Math.max(2.5, dx * 0.45), sizeAttenuation: true, transparent: true, opacity: 0.9, depthWrite: false }));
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
    for (let i = 0; i < n; i++) {
      let c = [base[i * 3], base[i * 3 + 1], base[i * 3 + 2]];
      if (S.efetiva > 0 && S.vol[i] >= lim * 0.25) { const f = Math.min(1, Math.log10(S.vol[i] / (lim * 0.25)) / 2.2); c = mix(mix(c, COR_AGUA, 0.35 + 0.4 * f), COR_FORTE, f * f * 0.6); }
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
    ativos = S.efetiva <= 0 ? 0 : Math.round(NP * Math.min(1, 0.15 + S.efetiva / 40));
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

  // ---- laço de desenho ----
  let vivo = true, ultimo = performance.now();
  const tamanho = () => { const w = el.clientWidth || 600, h = el.clientHeight || 420; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); };
  const ro = new ResizeObserver(tamanho); ro.observe(el); tamanho();
  function quadro(agora) {
    if (!vivo) return;
    const dt = Math.min(0.05, (agora - ultimo) / 1000); ultimo = agora;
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
    ctr.update(); renderer.render(scene, cam);
    requestAnimationFrame(quadro);
  }
  requestAnimationFrame(quadro);

  cena = {
    aplicar,
    parar() { vivo = false; ro.disconnect(); ctr.dispose(); renderer.dispose(); geo.dispose(); aguaGeo.dispose(); pGeo.dispose(); renderer.domElement.remove(); },
  };
  return cena;
}

/** Junta tudo para uma chuva: simulação + cruzamentos com a rede. */
export function calcular({ t, T }, P, cn) {
  const S = simular(T, P, cn); S.cruzamentos = cruzamentosRede(T, S, t.rede || [], t.ruas || []); return S;
}
