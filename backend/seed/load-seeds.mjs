#!/usr/bin/env node
/* Seed the TubeIQ VPH backend with real YouTube channel IDs.

   Sources (both free, no scraping):
     - Wikidata: ~148k notable channels via one SPARQL property scan (P2397). Automatic.
     - Optional: a local text file of UC… IDs, one per line (e.g. extracted from the
       YouNiverse df_channels_en.tsv.gz dump — ~136k more). Pass with --file ids.txt

   The cron then pulls each channel's free RSS feed to discover its newest uploads.

   Usage:
     BACKEND=https://tubeiq-vph.you.workers.dev TOKEN=your-admin-token \
       node load-seeds.mjs [--file ids.txt]
*/
import { readFileSync } from "node:fs";

const BACKEND = (process.env.BACKEND || "").replace(/\/+$/, "");
const TOKEN = process.env.ADMIN_TOKEN || process.env.TOKEN || "";
if (!BACKEND || !TOKEN) {
  console.error("Set BACKEND=https://…workers.dev and TOKEN=<admin token> env vars.");
  process.exit(1);
}
const UC = /^UC[\w-]{22}$/;
const MAX = parseInt(process.env.MAX || "0", 10); // 0 = no cap
const fileArg = (() => { const i = process.argv.indexOf("--file"); return i > -1 ? process.argv[i + 1] : null; })();

async function fromWikidata() {
  const ids = new Set();
  const PAGE = 40000;
  for (let offset = 0; ; offset += PAGE) {
    const q = `SELECT ?id WHERE { ?item wdt:P2397 ?id } LIMIT ${PAGE} OFFSET ${offset}`;
    const url = "https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(q);
    const r = await fetch(url, { headers: { "User-Agent": "TubeIQ-seed/1.0 (github.com/tubeiq)", Accept: "application/sparql-results+json" } });
    if (!r.ok) { console.error("Wikidata HTTP " + r.status); break; }
    const j = await r.json();
    const rows = (j.results && j.results.bindings) || [];
    for (const row of rows) { const v = row.id && row.id.value; if (v && UC.test(v)) ids.add(v); }
    console.log(`  Wikidata: +${rows.length} (total ${ids.size})`);
    if (rows.length < PAGE || (MAX && ids.size >= MAX)) break;
  }
  return ids;
}

function fromFile(path) {
  const ids = new Set();
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/UC[\w-]{22}/);
    if (m) ids.add(m[0]);
  }
  console.log(`  File ${path}: ${ids.size} IDs`);
  return ids;
}

async function post(ids) {
  let added = 0;
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    const r = await fetch(BACKEND + "/seed-channels", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: TOKEN, ids: batch }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { console.error("seed-channels HTTP " + r.status + ": " + JSON.stringify(j)); break; }
    added += j.added || 0;
    process.stdout.write(`\r  loaded ${Math.min(i + 500, ids.length)}/${ids.length}`);
  }
  console.log(`\nDone. Backend accepted ${added} channel IDs.`);
}

(async () => {
  console.log("Gathering seed channel IDs…");
  const all = await fromWikidata();
  if (fileArg) for (const id of fromFile(fileArg)) all.add(id);
  let ids = [...all];
  if (MAX && ids.length > MAX) { ids = ids.slice(0, MAX); console.log(`Capped to MAX=${MAX}.`); }
  console.log(`Total unique channels: ${ids.length}. Posting to ${BACKEND} …`);
  await post(ids);
})();
