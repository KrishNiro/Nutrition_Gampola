import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import dotenv from 'dotenv';
import pg from 'pg';

// This helper creates a private, loopback-only demonstration cluster. It never
// connects to or changes the machine's default PostgreSQL service.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
process.chdir(root);
const local=path.join(root,'.local');await fs.mkdir(local,{recursive:true});
const exists=async p=>{try{await fs.access(p);return true;}catch{return false;}};
const envPath=path.join(root,'.env');
if(!await exists(envPath)) {
  const pw=crypto.randomBytes(24).toString('hex');
  await fs.writeFile(envPath,`DATABASE_URL=postgresql://nutrition_local:${pw}@127.0.0.1:55432/nutrition_demo\nSESSION_SECRET=${crypto.randomBytes(32).toString('hex')}\nPORT=3100\nHOST=127.0.0.1\nAPP_URL=http://127.0.0.1:3100\nNODE_ENV=development\nDEMO_MODE=true\n`);
}
dotenv.config({path:envPath,quiet:true});
if(process.env.NODE_ENV==='production')throw new Error('local-start is only for the isolated demonstration. Use the normal setup instructions and npm start for your real database.');
const url=new URL(process.env.DATABASE_URL);
if(!['127.0.0.1','localhost'].includes(url.hostname))throw new Error('The demonstration startup helper only allows a loopback database host.');
const dbPath=process.env.LOCAL_PG_DATA||path.join(local,'postgres');
let bin=process.env.POSTGRES_BIN;
if(!bin&&process.platform==='win32')for(const v of ['18','17','16','15']){const candidate=`C:\\Program Files\\PostgreSQL\\${v}\\bin`;if(await exists(path.join(candidate,'postgres.exe'))){bin=candidate;break;}}
const exe=name=>bin?path.join(bin,name+(process.platform==='win32'?'.exe':'')):name;
const adminUrl=new URL(url);adminUrl.pathname='/postgres';
async function connect(){const c=new pg.Client({connectionString:adminUrl.href,connectionTimeoutMillis:1500});try{await c.connect();return c;}catch(e){await c.end().catch(()=>{});throw e;}}
let connection;
try{connection=await connect();}catch(e){
  if(!['ECONNREFUSED','ETIMEDOUT','ECONNRESET'].includes(e.code))throw new Error('Cannot authenticate to the configured local cluster. Check .env; no existing database has been changed.');
  if(!await exists(path.join(dbPath,'PG_VERSION'))) {
    const pwFile=path.join(local,'bootstrap-password.txt');await fs.writeFile(pwFile,decodeURIComponent(url.password));
    const result=spawnSync(exe('initdb'),['-D',dbPath,'-U',decodeURIComponent(url.username),'--auth-host=scram-sha-256','--auth-local=scram-sha-256',`--pwfile=${pwFile}`,'--encoding=UTF8','--locale=C'],{stdio:'inherit',windowsHide:true});
    await fs.rm(pwFile,{force:true});if(result.status!==0)throw new Error('PostgreSQL initialization failed. Install PostgreSQL 16+ or set POSTGRES_BIN to its bin directory.');
  }
  const log=await fs.open(path.join(local,'postgres.log'),'a');
  const child=spawn(exe('postgres'),['-D',dbPath,'-h','127.0.0.1','-p',url.port||'55432'],{detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});
  child.on('error',error=>console.error('Database startup:',error.message));child.unref();await log.close();
  for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,250));try{connection=await connect();break;}catch{}}
  if(!connection)throw new Error('Local PostgreSQL did not start. Review .local/postgres.log.');
}
const database=decodeURIComponent(url.pathname.slice(1));
if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(database))throw new Error('The local database name contains unsupported characters.');
const found=await connection.query('select 1 from pg_database where datname=$1',[database]);
if(!found.rows.length)await connection.query(`CREATE DATABASE "${database}"`);
await connection.end();
const run=script=>{const result=spawnSync(process.execPath,[script],{cwd:root,env:process.env,stdio:'inherit',windowsHide:true});if(result.status!==0)throw new Error(`${script} failed.`);};
run('scripts/setup-db.js');
const check=new pg.Client({connectionString:process.env.DATABASE_URL});await check.connect();const count=await check.query('select count(*) as count from users');await check.end();
if(Number(count.rows[0].count)===0 && process.env.DEMO_MODE==='true')run('scripts/seed.js');
if(process.env.DEMO_MODE==='true')console.log('Demonstration sign-in: admin / AdminDemo!2026');
console.log('Open '+(process.env.APP_URL||'http://127.0.0.1:3100')+'. Press Ctrl+C to stop the web app.');
await import('../src/server.js');
