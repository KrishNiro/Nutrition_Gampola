import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { db, pool } from '../src/db/index.js';
import { schools, users, reports, reportRevisions, auditLog } from '../src/db/schema.js';

if (process.env.DEMO_MODE !== 'true' || process.env.NODE_ENV === 'production') {
  console.error('Demo seeding requires DEMO_MODE=true and is blocked in production.');
  await pool.end();
  process.exit(1);
}

const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
}).formatToParts(new Date()).map((part) => [part.type, part.value]));
const year = parts.year;
const month = `${year}-${parts.month}`;
const today = `${month}-${parts.day}`;
const term = Number(parts.month) <= 4 ? 1 : Number(parts.month) <= 8 ? 2 : 3;
const censusNumbers = Array.from({ length: 8 }, (_, i) => String(990001 + i));
const credentials = [
  ['admin', 'Administrator', 'admin', 'AdminDemo!2026'],
  ['officer', 'Demonstration Officer', 'officer', 'OfficerDemo!2026'],
  ['teacher', 'Demonstration Teacher', 'teacher', 'TeacherDemo!2026'],
  ['nutrition', 'Demonstration Nutrition Officer', 'nutrition', 'NutritionDemo!2026'],
  ['finance', 'Demonstration Finance Officer', 'finance', 'FinanceDemo!2026'],
];

try {
  await db.transaction(async (tx) => {
    const existingSchools = await tx.select().from(schools);
    const existingUsers = await tx.select({ username: users.username }).from(users);
    if (existingSchools.some((school) => !censusNumbers.includes(school.census) || !/^Demonstration School \d{2}$/.test(school.name)) || existingUsers.some((user) => !credentials.some(([username]) => username === user.username))) {
      throw new Error('This database contains records outside the demonstration dataset. Use a separate empty database for demo seeding.');
    }
    for (let i = 0; i < censusNumbers.length; i++) {
      await tx.insert(schools).values({ census: censusNumbers[i], name: `Demonstration School ${String(i + 1).padStart(2, '0')}` }).onConflictDoNothing({ target: schools.census });
    }
    const schoolRows = (await tx.select().from(schools)).sort((a, b) => a.census.localeCompare(b.census));
    for (const [username, displayName, role, password] of credentials) {
      await tx.insert(users).values({ username, displayName, role, passwordHash: await bcrypt.hash(password, 12), schoolId: role === 'teacher' ? schoolRows[0].id : null }).onConflictDoNothing({ target: users.username });
    }
    const accounts = Object.fromEntries((await tx.select().from(users)).map((user) => [user.username, user]));
    let inserted = 0;
    async function save(kind, school, period, data, author, key) {
      const recordKey = key || `${kind}:${school.id}:${period}`;
      const [record] = await tx.insert(reports).values({
        kind, schoolId: school.id, authorId: accounts[author].id, period, recordKey,
        status: 'submitted', data, submittedData: data, submittedAt: new Date(),
      }).onConflictDoNothing({ target: reports.recordKey }).returning();
      if (record) {
        inserted++;
        await tx.insert(reportRevisions).values({ reportId: record.id, version: 1, data, status: 'submitted', actorId: accounts[author].id });
      }
    }
    for (let i = 0; i < 6; i++) {
      const school = schoolRows[i];
      const rows = Array.from({ length: 13 }, (_, grade) => ({ grade: String(grade + 1), girls: 6 + ((grade + i) % 6), boys: 7 + ((grade + i) % 5) }));
      rows.push({ grade: 'special', girls: 2, boys: 3 });
      await save('students', school, year, { officerName: 'Demonstration Programme Officer', phone: '0700000000', monitoringOfficer: 'Demonstration Officer', rows }, i === 0 ? 'teacher' : 'admin');
      for (let visit = 1; visit <= 2; visit++) {
        await save('monitoring', school, month, {
          visitDate: today, term: String(term), officerName: 'Demonstration Officer',
          filesObservation: 'Demonstration observation: the programme register is available and organized.',
          studentAccuracy: 'Demonstration observation: the submitted count was checked against the school register.',
          mealQuality: 'Demonstration observation: meal preparation and serving arrangements were reviewed.',
          healthyEnvironment: 'Demonstration observation: hand-washing and clean eating areas were observed.',
          sanitation: 'Demonstration observation: water and sanitation facilities were checked.',
          instructions: visit === 1 ? 'Demonstration follow-up: keep daily attendance and meal records current.' : 'Demonstration follow-up: continue the record-maintenance practices discussed.',
        }, 'officer', `demo-monitoring:${school.id}:${month}:${visit}`);
      }
      await save('expenditure', school, month, { amount: String(125000 + i * 7500) + '.00' }, 'finance');
      if (i < 5) {
        const students = Array.from({ length: 10 }, (_, j) => ({
          studentKey: `demo-${school.census}-${String(j + 1).padStart(3, '0')}`,
          name: `Sample student ${String(j + 1).padStart(2, '0')}`,
          grade: String((j % 5) + 1), ageYears: 6 + (j % 5), ageMonths: j % 12,
          height: j < (i === 4 ? 6 : 8) ? 112 + j * 3 : null,
          weight: j < (i === 4 ? 6 : 8) ? 20 + j * 1.6 : null,
          measuredAt: j < (i === 4 ? 6 : 8) ? today : '',
        }));
        await save('nutrition', school, `${year}-T${term}-end`, { year: Number(year), term: String(term), checkpoint: 'end', students }, 'nutrition');
      }
    }
    if (inserted) await tx.insert(auditLog).values({ actorId: accounts.admin.id, action: 'demonstration.seeded', entityType: 'system', detail: { records: inserted, year, month, term, synthetic: true } });
    console.log(`Demonstration dataset ready: 8 schools, ${inserted} newly inserted reports. Existing submissions and passwords were preserved.`);
    console.log(`Reporting filters: year ${year}, month ${month}, Term ${term}, end checkpoint.`);
  });
} catch (error) {
  console.error(`Demo seed failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
