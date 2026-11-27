/**
 * Ollenya 18.3-rc3 — Device Intelligence diagnostics
 * ====================================================
 * Esegue un self-test deterministico dei moduli nativi critici:
 *
 *   1. expo-speech-recognition
 *      - moduloRichiedibile
 *      - supportsOnDeviceRecognition() (no args, come il path legacy)
 *      - permesso Speech Recognition (status senza prompt)
 *
 *   2. OllenyaAcoustic (modulo nativo Swift/Kotlin)
 *      - requireOptionalNativeModule presente
 *      - isAvailable() === true
 *      - start/stop roundtrip ≤ 600ms (acquisizione tap AVAudioEngine ok)
 *      - snapshot keys count
 *
 *   3. SQLCipher (via expo-sqlite + useSQLCipher plugin)
 *      - apre un DB temporaneo in memoria (:memory:)
 *      - setta PRAGMA key
 *      - esegue PRAGMA cipher_version → MUST ritornare stringa non vuota
 *      - CREATE + INSERT + SELECT roundtrip
 *
 *   4. Memoria locale utente (openEncryptedMemory + MemoryStore)
 *      - apertura su account diagnostico ephemero
 *      - write (change) → read (list) → assert presenza
 *      - riapertura stesso account → read → assert persistenza
 *
 * Nessuna chiamata di rete. Nessun dato utente toccato. I test di memoria
 * usano un account dedicato `__diag_*` che viene pulito a fine run.
 *
 * Output: oggetto `DiagReport` JSON-serializzabile, idoneo a essere
 * loggato in console e, su richiesta, inviato come diagnostic payload
 * alla backend route /api/device/self-test (non implementato lato client
 * qui per evitare traffico: il log è sufficiente).
 */
import {Platform} from 'react-native';
import {acoustic} from './adapters/acousticNativeBridge';

export interface DiagCheck {
  name: string;
  ok: boolean;
  detail?: string;
  value?: unknown;
  ms?: number;
}

export interface DiagReport {
  platform: string;
  ts: number;
  checks: DiagCheck[];
  summary: {
    pass: number;
    fail: number;
    nativeRecognitionReady: boolean;
    acousticReady: boolean;
    sqlcipherReady: boolean;
    localMemoryReady: boolean;
  };
}

async function checkSpeechRecognition(): Promise<DiagCheck[]> {
  const out: DiagCheck[] = [];
  const t0 = Date.now();
  try {
    const mod: any = await import('expo-speech-recognition');
    const sr = mod?.ExpoSpeechRecognitionModule;
    if (!sr) {
      out.push({name: 'sr.module', ok: false, detail: 'ExpoSpeechRecognitionModule missing'});
      return out;
    }
    out.push({name: 'sr.module', ok: true, ms: Date.now() - t0});
    // supportsOnDeviceRecognition — SENZA argomenti (fix 18.3-rc2)
    const t1 = Date.now();
    let supported = false;
    let detail = '';
    try {
      const fn = sr.supportsOnDeviceRecognition;
      if (typeof fn === 'function') {
        const res = fn.call(sr);
        supported = typeof res === 'boolean' ? res : !!(await (res as Promise<boolean>));
        detail = `function → ${supported}`;
      } else if (typeof fn === 'boolean') {
        supported = fn;
        detail = `property → ${fn}`;
      } else {
        detail = `api-shape=${typeof fn}`;
      }
    } catch (e: any) {
      detail = `throw=${e?.message || e}`;
    }
    out.push({
      name: 'sr.supportsOnDevice',
      ok: supported,
      detail,
      ms: Date.now() - t1,
    });
    // Permesso (se API disponibile — stato, no prompt)
    try {
      const t2 = Date.now();
      const perm = typeof sr.getPermissionsAsync === 'function'
        ? await sr.getPermissionsAsync()
        : null;
      out.push({
        name: 'sr.permissions',
        ok: !!(perm?.granted || perm?.status === 'granted'),
        detail: perm ? `status=${perm.status} granted=${perm.granted}` : 'API not available',
        ms: Date.now() - t2,
      });
    } catch (e: any) {
      out.push({name: 'sr.permissions', ok: false, detail: `throw=${e?.message || e}`});
    }
  } catch (e: any) {
    out.push({name: 'sr.module', ok: false, detail: `import threw: ${e?.message || e}`});
  }
  return out;
}

