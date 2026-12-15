#!/usr/bin/env python3
"""relevo.py - extrai cotas de projetos AutoCAD (DXF/DWG/PDF vetorial/CSV) e gera relevo.

Uso:
  python relevo.py ENTRADA [--saida PASTA] [--camadas REGEX] [--zmin N] [--zmax N]
                   [--passo 0.5] [--mestra 5] [--res 300] [--metodo linear|cubic]
                   [--raio-texto 2.0] [--exagero 1.0]
ENTRADA: .dxf, .dwg (converte via ODA File Converter ou dwg2dxf), .pdf (vetorial,
         texto selecionável) ou .csv (x,y,z — vindo da leitura visual de uma foto).
Saídas em PASTA: pontos.csv, relevo.png (curvas + sombreado), relevo_3d.html (plotly),
                 relevo.dxf (curvas de nível como LWPOLYLINE com elevação), resumo.txt
"""
import argparse, csv, math, os, re, shutil, subprocess, sys, tempfile
import numpy as np

IGNORA = re.compile(r"%|Ø|\bDN\b|\b(L|i|d|h|prof|ext|dist|est)\s*[=:]", re.I)
NUM = re.compile(r"[-+]?\d{1,4}(?:[.,]\d+)?")

def num_de_texto(s):
    """Extrai a cota de um texto: '+102,35', 'EL=98.20', 'CT 101.5', 'N.A. 99,80'."""
    s = re.sub(r"\\[A-Za-z][^;]*;|[{}]", "", s or "")  # limpa códigos MTEXT
    m = NUM.findall(s)
    if not m:
        return None
    # prefere número com decimais
    dec = [x for x in m if re.search(r"[.,]", x)]
    return float((dec or m)[0].replace(",", "."))

# ---------------- DWG -> DXF ----------------
def dwg_para_dxf(path):
    out = tempfile.mkdtemp(prefix="dwg2dxf_")
    try:
        from ezdxf.addons import odafc
        if odafc.is_installed():
            dst = os.path.join(out, os.path.splitext(os.path.basename(path))[0] + ".dxf")
            odafc.convert(path, dst, version="R2018", replace=True)
            return dst
    except Exception as e:
        print("ODA File Converter falhou:", e, file=sys.stderr)
    if shutil.which("dwg2dxf"):
        dst = os.path.join(out, "conv.dxf")
        subprocess.run(["dwg2dxf", "-y", "-o", dst, path], check=False)
        if os.path.exists(dst):
            return dst
    sys.exit("Não achei conversor de DWG. Instale o ODA File Converter (grátis) ou o LibreDWG "
             "(dwg2dxf), ou exporte DXF no AutoCAD (SALVAR COMO > DXF).")

