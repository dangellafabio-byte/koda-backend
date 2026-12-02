import {applyChange, Fact, Change} from './memoryCore';
import {planFreshRestore, readBackupFull, BackupCrypto} from './memoryBackup';
import {planImport, ImportCandidate} from './memoryMigration';
import {detectTopics} from '../../src/deviceIntelligence/topics';

/** Adapter must use an encrypted, account-scoped database. */
export interface MemoryDatabase {
  execAsync(sql: string): Promise<void>;
  getAllAsync<T>(sql: string, ...args: (string|number)[]): Promise<T[]>;
  runAsync(sql: string, ...args: (string|number)[]): Promise<unknown>;
  withExclusiveTransactionAsync(task: (tx: MemoryDatabase)=>Promise<void>): Promise<void>;
}

type Row = {key: string; value: string; revision: number; deleted: number};
export type HistoryTurn = {ts: number; role: 'user' | 'assistant'; mode: string; text: string};
export type FactEvent = {key: string; value: string; ts: number; deleted: number};

export class MemoryStore {
  constructor(private db: MemoryDatabase, private account: string) {
    if (!account.trim()) throw Error('Account required');
  }

  async init() {
    await this.db.execAsync('CREATE TABLE IF NOT EXISTS local_facts (account TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL, deleted INTEGER NOT NULL, PRIMARY KEY(account,key))');
    await this.db.execAsync('CREATE TABLE IF NOT EXISTS local_memory_restore_block (account TEXT PRIMARY KEY NOT NULL)');
    // Cronologia integrale delle conversazioni: tabella separata dai fatti
    // strutturati (local_facts). Stesso database cifrato SQLCipher.
    await this.db.execAsync('CREATE TABLE IF NOT EXISTS local_turns (id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, ts INTEGER NOT NULL, role TEXT NOT NULL, mode TEXT NOT NULL, text TEXT NOT NULL)');
    await this.db.execAsync('CREATE INDEX IF NOT EXISTS local_turns_account_ts ON local_turns(account, ts)');
    // RC17 — indice per argomento di TUTTO l'archivio (anni di conversazioni
    // ritrovabili senza scansione integrale) + storia dei ricordi (stato
    // precedente/attuale con data). Stesso database cifrato.
    await this.db.execAsync('CREATE TABLE IF NOT EXISTS local_turn_topics (account TEXT NOT NULL, turn_id INTEGER NOT NULL, ts INTEGER NOT NULL, topic TEXT NOT NULL, PRIMARY KEY(account, turn_id, topic))');
    await this.db.execAsync('CREATE INDEX IF NOT EXISTS local_turn_topics_idx ON local_turn_topics(account, topic, ts)');
    await this.db.execAsync('CREATE TABLE IF NOT EXISTS local_index_meta (account TEXT PRIMARY KEY NOT NULL, last_turn_id INTEGER NOT NULL)');
    await this.db.execAsync('CREATE TABLE IF NOT EXISTS local_fact_history (id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, ts INTEGER NOT NULL, deleted INTEGER NOT NULL)');
    await this.db.execAsync('CREATE INDEX IF NOT EXISTS local_fact_history_idx ON local_fact_history(account, key, ts)');
    // RC18 — vettori semantici (int8, 384 dim) calcolati SUL TELEFONO.
    await this.db.execAsync('CREATE TABLE IF NOT EXISTS local_embeddings (account TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, ts INTEGER NOT NULL, vec BLOB NOT NULL, PRIMARY KEY(account, kind, ref))');
  }

  /** Frasi utente (affidabili) non ancora vettorizzate, dalle più recenti. */
  async turnsWithoutEmbedding(limit: number): Promise<{id: number; ts: number; text: string}[]> {
    return this.db.getAllAsync("SELECT t.id,t.ts,t.text FROM local_turns t LEFT JOIN local_embeddings e ON e.account=t.account AND e.kind='turn' AND e.ref=CAST(t.id AS TEXT) WHERE t.account=? AND t.role='user' AND t.mode NOT LIKE '%:incerto' AND e.ref IS NULL ORDER BY t.id DESC LIMIT ?", this.account, limit);
  }

  async putEmbedding(kind: 'turn' | 'fact', ref: string, ts: number, vec: Uint8Array): Promise<void> {
    await this.db.runAsync('INSERT OR REPLACE INTO local_embeddings(account,kind,ref,ts,vec) VALUES(?,?,?,?,?)', this.account, kind, ref, ts, vec as any);
  }

  async allEmbeddings(): Promise<{kind: string; ref: string; ts: number; vec: Uint8Array}[]> {
    return this.db.getAllAsync('SELECT kind,ref,ts,vec FROM local_embeddings WHERE account=?', this.account);
  }

  async turnsByIds(ids: number[]): Promise<(HistoryTurn & {id: number})[]> {
    if (!ids.length) return [];
    return this.db.getAllAsync(`SELECT id,ts,role,mode,text FROM local_turns WHERE account=? AND id IN (${ids.map(() => '?').join(',')})`, this.account, ...ids);
  }