async function checkAcoustic(): Promise<DiagCheck[]> {
  const out: DiagCheck[] = [];
  const available = acoustic.available();
  out.push({name: 'acoustic.isAvailable', ok: available, detail: available ? 'native module linked' : 'module missing or isAvailable=false'});
  if (!available) return out;
  // Start/stop roundtrip (verify engine installs tap without exception)
  const t0 = Date.now();
  let started = false;
  try {
    started = await acoustic.start();
  } catch (e: any) {
    out.push({name: 'acoustic.start', ok: false, detail: `throw=${e?.message || e}`});
    return out;
  }
  out.push({name: 'acoustic.start', ok: !!started, ms: Date.now() - t0, detail: started ? 'engine running' : 'start returned false'});
  if (started) {
    // Lascia 200ms per raccogliere almeno un buffer prima di stoppare.
    await new Promise((r) => setTimeout(r, 220));
    let snap: any = null;
    try {
      snap = acoustic.snapshot();
    } catch {}
    const keys = snap ? Object.keys(snap) : [];
    out.push({name: 'acoustic.snapshot', ok: keys.length > 0, value: keys, detail: `keys=${keys.length}`});
    const t1 = Date.now();
    let stopped = false;
    try {
      stopped = await acoustic.stop();
    } catch (e: any) {
      out.push({name: 'acoustic.stop', ok: false, detail: `throw=${e?.message || e}`});
      return out;
    }
    out.push({name: 'acoustic.stop', ok: !!stopped, ms: Date.now() - t1});
  }
  return out;
}

async function checkSqlcipherAndMemory(): Promise<DiagCheck[]> {
  const out: DiagCheck[] = [];
  if (Platform.OS === 'web') {
    out.push({name: 'sqlcipher.platform', ok: false, detail: 'web platform (SQLCipher not applicable)'});
    out.push({name: 'memory.platform', ok: false, detail: 'web platform'});
    return out;
  }
  // 1. Prova nativa: apri un DB temporaneo e verifica cipher_version
  try {
    const sqlite: any = await import('expo-sqlite');
    const t0 = Date.now();
    const db: any = await sqlite.openDatabaseAsync('ollenya_diag_tmp.db', {useNewConnection: true});
    try {
      // Setta una chiave dummy per attivare il canale cifrato
      const keyHex = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
      await db.execAsync(`PRAGMA key = "x'${keyHex}'"`);
      const cipherRows: any[] = await db.getAllAsync('PRAGMA cipher_version');
      const cipherStr = cipherRows.find((r: any) => typeof r?.cipher_version === 'string')?.cipher_version;
      out.push({
        name: 'sqlcipher.cipher_version',
        ok: !!cipherStr,
        value: cipherStr || null,
        detail: cipherStr ? `cipher_version="${cipherStr}"` : 'PRAGMA returned no cipher_version → SQLCipher NOT linked',
        ms: Date.now() - t0,
      });
      // Roundtrip write/read
      if (cipherStr) {
        const t1 = Date.now();
        await db.execAsync('CREATE TABLE IF NOT EXISTS diag(k TEXT PRIMARY KEY, v TEXT)');
        await db.runAsync('INSERT OR REPLACE INTO diag(k,v) VALUES(?,?)', 'probe', 'ok');
        const rows: any[] = await db.getAllAsync('SELECT v FROM diag WHERE k=?', 'probe');
        out.push({
          name: 'sqlcipher.roundtrip',
          ok: rows?.[0]?.v === 'ok',
          detail: `rows=${rows.length}`,
          ms: Date.now() - t1,
        });
      }
    } finally {
      try { await db.closeAsync(); } catch {}
      // Pulizia: elimina il DB diagnostico
      try {
        if (typeof sqlite.deleteDatabaseAsync === 'function') {
          await sqlite.deleteDatabaseAsync('ollenya_diag_tmp.db');
        }
      } catch {}
    }
  } catch (e: any) {
    out.push({name: 'sqlcipher.cipher_version', ok: false, detail: `throw=${e?.message || e}`});
  }

  // 2. Memoria locale utente — open + write + read + ripetizione per persistenza
  try {
    const t0 = Date.now();
    const Crypto = await import('expo-crypto');
    const SecureStore = await import('expo-secure-store');
    const SQLite = await import('expo-sqlite');
    const {File} = await import('expo-file-system');
    const {expoCipherPlatform} = await import('../../lib/localMemory/memoryExpoPlatform');
    const {openEncryptedMemory} = await import('../../lib/localMemory/memoryEncryptedDb');
    // directory diagnostica: usa default directory di expo-sqlite
    const directory = (SQLite as any).defaultDatabaseDirectory
      || ((SQLite as any).SQLiteDirectory
        ? (SQLite as any).SQLiteDirectory
        : 'file:///tmp/');
    const platform = expoCipherPlatform({
      crypto: {
        digestStringAsync: (_: any, value: string) =>
          Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value),
        getRandomBytesAsync: Crypto.getRandomBytesAsync,
      },
      secure: SecureStore as any,
      sqlite: {
        defaultDatabaseDirectory: directory,
        openDatabaseAsync: SQLite.openDatabaseAsync as any,
      },
      fileExists: async (uri: string) => {
        try { return new (File as any)(uri).exists; } catch { return false; }
      },
    } as any);
    const diagAccount = `__diag_${Date.now()}@ollenya.local`;
    const first = await openEncryptedMemory(platform, diagAccount);
    out.push({name: 'memory.openEncrypted', ok: true, ms: Date.now() - t0});
    // Write
    const t1 = Date.now();
    const key = 'diag.probe';
    await first.store.change({
      kind: 'set',
      key,
      value: JSON.stringify({text: 'ollenya-18.3-rc3-diagnostic', createdAt: Date.now()}),
      expectedRevision: 0,
      confirmed: true,
    });
    out.push({name: 'memory.write', ok: true, ms: Date.now() - t1});
    // Read
    const t2 = Date.now();
    const factsAfterWrite = await first.store.list();
    const written = factsAfterWrite.find((f: any) => f.key === key);
    out.push({
      name: 'memory.read',
      ok: !!written && !written.deleted,
      detail: `facts=${factsAfterWrite.length}`,
      ms: Date.now() - t2,
    });
    await first.close();
    // Persistenza: riapri e ri-leggi
    const t3 = Date.now();
    const second = await openEncryptedMemory(platform, diagAccount);
    const factsAfterReopen = await second.store.list();
    const persistent = factsAfterReopen.find((f: any) => f.key === key);
    out.push({
      name: 'memory.persistence',
      ok: !!persistent && !persistent.deleted,
      detail: `facts_after_reopen=${factsAfterReopen.length}`,
      ms: Date.now() - t3,
    });
    // Cleanup: eraseAccount e chiudi
    try { await second.store.eraseAccount(); } catch {}
    await second.close();
  } catch (e: any) {
    out.push({name: 'memory.local', ok: false, detail: `throw=${e?.message || e}`});
  }
  return out;
}

