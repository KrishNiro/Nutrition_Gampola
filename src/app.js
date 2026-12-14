import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import sharp from 'sharp';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {and,eq,desc,inArray,sql,isNull,gt} from 'drizzle-orm';
import {db,pool} from './db/index.js';
import {users,schools,reports,reportRevisions,auditLog,passwordResets} from './db/schema.js';
import {KINDS,LABELS,can,filtersFrom,defaults,localDate,InputError,text,integer,password,validateReport,periodMatches,computeSummary} from './domain.js';
import {buildReportPdf} from './pdf.js';
import {buildReportCsv} from './csv.js';
import {supplierFields} from './supplier-fields.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const PgStore=connectPgSimple(session);
const production=process.env.NODE_ENV==='production';
const demo=process.env.DEMO_MODE==='true';
if(!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length<32 || /REPLACE_WITH|CHANGE_ME/i.test(process.env.SESSION_SECRET))throw new Error('SESSION_SECRET must contain at least 32 random characters.');
if(production && demo)throw new Error('DEMO_MODE must be disabled in production.');
if(production && !/^https:\/\//.test(process.env.APP_URL??''))throw new Error('Set APP_URL to the production HTTPS address.');
export const app=express();
app.disable('x-powered-by');
if(process.env.TRUST_PROXY==='1')app.set('trust proxy',1);
app.set('view engine','ejs');app.set('views',path.join(root,'views'));
app.use(helmet({referrerPolicy:{policy:'same-origin'},contentSecurityPolicy:{directives:{'script-src':["'self'"],'style-src':["'self'","'unsafe-inline'"],'img-src':["'self'",'data:'],'form-action':["'self'"],'connect-src':["'self'"],'upgrade-insecure-requests':production?[]:null}},strictTransportSecurity:production?undefined:false}));
app.use(express.static(path.join(root,'public'),{maxAge:production?'1d':0,index:false}));
app.get('/vendor/htmx.min.js',(_req,res)=>res.sendFile(path.join(root,'node_modules/htmx.org/dist/htmx.min.js')));
app.get('/health',async(_req,res)=>{try{await db.execute(sql`select 1`);res.json({status:'ok'});}catch{res.status(503).json({status:'unavailable'});}});
app.use(express.urlencoded({extended:true,limit:'2mb',parameterLimit:20000,depth:8}));
app.use(session({name:'nutrition.sid',store:new PgStore({pool,tableName:'session',createTableIfMissing:true,pruneSessionInterval:900}),secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'lax',secure:production,maxAge:8*60*60*1000}}));
function verifyCsrf(req,res,next){
  const supplied=req.body?._csrf||req.get('X-CSRF-Token');const actual=req.session.csrfToken;
  if(typeof supplied!=='string'||Buffer.byteLength(supplied)!==actual.length||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(actual)))return res.status(403).send('Your form expired. Reload the page and try again.');
  if(req.get('Origin')) {try {if(new URL(req.get('Origin')).host!==req.get('host'))return res.status(403).send('This request origin is not allowed.');}catch{return res.status(403).send('Invalid request origin.');}}
  next();
}
const isMonitoringUpload=req=>req.method==='POST'&&/^\/reports\/monitoring\/?$/i.test(req.path)&&req.is('multipart/form-data');
app.use((req,res,next)=>{
  res.set('Cache-Control','no-store');
  req.session.csrfToken??=crypto.randomBytes(32).toString('hex');
  if(['POST','PUT','PATCH','DELETE'].includes(req.method)&&!isMonitoringUpload(req))return verifyCsrf(req,res,next);
  next();
});
app.use(async(req,res,next)=>{
  if(req.session.userId) {
    const [u]=await db.select().from(users).where(and(eq(users.id,req.session.userId),eq(users.active,true)));
    if(u)req.user=u;else delete req.session.userId;
  }
  res.locals={...res.locals,user:req.user??null,csrfToken:req.session.csrfToken,demo,error:null,success:null,formData:{},resetLink:null,filters:defaults(),can:k=>can(req.user,k),fmt:n=>n===null||n===undefined?'—':new Intl.NumberFormat('en-LK').format(n),money:n=>n===null||n===undefined?'—':new Intl.NumberFormat('en-LK',{minimumFractionDigits:2,maximumFractionDigits:2}).format(n),label:k=>LABELS[k]??k,date:s=>s?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Colombo',year:'numeric',month:'short',day:'numeric'}).format(new Date(s)):'—'};
  next();
});
const loginLimiter=rateLimit({windowMs:15*60*1000,limit:process.env.NODE_ENV==='test'?500:20,standardHeaders:'draft-8',legacyHeaders:false,message:'Too many sign-in attempts. Please try again in 15 minutes.'});
const resetLimiter=rateLimit({windowMs:15*60*1000,limit:20,standardHeaders:'draft-8',legacyHeaders:false});
function flash(req,kind,message){req.session.flash={kind,message};}
function redirect(req,res,to){res.set('HX-Redirect',to);res.redirect(303,to);}
async function audit(actorId,action,entityType,entityId,detail={},tx=db){await tx.insert(auditLog).values({actorId,action,entityType,entityId,detail});}
const regenerate=req=>new Promise((resolve,reject)=>req.session.regenerate(e=>e?reject(e):resolve()));
const saveSession=req=>new Promise((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
function requireLogin(req,res,next){if(!req.user){res.set('HX-Redirect','/login');return res.redirect('/login');}next();}
function admin(req,_res,next){if(req.user.role!=='admin')throw new InputError('Administrator access is required.',403);next();}
function assertKind(user,kind){if(!can(user,kind))throw new InputError('You do not have access to this report.',403);}
function assertRecord(user,r){if(!r)throw new InputError('Report not found.',404);assertKind(user,r.kind);if(user.role==='officer'&&r.authorId!==user.id)throw new InputError('Report not found.',404);if(['teacher','nutrition','finance'].includes(user.role)&&r.schoolId!==user.schoolId)throw new InputError('Report not found.',404);}
async function allowedSchools(user) {const condition=['teacher','nutrition','finance'].includes(user.role)?and(eq(schools.active,true),eq(schools.id,user.schoolId??-1)):eq(schools.active,true);return db.select().from(schools).where(condition).orderBy(schools.name);}
async function accessibleReports(user){
  const conditions=[];if(user.role!=='admin')conditions.push(inArray(reports.kind,KINDS.filter(k=>can(user,k))));
  if(user.role==='officer')conditions.push(eq(reports.authorId,user.id));
  if(['teacher','nutrition','finance'].includes(user.role))conditions.push(eq(reports.schoolId,user.schoolId??-1));
  const rows=await db.select({report:reports,schoolName:schools.name,schoolCensus:schools.census,authorName:users.displayName,submittedVersion:sql`(select max(v.version) from report_revisions v where v.report_id = ${reports.id} and v.status = 'submitted')`}).from(reports).innerJoin(schools,eq(reports.schoolId,schools.id)).innerJoin(users,eq(reports.authorId,users.id)).where(conditions.length?and(...conditions):undefined).orderBy(desc(reports.updatedAt));
  return rows.map(({report,...other})=>({...report,...other}));
}
async function context(req) {
  const f=filtersFrom(req.query);const [ss,rs]=await Promise.all([allowedSchools(req.user),accessibleReports(req.user)]);
  if(['teacher','nutrition','finance'].includes(req.user.role))f.schoolId=String(req.user.schoolId??'');
  if(f.schoolId && Number(f.schoolId)!==req.user.schoolId && !ss.some(s=>s.id===Number(f.schoolId)))throw new InputError('The selected school is not available to this account.',403);
  const summary=computeSummary(rs,ss,req.user,f);
  const coverage=KINDS.filter(k=>k!=='suppliers'&&can(req.user,k)).map(kind=>({kind,label:LABELS[kind],count:new Set(rs.filter(r=>r.kind===kind&&r.submittedData&&periodMatches(r,f)).map(r=>r.schoolId)).size,total:summary.expectedSchools}));
  const dashboard={coverage,pending:coverage.filter(x=>x.total>x.count).map(x=>({label:`${x.label} reports`,count:x.total-x.count,href:`/${x.kind}`})),activity:rs.slice(0,5).map(r=>({title:LABELS[r.kind],detail:`${r.schoolName} · ${r.period}`,date:r.updatedAt,status:r.status}))};
  return {filters:f,schools:ss,allRecords:rs,summary,dashboard};
}
async function renderPage(req,res,page,extra={}) {
  const ctx=await context(req);const message=req.session.flash;delete req.session.flash;
  let selected=null;
  if(KINDS.includes(page)&&req.query.id){selected=ctx.allRecords.find(r=>r.id===Number(req.query.id));assertRecord(req.user,selected);if(selected.kind!==page)throw new InputError('Report not found.',404);}
  let us=[],schoolRegister=[];
  if(page==='admin')us=await db.select({id:users.id,username:users.username,displayName:users.displayName,role:users.role,schoolId:users.schoolId,active:users.active,mustChangePassword:users.mustChangePassword}).from(users).orderBy(users.displayName);
  if(page==='admin')schoolRegister=await db.select().from(schools).orderBy(schools.name);
  const rr=KINDS.includes(page)?ctx.allRecords.filter(r=>r.kind===page&&periodMatches(r,ctx.filters)):ctx.allRecords;
  const nonce=crypto.randomBytes(24).toString('hex');
  const reportFormToken=nonce+'.'+crypto.createHmac('sha256',process.env.SESSION_SECRET).update(req.user.id+':'+nonce).digest('hex');
  const resetLink=req.session.resetLink??null;delete req.session.resetLink;
  res.render('page',{page,...ctx,records:rr,users:us,schoolRegister,selected,reportFormToken,error:message?.kind==='error'?message.message:null,success:message?.kind==='success'?message.message:null,formData:{},resetLink,supplierFields,...extra});
}
app.get('/login',(req,res)=>{if(req.user)return res.redirect('/');const m=req.session.flash;delete req.session.flash;res.render('login',{success:m?.kind==='success'?m.message:null});});
app.post('/login',loginLimiter,async(req,res)=>{
  const username=typeof req.body.username==='string'?req.body.username.trim().toLowerCase():'';
  const [u]=await db.select().from(users).where(and(eq(users.username,username),eq(users.active,true)));
  const supplied=typeof req.body.password==='string'?req.body.password:'';
  if(!u || !await bcrypt.compare(supplied,u.passwordHash))return res.status(401).render('login',{error:'The username or password is incorrect.',formData:{username}});
  await regenerate(req);req.session.userId=u.id;req.session.csrfToken=crypto.randomBytes(32).toString('hex');await saveSession(req);
  await audit(u.id,'login','user',u.id);redirect(req,res,u.mustChangePassword?'/account':'/');
});
app.post('/logout',(req,res)=>req.session.destroy(()=>{res.clearCookie('nutrition.sid');res.redirect('/login');}));
async function validReset(token){if(!/^[a-f0-9]{64}$/.test(token))return null;const [r]=await db.select().from(passwordResets).where(and(eq(passwordResets.tokenHash,digest(token)),isNull(passwordResets.usedAt),gt(passwordResets.expiresAt,new Date())));return r;}
app.get('/reset/:token',resetLimiter,async(req,res)=>{const r=await validReset(req.params.token);res.status(r?200:410).render('reset',{token:req.params.token,valid:!!r,error:r?null:'This reset link has expired or has already been used.'});});
app.post('/reset/:token',resetLimiter,async(req,res)=>{
  try{
    const r=await validReset(req.params.token);if(!r)throw new InputError('This reset link has expired or has already been used.',410);
    const p=password(req.body.newPassword);if(p!==req.body.confirmPassword)throw new InputError('The new passwords do not match.');const hash=await bcrypt.hash(p,12);
    await db.transaction(async tx=>{
      const changed=await tx.update(passwordResets).set({usedAt:new Date()}).where(and(eq(passwordResets.id,r.id),isNull(passwordResets.usedAt),gt(passwordResets.expiresAt,new Date()))).returning();
      if(!changed.length)throw new InputError('This reset link has already been used.',410);
      await tx.update(users).set({passwordHash:hash,mustChangePassword:false}).where(and(eq(users.id,r.userId),eq(users.active,true)));
      await tx.execute(sql`delete from session where sess->>'userId' = ${String(r.userId)}`);
      await audit(r.userId,'password_reset','user',r.userId,{},tx);
    });
    await regenerate(req);flash(req,'success','Password changed. You can sign in now.');redirect(req,res,'/login');
  }catch(e){if(e instanceof InputError)return res.status(e.status).render('reset',{token:req.params.token,valid:!!await validReset(req.params.token),error:e.message});throw e;}
});
app.use(requireLogin);
app.use((req,res,next)=>{if(req.user.mustChangePassword&&!['/account','/account/password','/logout'].includes(req.path))return res.redirect('/account');next();});
app.get('/',(req,res)=>renderPage(req,res,'dashboard'));
app.get('/summary',async(req,res)=>{const ctx=await context(req);res.render('partials/summary',ctx);});
for(const kind of KINDS)app.get(`/${kind}`,(req,res)=>{assertKind(req.user,kind);return renderPage(req,res,kind);});
app.get('/reports',(req,res)=>renderPage(req,res,'reports'));
app.get('/admin',admin,(req,res)=>renderPage(req,res,'admin'));
app.get('/account',(req,res)=>renderPage(req,res,'account'));

const uploadPhoto=multer({limits:{fileSize:5*1024*1024,files:1,fields:20,fieldSize:20000,parts:22}}).single('photo');
app.post('/reports/monitoring',(req,res,next)=>{
  if(!isMonitoringUpload(req))return next();
  assertKind(req.user,'monitoring');
  uploadPhoto(req,res,error=>{
    if(error)return next(new InputError('Upload one JPEG or PNG photo up to 5 MB.'));
    verifyCsrf(req,res,next);
  });
});
async function preparePhoto(file){
  if(!file)return null;
  try{
    const image=sharp(file.buffer,{limitInputPixels:40_000_000});
    const {format}=await image.metadata();
    if(!['jpeg','png'].includes(format))throw new Error('Unsupported format');
    return await image.rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).flatten({background:'#ffffff'}).jpeg({quality:82}).toBuffer();
  }catch{throw new InputError('Choose a valid JPEG or PNG photo.');}
}
async function saveMonitoringPhoto(tx,data,jpeg,previous,status){
  if(jpeg){
    const id=crypto.randomUUID();
    await tx.execute(sql`insert into monitoring_photos (id,jpeg) values (${id},${jpeg})`);
    data.photoId=id;
  }else if(previous?.photoId){
    data.photoId=previous.photoId;
  }
  if(!data.photoId&&status==='submitted')throw new InputError('Attach one photo before submitting the supervision report.');
}
async function readMonitoringPhoto(id){
  const {rows}=await db.execute(sql`select jpeg from monitoring_photos where id=${id}`);
  return rows[0]?.jpeg;
}
app.get('/reports/monitoring/:id/photo',async(req,res)=>{
  const id=integer(req.params.id,'Report ID',{min:1,max:2147483647});
  const [record]=await db.select().from(reports).where(and(eq(reports.id,id),eq(reports.kind,'monitoring')));
  assertRecord(req.user,record);
  const photoId=record.data.photoId;
  const photo=photoId&&await readMonitoringPhoto(photoId);
  if(!photo)throw new InputError('Photo not found.',404);
  res.type('jpg').send(photo);
});

app.post('/reports/:kind',async(req,res)=>{
  const kind=req.params.kind;assertKind(req.user,kind);
  try {
    const {schoolId,period,data}=validateReport(kind,req.body,req.user);
    if(req.user.role!=='admin'&&['teacher','nutrition','finance'].includes(req.user.role)&&req.user.schoolId!==schoolId)throw new InputError('This school is not assigned to your account.',403);
    if(!['draft','submit'].includes(req.body.action))throw new InputError('Choose Save draft or Submit.');
    const status=req.body.action==='submit'?'submitted':'draft';
    const jpeg=kind==='monitoring'?await preparePhoto(req.file):null;
    const now=new Date();let saved;
    await db.transaction(async tx=>{
      const [school]=await tx.select({id:schools.id}).from(schools).where(and(eq(schools.id,schoolId),eq(schools.active,true))).for('share');
      if(!school)throw new InputError('This school is no longer available for reporting.',403);
      if(req.body.id) {
        const id=integer(req.body.id,'Report ID',{min:1,max:2147483647});
        const [current]=await tx.select().from(reports).where(eq(reports.id,id)).for('update');assertRecord(req.user,current);
        if(current.kind!==kind ||current.schoolId!==schoolId||current.period!==period)throw new InputError('The report school, type and reporting period cannot be changed.');
        if(['submitted','edit_requested'].includes(current.status))throw new InputError('This report is locked. Request administrator permission to edit.',409);
        if(integer(req.body.version,'Report version',{min:1})!==current.version)throw new InputError('This report changed in another window. Reload it before saving.',409);
        if(kind==='monitoring'){
          data.officerName=current.data.officerName;
          await saveMonitoringPhoto(tx,data,jpeg,current.data,status);
        }
        const version=current.version+1;
        [saved]=await tx.update(reports).set({data,status,version,updatedAt:now,editReason:null,...(status==='submitted'?{submittedData:data,submittedAt:now}:{})}).where(eq(reports.id,id)).returning();
      }else{
        const formToken=String(req.body.formToken??'');const [nonce,signature]=formToken.split('.');
        if(!/^[a-f0-9]{48}$/.test(nonce??'')||!/^[a-f0-9]{64}$/.test(signature??'')||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(crypto.createHmac('sha256',process.env.SESSION_SECRET).update(req.user.id+':'+nonce).digest('hex'))))throw new InputError('This form has expired. Reload the page before creating a report.',409);
        const recordKey=['monitoring','suppliers'].includes(kind)?`${kind}:${req.user.id}:${nonce}`:`${kind}:${schoolId}:${period}`;
        if(kind==='monitoring')await saveMonitoringPhoto(tx,data,jpeg,null,status);
        [saved]=await tx.insert(reports).values({kind,schoolId,authorId:req.user.id,period,recordKey,data,status,submittedData:status==='submitted'?data:null,submittedAt:status==='submitted'?now:null}).returning();
      }
      await tx.insert(reportRevisions).values({reportId:saved.id,version:saved.version,data:saved.data,status:saved.status,actorId:req.user.id});
      await audit(req.user.id,status==='submitted'?'report_submit':'report_draft','report',saved.id,{kind,version:saved.version},tx);
    });
    flash(req,'success',status==='submitted'?'Submitted successfully.':'Draft saved.');res.set('HX-Trigger','reportChanged');
    const params=new URLSearchParams({id:String(saved.id),year:saved.period.slice(0,4),month:/^20\d{2}-\d{2}$/.test(saved.period)?saved.period:saved.period.length===4?saved.period+defaults().month.slice(4):defaults().month,archive:saved.period.length===4?'1':'',term:String(data.term??defaults().term),checkpoint:data.checkpoint??'end',schoolId:String(schoolId)});
    redirect(req,res,`/${kind}?${params}`);
  }catch(e){
    if(e.code==='23505'||e.cause?.code==='23505')e=new InputError('A report already exists for this school and reporting period. Open the existing record to continue.',409);
    if(e instanceof InputError) {
      if(e.status===403||e.status===404)throw e;
      let selected=null;if(req.body.id){const [r]=await db.select().from(reports).where(eq(reports.id,Number(req.body.id)||-1));assertRecord(req.user,r);selected=r;}
      return renderPage(req,res.status(e.status),kind,{error:e.message,formData:req.body,selected});
    }throw e;
  }
});
app.post('/reports/:id/request-edit',async(req,res)=>{
  const id=integer(req.params.id,'Report ID',{min:1});const reason=text(req.body.reason,'Reason for editing',{min:5,max:1500});
  await db.transaction(async tx=>{const [r]=await tx.select().from(reports).where(eq(reports.id,id)).for('update');assertRecord(req.user,r);if(r.status!=='submitted')throw new InputError('Only submitted reports can request an edit.',409);
    const version=r.version+1;await tx.update(reports).set({status:'edit_requested',editReason:reason,version,updatedAt:new Date()}).where(eq(reports.id,id));await tx.insert(reportRevisions).values({reportId:id,version,data:r.data,status:'edit_requested',actorId:req.user.id});await audit(req.user.id,'edit_requested','report',id,{reason},tx);
  });flash(req,'success','Edit request sent to the administrator.');redirect(req,res,'/reports');
});
app.post('/reports/:id/delete',admin,async(req,res)=>{
  const id=integer(req.params.id,'Report ID',{min:1,max:2147483647});
  await db.transaction(async tx=>{
    const [record]=await tx.select().from(reports).where(eq(reports.id,id)).for('update');
    if(!record)throw new InputError('Report not found.',404);
    const revisions=await tx.delete(reportRevisions).where(eq(reportRevisions.reportId,id)).returning({data:reportRevisions.data});
    await tx.delete(reports).where(eq(reports.id,id));
    if(record.kind==='monitoring'){
      const photoIds=new Set([record.data,record.submittedData,...revisions.map(r=>r.data)].map(data=>data?.photoId).filter(Boolean));
      for(const photoId of photoIds)await tx.execute(sql`delete from monitoring_photos where id=${photoId}`);
    }
    await audit(req.user.id,'report_delete','report',id,{kind:record.kind,schoolId:record.schoolId,period:record.period},tx);
  });
  flash(req,'success','Report deleted.');
  redirect(req,res,'/reports');
});
app.post('/reports/:id/reopen',admin,async(req,res)=>{
  const id=integer(req.params.id,'Report ID',{min:1});
  await db.transaction(async tx=>{const [r]=await tx.select().from(reports).where(eq(reports.id,id)).for('update');if(!r)throw new InputError('Report not found.',404);if(!['submitted','edit_requested'].includes(r.status))throw new InputError('This report is already editable.',409);
    const version=r.version+1;await tx.update(reports).set({status:'reopened',version,updatedAt:new Date()}).where(eq(reports.id,id));await tx.insert(reportRevisions).values({reportId:id,version,data:r.data,status:'reopened',actorId:req.user.id});await audit(req.user.id,'edit_authorized','report',id,{},tx);
  });flash(req,'success','Editing permission granted. The previous submitted totals remain visible until resubmission.');redirect(req,res,'/admin');
});
async function sendExport(req,res,{kind,records,schools,filters,single=false,filename}){
  const format=req.query.format??'pdf';
  if(format==='csv')return res.type('csv').attachment(filename+'.csv').send(buildReportCsv(kind,records));
  if(format!=='pdf')throw new InputError('Choose PDF or CSV.',400);
  const pdf=await buildReportPdf({kind,records,schools,filters,user:req.user,single,readPhoto:readMonitoringPhoto});
  return res.type('pdf').attachment(filename+'.pdf').send(pdf);
}
app.get('/exports/monitoring/:id',async(req,res)=>{
  assertKind(req.user,'monitoring');
  const ctx=await context(req);const r=ctx.allRecords.find(r=>r.id===Number(req.params.id));assertRecord(req.user,r);if(r.kind!=='monitoring'||!r.submittedData)throw new InputError('Submit the monitoring report before exporting.',409);
  return sendExport(req,res,{kind:'monitoring',records:[r],schools:ctx.schools,filters:{...ctx.filters,month:r.period},single:true,filename:`Annex03-${r.id}`});
});
app.get('/exports/:kind',async(req,res)=>{
  const kind=req.params.kind;assertKind(req.user,kind);
  const ctx=await context(req);
  const records=ctx.allRecords.filter(r=>r.kind===kind&&r.submittedData&&periodMatches(r,ctx.filters,{allNutrition:kind==='nutrition'}));
  const scopedSchools=new Map(ctx.schools.filter(s=>!ctx.filters.schoolId||s.id===Number(ctx.filters.schoolId)).map(s=>[s.id,s]));
  for(const r of records)if(!scopedSchools.has(r.schoolId))scopedSchools.set(r.schoolId,{id:r.schoolId,name:r.schoolName,census:r.schoolCensus});
  const period=kind==='nutrition'?ctx.filters.year:ctx.filters.archive==='1'&&['students','suppliers'].includes(kind)?ctx.filters.month.slice(0,4):ctx.filters.month;
  return sendExport(req,res,{kind,records,schools:[...scopedSchools.values()],filters:ctx.filters,filename:`Nutrition-${kind}-${period}`});
});
app.post('/account/password',async(req,res)=>{
  try{if(typeof req.body.currentPassword!=='string'||!await bcrypt.compare(req.body.currentPassword,req.user.passwordHash))throw new InputError('The current password is incorrect.');const p=password(req.body.newPassword);if(p!==req.body.confirmPassword)throw new InputError('The new passwords do not match.');
    await db.transaction(async tx=>{await tx.update(users).set({passwordHash:await bcrypt.hash(p,12),mustChangePassword:false}).where(eq(users.id,req.user.id));await tx.execute(sql`delete from session where sess->>'userId'=${String(req.user.id)}`);await tx.update(passwordResets).set({usedAt:new Date()}).where(and(eq(passwordResets.userId,req.user.id),isNull(passwordResets.usedAt)));await audit(req.user.id,'password_change','user',req.user.id,{},tx);});
    const id=req.user.id;await regenerate(req);req.session.userId=id;flash(req,'success','Your password has been changed. Other sessions have been signed out.');redirect(req,res,'/account');
  }catch(e){if(e instanceof InputError)return renderPage(req,res.status(e.status),'account',{error:e.message});throw e;}
});
app.post('/admin/schools',admin,async(req,res)=>{
  try{
    const name=text(req.body.name,'School name',{max:180}),census=text(req.body.census,'Census number',{max:30});
    if(!/^[A-Za-z0-9-]+$/.test(census))throw new InputError('Census numbers may contain letters, digits and hyphens.');
    const action=await db.transaction(async tx=>{
      const [created]=await tx.insert(schools).values({name,census}).onConflictDoNothing({target:schools.census}).returning();
      if(created){await audit(req.user.id,'school_create','school',created.id,{},tx);return 'added';}
      const [restored]=await tx.update(schools).set({name,active:true}).where(and(eq(schools.census,census),eq(schools.active,false))).returning();
      if(!restored)throw new InputError('This school census number already exists.',409);
      await audit(req.user.id,'school_restore','school',restored.id,{},tx);
      return 'restored';
    });
    flash(req,'success',`School ${action}.`);redirect(req,res,'/admin');
  }catch(e){if(e instanceof InputError)return renderPage(req,res.status(e.status),'admin',{error:e.message,formData:req.body});throw e;}
});
app.post('/admin/schools/:id/delete',admin,async(req,res)=>{
  const id=integer(req.params.id,'School ID',{min:1,max:2147483647});
  await db.transaction(async tx=>{
    const [removed]=await tx.update(schools).set({active:false}).where(and(eq(schools.id,id),eq(schools.active,true))).returning();
    if(!removed)throw new InputError('Active school not found.',404);
    await audit(req.user.id,'school_delete','school',id,{},tx);
  });
  flash(req,'success','School removed from the active register. Its report history is retained.');redirect(req,res,'/admin');
});
app.post('/admin/users',admin,async(req,res)=>{
  try{const username=text(req.body.username,'Username',{min:3,max:50}).toLowerCase();if(!/^[a-z0-9._-]+$/.test(username))throw new InputError('Use letters, numbers, dots, underscores or hyphens for the username.');const displayName=text(req.body.displayName,'Display name',{max:150}),role=String(req.body.role);if(!['admin','officer','teacher','nutrition','finance'].includes(role))throw new InputError('Select a valid user role.');let schoolId=null;
    if(['teacher','nutrition','finance'].includes(role)){schoolId=integer(req.body.schoolId,'Assigned school',{min:1});if(!(await allowedSchools(req.user)).some(s=>s.id===schoolId))throw new InputError('Select an active school.');}
    const [u]=await db.insert(users).values({username,displayName,role,schoolId,passwordHash:await bcrypt.hash(password(req.body.password),12),mustChangePassword:true}).returning();await audit(req.user.id,'user_create','user',u.id,{role,schoolId});flash(req,'success','User created. They must change the initial password on first sign-in.');redirect(req,res,'/admin');
  }catch(e){if(e.code==='23505'||e.cause?.code==='23505')e=new InputError('This username is already in use.',409);if(e instanceof InputError){const {password:_password,...safe}=req.body;return renderPage(req,res.status(e.status),'admin',{error:e.message,formData:safe});}throw e;}
});
app.post('/admin/users/:id/disable',admin,async(req,res)=>{
  const id=integer(req.params.id,'User ID',{min:1});if(id===req.user.id)throw new InputError('You cannot remove your own access.',409);
  await db.transaction(async tx=>{const admins=await tx.select().from(users).where(eq(users.role,'admin')).orderBy(users.id).for('update');if(!admins.some(u=>u.id===req.user.id&&u.active))throw new InputError('Your administrator access changed. Sign in again.',403);const [u]=await tx.select().from(users).where(eq(users.id,id));if(!u)throw new InputError('User not found.',404);await tx.update(users).set({active:false}).where(eq(users.id,id));await tx.execute(sql`delete from session where sess->>'userId'=${String(id)}`);await tx.update(passwordResets).set({usedAt:new Date()}).where(eq(passwordResets.userId,id));await audit(req.user.id,'user_disable','user',id,{},tx);});
  flash(req,'success','User access removed. Their submitted records and audit history are retained.');redirect(req,res,'/admin');
});
app.post('/admin/users/:id/reset',admin,async(req,res)=>{
  const id=integer(req.params.id,'User ID',{min:1});const [u]=await db.select().from(users).where(and(eq(users.id,id),eq(users.active,true)));if(!u)throw new InputError('Active user not found.',404);const token=crypto.randomBytes(32).toString('hex');
  await db.transaction(async tx=>{await tx.update(passwordResets).set({usedAt:new Date()}).where(and(eq(passwordResets.userId,id),isNull(passwordResets.usedAt)));await tx.insert(passwordResets).values({userId:id,tokenHash:digest(token),expiresAt:new Date(Date.now()+15*60*1000)});await audit(req.user.id,'reset_link_create','user',id,{},tx);});
  req.session.resetLink=`${(process.env.APP_URL||'http://127.0.0.1:3100').replace(/\/$/,'')}/reset/${token}`;flash(req,'success',`Reset link created for ${u.displayName}. It expires in 15 minutes and works once.`);redirect(req,res,'/admin');
});
app.use((_req,_res,next)=>next(new InputError('This page was not found.',404)));
app.use((err,req,res,_next)=>{
  const status=err.status??500; if(status>=500)console.error('Request failed:',err.message);
  if(res.headersSent)return;
  const message=status>=500?'Something went wrong. Your request could not be completed. Please try again.':err.message;
  const safe=message.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  res.status(status).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Nutrition ZEO</title><link rel="stylesheet" href="/app.css"><main class="error-page"><h1>${status===404?'Page not found':'Request could not be completed'}</h1><p>${safe}</p><a href="${req.user?'/':'/login'}">Return to ${req.user?'dashboard':'sign in'}</a></main></html>`);
});
export {pool};
