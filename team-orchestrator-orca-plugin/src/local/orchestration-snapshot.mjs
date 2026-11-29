import {realpath} from 'node:fs/promises';
import {join,relative,isAbsolute,sep} from 'node:path';

// Keep evidence from a single read transaction on a supported host schema.
// Readers supply their existing public refusal wording and validate their own facts.
export async function withOrchestrationSnapshot(userData,{pathError,schemaError,version},read){
 let db;
 try{
  const root=await realpath(userData),file=await realpath(join(root,'orchestration.db')),rel=relative(root,file);
  if(rel==='..'||rel.startsWith(`..${sep}`)||isAbsolute(rel))throw Error(pathError);
  const {DatabaseSync}=await import('node:sqlite');
  db=new DatabaseSync(file,{readOnly:true});db.exec('BEGIN');
  const observed=db.prepare('PRAGMA user_version').get().user_version;
  if(!(version===undefined?[43,52]:[version]).includes(observed))throw Error(schemaError);
  return await read(db);
 }finally{if(db){try{db.exec('ROLLBACK');}catch{}db.close();}}
}
