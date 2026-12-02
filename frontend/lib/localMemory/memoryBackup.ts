import {Fact} from './memoryCore';
// Native adapter must implement authenticated encryption, e.g. AES-256-GCM,
// fresh nonce per seal, and a recoverable key kept separately from ciphertext.
export interface BackupCrypto {
 seal(plaintext:string, associatedData:string):Promise<string>;
 open(ciphertext:string, associatedData:string):Promise<string>;
}
const MAX=64*1024*1024;
function aad(account:string){if(!account.trim())throw Error('Account required');return JSON.stringify(['ollenya-memory',1,account]);}
function validate(input:unknown):Fact[]{
 if(!Array.isArray(input)||input.length>100000)throw Error('Invalid facts');
 const seen=new Set<string>();
 return input.map(f=>{if(!f||typeof f.key!=='string'||!/^[a-z0-9][a-z0-9._:-]{0,127}$/.test(f.key)||seen.has(f.key)||typeof f.value!=='string'||f.value.length>4000||!Number.isSafeInteger(f.revision)||f.revision<1||typeof f.deleted!=='boolean'||(f.deleted?f.value!=='':!f.value.trim()))throw Error('Invalid fact');seen.add(f.key);return {key:f.key,value:f.value,revision:f.revision,deleted:f.deleted};});
}
export type BackupTurn={ts:number;role:'user'|'assistant';mode:string;text:string};
function validateTurns(input:unknown):BackupTurn[]{
 if(input===undefined)return [];
 if(!Array.isArray(input)||input.length>2000000)throw Error('Invalid turns');
 return input.map(t=>{if(!t||!Number.isSafeInteger(t.ts)||(t.role!=='user'&&t.role!=='assistant')||typeof t.mode!=='string'||typeof t.text!=='string'||!t.text.trim()||t.text.length>4000)throw Error('Invalid turn');return {ts:t.ts,role:t.role,mode:t.mode.slice(0,20),text:t.text};});
}
/** RC17 — versione 2: ricordi strutturati + archivio integrale delle conversazioni. */
export async function createBackup(account:string,facts:readonly Fact[],crypto:BackupCrypto,turns?:readonly BackupTurn[]):Promise<string>{
 const context=aad(account);const payload=JSON.stringify(turns?{version:2,facts:validate(facts),turns:validateTurns(turns)}:{version:1,facts:validate(facts)});if(payload.length>MAX)throw Error('Backup too large');return crypto.seal(payload,context);
}
export async function readBackupFull(account:string,ciphertext:string,crypto:BackupCrypto):Promise<{facts:Fact[];turns:BackupTurn[]}>{
 if(!ciphertext||ciphertext.length>MAX*8)throw Error('Invalid backup size');const raw=await crypto.open(ciphertext,aad(account));if(raw.length>MAX)throw Error('Backup too large');const data=JSON.parse(raw);if(data?.version!==1&&data?.version!==2)throw Error('Unsupported version');return {facts:validate(data.facts),turns:data.version===2?validateTurns(data.turns):[]};
}
export async function readBackup(account:string,ciphertext:string,crypto:BackupCrypto):Promise<Fact[]>{
 return (await readBackupFull(account,ciphertext,crypto)).facts;
}
// Restore only into a verified fresh account store. Never merge over existing state.
export function planFreshRestore(local:readonly Fact[],backup:readonly Fact[]):Fact[]{if(local.length)throw Error('Existing memory: restore blocked');return validate(backup);}