# ---------------- DXF ----------------
def pontos_dxf(path, camadas=None, raio_texto=2.0):
    import ezdxf
    from ezdxf import recover
    try:
        doc = ezdxf.readfile(path)
    except Exception:
        doc, _ = recover.readfile(path)
    msp = doc.modelspace()
    lay_ok = (lambda l: True) if not camadas else (lambda l: re.search(camadas, l, re.I) is not None)
    pts, origem = [], {}
    def add(x, y, z, fonte):
        pts.append((float(x), float(y), float(z))); origem[fonte] = origem.get(fonte, 0) + 1

    pontos_sem_z, textos = [], []
    for e in msp:
        t, lay = e.dxftype(), e.dxf.get("layer", "0")
        if not lay_ok(lay):
            continue
        if t == "POINT":
            x, y, z = e.dxf.location
            (add(x, y, z, "POINT com Z") if abs(z) > 1e-9 else pontos_sem_z.append((x, y)))
        elif t == "LWPOLYLINE":
            z = e.dxf.get("elevation", 0.0)
            if abs(z) > 1e-9:
                for x, y in [(p[0], p[1]) for p in e.get_points("xy")]:
                    add(x, y, z, "curva de nível (LWPOLYLINE)")
        elif t == "POLYLINE":
            vs = [v.dxf.location for v in e.vertices]
            if any(abs(v[2]) > 1e-9 for v in vs):
                for v in vs:
                    add(v[0], v[1], v[2], "POLYLINE 3D/curva")
        elif t == "LINE":
            a, b = e.dxf.start, e.dxf.end
            if abs(a[2]) > 1e-9 or abs(b[2]) > 1e-9:
                add(*a, "LINE com Z"); add(*b, "LINE com Z")
        elif t == "3DFACE":
            for v in (e.dxf.vtx0, e.dxf.vtx1, e.dxf.vtx2, e.dxf.vtx3):
                add(*v, "3DFACE")
        elif t == "INSERT":
            z = None
            for a in e.attribs:
                if re.search(r"cota|elev|nivel|nível|^z$|ct|cota_?t", a.dxf.tag, re.I):
                    z = num_de_texto(a.dxf.text)
                    if z is not None:
                        break
            if z is None and abs(e.dxf.insert[2]) > 1e-9:
                z = e.dxf.insert[2]
            if z is not None:
                add(e.dxf.insert[0], e.dxf.insert[1], z, "bloco com atributo/Z")
        elif t in ("TEXT", "MTEXT"):
            txt = e.dxf.text if t == "TEXT" else e.text
            # cota de texto: precisa ter decimal e não pode ser diâmetro, declividade, extensão etc.
            if not re.search(r"\d[.,]\d", txt or "") or IGNORA.search(txt or ""):
                continue
            z = num_de_texto(txt)
            if z is not None:
                p = e.dxf.insert
                textos.append((p[0], p[1], z))

    # textos de cota: casa com o ponto/cruz mais próximo, senão usa a posição do texto
    if textos:
        alvo = np.array(pontos_sem_z) if pontos_sem_z else None
        for x, y, z in textos:
            if alvo is not None:
                d = np.hypot(alvo[:, 0] - x, alvo[:, 1] - y); i = d.argmin()
                if d[i] <= raio_texto:
                    add(alvo[i, 0], alvo[i, 1], z, "texto de cota + ponto"); continue
            add(x, y, z, "texto de cota (posição do texto)")
    return pts, origem

# ---------------- PDF vetorial ----------------
def pontos_pdf(path):
    try:
        import pdfplumber
    except ImportError:
        sys.exit("pip install pdfplumber  (ou trate o PDF como imagem: leitura visual -> CSV)")
    pts = []
    with pdfplumber.open(path) as pdf:
        pg = pdf.pages[0]
        for w in pg.extract_words():
            z = num_de_texto(w["text"])
            if z is not None and re.search(r"[.,]\d", w["text"]):
                pts.append(((w["x0"] + w["x1"]) / 2, pg.height - (w["top"] + w["bottom"]) / 2, z))
    if not pts:
        sys.exit("PDF sem texto selecionável: trate como imagem (leitura visual -> CSV).")
    return pts, {"texto do PDF (unidades de página)": len(pts)}

def pontos_csv(path):
    pts = []
    with open(path, newline="", encoding="utf-8-sig") as f:
        sample = f.read(2048); f.seek(0)
        dl = ";" if sample.count(";") > sample.count(",") else ","
        for r in csv.reader(f, delimiter=dl):
            try:
                pts.append(tuple(float(v.replace(",", ".")) for v in r[:3]))
            except (ValueError, IndexError):
                continue  # cabeçalho
    return pts, {"CSV": len(pts)}

# ---------------- superfície ----------------
def limpar(pts, zmin, zmax):
    a = np.array(pts, float)
    if zmin is not None: a = a[a[:, 2] >= zmin]
    if zmax is not None: a = a[a[:, 2] <= zmax]
    # duplicados (mesmo XY): média
    k = np.round(a[:, :2], 3)
    _, inv = np.unique(k, axis=0, return_inverse=True)
    inv = inv.ravel()
    out = np.array([a[inv == i].mean(0) for i in range(inv.max() + 1)])
    # outliers grosseiros (ex.: número de PV lido como cota): |z - mediana| > 8 MAD
    med = np.median(out[:, 2]); mad = np.median(np.abs(out[:, 2] - med)) or 1.0
    ruim = np.abs(out[:, 2] - med) > 8 * 1.4826 * mad
    if ruim.any():
        print(f"Aviso: {ruim.sum()} cota(s) descartada(s) como outlier: {sorted(out[ruim, 2].tolist())[:10]}")
    return out[~ruim]