  /** Indicizza per argomento le frasi utente non ancora indicizzate (incrementale). */
  async indexPending(limit = 300): Promise<number> {
    const meta = await this.db.getAllAsync<{last_turn_id: number}>('SELECT last_turn_id FROM local_index_meta WHERE account=?', this.account);
    const last = meta[0]?.last_turn_id ?? 0;
    const rows = await this.db.getAllAsync<{id: number; ts: number; text: string; role: string; mode: string}>('SELECT id,ts,text,role,mode FROM local_turns WHERE account=? AND id>? ORDER BY id ASC LIMIT ?', this.account, last, limit);
    if (!rows.length) return 0;
    await this.db.withExclusiveTransactionAsync(async tx => {
      for (const r of rows) {
        if (r.role !== 'user' || String(r.mode || '').includes(':incerto')) continue;
        for (const t of detectTopics(r.text)) await tx.runAsync('INSERT OR IGNORE INTO local_turn_topics(account,turn_id,ts,topic) VALUES(?,?,?,?)', this.account, r.id, r.ts, t);
      }
      await tx.runAsync('INSERT INTO local_index_meta(account,last_turn_id) VALUES(?,?) ON CONFLICT(account) DO UPDATE SET last_turn_id=excluded.last_turn_id', this.account, rows[rows.length - 1].id);
    });
    return rows.length;
  }

  /** Frasi dell'utente su un argomento, dalla più recente (o dalla più vecchia). */
  async userTurnsByTopic(topic: string, limit: number, oldestFirst = false, beforeTs = Number.MAX_SAFE_INTEGER): Promise<HistoryTurn[]> {
    return this.db.getAllAsync<HistoryTurn>(
      `SELECT t.ts,t.role,t.mode,t.text FROM local_turn_topics x JOIN local_turns t ON t.id=x.turn_id WHERE x.account=? AND x.topic=? AND x.ts<? ORDER BY x.ts ${oldestFirst ? 'ASC' : 'DESC'} LIMIT ?`,
      this.account, topic, beforeTs, limit);
  }

  /** Numero di frasi per argomento (per il profilo complessivo). */
  async topicCounts(): Promise<{topic: string; n: number; first: number; last: number}[]> {
    return this.db.getAllAsync('SELECT topic, COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM local_turn_topics WHERE account=? GROUP BY topic ORDER BY n DESC', this.account);
  }

  /** Storia delle modifiche dei ricordi strutturati (data + valore). */
  async factHistory(): Promise<FactEvent[]> {
    return this.db.getAllAsync<FactEvent>('SELECT key,value,ts,deleted FROM local_fact_history WHERE account=? ORDER BY ts ASC, id ASC', this.account);
  }

  async countTurns(): Promise<number> {
    const r = await this.db.getAllAsync<{n: number}>('SELECT COUNT(*) AS n FROM local_turns WHERE account=?', this.account);
    return r[0]?.n ?? 0;
  }

  /** Salva i turni di un dialogo (utente + Ollenya). Ritorna i byte scritti. */
  async appendTurns(turns: readonly HistoryTurn[]): Promise<number> {
    const clean = turns.map(t => ({...t, text: t.text.trim().slice(0, 4000)})).filter(t => t.text);
    if (!clean.length) return 0;
    let bytes = 0;
    await this.db.withExclusiveTransactionAsync(async tx => {
      await this.requireActiveAccount(tx);
      for (const t of clean) {
        await tx.runAsync('INSERT INTO local_turns(account,ts,role,mode,text) VALUES(?,?,?,?,?)', this.account, t.ts, t.role, t.mode, t.text);
        bytes += t.text.length;
      }
    });
    return bytes;
  }

  /** Ultimi `limit` turni in ordine cronologico. */
  async recentTurns(limit: number): Promise<HistoryTurn[]> {
    const rows = await this.db.getAllAsync<HistoryTurn>('SELECT ts,role,mode,text FROM local_turns WHERE account=? ORDER BY ts DESC, id DESC LIMIT ?', this.account, limit);
    return rows.reverse();
  }

  /** Turni dell'utente più vecchi di `beforeTs` (per il recupero di lungo periodo). */
  async pastUserTurns(beforeTs: number, scanLimit: number): Promise<HistoryTurn[]> {
    return this.db.getAllAsync<HistoryTurn>("SELECT ts,role,mode,text FROM local_turns WHERE account=? AND role='user' AND ts<? ORDER BY ts DESC LIMIT ?", this.account, beforeTs, scanLimit);
  }

  list(): Promise<Fact[]> {
    return this.readFacts(this.db);
  }

  async change(change: Change): Promise<void> {
    await this.applyApprovedChanges([change]);
  }

