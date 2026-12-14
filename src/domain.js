import { supplierFields } from './supplier-fields.js';

export function calculateBmi(height,weight) { return Number(height)>0 && Number(weight)>0 ? Math.round(Number(weight)/(Number(height)/100)**2*100)/100 : null; }
export const KINDS = ['monitoring', 'students', 'nutrition', 'expenditure', 'suppliers'];
export const LABELS = {monitoring:'Monitoring Visits',students:'Student Numbers',nutrition:'Nutritional Status',expenditure:'Expenditure',suppliers:'Suppliers'};
export const ROLES = {admin:KINDS,officer:['monitoring'],teacher:['students','nutrition','suppliers','expenditure'],nutrition:['nutrition'],finance:['expenditure']};
export const can = (user,kind) => Boolean(user && ROLES[user.role]?.includes(kind));
export function localDate(now=new Date()) { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Colombo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now); }
export function defaults() { const d=localDate(); return {year:d.slice(0,4),month:d.slice(0,7),term:String(Math.min(3,Math.ceil(Number(d.slice(5,7))/4))),checkpoint:'end',schoolId:''}; }
const monthPattern = /^20\d{2}-(0[1-9]|1[0-2])$/;

export function filtersFrom(input={}) {
  const d=defaults();
  return {year:/^20\d{2}$/.test(String(input.year))?String(input.year):monthPattern.test(String(input.month))?String(input.month).slice(0,4):d.year,month:monthPattern.test(String(input.month))?String(input.month):d.month,archive:input.archive==='1'?'1':'',term:['1','2','3'].includes(String(input.term))?String(input.term):d.term,checkpoint:['start','end'].includes(input.checkpoint)?input.checkpoint:'end',schoolId:/^[1-9]\d*$/.test(String(input.schoolId))?String(input.schoolId):''};
}
export class InputError extends Error { constructor(message,status=422) {super(message);this.status=status;} }
export function text(v,name,{min=1,max=200,optional=false}={}) {
  if(v!==undefined && typeof v!=='string')throw new InputError(`${name} must be text.`);
  const s=(v??'').trim();
  if(optional && !s)return '';
  if(s.length<min || s.length>max)throw new InputError(`${name} must contain ${min}–${max} characters.`);
  return s;
}
export function integer(v,name,{min=0,max=100000}={}) {
  if(!/^\d+$/.test(String(v??'')))throw new InputError(`${name} must be a whole number.`);
  const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)throw new InputError(`${name} must be between ${min} and ${max}.`);return n;
}
export function validDate(v,name,{past=true}={}) {
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)throw new InputError(`${name} must be a valid date.`);
  if(past && v>localDate())throw new InputError(`${name} cannot be in the future.`);
  return v;
}
export function password(v) {
  if(typeof v!=='string'||v.length<12||Buffer.byteLength(v,'utf8')>72)throw new InputError('Use a password of at least 12 characters and at most 72 UTF-8 bytes.');
  return v;
}
export function moneyCents(v) {
  if(!/^\d{1,12}(\.\d{1,2})?$/.test(String(v??'')))throw new InputError('Expenditure must be a non-negative amount with at most two decimal places.');
  const [a,b='']=String(v).split('.');return Number(a)*100+Number(b.padEnd(2,'0'));
}
export function validateReport(kind,b,user) {
  if(!KINDS.includes(kind))throw new InputError('Unknown report type.',404);
  const schoolId=integer(b.schoolId,'School',{min:1,max:2147483647});
  let data,period;const draft=b.action==='draft';
  const draftText=(v,name,max)=>text(v,name,{max,optional:draft});
  const draftInt=(v,name,opts={})=>draft&&(v===undefined||v==='')?null:integer(v,name,opts);
  const year=()=>String(integer(b.year||b.period,'Reporting year',{min:2000,max:2099}));
  const month=()=>{
    if(typeof b.month!=='string'||!monthPattern.test(b.month))throw new InputError('Select a valid reporting year and month.');
    return b.month;
  };
  const monthlyOrArchived=()=>!b.month&&b.id?year():month();
  if(kind==='monitoring') {
    data={visitDate:draft&&!b.visitDate?'':validDate(b.visitDate,'Visit date'),officerName:user.displayName};
    for(const [k,label] of Object.entries({filesObservation:'File maintenance',studentAccuracy:'Student number accuracy',mealQuality:'Meal provision',healthyEnvironment:'Healthy environment',sanitation:'Water and sanitation',instructions:'Instructions to principal'}))data[k]=draftText(b[k],label,5000);
    period=month();
    if(data.visitDate && data.visitDate.slice(0,7)!==period)throw new InputError('The visit date must fall in the selected reporting month.');
  }
  if(kind==='students') {
    period=monthlyOrArchived();const phone=draftText(b.phone,'Telephone number',30).replace(/[\s()-]/g,'');
    if((phone||!draft)&&!/^(0\d{9}|\+94\d{9})$/.test(phone))throw new InputError('Use a 10-digit Sri Lankan telephone number beginning with 0, or +94 followed by 9 digits.');
    data={officerName:draftText(b.officerName,'Programme officer',150),phone,monitoringOfficer:draftText(b.monitoringOfficer,'Monitoring officer',150),rows:[]};
    const supplied=Array.isArray(b.rows)?Object.fromEntries(b.rows.map(r=>[String(r.grade),r])):(b.rows??{});
    for(const grade of [...Array.from({length:13},(_,i)=>String(i+1)),'special']) {
      const row=supplied[grade]??{};
      data.rows.push({grade,girls:draftInt(row.girls,`Girls, ${grade==='special'?'special education':'Grade '+grade}`,{max:10000}),boys:draftInt(row.boys,`Boys, ${grade==='special'?'special education':'Grade '+grade}`,{max:10000})});
    }
  }
  if(kind==='nutrition') {
    const y=year(),term=integer(b.term,'Term',{min:1,max:3}),checkpoint=String(b.checkpoint);
    if(!['start','end'].includes(checkpoint))throw new InputError('Select the start or end of term.');
    let roster=Array.isArray(b.students)?b.students:Object.values(b.students??{});
    if(draft)roster=roster.filter(r=>r.studentKey||r.name||r.height||r.weight);
    if((!draft&&roster.length<1)||roster.length>1000)throw new InputError('Enter between 1 and 1,000 student roster rows.');
    const keys=new Set();
    const numeric=(v,label)=>{if(v===undefined||v==='')return null;if(!/^\d+(\.\d{1,2})?$/.test(String(v))||Number(v)<=0||Number(v)>1000)throw new InputError(`${label} must be a positive number, up to 1,000, with at most two decimal places.`);return Number(v);};
    const students=roster.map((r,i)=>{
      const key=text(r.studentKey,`Student ID on row ${i+1}`,{max:80});if(keys.has(key))throw new InputError(`Student ID ${key} appears more than once.`);keys.add(key);
      const grade=String(r.grade);if(![...Array.from({length:13},(_,i)=>String(i+1)),'special'].includes(grade))throw new InputError(`Choose a valid grade on row ${i+1}.`);
      const height=numeric(r.height,'Height (cm)'),weight=numeric(r.weight,'Weight (kg)');
      const measuredAt=(height!==null||weight!==null)&&(!draft||r.measuredAt)?validDate(r.measuredAt,'Measurement date'):'';
      if(measuredAt && measuredAt.slice(0,4)!==y)throw new InputError('Measurement date must be in the selected reporting year.');
      return {studentKey:key,name:draftText(r.name,`Student name on row ${i+1}`,160),grade,ageYears:draftInt(r.ageYears,'Age years',{max:120}),ageMonths:draftInt(r.ageMonths,'Age months',{max:11}),height,weight,bmi:calculateBmi(height,weight),measuredAt};
    });
    data={year:Number(y),term,checkpoint,students};period=`${y}-T${term}-${checkpoint}`;
  }
  if(kind==='suppliers') {
    period=monthlyOrArchived();
    data={};
    for(const field of supplierFields) {
      const value=b[field.key];
      if(field.number) {
        data[field.key]=draftInt(value,field.label);
      } else if(field.phone) {
        const phone=text(value,field.label,{max:32,optional:true}).replace(/[\s()-]/g,'');
        if(phone&&!/^(0\d{9}|\+[1-9]\d{7,14})$/.test(phone))throw new InputError(`${field.label} must be a 10-digit Sri Lankan number or an international number starting with +.`);
        data[field.key]=phone;
      } else if(field.options) {
        if(!(draft&&(value===undefined||value===''))&&!field.options.includes(value))throw new InputError('Select Male or Female.');
        data[field.key]=value??'';
      } else {
        data[field.key]=draftText(value,field.label,field.max);
      }
    }
  }
  if(kind==='expenditure') {
    period=month();
    data={amount:draft&&(b.amount===undefined||b.amount==='')?null:(moneyCents(b.amount)/100).toFixed(2)};
  }
  return {schoolId,period,data};
}
export function periodMatches(r,f,{allNutrition=false}={}) {
  if(f.schoolId && r.schoolId!==Number(f.schoolId))return false;
  if(r.kind==='students'||r.kind==='suppliers')return r.period===(f.archive==='1'?f.month.slice(0,4):f.month);
  if(r.kind==='nutrition')return allNutrition?r.period.startsWith(`${f.year}-`):r.period===`${f.year}-T${f.term}-${f.checkpoint}`;
  return r.period===f.month;
}
export function computeSummary(all,schools,user,f) {
  const rs=all.filter(r=>r.submittedData&&periodMatches(r,f));
  const by=k=>rs.filter(r=>r.kind===k);
  const count=k=>new Set(by(k).map(r=>r.schoolId)).size;
  const nums=by('students');let girls=0,boys=0;
  nums.forEach(r=>(r.submittedData.rows??[]).forEach(v=>{girls+=v.girls;boys+=v.boys;}));
  let eligible=0,complete=0;
  by('nutrition').forEach(r=>(r.submittedData.students??[]).forEach(s=>{eligible++;if(s.height>0&&s.weight>0)complete++;}));
  const expenditures=by('expenditure');
  const expected=schools.filter(s=>s.active && (!f.schoolId||s.id===Number(f.schoolId))).length;
  return {schoolsReported:can(user,'students')?count('students'):null,expectedSchools:expected,studentTotal:can(user,'students')&&nums.length?girls+boys:null,girls:nums.length?girls:null,boys:nums.length?boys:null,visits:can(user,'monitoring')?(by('monitoring').length||null):null,visitedSchools:can(user,'monitoring')?count('monitoring'):null,measurementsComplete:can(user,'nutrition')&&eligible?complete:null,measurementEligible:can(user,'nutrition')&&eligible?eligible:null,measurementPercent:can(user,'nutrition')&&eligible?Number((100*complete/eligible).toFixed(1)):null,expenditure:can(user,'expenditure')&&expenditures.length?expenditures.reduce((n,r)=>n+moneyCents(r.submittedData.amount),0)/100:null,expenditureSchools:can(user,'expenditure')?count('expenditure'):null,nutritionSchools:can(user,'nutrition')?count('nutrition'):null,updatedAt:new Date().toISOString()};
}