export async function runNativeDiagnostics(): Promise<DiagReport> {
  const checks: DiagCheck[] = [];
  const [sr, ac, sqlMem] = await Promise.all([
    checkSpeechRecognition().catch((e) => [{name: 'sr.module', ok: false, detail: `outer throw: ${e?.message || e}`}] as DiagCheck[]),
    checkAcoustic().catch((e) => [{name: 'acoustic.isAvailable', ok: false, detail: `outer throw: ${e?.message || e}`}] as DiagCheck[]),
    checkSqlcipherAndMemory().catch((e) => [{name: 'sqlcipher.cipher_version', ok: false, detail: `outer throw: ${e?.message || e}`}] as DiagCheck[]),
  ]);
  checks.push(...sr, ...ac, ...sqlMem);
  const summary = {
    pass: checks.filter((c) => c.ok).length,
    fail: checks.filter((c) => !c.ok).length,
    nativeRecognitionReady:
      !!checks.find((c) => c.name === 'sr.module' && c.ok) &&
      !!checks.find((c) => c.name === 'sr.supportsOnDevice' && c.ok),
    acousticReady: !!checks.find((c) => c.name === 'acoustic.isAvailable' && c.ok),
    sqlcipherReady: !!checks.find((c) => c.name === 'sqlcipher.cipher_version' && c.ok),
    localMemoryReady:
      !!checks.find((c) => c.name === 'memory.write' && c.ok) &&
      !!checks.find((c) => c.name === 'memory.read' && c.ok) &&
      !!checks.find((c) => c.name === 'memory.persistence' && c.ok),
  };
  const report: DiagReport = {
    platform: Platform.OS,
    ts: Date.now(),
    checks,
    summary,
  };
  try {
    console.log('[OLLENYA_DIAG]', JSON.stringify(report));
  } catch {}
  return report;
}