  /** A stale revision or any invalid change rolls back the entire batch. */
  async applyApprovedChanges(changes: readonly Change[]): Promise<void> {
    const snapshot = changes.map(change => ({...change}));
    await this.db.withExclusiveTransactionAsync(async tx => {
      await this.requireActiveAccount(tx);
      for (const change of snapshot) {
        const facts = await this.readFacts(tx, change.key);
        const old = facts[0];
        const [next] = applyChange(facts, change);
        await this.writeFact(tx, next);
        if (old && !old.deleted && old.value !== next.value) {
          // Ricordo nato prima di RC17 (senza storia): conserva il valore
          // precedente come "prima" (data reale non nota).
          const h = await tx.getAllAsync('SELECT 1 FROM local_fact_history WHERE account=? AND key=? LIMIT 1', this.account, old.key);
          if (!h.length) await tx.runAsync('INSERT INTO local_fact_history(account,key,value,ts,deleted) VALUES(?,?,?,?,?)', this.account, old.key, old.value, Date.now() - 1, 0);
        }
        if (!old || old.value !== next.value || old.deleted !== next.deleted) {
          await tx.runAsync('INSERT INTO local_fact_history(account,key,value,ts,deleted) VALUES(?,?,?,?,?)', this.account, next.key, next.value, Date.now(), Number(next.deleted));
        }
      }
    });
  }

  async importApproved(candidates: readonly ImportCandidate[]): Promise<number> {
    const snapshot = candidates.map(candidate => ({...candidate}));
    let imported = 0;
    await this.db.withExclusiveTransactionAsync(async tx => {
      await this.requireActiveAccount(tx);
      const planned = planImport(await this.readFacts(tx), snapshot);
      for (const change of planned) {
        const [fact] = applyChange([], change);
        await this.writeFact(tx, fact);
      }
      imported = planned.length;
    });
    return imported;
  }

  async restoreFreshBackup(ciphertext: string, crypto: BackupCrypto): Promise<void> {
    const backup = await readBackupFull(this.account, ciphertext, crypto);
    await this.db.withExclusiveTransactionAsync(async tx => {
      await this.requireActiveAccount(tx);
      const existingTurns = await tx.getAllAsync<{n: number}>('SELECT COUNT(*) AS n FROM local_turns WHERE account=?', this.account);
      if (backup.turns.length && (existingTurns[0]?.n ?? 0) > 0) throw Error('Existing memory: restore blocked');
      const facts = planFreshRestore(await this.readFacts(tx), backup.facts);
      for (const fact of facts) await this.writeFact(tx, fact);
      for (const t of backup.turns) {
        await tx.runAsync('INSERT INTO local_turns(account,ts,role,mode,text) VALUES(?,?,?,?,?)', this.account, t.ts, t.role, t.mode, t.text);
      }
    });
  }

  /** Archivio integrale per il backup cifrato esportato dall'utente. */
  async allTurns(): Promise<HistoryTurn[]> {
    return this.db.getAllAsync<HistoryTurn>('SELECT ts,role,mode,text FROM local_turns WHERE account=? ORDER BY ts ASC, id ASC', this.account);
  }

  /** The local marker blocks replay of old snapshots after an account erase. */
  async eraseAccount(): Promise<void> {
    await this.db.withExclusiveTransactionAsync(async tx => {
      await tx.runAsync('DELETE FROM local_facts WHERE account=?', this.account);
      await tx.runAsync('DELETE FROM local_turns WHERE account=?', this.account);
      await tx.runAsync('DELETE FROM local_turn_topics WHERE account=?', this.account);
      await tx.runAsync('DELETE FROM local_index_meta WHERE account=?', this.account);
      await tx.runAsync('DELETE FROM local_fact_history WHERE account=?', this.account);
      await tx.runAsync('DELETE FROM local_embeddings WHERE account=?', this.account);
      await tx.runAsync('INSERT OR IGNORE INTO local_memory_restore_block(account) VALUES(?)', this.account);
    });
  }

  private async requireActiveAccount(db: MemoryDatabase): Promise<void> {
    const rows = await db.getAllAsync('SELECT 1 FROM local_memory_restore_block WHERE account=?', this.account);
    if (rows.length) throw Error('Account memory erased');
  }

  private async readFacts(db: MemoryDatabase, key?: string): Promise<Fact[]> {
    const sql = 'SELECT key,value,revision,deleted FROM local_facts WHERE account=?';
    const rows = key === undefined
      ? await db.getAllAsync<Row>(sql, this.account)
      : await db.getAllAsync<Row>(sql + ' AND key=?', this.account, key);
    return rows.map(row => ({...row, deleted: Boolean(row.deleted)}));
  }

  private async writeFact(db: MemoryDatabase, fact: Fact): Promise<void> {
    await db.runAsync(
      'INSERT INTO local_facts(account,key,value,revision,deleted) VALUES(?,?,?,?,?) ON CONFLICT(account,key) DO UPDATE SET value=excluded.value,revision=excluded.revision,deleted=excluded.deleted',
      this.account, fact.key, fact.value, fact.revision, Number(fact.deleted),
    );
  }
}