def superficie(a, res, metodo):
    from scipy.interpolate import griddata
    x0, y0 = a[:, :2].min(0); x1, y1 = a[:, :2].max(0)
    n = res; nx = n; ny = max(20, int(n * (y1 - y0) / max(x1 - x0, 1e-9)))
    gx, gy = np.meshgrid(np.linspace(x0, x1, nx), np.linspace(y0, y1, ny))
    gz = griddata(a[:, :2], a[:, 2], (gx, gy), method=metodo)  # fora do casco convexo = NaN
    if metodo == "cubic":  # cubic pode extrapolar picos; limita ao intervalo medido
        gz = np.clip(gz, a[:, 2].min(), a[:, 2].max())
    return gx, gy, gz

def niveis(z, passo):
    lo, hi = np.nanmin(z), np.nanmax(z)
    # -1e-6: evita ruído em platôs exatamente na cota da curva (topo plano dentro da última curva)
    return np.arange(math.floor(lo / passo) * passo, hi + passo, passo) - 1e-6

def salvar_png(a, gx, gy, gz, passo, mestra, exagero, dst, titulo):
    import matplotlib; matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import LightSource
    fig, ax = plt.subplots(figsize=(12, 9), dpi=150)
    zf = np.where(np.isnan(gz), np.nanmin(gz), gz)
    dx = (gx[0, -1] - gx[0, 0]) / (gx.shape[1] - 1); dy = (gy[-1, 0] - gy[0, 0]) / (gy.shape[0] - 1)
    ls = LightSource(azdeg=315, altdeg=45)
    rgb = ls.shade(zf, cmap=plt.cm.terrain, vert_exag=exagero, dx=dx, dy=dy, blend_mode="soft")
    rgb[np.isnan(gz)] = 1.0
    ext = [gx.min(), gx.max(), gy.min(), gy.max()]
    ax.imshow(rgb, extent=ext, origin="lower")
    lv = niveis(gz, passo)
    m = [l for l in lv if abs(l / mestra - round(l / mestra)) < 1e-4]
    ax.contour(gx, gy, gz, levels=lv, colors="k", linewidths=0.35, alpha=0.6)
    if m:
        cs = ax.contour(gx, gy, gz, levels=m, colors="k", linewidths=1.1)
        ax.clabel(cs, fmt="%.1f", fontsize=7)
    ax.scatter(a[:, 0], a[:, 1], s=4, c="r", label=f"cotas lidas ({len(a)})")
    sm = plt.cm.ScalarMappable(cmap=plt.cm.terrain, norm=plt.Normalize(np.nanmin(gz), np.nanmax(gz)))
    fig.colorbar(sm, ax=ax, shrink=0.7, label="Cota (m)")
    ax.set_aspect("equal"); ax.set_title(titulo); ax.legend(loc="lower right", fontsize=8)
    ax.set_xlabel("X / E (m)"); ax.set_ylabel("Y / N (m)")
    fig.tight_layout(); fig.savefig(dst); plt.close(fig)

def salvar_html(a, gx, gy, gz, passo, exagero, dst, titulo):
    import plotly.graph_objects as go
    surf = go.Surface(x=gx, y=gy, z=gz, colorscale="earth", colorbar=dict(title="Cota (m)"),
                      contours=dict(z=dict(show=True, start=float(np.nanmin(gz)), end=float(np.nanmax(gz)),
                                           size=passo, color="black", width=1)))
    pts = go.Scatter3d(x=a[:, 0], y=a[:, 1], z=a[:, 2], mode="markers",
                       marker=dict(size=2, color="red"), name="cotas lidas")
    fig = go.Figure([surf, pts])
    rx = gx.max() - gx.min(); ry = gy.max() - gy.min(); rz = (np.nanmax(gz) - np.nanmin(gz)) * exagero
    s = max(rx, ry)
    fig.update_layout(title=titulo, scene=dict(aspectmode="manual",
                      aspectratio=dict(x=rx / s, y=ry / s, z=max(rz / s, 0.05)),
                      xaxis_title="X", yaxis_title="Y", zaxis_title="Cota"))
    fig.write_html(dst, include_plotlyjs="cdn")

