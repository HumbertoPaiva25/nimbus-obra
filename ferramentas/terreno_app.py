#!/usr/bin/env python3
"""terreno_app.py - gera dados/terreno.json para a aba Escoamento do Nimbus.

Uso:
  python terreno_app.py PROJETO.dxf [--camadas-cota REGEX] [--camadas-rede REGEX] [--res 180]
  python terreno_app.py pontos.csv  (x;y;z)
  python terreno_app.py --exemplo    (terreno inventado, só para ver a aba funcionando)
  python terreno_app.py --dem -23.55 -46.63 --raio 900   (relevo de satélite Copernicus 30 m em volta do ponto)

Lê as cotas de terreno com o relevo.py (mesma pasta) e as linhas da rede de esgoto
(LINE, LWPOLYLINE, POLYLINE das camadas que batem com --camadas-rede).
Saída: ../dados/terreno.json (grade de cotas + rede), lida pelo app no navegador.
"""
import argparse, json, math, os, re, sys
import numpy as np

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)


def grade(a, res):
    """Interpola os pontos (x,y,z) numa grade de células quadradas. Fora do casco = NaN."""
    from scipy.interpolate import griddata
    x0, y0 = a[:, :2].min(0); x1, y1 = a[:, :2].max(0)
    dx = max(x1 - x0, y1 - y0) / (res - 1)
    nx = int(round((x1 - x0) / dx)) + 1; ny = int(round((y1 - y0) / dx)) + 1
    gx, gy = np.meshgrid(x0 + np.arange(nx) * dx, y0 + np.arange(ny) * dx)
    gz = griddata(a[:, :2], a[:, 2], (gx, gy), method="linear")
    return x0, y0, dx, nx, ny, gz


def limpar_rapido(a, zmin, zmax):
    """Como relevo.limpar, mas vetorizado (o levantamento pode ter centenas de milhares de pontos)."""
    if zmin is not None: a = a[a[:, 2] >= zmin]
    if zmax is not None: a = a[a[:, 2] <= zmax]
    k = np.round(a[:, :2], 2)
    _, idx, inv = np.unique(k, axis=0, return_index=True, return_inverse=True)
    inv = inv.ravel(); soma = np.bincount(inv, a[:, 2]); cont = np.bincount(inv)
    out = np.column_stack([a[idx, 0], a[idx, 1], soma / cont])
    med = np.median(out[:, 2]); mad = np.median(np.abs(out[:, 2] - med)) or 1.0
    ruim = np.abs(out[:, 2] - med) > 8 * 1.4826 * mad
    if ruim.any(): print(f"Aviso: {ruim.sum()} cota(s) descartada(s) como fora da curva")
    return out[~ruim]


def rede_dxf(path, regex):
    import ezdxf
    from ezdxf import recover
    try:
        doc = ezdxf.readfile(path)
    except Exception:
        doc, _ = recover.readfile(path)
    linhas = []
    for e in doc.modelspace():
        if not re.search(regex, e.dxf.layer, re.I):
            continue
        t = e.dxftype()
        if t == "LINE":
            linhas.append([(e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)])
        elif t == "LWPOLYLINE":
            linhas.append([(p[0], p[1]) for p in e.get_points("xy")])
        elif t == "POLYLINE":
            linhas.append([(v.dxf.location.x, v.dxf.location.y) for v in e.vertices])
    return [l for l in linhas if len(l) >= 2]


def ruas_dxf(path, regex):
    """Nomes de rua (TEXT/MTEXT) com a posição, para dizer em que rua cai cada ponto."""
    import ezdxf
    from ezdxf import recover
    try:
        doc = ezdxf.readfile(path)
    except Exception:
        doc, _ = recover.readfile(path)
    out = []
    for e in doc.modelspace().query("TEXT MTEXT"):
        if not re.search(regex, e.dxf.layer, re.I):
            continue
        txt = (e.plain_text() if e.dxftype() == "MTEXT" else e.dxf.text).strip()
        if txt:
            out.append((txt, e.dxf.insert.x, e.dxf.insert.y))
    return out


