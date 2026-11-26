/**
 * Tests Device Intelligence 18.3 — simulazione pipeline LOCALE pura.
 * Esegue analyzeLocal, recallImproved, counters su input fissi.
 * Node CJS test (nessuna dipendenza nativa).
 */
const path = require('path');

// Compilazione minimale: prima compiliamo tramite tsc i soli file necessari.
// Richiesto: analyzeLocal + userPreferencesStore + counters compilati in .cjs.
// Il runner in /app/backend o fa 'npx tsc file.ts' sui 3 file, oppure usiamo
// import TypeScript via ts-node. Per semplicità il test ci aspettiamo di
// girare DOPO compilazione (vedi make_test.sh).

function tryRequire(p) {
  try { return require(p); } catch (e) { console.error("require failed:", p, e.message); process.exit(1); }
}

const {analyzeLocal} = tryRequire(path.resolve(__dirname, 'build/localIntelligence.js'));
const {recallImproved} = tryRequire(path.resolve(__dirname, 'build/userPreferencesStore.js'));

let checks = 0; let passed = 0;
function check(name, cond) {
  checks++;
  if (cond) { passed++; console.log("  PASS", name); }
  else console.error("  FAIL", name);
}

console.log("[18.3] analyzeLocal classifier + recallImproved");

// 1. Domanda semplice
const a1 = analyzeLocal("come stai oggi?", undefined);
check("question riconosciuta", a1.intent === "question");
check("probabilities contiene question", (a1.probabilities.question || 0) > 0.1);

// 2. Confessione + voce bassa
const a2 = analyzeLocal("mi sento solo stasera", {pitchHz: 130, wordsPerMinute: 85, pauseMs: 500, relativeVolume: 0.2});
check("confession rilevata", a2.intent === "confession");
check("hint pausa riflessiva", a2.hints.some(h => h.includes("pausa riflessiva")));
check("hint voce bassa", a2.hints.some(h => h.includes("voce bassa")));

// 3. Celebrazione
const a3 = analyzeLocal("ho preso finalmente la promozione!!", {pitchHz: 245, wordsPerMinute: 180, relativeVolume: 0.7});
check("celebration con urgenza alta wpm", ["celebration","urgent"].includes(a3.intent));

// 4. Prosecuzione contesto (risposta a domanda assistente)
const a4 = analyzeLocal("sì, certo", undefined, {
  recentTurns: [
    {role: "user", text: "ti piace il mare?"},
    {role: "assistant", text: "a te piace il mare? Che spiaggia preferisci?"},
  ],
});
check("hint prosecuzione o risposta", a4.hints.some(h => h.includes("prosecuzione") || h.includes("risposta a domanda")));

// 5. Preferenze
const a5 = analyzeLocal("raccontami", undefined, {userPreferences: {tono: "familiare", lunghezzaPreferita: "breve"}});
check("style contiene lunghezza breve", a5.style.includes("breve"));
check("style contiene tono familiare", a5.style.includes("familiare"));

// 6. recallImproved — fatti multipli, soglia parziale
const facts = [
  {key: "info:1", value: "Il mio cane si chiama Milo ed è un border collie", revision: 1, deleted: false},
  {key: "info:2", value: "Lavoro come architetto a Milano dal 2019", revision: 2, deleted: false},
  {key: "info:3", value: "Preferisco il caffè amaro senza zucchero", revision: 3, deleted: false},
  {key: "turn:999", value: "turno vecchio ignorato", revision: 4, deleted: false},
  {key: "pref:tono", value: "familiare", revision: 5, deleted: false},
];
const r1 = recallImproved(facts, "parlami del mio cane Milo", {maxFacts: 6, maxBytes: 3500, ephemeral: false});
check("recall trova fatto cane", r1.some(x => x.includes("Milo")));
check("recall non include turn:*", !r1.some(x => x.includes("vecchio ignorato")));
check("recall non include pref:*", !r1.some(x => x === "familiare"));

const r2 = recallImproved(facts, "che lavoro faccio?", {maxFacts: 6, maxBytes: 3500, ephemeral: false});
check("recall trova fatto lavoro", r2.some(x => x.includes("architetto")));

const r3 = recallImproved(facts, "parlami del mio cane", {ephemeral: true});
check("recall ephemeral=true → vuoto", r3.length === 0);

console.log(`\n[18.3] ${passed}/${checks} checks`);
if (passed !== checks) process.exit(1);
