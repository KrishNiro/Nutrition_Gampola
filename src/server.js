import {app,pool} from './app.js';
const port=Number(process.env.PORT||3100);
const host=process.env.HOST||'127.0.0.1';
const server=app.listen(port,host,()=>console.log(`NUTRITION ZEO – Gampola is running at http://${host}:${port}`));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(async()=>{await pool.end();process.exit(0);}));