def exemplo(res):
    """Bairro inventado: encosta que desce para um córrego a sudoeste, com ruas em grade."""
    rng = np.random.default_rng(7)
    W, H = 1600.0, 1400.0
    xs = rng.uniform(0, W, 2500); ys = rng.uniform(0, H, 2500)
    def z(x, y):
        base = 8 + 0.018 * x + 0.012 * y                      # sobe para nordeste
        vale = -6 * np.exp(-((x - 0.55 * y - 120) / 140) ** 2)  # talvegue diagonal
        morro = 9 * np.exp(-(((x - 1150) / 260) ** 2 + ((y - 1000) / 220) ** 2))
        baixada = -4.5 * np.exp(-(((x - 700) / 90) ** 2 + ((y - 520) / 70) ** 2))  # ponto de acúmulo
        return base + vale + morro + baixada + 0.6 * np.sin(x / 90) * np.cos(y / 110)
    a = np.column_stack([xs, ys, z(xs, ys)])
    linhas = []
    for y in np.arange(150, H - 100, 160):   # ruas leste-oeste
        linhas.append([(80.0, y), (W - 80.0, y + 60)])
    for x in np.arange(200, W - 100, 210):   # ruas norte-sul
        linhas.append([(x, 80.0), (x - 90, H - 80.0)])
    return a, linhas


def dem_copernicus(lat, lon, raio, res):
    """Relevo de satélite (Copernicus GLO-30, grátis, AWS). É modelo de superfície: inclui prédios e árvores."""
    import rasterio
    from rasterio.windows import from_bounds
    from scipy.interpolate import RegularGridInterpolator
    mlat = 111320.0; mlon = 111320.0 * math.cos(math.radians(lat))
    dlat, dlon = raio / mlat, raio / mlon
    la, lo = math.floor(lat), math.floor(lon)
    nome = f"Copernicus_DSM_COG_10_{'N' if la >= 0 else 'S'}{abs(la):02d}_00_{'E' if lo >= 0 else 'W'}{abs(lo):03d}_00_DEM"
    url = f"https://copernicus-dem-30m.s3.amazonaws.com/{nome}/{nome}.tif"
    with rasterio.open(url) as r:
        w = from_bounds(lon - dlon * 1.2, lat - dlat * 1.2, lon + dlon * 1.2, lat + dlat * 1.2, r.transform).round_offsets().round_lengths()
        z = r.read(1, window=w).astype(float); t = r.window_transform(w)
    lons = t.c + t.a * (np.arange(z.shape[1]) + 0.5); lats = t.f + t.e * (np.arange(z.shape[0]) + 0.5)
    f = RegularGridInterpolator((lats[::-1], lons), z[::-1], bounds_error=False)
    dx = 2 * raio / (res - 1); n = res
    xs = -raio + np.arange(n) * dx; ys = -raio + np.arange(n) * dx
    gx, gy = np.meshgrid(xs, ys)
    gz = f(np.column_stack([lat + gy.ravel() / mlat, lon + gx.ravel() / mlon])).reshape(gx.shape)
    return -raio, -raio, dx, n, n, gz