def salvar_dxf_curvas(gx, gy, gz, passo, mestra, dst):
    import ezdxf, matplotlib; matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    doc = ezdxf.new("R2018"); msp = doc.modelspace()
    doc.layers.add("CURVA_MESTRA", color=1); doc.layers.add("CURVA_INTERM", color=8)
    cs = plt.contour(gx, gy, gz, levels=niveis(gz, passo))
    for lev, segs in zip(cs.levels, cs.allsegs):
        lev = round(float(lev), 3)
        mest = abs(lev / mestra - round(lev / mestra)) < 1e-4
        for s in segs:
            if len(s) > 1:
                msp.add_lwpolyline(s.tolist(), dxfattribs={"elevation": float(lev),
                                   "layer": "CURVA_MESTRA" if mest else "CURVA_INTERM"})
    plt.close("all"); doc.saveas(dst)

def main():
    p = argparse.ArgumentParser()
    p.add_argument("entrada"); p.add_argument("--saida", default="relevo_saida")
    p.add_argument("--camadas"); p.add_argument("--zmin", type=float); p.add_argument("--zmax", type=float)
    p.add_argument("--passo", type=float, default=0.5); p.add_argument("--mestra", type=float, default=2.5)
    p.add_argument("--res", type=int, default=300); p.add_argument("--metodo", default="linear",
                   choices=["linear", "cubic", "nearest"])
    p.add_argument("--raio-texto", type=float, default=2.0); p.add_argument("--exagero", type=float, default=1.0)
    p.add_argument("--escala", type=float, default=1.0, help="metros por unidade de X/Y (foto: m por pixel)")
    p.add_argument("--inverter-y", action="store_true", help="Y cresce para baixo (coordenadas de pixel)")
    p.add_argument("--so-pontos", action="store_true", help="só extrai pontos.csv (para revisar)")
    o = p.parse_args()
    ext = os.path.splitext(o.entrada)[1].lower()
    if ext == ".dwg":
        pts, org = pontos_dxf(dwg_para_dxf(o.entrada), o.camadas, o.raio_texto)
    elif ext == ".dxf":
        pts, org = pontos_dxf(o.entrada, o.camadas, o.raio_texto)
    elif ext == ".pdf":
        pts, org = pontos_pdf(o.entrada)
    elif ext in (".csv", ".txt"):
        pts, org = pontos_csv(o.entrada)
    else:
        sys.exit("Imagem (PNG/JPG): faça a leitura visual das cotas e gere um CSV x,y,z (ver SKILL.md).")
    os.makedirs(o.saida, exist_ok=True)
    if len(pts) < 3:
        sys.exit(f"Só {len(pts)} cotas encontradas. Fontes: {org}. Tente --camadas, ou confira o desenho.")
    a = limpar(pts, o.zmin, o.zmax)
    if o.inverter_y:
        a[:, 1] = a[:, 1].max() - a[:, 1]
    a[:, :2] *= o.escala
    np.savetxt(os.path.join(o.saida, "pontos.csv"), a, delimiter=",", fmt="%.3f", header="x,y,z", comments="")
    res = [f"Entrada: {o.entrada}", f"Cotas brutas: {len(pts)} | únicas após limpeza: {len(a)}",
           "Fontes: " + "; ".join(f"{k}: {v}" for k, v in org.items()),
           f"Cota mín {a[:,2].min():.2f} | máx {a[:,2].max():.2f} | desnível {np.ptp(a[:,2]):.2f} m",
           f"Área (bbox): {np.ptp(a[:,0]):.1f} x {np.ptp(a[:,1]):.1f}"]
    if not o.so_pontos:
        gx, gy, gz = superficie(a, o.res, o.metodo)
        t = f"Relevo - {os.path.basename(o.entrada)} (curvas a cada {o.passo} m)"
        salvar_png(a, gx, gy, gz, o.passo, o.mestra, o.exagero, os.path.join(o.saida, "relevo.png"), t)
        salvar_html(a, gx, gy, gz, o.passo, o.exagero, os.path.join(o.saida, "relevo_3d.html"), t)
        salvar_dxf_curvas(gx, gy, gz, o.passo, o.mestra, os.path.join(o.saida, "relevo.dxf"))
        res.append("Arquivos: pontos.csv, relevo.png, relevo_3d.html, relevo.dxf")
    open(os.path.join(o.saida, "resumo.txt"), "w", encoding="utf-8").write("\n".join(res) + "\n")
    print("\n".join(res))

if __name__ == "__main__":
    main()
