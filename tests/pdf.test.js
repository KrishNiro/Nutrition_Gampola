import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { buildReportPdf } from '../src/pdf.js';

const schools = [{ id: 1, census: 'D0001', name: 'Demonstration School 01' }, { id: 2, census: 'D0002', name: 'Demonstration School 02' }];
const filters = { year: '2026', month: '2026-12', term: '3', checkpoint: 'end' };
const record = (kind, data, id = 1) => ({ id, kind, schoolId: 1, schoolName: schools[0].name, authorName: 'Demonstration Officer', period: kind === 'students' ? '2026' : kind === 'nutrition' ? '2026-T3-end' : '2026-12', status: 'submitted', version: 1, data, submittedData: data, submittedAt: '2026-12-12T08:00:00Z' });
const fixtures = {
  monitoring: { officerName: 'Demonstration Officer', visitDate: '2026-12-10', term: 3, filesObservation: 'Registers were available and complete.', studentAccuracy: 'Reported counts matched the school register.', mealQuality: 'Meals followed the menu and portions were adequate.', healthyEnvironment: 'The school promotes handwashing before meals.', sanitation: 'Water points and toilets were clean.', instructions: 'Continue maintaining the daily meal register.' },
  students: { officerName: 'Demonstration Teacher', phone: '0710000000', monitoringOfficer: 'Demonstration Officer', rows: [...Array.from({ length: 13 }, (_, i) => ({ grade: String(i + 1), girls: 10 + i, boys: 11 + i })), { grade: 'special', girls: 2, boys: 3 }] },
  nutrition: { year: 2026, term: 3, checkpoint: 'end', students: [{ studentKey: 'D001', name: 'Demonstration Student 01', grade: '4', ageYears: 9, ageMonths: 4, height: 132.5, weight: 28.3, measuredAt: '2026-12-10' }, { studentKey: 'D002', name: 'Demonstration Student 02', grade: '4', ageYears: 9, ageMonths: 6, height: null, weight: null, measuredAt: null }] },
  expenditure: { amount: '12345.67' },
};

for (const kind of Object.keys(fixtures)) {
  test(`${kind} exports use the required paper size and create readable PDFs`, async () => {
    const bytes = await buildReportPdf({ kind, records: [record(kind, fixtures[kind])], schools, filters, single: kind === 'monitoring' });
    assert.ok(bytes.length > 1500);
    const pdf = await PDFDocument.load(bytes);
    assert.ok(pdf.getPageCount() >= 1);
    const expected = kind === 'students' ? [1190.551, 841.89] : kind === 'expenditure' ? [595.276, 841.89] : [841.89, 595.276];
    for (const page of pdf.getPages()) {
      assert.ok(Math.abs(page.getWidth() - expected[0]) < .02);
      assert.ok(Math.abs(page.getHeight() - expected[1]) < .02);
    }
    if (kind === 'nutrition' || kind === 'students') assert.ok(pdf.getPageCount() >= 2);
  });
  test(`${kind} supports an empty reporting scope`, async () => {
    const bytes = await buildReportPdf({ kind, records: [], schools, filters });
    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 1);
  });
}

test('long monitoring observations paginate instead of clipping', async () => {
  const data = { ...fixtures.monitoring, filesObservation: 'A detailed monitoring observation with a recorded recommendation. '.repeat(350) };
  const bytes = await buildReportPdf({ kind: 'monitoring', records: [record('monitoring', data)], schools, filters, single: true });
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() > 2);
});

test('large school tables paginate on A3 with every source school', async () => {
  const manySchools = Array.from({ length: 90 }, (_, i) => ({ id: i + 1, census: `D${String(i + 1).padStart(4, '0')}`, name: `Demonstration School ${i + 1}` }));
  const records = manySchools.map((s, i) => ({ ...record('students', fixtures.students, i + 1), schoolId: s.id, schoolName: s.name }));
  const pdf = await PDFDocument.load(await buildReportPdf({ kind: 'students', records, schools: manySchools, filters }));
  assert.ok(pdf.getPageCount() >= 5);
});

test('nutrition collects multiple checkpoints for a student into the annual form', async () => {
  const first = record('nutrition', { ...fixtures.nutrition, term: 1, checkpoint: 'start' }); first.period = '2026-T1-start';
  const last = record('nutrition', fixtures.nutrition, 2);
  const pdf = await PDFDocument.load(await buildReportPdf({ kind: 'nutrition', records: [first, last], schools, filters }));
  assert.equal(pdf.getPageCount(), 2);
});

test('unknown report kinds fail explicitly', async () => {
  await assert.rejects(() => buildReportPdf({ kind: 'unknown' }), /Unknown report kind/);
});

test('Sinhala and Tamil names produce shaped Unicode PDFs', async () => {
  const data={...fixtures.nutrition,students:[{...fixtures.nutrition.students[0],name:'නිමල් පෙරේරා'},{...fixtures.nutrition.students[0],studentKey:'T002',name:'தமிழ் மாணவர்'}]};
  const bytes=await buildReportPdf({kind:'nutrition',records:[record('nutrition',data)],schools,filters});
  const pdf=await PDFDocument.load(bytes);assert.equal(pdf.getPageCount(),2);assert.ok(bytes.length>10000);
});

export { fixtures, schools, filters, record };
