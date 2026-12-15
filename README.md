# Nimbus · tempo da obra

App web (PWA) sem etapa de build: HTML, CSS e JavaScript puro (módulos ES).

## Rodar
    python -m http.server 5173 --bind 127.0.0.1     (dentro desta pasta)
ou dê dois cliques em `iniciar.bat`. Abra http://localhost:5173

## Modo de teste (dados simulados, sem rede)
- `?mock=calmo | rajada-forte | chuva-forte | limiar-exato | vazio | erro` troca o Open-Meteo por `fixtures/om-*.json` (datas viram hoje/amanhã).
- `&stsc=raio-5km | raio-15km | vazio` e `&aviso=vento | vazio` trocam o REDEMET por `fixtures/`.
- Sem chave do REDEMET, raios e avisos usam `fixtures/*-demo.json`, marcados como "simulado". Dado simulado nunca muda o semáforo.
- `window.nimbus.state` expõe o estado para testes.
- Em modo de teste tudo é salvo com o prefixo `nimbus-teste.` (não mistura com a obra real).
- Testes automáticos: abra http://localhost:5173/tests/testes.html (49 testes, roda no navegador). Bugs em `../replica/bugs.md`.

## Onde está cada coisa
- `js/regras.js`: funções puras `avaliar(leitura, limites, atividade)`, `janelaConcretagem`, `haversineKm`, `ktParaKmh`, `raioMaisPerto`. Regra: valor ≥ limite = PARAR; ≥ 80% = ATENÇÃO; dado com mais de 3 h nunca dá LIBERADO.
- `js/fontes.js`: toda chamada de rede (Open-Meteo, REDEMET), timeout de 10 s, cache do último dado.
- `js/config.js`: obra e limites (localStorage), validação com vírgula decimal.
- `js/app.js`: telas e rotas (`#/hoje`, `#/horas/<atividade>`, `#/radar`, `#/escoamento`, `#/alertas`, `#/diario`, `#/ajustes`).
- `js/escoamento.js` (cálculo: SCS + D8 + depressões) e `js/escoamento3d.js` (relevo 3D com Three.js): aba Escoamento.
- `dados/terreno.json`: relevo da aba Escoamento. Gerar com `ferramentas/terreno_app.py` (DXF/DWG/CSV da obra, `--dem LAT LON` para satélite, ou `--exemplo`).
- Tokens de design: `../replica/design/`.

## Pendências
- Radar animado de chuva (precisa da chave do REDEMET; confirmar formato e CORS da API).
- Notificação de raio em segundo plano.
- Uso comercial da previsão: plano Standard do Open-Meteo.
