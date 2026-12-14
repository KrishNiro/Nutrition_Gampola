import test from 'node:test';
import assert from 'node:assert/strict';
import {validateReport,computeSummary,localDate,validDate,password,moneyCents,can,filtersFrom} from '../src/domain.js';
const teacher={id:2,role:'teacher',displayName:'Example Teacher'};
const rows=Object.fromEntries([...Array.from({length:13},(_,i)=>String(i+1)),'special'].map(g=>[g,{girls:'1',boys:'2'}]));
const data={schoolId:'1',month:'2026-12',officerName:'Example Officer',phone:'081 234 5678',monitoringOfficer:'Monitoring Officer',rows};
test('Annex 07 normalizes the phone and preserves all 13 grades and special education',()=>{const r=validateReport('students',data,teacher);assert.equal(r.data.rows.length,14);assert.equal(r.data.phone,'0812345678');assert.equal(r.data.rows.at(-1).grade,'special');assert.equal(r.period,'2026-12');});
test('counts, dates, phone numbers and money reject invalid input',()=>{assert.throws(()=>validateReport('students',{...data,rows:{...rows,'1':{girls:'-1',boys:'2'}}},teacher));assert.throws(()=>validateReport('students',{...data,phone:'123'},teacher));assert.throws(()=>validDate('2026-02-30','Date'));assert.throws(()=>moneyCents('1.001'));assert.equal(moneyCents('0'),0);assert.equal(moneyCents('123.45'),12345);});
test('monthly summaries use submitted snapshots and do not combine student counts from different months and annual archives',()=>{
 const admin={role:'admin'},schools=[{id:1,active:true},{id:2,active:true}];
 const r=validateReport('students',data,teacher);
 const result=computeSummary([{kind:'students',schoolId:1,period:'2026-12',submittedData:r.data,data:{rows:[]},status:'reopened'},{kind:'students',schoolId:2,period:'2026-11',submittedData:r.data},{kind:'students',schoolId:2,period:'2026',submittedData:r.data},{kind:'expenditure',schoolId:1,period:'2026-12',submittedData:{amount:'0.00'}}],schools,admin,filtersFrom({year:'2026',month:'2026-12'}));
 assert.equal(result.studentTotal,42);assert.equal(result.schoolsReported,1);assert.equal(result.expenditure,0);assert.equal(result.measurementPercent,null);assert.equal(result.visits,null);
});
test('nutrition completion uses its roster rather than student-number totals',()=>{
 const result=computeSummary([{kind:'nutrition',schoolId:1,period:'2026-T3-end',submittedData:{students:[{height:130,weight:25},{height:null,weight:null}]}}],[{id:1,active:true}],{role:'admin'},filtersFrom({year:'2026',term:'3',checkpoint:'end'}));
 assert.equal(result.measurementPercent,50);assert.equal(result.measurementEligible,2);assert.equal(result.studentTotal,null);
});
test('role permissions keep teachers and officers in their specified annexes',()=>{assert.equal(can(teacher,'students'),true);assert.equal(can(teacher,'nutrition'),true);assert.equal(can(teacher,'suppliers'),true);assert.equal(can(teacher,'expenditure'),true);assert.equal(can({role:'officer'},'expenditure'),false);assert.equal(can({role:'admin'},'expenditure'),true);});
test('unfinished drafts keep missing counts distinct from a submitted zero',()=>{const draft=validateReport('students',{schoolId:'1',month:'2026-12',action:'draft'},teacher);assert.equal(draft.data.rows[0].girls,null);assert.equal(draft.data.phone,'');assert.throws(()=>validateReport('students',{schoolId:'1',month:'2026-12',action:'submit'},teacher));});
test('password rules avoid bcrypt truncation and timezone dates use Colombo',()=>{assert.throws(()=>password('short'));assert.throws(()=>password('අ'.repeat(30)));assert.equal(localDate(new Date('2026-12-11T20:00:00Z')),'2026-12-12');});

test('new student and supplier reports require a month, while annual records can be corrected',()=>{
 const archive=validateReport('students',{...data,id:'1',month:undefined,year:'2026'},teacher);
 assert.equal(archive.period,'2026');
 assert.throws(()=>validateReport('students',{...data,month:undefined,year:'2026'},teacher));
 assert.equal(validateReport('suppliers',{schoolId:'1',month:'2026-11',action:'draft'},teacher).period,'2026-11');
 const archiveSummary=computeSummary([{kind:'students',schoolId:1,period:'2026',submittedData:archive.data}],[{id:1,active:true}],teacher,filtersFrom({month:'2026-12',archive:'1'}));
 assert.equal(archiveSummary.studentTotal,42);
});
