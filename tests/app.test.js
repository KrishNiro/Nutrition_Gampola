import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {eq,inArray,and,sql} from 'drizzle-orm';
const enabled=process.env.RUN_APP_TESTS==='true'&&process.env.DEMO_MODE==='true';
test('authenticated reporting workflow and authorization',{skip:!enabled},async t=>{
 const {app,pool}=await import('../src/app.js');const {db}=await import('../src/db/index.js');const {users,reports,reportRevisions,auditLog}=await import('../src/db/schema.js');
 const created=[],createdUsers=[];
 const token=(html,name='_csrf')=>html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
 async function login(name,pw){const agent=request.agent(app);const page=await agent.get('/login');assert.equal(page.status,200);const reply=await agent.post('/login').type('form').send({_csrf:token(page.text),username:name,password:pw});assert.equal(reply.status,303);return agent;}
 try{
  const admin=await login('admin','AdminDemo!2026'),teacher=await login('teacher','TeacherDemo!2026'),officer=await login('officer','OfficerDemo!2026');
  const [u]=await db.select().from(users).where(eq(users.username,'teacher'));
  await t.test('all administrator screens render and summary endpoint is an HTMX fragment',async()=>{for(const url of ['/','/monitoring','/students','/nutrition','/expenditure','/reports','/admin','/account'])assert.equal((await admin.get(url)).status,200,url);const summary=await admin.get('/summary').set('HX-Request','true');assert.equal(summary.status,200);assert.match(summary.text,/summary-strip/);assert.doesNotMatch(summary.text,/<!DOCTYPE/);});
  await t.test('direct URLs and mutations enforce role and CSRF rules',async()=>{assert.equal((await teacher.get('/admin')).status,403);assert.equal((await teacher.get('/nutrition')).status,200);assert.equal((await teacher.post('/reports/students').type('form').send({})).status,403);const p=await teacher.get('/students');const r=await teacher.post('/reports/monitoring').type('form').send({_csrf:token(p.text)});assert.ok([303,403].includes(r.status));assert.equal((await officer.get('/exports/students')).status,403);});
  let saved;
  await t.test('teacher submits, duplicate is rejected and submitted report locks',async()=>{
   const page=await teacher.get('/students?year=2098');
   const rows=Object.fromEntries([...Array.from({length:13},(_,i)=>String(i+1)),'special'].map(g=>[g,{girls:'1',boys:'1'}]));
   const body={_csrf:token(page.text),formToken:token(page.text,'formToken'),schoolId:u.schoolId,year:'2098',officerName:'Test teacher',phone:'0812345678',monitoringOfficer:'Test officer',rows,action:'submit'};
   const reply=await teacher.post('/reports/students').type('form').send(body);assert.equal(reply.status,303,reply.text);
   [saved]=await db.select().from(reports).where(eq(reports.recordKey,`students:${u.schoolId}:2098`));assert.ok(saved);created.push(saved.id);assert.equal(saved.submittedData.rows.length,14);
   const duplicate=await teacher.post('/reports/students').type('form').send(body);assert.equal(duplicate.status,409);
   const locked=await teacher.post('/reports/students').type('form').send({...body,id:saved.id,version:saved.version});assert.equal(locked.status,409);
   const view=await teacher.get(`/students?year=2098&id=${saved.id}`);assert.match(view.text,/value="1" aria-label="Grade 1 girls"/);
  });
  await t.test('administrator grants an edit and prior submitted figures remain until resubmission',async()=>{
   let page=await teacher.get('/reports');let reply=await teacher.post(`/reports/${saved.id}/request-edit`).type('form').send({_csrf:token(page.text),reason:'Correct a test count'});assert.equal(reply.status,303);
   page=await admin.get('/admin');reply=await admin.post(`/reports/${saved.id}/reopen`).type('form').send({_csrf:token(page.text)});assert.equal(reply.status,303);
   const [r]=await db.select().from(reports).where(eq(reports.id,saved.id));assert.equal(r.status,'reopened');assert.ok(r.submittedData);assert.equal(r.version,3);
   const summary=await admin.get('/summary?year=2098');assert.match(summary.text,/>28</);
  });
  await t.test('corrections resubmit and teachers cannot open another school’s record',async()=>{
   const page=await teacher.get(`/students?year=2098&id=${saved.id}`);const rows=Object.fromEntries([...Array.from({length:13},(_,i)=>String(i+1)),'special'].map(g=>[g,{girls:g==='special'?'2':'1',boys:'1'}]));
   const reply=await teacher.post('/reports/students').type('form').send({_csrf:token(page.text),id:saved.id,version:3,schoolId:u.schoolId,year:2098,officerName:'Test teacher',phone:'0812345678',monitoringOfficer:'Test officer',rows,action:'submit'});assert.equal(reply.status,303);
   const summary=await admin.get('/summary?year=2098');assert.match(summary.text,/>29</);
   const all=await db.select().from(reports);const other=all.find(r=>r.kind==='students'&&r.schoolId!==u.schoolId);assert.equal((await teacher.get('/students?id='+other.id)).status,404);
   const origin=await teacher.post('/account/password').set('Origin','https://unrelated.example').type('form').send({_csrf:token(page.text)});assert.equal(origin.status,403);
  });
  await t.test('reset links work once and account removal revokes existing sessions',async()=>{
   const username='test-'+Date.now();let page=await admin.get('/admin');let reply=await admin.post('/admin/users').type('form').send({_csrf:token(page.text),username,displayName:'Integration test account',role:'teacher',schoolId:u.schoolId,password:'TemporaryTest!2026'});assert.equal(reply.status,303);
   const [createdUser]=await db.select().from(users).where(eq(users.username,username));createdUsers.push(createdUser.id);
   page=await admin.get('/admin');reply=await admin.post(`/admin/users/${createdUser.id}/reset`).type('form').send({_csrf:token(page.text)});assert.equal(reply.status,303);
   page=await admin.get('/admin');const resetPath=page.text.match(/\/reset\/[a-f0-9]{64}/)?.[0];assert.ok(resetPath);
   const visitor=request.agent(app);page=await visitor.get(resetPath);assert.equal(page.status,200);reply=await visitor.post(resetPath).type('form').send({_csrf:token(page.text),newPassword:'ChangedTest!2026',confirmPassword:'ChangedTest!2026'});assert.equal(reply.status,303);assert.equal((await visitor.get(resetPath)).status,410);
   const account=await login(username,'ChangedTest!2026');assert.equal((await account.get('/')).status,200);
   page=await admin.get('/admin');reply=await admin.post(`/admin/users/${createdUser.id}/disable`).type('form').send({_csrf:token(page.text)});assert.equal(reply.status,303);assert.equal((await account.get('/')).status,302);
  });
  await t.test('all report types export PDF and CSV',async()=>{for(const kind of ['monitoring','students','nutrition','expenditure','suppliers']){const result=await admin.get('/exports/'+kind);assert.equal(result.status,200,kind);assert.match(result.headers['content-type'],/application\/pdf/);assert.ok(result.body.length>1000);const csv=await admin.get('/exports/'+kind+'?format=csv');assert.equal(csv.status,200,kind);assert.match(csv.headers['content-type'],/text\/csv/);assert.match(csv.text,/Reporting period/);}});
 }finally{
  if(created.length){await db.delete(auditLog).where(and(eq(auditLog.entityType,'report'),inArray(auditLog.entityId,created)));await db.delete(reportRevisions).where(inArray(reportRevisions.reportId,created));await db.delete(reports).where(inArray(reports.id,created));}
  if(createdUsers.length){await db.delete(auditLog).where(and(eq(auditLog.entityType,'user'),inArray(auditLog.entityId,createdUsers)));for(const id of createdUsers)await db.execute(sql`delete from session where sess->>'userId'=${String(id)}`);await db.delete(users).where(inArray(users.id,createdUsers));}
  await pool.end();
 }
});
