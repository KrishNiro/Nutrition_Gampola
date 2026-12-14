import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {eq,inArray,and,sql} from 'drizzle-orm';
const enabled=process.env.RUN_APP_TESTS==='true'&&process.env.DEMO_MODE==='true';
test('authenticated reporting workflow and authorization',{skip:!enabled},async t=>{
 const {app,pool}=await import('../src/app.js');const {db}=await import('../src/db/index.js');const {users,reports,reportRevisions,auditLog}=await import('../src/db/schema.js');
 const created=[],createdUsers=[],createdPhotos=[];
 const token=(html,name='_csrf')=>html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
 async function login(name,pw){const agent=request.agent(app);const page=await agent.get('/login');assert.equal(page.status,200);const reply=await agent.post('/login').type('form').send({_csrf:token(page.text),username:name,password:pw});assert.equal(reply.status,303);return agent;}
 try{
  const admin=await login('admin','AdminDemo!2026'),teacher=await login('teacher','TeacherDemo!2026'),officer=await login('officer','OfficerDemo!2026');
  const [u]=await db.select().from(users).where(eq(users.username,'teacher'));
  await t.test('all administrator screens render and summary endpoint is an HTMX fragment',async()=>{for(const url of ['/','/monitoring','/students','/nutrition','/expenditure','/reports','/admin','/account'])assert.equal((await admin.get(url)).status,200,url);const summary=await admin.get('/summary').set('HX-Request','true');assert.equal(summary.status,200);assert.match(summary.text,/summary-strip/);assert.doesNotMatch(summary.text,/<!DOCTYPE/);});
  await t.test('direct URLs and mutations enforce role and CSRF rules',async()=>{assert.equal((await teacher.get('/admin')).status,403);assert.equal((await teacher.get('/nutrition')).status,200);assert.equal((await teacher.post('/reports/students').type('form').send({})).status,403);const p=await teacher.get('/students');const r=await teacher.post('/reports/monitoring').type('form').send({_csrf:token(p.text)});assert.ok([303,403].includes(r.status));assert.equal((await officer.get('/exports/students')).status,403);});
  let saved;
  await t.test('teacher submits, duplicate is rejected and submitted report locks',async()=>{
   const page=await teacher.get('/students?month=2098-04');
   const rows=Object.fromEntries([...Array.from({length:13},(_,i)=>String(i+1)),'special'].map(g=>[g,{girls:'1',boys:'1'}]));
   const body={_csrf:token(page.text),formToken:token(page.text,'formToken'),schoolId:u.schoolId,month:'2098-04',officerName:'Test teacher',phone:'0812345678',monitoringOfficer:'Test officer',rows,action:'submit'};
   const reply=await teacher.post('/reports/students').type('form').send(body);assert.equal(reply.status,303,reply.text);
   [saved]=await db.select().from(reports).where(eq(reports.recordKey,`students:${u.schoolId}:2098-04`));assert.ok(saved);created.push(saved.id);assert.equal(saved.submittedData.rows.length,14);
   const duplicate=await teacher.post('/reports/students').type('form').send(body);assert.equal(duplicate.status,409);
   const locked=await teacher.post('/reports/students').type('form').send({...body,id:saved.id,version:saved.version});assert.equal(locked.status,409);
   const view=await teacher.get(`/students?month=2098-04&id=${saved.id}`);assert.match(view.text,/value="1" aria-label="Grade 1 girls"/);
  });
  await t.test('administrator grants an edit and prior submitted figures remain until resubmission',async()=>{
   let page=await teacher.get('/reports');let reply=await teacher.post(`/reports/${saved.id}/request-edit`).type('form').send({_csrf:token(page.text),reason:'Correct a test count'});assert.equal(reply.status,303);
   page=await admin.get('/admin');reply=await admin.post(`/reports/${saved.id}/reopen`).type('form').send({_csrf:token(page.text)});assert.equal(reply.status,303);
   const [r]=await db.select().from(reports).where(eq(reports.id,saved.id));assert.equal(r.status,'reopened');assert.ok(r.submittedData);assert.equal(r.version,3);
   const summary=await admin.get('/summary?month=2098-04');assert.match(summary.text,/>28</);
  });
  await t.test('corrections resubmit and teachers cannot open another school’s record',async()=>{
   const page=await teacher.get(`/students?month=2098-04&id=${saved.id}`);const rows=Object.fromEntries([...Array.from({length:13},(_,i)=>String(i+1)),'special'].map(g=>[g,{girls:g==='special'?'2':'1',boys:'1'}]));
   const reply=await teacher.post('/reports/students').type('form').send({_csrf:token(page.text),id:saved.id,version:3,schoolId:u.schoolId,month:'2098-04',officerName:'Test teacher',phone:'0812345678',monitoringOfficer:'Test officer',rows,action:'submit'});assert.equal(reply.status,303);
   const summary=await admin.get('/summary?month=2098-04');assert.match(summary.text,/>29</);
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
  await t.test('a teacher submits and corrects their own school expenditure',async()=>{
   const page=await teacher.get('/expenditure?month=2098-08');
   assert.equal(page.status,200);assert.doesNotMatch(page.text,/name="checkpoint"/);
   const body={_csrf:token(page.text),formToken:token(page.text,'formToken'),schoolId:u.schoolId,month:'2098-08',amount:'1250.75',action:'submit'};
   const reply=await teacher.post('/reports/expenditure').type('form').send(body);
   assert.equal(reply.status,303,reply.text);
   const [saved]=await db.select().from(reports).where(eq(reports.recordKey,`expenditure:${u.schoolId}:2098-08`));
   created.push(saved.id);
   assert.match((await teacher.get('/exports/expenditure?month=2098-08&format=csv')).text,/1250.75/);
   assert.match((await teacher.get(reply.headers.location)).text,/Request edit permission/);
   const adminPage=await admin.get('/admin');
   assert.equal((await admin.post(`/reports/${saved.id}/reopen`).type('form').send({_csrf:token(adminPage.text)})).status,303);
   assert.equal((await teacher.post('/reports/expenditure').type('form').send({...body,id:saved.id,version:2,amount:'1275.50'})).status,303);
   assert.match((await teacher.get('/exports/expenditure?month=2098-08&format=csv')).text,/1275.50/);
  });
  await t.test('supervision photo is required on submission and included in the protected PDF',async()=>{
   const page=await officer.get('/monitoring?month=2009-01');
   const fields={_csrf:token(page.text),formToken:token(page.text,'formToken'),schoolId:String(u.schoolId),
    month:'2009-01',visitDate:'2009-01-05',filesObservation:'Test',studentAccuracy:'Test',
    mealQuality:'Test',healthyEnvironment:'Test',sanitation:'Test',instructions:'Test',action:'submit'};
   assert.equal((await officer.post('/reports/monitoring').field(fields)).status,422);
   assert.equal((await officer.post('/reports/monitoring').field(fields).attach('photo',Buffer.from('invalid'),'visit.jpg')).status,422);
   const sharp=(await import('sharp')).default;
   const jpeg=await sharp({create:{width:32,height:32,channels:3,background:'orange'}}).jpeg().toBuffer();
   const reply=await officer.post('/reports/monitoring').field(fields).attach('photo',jpeg,'visit.jpg');
   assert.equal(reply.status,303,reply.text);
   const id=Number(new URL(reply.headers.location,'http://test.local').searchParams.get('id'));created.push(id);
   const [saved]=await db.select().from(reports).where(eq(reports.id,id));
   createdPhotos.push(saved.data.photoId);
   const photo=await officer.get(`/reports/monitoring/${id}/photo`);
   assert.equal(photo.status,200);assert.equal(photo.headers['content-type'],'image/jpeg');
   assert.equal((await teacher.get(`/reports/monitoring/${id}/photo`)).status,403);
   const exported=await officer.get(`/exports/monitoring/${id}`);
   assert.equal(exported.status,200);
   const {PDFDocument}=await import('pdf-lib');
   assert.equal((await PDFDocument.load(exported.body)).getPageCount(),2);
   assert.match((await officer.get(`/exports/monitoring/${id}?format=csv`)).text,/"Yes"/);
   assert.equal((await officer.post(`/reports/${id}/delete`).type('form').send({_csrf:token(page.text)})).status,403);
   const adminPage=await admin.get(`/monitoring?month=2009-01&id=${id}`);
   assert.match(adminPage.text,/Delete report/);
   assert.equal((await admin.post(`/reports/${id}/delete`).type('form').send({_csrf:token(adminPage.text)})).status,303);
   assert.equal((await officer.get(`/reports/monitoring/${id}/photo`)).status,404);
   assert.equal((await db.select().from(reportRevisions).where(eq(reportRevisions.reportId,id))).length,0);
   assert.equal((await db.execute(sql`select id from monitoring_photos where id=${saved.data.photoId}`)).rows.length,0);
   assert.equal((await db.select().from(auditLog).where(and(eq(auditLog.entityId,id),eq(auditLog.action,'report_delete')))).length,1);

  });
  await t.test('supplier contact numbers persist and appear in exports',async()=>{
   const page=await teacher.get('/suppliers?month=2098-09');
   assert.match(page.text,/type="tel" name="mobileNumber"/);
   assert.match(page.text,/type="tel" name="whatsappNumber"/);
   const body={_csrf:token(page.text),formToken:token(page.text,'formToken'),schoolId:u.schoolId,month:'2098-09',
    supplierName:'Test supplier',idNumber:'TEST',bankAccountNumber:'0001',bank:'Test Bank',branch:'Test Branch',
    sex:'Female',studentCount:25,classes:'Grade 5',mobileNumber:'077 123 4567',whatsappNumber:'+94 76 123 4567',action:'submit'};
   assert.equal((await teacher.post('/reports/suppliers').type('form').send({...body,whatsappNumber:'invalid'})).status,422);
   const reply=await teacher.post('/reports/suppliers').type('form').send(body);
   assert.equal(reply.status,303);
   const id=Number(new URL(reply.headers.location,'http://test.local').searchParams.get('id'));created.push(id);
   const [saved]=await db.select().from(reports).where(eq(reports.id,id));
   assert.equal(saved.submittedData.mobileNumber,'0771234567');
   assert.equal(saved.submittedData.whatsappNumber,'+94761234567');
   const csv=await teacher.get('/exports/suppliers?month=2098-09&format=csv');
   assert.equal(csv.status,200);assert.match(csv.text,/"Mobile number","WhatsApp number"/);
   assert.match(csv.text,/0771234567.*94761234567/);
   const pdf=await teacher.get('/exports/suppliers?month=2098-09');
   assert.equal(pdf.status,200);
   assert.equal(pdf.body.subarray(0,5).toString(),'%PDF-');
  });
  await t.test('all report types export PDF and CSV',async()=>{for(const kind of ['monitoring','students','nutrition','expenditure','suppliers']){const result=await admin.get('/exports/'+kind);assert.equal(result.status,200,kind);assert.match(result.headers['content-type'],/application\/pdf/);assert.ok(result.body.length>1000);const csv=await admin.get('/exports/'+kind+'?format=csv');assert.equal(csv.status,200,kind);assert.match(csv.headers['content-type'],/text\/csv/);assert.match(csv.text,/Reporting period/);}});
 }finally{
  if(created.length){await db.delete(auditLog).where(and(eq(auditLog.entityType,'report'),inArray(auditLog.entityId,created)));await db.delete(reportRevisions).where(inArray(reportRevisions.reportId,created));await db.delete(reports).where(inArray(reports.id,created));}
  if(createdUsers.length){await db.delete(auditLog).where(and(eq(auditLog.entityType,'user'),inArray(auditLog.entityId,createdUsers)));for(const id of createdUsers)await db.execute(sql`delete from session where sess->>'userId'=${String(id)}`);await db.delete(users).where(inArray(users.id,createdUsers));}
  for(const id of createdPhotos)await db.execute(sql`delete from monitoring_photos where id=${id}`);
  await pool.end();
 }
});
