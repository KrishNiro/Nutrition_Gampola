import { supplierFields } from './supplier-fields.js';

const formats = {
  monitoring: {
    headers: ['Visit date', 'Officer', 'File maintenance', 'Student number accuracy', 'Meal provision', 'Healthy environment', 'Water and sanitation', 'Instructions to principal', 'Photo attached'],
    rows: d => [[d.visitDate, d.officerName, d.filesObservation, d.studentAccuracy, d.mealQuality, d.healthyEnvironment, d.sanitation, d.instructions, d.photoId ? 'Yes' : 'No']],
  },
  students: {
    headers: ['Grade', 'Girls', 'Boys', 'Total', 'Programme officer', 'Telephone', 'Monitoring officer'],
    rows: d => d.rows.map(r => [r.grade, r.girls, r.boys, r.girls + r.boys, d.officerName, d.phone, d.monitoringOfficer]),
  },
  nutrition: {
    headers: ['Term', 'Checkpoint', 'Student ID', 'Student name', 'Grade', 'Age years', 'Age months', 'Height (cm)', 'Weight (kg)', 'BMI', 'Measurement date'],
    rows: d => d.students.map(s => [d.term, d.checkpoint, s.studentKey, s.name, s.grade, s.ageYears, s.ageMonths, s.height, s.weight, s.bmi, s.measuredAt]),
  },
  expenditure: {
    headers: ['Amount (LKR)'],
    rows: d => [[d.amount]],
  },
  suppliers: {
    headers: supplierFields.map(field => field.label),
    rows: d => [supplierFields.map(field => d[field.key])],
  },
};

function csvCell(value) {
  let cell = String(value ?? '');
  // Protect spreadsheet readers from formula injection in free-text fields.
  if (typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+\-@])/.test(cell)) cell = "'" + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

export function buildReportCsv(kind, records) {
  const format = formats[kind];
  const metadata = ['School census number', 'School', 'Reporting period', 'Report ID', 'Submitted revision', 'Submitted at'];
  const headers = kind === 'suppliers' ? [...format.headers, ...metadata] : [...metadata, ...format.headers];
  const rows = records.flatMap(record => {
    const scope = [record.schoolCensus, record.schoolName, record.period, record.id, record.submittedVersion ?? record.version, record.submittedAt?.toISOString()];
    return format.rows(record.submittedData).map(row => kind === 'suppliers' ? [...row, ...scope] : [...scope, ...row]);
  });
  return '\uFEFF' + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