def main():
    p = argparse.ArgumentParser()
    p.add_argument("entrada", nargs="?")
    p.add_argument("--exemplo", action="store_true")
    p.add_argument("--dem", nargs=2, type=float, metavar=("LAT", "LON"), help="relevo de satélite em volta do ponto")
    p.add_argument("--raio", type=float, default=900, help="metros em volta do ponto (com --dem)")
    p.add_argument("--camadas-cota", help="regex das camadas com cotas de terreno (ex.: 'TOPO|COTA|CURVA')")
    p.add_argument("--camadas-rede", default=r"ESG|REDE|COLET|TUB|TRECHO", help="regex das camadas da rede")
    p.add_argument("--camadas-ruas", default=r"NOME.*RUA|LOGRADOURO", help="regex das camadas com nome de rua")
    p.add_argument("--zmin", type=float); p.add_argument("--zmax", type=float)
    p.add_argument("--res", type=int, default=180, help="colunas da grade (máx. ~250 para o celular)")
    p.add_argument("--nome", default="")
    p.add_argument("--margem", type=float, default=150, help="recorta o relevo na área da rede + esta margem (m); 0 = sem recorte")
    p.add_argument("--saida", default=os.path.join(AQUI, "..", "dados", "terreno.json"))
    o = p.parse_args()

    grade_pronta = None; ruas = []
    if o.dem:
        grade_pronta = dem_copernicus(o.dem[0], o.dem[1], o.raio, o.res); linhas = []
        fonte = f"Satélite Copernicus 30 m em volta de {o.dem[0]:.5f}, {o.dem[1]:.5f}"
    elif o.exemplo:
        a, linhas = exemplo(o.res); fonte = "Terreno de exemplo (inventado)"
    else:
        if not o.entrada: p.error("informe o arquivo ou --exemplo")
        import relevo
        ext = os.path.splitext(o.entrada)[1].lower(); arq = o.entrada
        if ext == ".dwg": arq = relevo.dwg_para_dxf(arq); ext = ".dxf"
        if ext == ".dxf":
            pts, origem = relevo.pontos_dxf(arq, o.camadas_cota)
            linhas = rede_dxf(arq, o.camadas_rede); ruas = ruas_dxf(arq, o.camadas_ruas)
        elif ext == ".csv":
            pts, origem = relevo.pontos_csv(arq); linhas = []
        else:
            sys.exit("Use DXF, DWG ou CSV.")
        print("Cotas por fonte:", origem, "| linhas da rede:", len(linhas))
        if len(pts) < 10: sys.exit("Poucas cotas encontradas. Confira --camadas-cota.")
        a = np.array(pts, float)
        if linhas and o.margem > 0:  # só o entorno da rede (o levantamento costuma ir bem além)
            r = np.array([p for l in linhas for p in l])
            (rx0, ry0), (rx1, ry1) = r.min(0) - o.margem, r.max(0) + o.margem
            a = a[(a[:, 0] >= rx0) & (a[:, 0] <= rx1) & (a[:, 1] >= ry0) & (a[:, 1] <= ry1)]
            print(f"Recorte na rede: {len(a)} cotas")
        a = limpar_rapido(a, o.zmin, o.zmax); fonte = os.path.basename(o.entrada)

    x0, y0, dx, nx, ny, gz = grade_pronta or grade(a, o.res)
    z = [None if math.isnan(v) else round(float(v), 2) for v in gz.ravel()]  # linha 0 = sul
    rede = [[[round(x - x0, 1), round(y - y0, 1)] for x, y in l] for l in linhas]
    def bonito(n):
        w = " ".join(n.split()).title().split(" ")
        return " ".join(x.lower() if i and x.lower() in ("de", "da", "do", "das", "dos", "e") else x for i, x in enumerate(w))
    ruas = [{"nome": bonito(n), "x": round(x - x0, 1), "y": round(y - y0, 1)} for n, x, y in ruas
            if -dx <= x - x0 <= nx * dx and -dx <= y - y0 <= ny * dx]
    out = {"nome": o.nome or fonte, "fonte": fonte, "exemplo": bool(o.exemplo), "satelite": bool(o.dem), "nx": nx, "ny": ny,
           "dx": round(dx, 3), "origem": [round(x0, 3), round(y0, 3)], "z": z, "rede": rede, "ruas": ruas}
    os.makedirs(os.path.dirname(os.path.abspath(o.saida)), exist_ok=True)
    with open(o.saida, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
    v = gz[~np.isnan(gz)]
    print(f"OK: {o.saida} | grade {nx}x{ny}, célula {dx:.1f} m | cotas {v.min():.2f} a {v.max():.2f} m | {len(rede)} linhas de rede | {len(ruas)} nomes de rua")


if __name__ == "__main__":
    main()
