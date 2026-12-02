// Prix de l'or en MRU – serveur (Node.js 18+, aucune dépendance)
// Lancer : node server.js   →   http://localhost:3000
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const CACHE_MS = 60_000;                         // on interroge les sources 1 fois par minute au maximum
const USD_MRU_FALLBACK = Number(process.env.USD_MRU_FALLBACK) || 0; // taux de secours (optionnel)
const OZ_G = 31.1034768;                         // grammes dans une once troy
const KARATS = [24, 22, 21, 18];

/* ---------- Sources ----------
   1) goldprice.org : cours spot XAU/USD (point d'accès non officiel, utilisé par leur site)
   2) open.er-api.com : taux USD → MRU (gratuit, sans clé)
   Le graphique TradingView est affiché côté navigateur (widget officiel gratuit). */
const GOLD_URL = "https://data-asg.goldprice.org/dbXRates/USD";
const FX_URL = "https://open.er-api.com/v6/latest/USD";

async function getJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (gold-mru)", Accept: "application/json" },
                               signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(url + " → HTTP " + r.status);
  return r.json();
}

let cache = null, cacheAt = 0, inflight = null;

async function build() {
  const [g, fx] = await Promise.allSettled([getJson(GOLD_URL), getJson(FX_URL)]);
  if (g.status !== "fulfilled") throw g.reason;
  const item = g.value.items && g.value.items[0];
  const usdOz = Number(item && item.xauPrice);
  if (!isFinite(usdOz) || usdOz <= 0) throw new Error("Prix de l'or illisible");
  let usdMru = fx.status === "fulfilled" ? Number(fx.value.rates && fx.value.rates.MRU) : 0;
  let fxSource = "open.er-api.com";
  if (!isFinite(usdMru) || usdMru <= 0) { usdMru = USD_MRU_FALLBACK; fxSource = "taux de secours"; }
  if (!usdMru) throw new Error("Taux USD/MRU indisponible");

  const mruOz = usdOz * usdMru, mruGram = mruOz / OZ_G;
  return {
    updated: Date.now(),
    usdOz, usdMru, fxSource,
    change: Number(item.chgXau) || 0,            // variation en USD sur 24 h
    changePct: Number(item.pcXau) || 0,
    mruOz, mruGram,
    karats: KARATS.map(k => ({ karat: k, mruGram: mruGram * k / 24 })),
    sources: { gold: "goldprice.org", fx: fxSource, chart: "TradingView" },
    stale: false
  };
}

async function current() {
  if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
  if (!inflight) inflight = build().then(d => { cache = d; cacheAt = Date.now(); return d; })
    .catch(e => { console.error(e.message); if (cache) return { ...cache, stale: true }; throw e; })
    .finally(() => { inflight = null; });
  return inflight;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const headers = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  if (url.pathname === "/api/gold") {
    try {
      const d = await current();
      res.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(JSON.stringify(d));
    } catch {
      res.writeHead(503, { ...headers, "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ error: "Prix indisponible pour le moment. Réessayez dans une minute." }));
    }
  }
  if (url.pathname === "/") {
    res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" });
    // Cherche la page à plusieurs endroits (dossier public ou racine, avec ou sans majuscule)
    const spots = ["public/index.html", "index.html", "Index.html", "public/Index.html"];
    const found = spots.map(p => path.join(__dirname, p)).find(p => fs.existsSync(p));
    if (!found) { res.writeHead(500, headers); return res.end("index.html introuvable"); }
    return res.end(fs.readFileSync(found));
  }
  res.writeHead(404, headers); res.end("Introuvable");
});
server.listen(PORT, () => console.log("Prix de l'or MRU : http://localhost:" + PORT));
