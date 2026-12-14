import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as fontkit from 'fontkit';
import { supplierFields } from './supplier-fields.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARGIN = 42.52; // 15 mm on every sheet.
const A4 = [595.276, 841.89];
const A4_LANDSCAPE = [841.89, 595.276];
const A3_LANDSCAPE = [1190.551, 841.89];
const C = { navy: rgb(.063, .165, .298), ink: rgb(.15, .22, .30), muted: rgb(.36, .43, .50), line: rgb(.80, .85, .90), pale: rgb(.94, .96, .98), white: rgb(1, 1, 1) };
const TITLES = {
  monitoring: ["Officers' Monitoring Report", 'Annex 03'],
  students: ['Student Numbers', 'Annex 07'],
  nutrition: ["Report on Students' Nutritional Status", 'Annex 08'],
  expenditure: ['Monthly Expenditure Summary', 'Annex 10'],
  suppliers: ['Supplier Register', 'Supplier records'],
};
const dataOf = (record) => record.submittedData ?? record.data ?? {};
const revisionOf = (record) => record.submittedVersion ?? record.version ?? 1;
const value = (v) => v == null || v === '' ? '—' : String(v);
const int = (v) => Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0;
const yearOf = (record) => String(record.period ?? '').slice(0, 4);
const stamp = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
const date = (v) => {
  if (!v) return '—';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(v);
  return Number.isNaN(d.valueOf()) ? s : new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', dateStyle: 'medium' }).format(d);
};
function cents(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null;
  const [whole, decimal = ''] = s.split('.');
  return BigInt(whole) * 100n + BigInt(decimal.padEnd(2, '0'));
}
function amount(v) {
  const n = typeof v === 'bigint' ? v : cents(v);
  if (n == null) return '—';
  return `${(n / 100n).toLocaleString('en-US')}.${String(n % 100n).padStart(2, '0')}`;
}
function latestBySchool(records) {
  const map = new Map();
  for (const r of records) {
    const prev = map.get(Number(r.schoolId));
    if (!prev || Number(r.version ?? 0) > Number(prev.version ?? 0) ||
      new Date(r.updatedAt ?? 0).valueOf() > new Date(prev.updatedAt ?? 0).valueOf()) map.set(Number(r.schoolId), r);
  }
  return map;
}
function schoolScope(schools, records, filters) {
  const source = schools.length ? schools : [...new Map(records.map((r) => [Number(r.schoolId), { id: Number(r.schoolId), name: r.schoolName || `School ${r.schoolId}`, census: '' }])).values()];
  return source.filter((s) => !filters.schoolId || filters.schoolId === 'all' || Number(filters.schoolId) === Number(s.id))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

async function fontSet(pdf) {
  pdf.registerFontkit(fontkit);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const candidates = [process.env.PDF_FONT_PATH, path.join(ROOT, 'public/fonts/NotoSansSinhala.ttf'), path.join(ROOT, 'public/fonts/NotoSansTamil.ttf')].filter(Boolean);
  const extras = [];
  for (const candidate of [...new Set(candidates)]) {
    try { extras.push(await pdf.embedFont(await readFile(candidate), { subset: false })); }
    catch (error) {
      if (candidate === process.env.PDF_FONT_PATH) throw new Error(`Unable to load PDF_FONT_PATH: ${error.message}`);
      if (error.code !== 'ENOENT') throw error;
    }
  }
  let extraBold = null;
  if (process.env.PDF_BOLD_FONT_PATH) extraBold = await pdf.embedFont(await readFile(process.env.PDF_BOLD_FONT_PATH), { subset: true });
  return { regular, bold, extras, extraBold, supported: new Map([regular, bold, ...extras, ...(extraBold ? [extraBold] : [])].map((f) => [f, new Set(f.getCharacterSet())])) };
}

class ReportCanvas {
  constructor(pdf, fonts, images, kind, filters, user, pageSize) {
    Object.assign(this, { pdf, fonts, images, kind, filters, user, pageSize });
    this.width = pageSize[0]; this.height = pageSize[1]; this.contentWidth = this.width - MARGIN * 2;
    this.generatedAt = stamp(); this.unsupported = false;
    this.page = null; this.y = 0; this.pageDescriptors = [];
  }
  segments(input, bold = false) {
    const text = String(input ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    const primary = bold ? this.fonts.bold : this.fonts.regular;
    const choices = [primary, ...(bold && this.fonts.extraBold ? [this.fonts.extraBold] : []), ...this.fonts.extras];
    const result = [];
    for (const char of Array.from(text)) {
      let ch = char === '\t' ? ' ' : char;
      if (ch === '\n' || ch === '\r') ch = ' ';
      const cp = ch.codePointAt(0);
      let f = choices.find((candidate) => this.fonts.supported.get(candidate).has(cp));
      if (!f) {
        if (ch === '\u200D' || ch === '\u200C') f = result.at(-1)?.font || this.fonts.extras[0] || primary;
        else { this.unsupported = true; ch = '?'; f = primary; }
      }
      if (result.at(-1)?.font === f) result.at(-1).text += ch;
      else result.push({ text: ch, font: f });
    }
    return result;
  }
  textWidth(text, size = 9, bold = false) {
    return this.segments(text, bold).reduce((sum, p) => sum + p.font.widthOfTextAtSize(p.text, size), 0);
  }
  text(text, x, y, { size = 9, bold = false, color = C.ink, align = 'left', width = 0 } = {}) {
    const parts = this.segments(text, bold);
    const total = parts.reduce((sum, p) => sum + p.font.widthOfTextAtSize(p.text, size), 0);
    let dx = x + (align === 'right' ? width - total : align === 'center' ? (width - total) / 2 : 0);
    for (const part of parts) {
      this.page.drawText(part.text, { x: dx, y, size, font: part.font, color });
      dx += part.font.widthOfTextAtSize(part.text, size);
    }
  }
  wrap(text, width, size = 9, bold = false) {
    const out = [];
    const paragraphs = String(text ?? '').replace(/\r/g, '').split('\n');
    for (const paragraph of paragraphs) {
      const words = paragraph.split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); continue; }
      let line = '';
      for (const word of words) {
        const proposal = line ? `${line} ${word}` : word;
        if (this.textWidth(proposal, size, bold) <= width) { line = proposal; continue; }
        if (line) { out.push(line); line = ''; }
        if (this.textWidth(word, size, bold) <= width) { line = word; continue; }
        const glyphs = typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word), (s) => s.segment) : Array.from(word);
        for (const glyph of glyphs) {
          if (line && this.textWidth(line + glyph, size, bold) > width) { out.push(line); line = ''; }
          line += glyph;
        }
      }
      if (line) out.push(line);
    }
    return out.length ? out : [''];
  }
  paragraph(text, { size = 9, bold = false, color = C.ink, gap = 7, width = this.contentWidth } = {}) {
    const lines = this.wrap(text, width, size, bold);
    for (const line of lines) {
      if (this.y < MARGIN + 30) this.newPage(this.currentSubtitle, true);
      this.text(line, MARGIN, this.y, { size, bold, color });
      this.y -= size * 1.35;
    }
    this.y -= gap;
  }
  newPage(subtitle = '', continued = false) {
    this.currentSubtitle = subtitle;
    this.page = this.pdf.addPage(this.pageSize);
    this.pageDescriptors.push({ page: this.page, subtitle });
    const top = this.height - MARGIN;
    for (const [image, x] of [[this.images.emblem, MARGIN], [this.images.zone, this.width - MARGIN - 40]]) {
      if (!image) continue;
      const scale = Math.min(40 / image.width, 42 / image.height);
      this.page.drawImage(image, { x: x + (40 - image.width * scale) / 2, y: top - 42, width: image.width * scale, height: image.height * scale });
    }
    const centerX = MARGIN + 48; const centerWidth = this.contentWidth - 96;
    this.text('Government Nutrition Programme for Schoolchildren - Provision of Meals', centerX, top - 4, { size: this.width < 700 ? 8 : 9, bold: true, color: C.navy, align: 'center', width: centerWidth });
    this.text(TITLES[this.kind][0], centerX, top - 23, { size: this.width < 700 ? 15 : 17, bold: true, color: C.navy, align: 'center', width: centerWidth });
    this.text(`${TITLES[this.kind][1]}${continued ? ' - continued' : ''}`, centerX, top - 38, { size: 8.5, color: C.muted, align: 'center', width: centerWidth });
    this.page.drawLine({ start: { x: MARGIN, y: top - 52 }, end: { x: this.width - MARGIN, y: top - 52 }, thickness: .8, color: C.line });
    this.y = top - 68;
    if (subtitle) this.paragraph(subtitle, { size: 9, bold: true, color: C.navy, gap: 7 });
    return this.page;
  }
  cell(x, top, width, height, text, { fill = C.white, color = C.ink, bold = false, size = 8.2, align = 'left', lines = null } = {}) {
    this.page.drawRectangle({ x, y: top - height, width, height, color: fill, borderColor: C.line, borderWidth: .45 });
    const wrapped = lines || this.wrap(text, width - 8, size, bold);
    let y = top - 5 - size;
    for (const line of wrapped) {
      this.text(line, x + 4, y, { size, bold, color, align, width: width - 8 });
      y -= size * 1.3;
    }
  }
  table(columns, rows, { fontSize = 8.5, headerSize = 8, headerHeight = null, customHeader = null, bottom = MARGIN + 32, rowMin = 23 } = {}) {
    const lineHeight = fontSize * 1.3;
    const widths = columns.map((col) => col.width);
    const plainHeight = headerHeight || Math.max(...columns.map((col) => this.wrap(col.label, col.width - 8, headerSize, true).length)) * headerSize * 1.3 + 11;
    const drawHeader = () => {
      if (customHeader) { customHeader(this, this.y); this.y -= headerHeight; return; }
      let x = MARGIN;
      for (const col of columns) { this.cell(x, this.y, col.width, plainHeight, col.label, { fill: C.navy, color: C.white, bold: true, size: headerSize, align: col.align || 'left' }); x += col.width; }
      this.y -= plainHeight;
    };
    const headHeight = customHeader ? headerHeight : plainHeight;
    if (this.y - headHeight - rowMin < bottom) this.newPage(this.currentSubtitle, true);
    drawHeader();
    for (let ri = 0; ri < rows.length; ri++) {
      const row = rows[ri];
      let cells = columns.map((col, ci) => this.wrap(value(row[ci]), widths[ci] - 8, fontSize, false));
      let remaining = Math.max(...cells.map((lines) => lines.length));
      while (remaining > 0) {
        let availableLines = Math.floor((this.y - bottom - 10) / lineHeight);
        if (availableLines < 1 || this.y - Math.max(rowMin, Math.min(remaining, availableLines) * lineHeight + 10) < bottom) {
          this.newPage(this.currentSubtitle, true); drawHeader();
          availableLines = Math.floor((this.y - bottom - 10) / lineHeight);
        }
        const take = Math.min(remaining, Math.max(1, availableLines));
        const height = Math.max(rowMin, take * lineHeight + 10);
        let x = MARGIN;
        columns.forEach((col, ci) => {
          this.cell(x, this.y, col.width, height, '', { fill: ri % 2 ? C.pale : C.white, size: fontSize, align: col.align || 'left', lines: cells[ci].slice(0, take) });
          x += col.width; cells[ci] = cells[ci].slice(take);
        });
        this.y -= height; remaining -= take;
      }
    }
    this.y -= 11;
  }
  signatures(labels) {
    const gap = 24; const width = (this.contentWidth - gap * (labels.length - 1)) / labels.length;
    const labelLines = labels.map((label) => this.wrap(label, width, 8.5, true));
    const maxLines = Math.max(...labelLines.map((lines) => lines.length));
    const height = 80 + maxLines * 10;
    if (this.y - height < MARGIN + 25) this.newPage(this.currentSubtitle, true);
    labels.forEach((label, i) => {
      const x = MARGIN + i * (width + gap); const top = this.y;
      this.page.drawLine({ start: { x, y: top - 43 }, end: { x: x + width, y: top - 43 }, thickness: .6, color: C.muted });
      const lines = labelLines[i];
      lines.forEach((line, j) => this.text(line, x, top - 55 - j * 10, { size: 8.5, bold: true }));
      this.text('Date: __________________', x, top - 67 - maxLines * 10, { size: 8 });
    });
    this.y -= height;
  }
  footer() {
    const total = this.pdf.getPageCount();
    this.pageDescriptors.forEach(({ page }, i) => {
      this.page = page;
      this.text(`Gampola Education Zone    Generated ${this.generatedAt} (Asia/Colombo)`, MARGIN, 27, { size: 7, color: C.muted });
      this.text(`Page ${i + 1} of ${total}`, this.width - MARGIN - 70, 27, { size: 7, color: C.muted, align: 'right', width: 70 });
      if (this.unsupported) this.text('Some characters could not render. Configure a Unicode PDF font before using this report.', MARGIN, 15, { size: 7, color: rgb(.65, .18, .12) });
    });
  }
}

function recordProvenance(r) {
  return `Report ${r.id}    Revision ${revisionOf(r)}    Submitted: ${date(r.submittedAt)}    Recorded by: ${value(r.authorName)}`;
}
function schoolName(r, schools) { return r.schoolName || schools.find((s) => Number(s.id) === Number(r.schoolId))?.name || `School ${r.schoolId}`; }

async function monitoring(ctx, records, schools, filters, single, readPhoto) {
  if (!single) {
    ctx.newPage(`Education Zone: Gampola    Reporting month: ${value(filters.month || records[0]?.period)}`);
    ctx.paragraph(`${records.length} submitted visits from ${new Set(records.map((r) => r.schoolId)).size} schools. Each visit is followed by its complete observations and signature spaces.`, { gap: 10 });
    if (!records.length) return ctx.paragraph('No submitted records for the selected scope.');
    const widths = [ctx.contentWidth * .38, ctx.contentWidth * .30, ctx.contentWidth * .16, ctx.contentWidth * .16];
    ctx.table(['School', 'Officer', 'Visit date', 'Report / revision'].map((label, i) => ({ label, width: widths[i] })), records.map((r) => {
      const d = dataOf(r); return [schoolName(r, schools), d.officerName || r.authorName, d.visitDate, `${r.id} / ${revisionOf(r)}`];
    }));
  }
  if (!records.length && single) { ctx.newPage('Education Zone: Gampola'); ctx.paragraph('No submitted records for the selected scope.'); }
  for (const r of records) {
    const d = dataOf(r);
    ctx.newPage(`${schoolName(r, schools)}    Reporting month: ${value(r.period)}`);
    ctx.paragraph(`Officer: ${value(d.officerName || r.authorName)}    Education Zone: Gampola    Visit date: ${value(d.visitDate)}`);
    ctx.paragraph(recordProvenance(r), { size: 7.5, color: C.muted, gap: 10 });
    const labels = [
      ['Maintenance of files', d.filesObservation],
      ['Accuracy of student numbers', d.studentAccuracy],
      ['Provision of meals: menus, portions and food quality', d.mealQuality],
      ['Healthy school environment and healthy habits', d.healthyEnvironment],
      ['Sanitation and water: availability, use and maintenance', d.sanitation],
      ['Instructions given to the principal', d.instructions],
    ];
    ctx.table([{ label: 'Recommendations and observations', width: 205 }, { label: 'Officer’s observations', width: ctx.contentWidth - 205 }], labels, { fontSize: 9, rowMin: 28 });
    ctx.signatures(["Officer's signature", 'Official stamp']);
    if (d.photoId && readPhoto) {
      const photo = await readPhoto(d.photoId);
      if (photo) {
        ctx.newPage(`${schoolName(r, schools)}    Visit date: ${value(d.visitDate)}    Report ${r.id} — Visit photo`);
        const image = await ctx.pdf.embedJpg(Uint8Array.from(photo));
        const size = image.scaleToFit(ctx.contentWidth, ctx.y - MARGIN - 24);
        ctx.page.drawImage(image, { ...size, x: MARGIN + (ctx.contentWidth - size.width) / 2, y: ctx.y - size.height });
      }
    }
  }
}

function studentsHeader(columns) {
  return (ctx, top) => {
    let x = MARGIN;
    for (let i = 0; i < 3; i++) { ctx.cell(x, top, columns[i].width, 60, columns[i].label, { fill: C.navy, color: C.white, bold: true, size: 8 }); x += columns[i].width; }
    const gradeStart = x; const gradeWidth = columns.slice(3, 29).reduce((sum, c) => sum + c.width, 0);
    ctx.cell(x, top, gradeWidth, 18, 'Grade', { fill: C.navy, color: C.white, bold: true, size: 8, align: 'center' });
    for (let grade = 1; grade <= 13; grade++) {
      const first = columns[3 + (grade - 1) * 2]; const second = columns[4 + (grade - 1) * 2];
      ctx.cell(x, top - 18, first.width + second.width, 20, String(grade), { fill: C.pale, bold: true, size: 8, align: 'center' });
      ctx.cell(x, top - 38, first.width, 22, 'G', { fill: C.pale, bold: true, size: 8, align: 'center' });
      ctx.cell(x + first.width, top - 38, second.width, 22, 'B', { fill: C.pale, bold: true, size: 8, align: 'center' });
      x += first.width + second.width;
    }
    const specialWidth = columns[29].width + columns[30].width;
    ctx.cell(x, top, specialWidth, 38, 'Special\neducation', { fill: C.navy, color: C.white, bold: true, size: 7.4, align: 'center' });
    ctx.cell(x, top - 38, columns[29].width, 22, 'G', { fill: C.pale, bold: true, size: 8, align: 'center' });
    ctx.cell(x + columns[29].width, top - 38, columns[30].width, 22, 'B', { fill: C.pale, bold: true, size: 8, align: 'center' }); x += specialWidth;
    ctx.cell(x, top, columns.slice(31, 34).reduce((sum, c) => sum + c.width, 0), 38, 'Grand total', { fill: C.navy, color: C.white, bold: true, size: 8, align: 'center' });
    for (let i = 31; i < 34; i++) { ctx.cell(x, top - 38, columns[i].width, 22, ['G', 'B', 'Total'][i - 31], { fill: C.pale, bold: true, size: 7.5, align: 'center' }); x += columns[i].width; }
    ctx.cell(x, top, columns[34].width, 60, 'Monitoring\nofficer’s name', { fill: C.navy, color: C.white, bold: true, size: 8 });
  };
}

function periodLabel(filters, records) {
  return filters.archive==='1' ? filters.month?.slice(0,4) : (filters.month || records[0]?.period || filters.year);
}

function students(ctx, records, schools, filters) {
  const selectedSchools = schoolScope(schools, records, filters); const latest = latestBySchool(records);
  ctx.newPage(`Province: Central    District: Kandy    Education Zone: Gampola    Reporting period: ${value(periodLabel(filters, records))}`);
  ctx.paragraph('G = Girls    B = Boys. Special education students are counted once, separately from Grades 1–13. Totals include submitted schools only.', { size: 8.5 });
  if (!records.length) return ctx.paragraph('No submitted records for the selected scope.');
  ctx.paragraph(`${latest.size} schools submitted of ${selectedSchools.length} schools in scope. Programme officer names and telephone numbers are listed after the main table.`, { size: 8.5, gap: 11 });
  const widths = [24, 53, 143, ...Array(28).fill(24), 29, 29, 34, 150];
  const scale = ctx.contentWidth / widths.reduce((sum, n) => sum + n, 0);
  const columns = widths.map((width, i) => ({ width: width * scale, label: ['No.', 'School\ncensus no.', 'School name'][i] || '', align: i >= 3 && i <= 33 ? 'right' : 'left' }));
  const totals = Array(31).fill(0);
  const rows = selectedSchools.map((school, idx) => {
    const r = latest.get(Number(school.id));
    if (!r) return [idx + 1, school.census, `${school.name}\nNo submission`, ...Array(31).fill('—'), '—'];
    const d = dataOf(r); const grades = new Map((d.rows || []).map((row) => [String(row.grade), row]));
    const numbers = [...Array.from({ length: 13 }, (_, i) => String(i + 1)), 'special'].flatMap((g) => [int(grades.get(g)?.girls), int(grades.get(g)?.boys)]);
    const girls = numbers.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0); const boys = numbers.filter((_, i) => i % 2).reduce((a, b) => a + b, 0);
    const values = [...numbers, girls, boys, girls + boys]; values.forEach((v, i) => { totals[i] += v; });
    return [idx + 1, school.census, school.name, ...values, d.monitoringOfficer];
  });
  rows.push(['', '', 'Total (submitted)', ...totals, '']);
  ctx.table(columns, rows, { fontSize: 8, headerHeight: 60, customHeader: studentsHeader(columns), rowMin: 25 });
  ctx.signatures(['Signature of the Zonal Director of Education', 'Signature of the Provincial Director of Education']);
  ctx.newPage('Programme contact details and submission references');
  ctx.paragraph('These details are preserved separately when schools report different programme officers or telephone numbers.', { size: 9 });
  ctx.table([
    { label: 'School', width: ctx.contentWidth * .30 }, { label: 'Officer in charge of the nutrition programme', width: ctx.contentWidth * .30 },
    { label: 'Telephone number', width: ctx.contentWidth * .17 }, { label: 'Report / revision / submission date', width: ctx.contentWidth * .23 },
  ], [...latest.values()].map((r) => { const d = dataOf(r); return [schoolName(r, schools), d.officerName, d.phone, `${r.id} / ${revisionOf(r)}\n${date(r.submittedAt)}`]; }), { fontSize: 9 });
}

function nutritionHeader(columns) {
  return (ctx, top) => {
    let x = MARGIN;
    ctx.cell(x, top, columns[0].width, 70, 'Student’s name', { fill: C.navy, color: C.white, bold: true, size: 8 }); x += columns[0].width;
    ctx.cell(x, top, columns[1].width, 70, 'Age\nYears and\nmonths', { fill: C.navy, color: C.white, bold: true, size: 8 }); x += columns[1].width;
    for (let term = 1; term <= 3; term++) {
      const startIndex = 2 + (term - 1) * 4;
      const w = columns.slice(startIndex, startIndex + 4).reduce((sum, c) => sum + c.width, 0);
      ctx.cell(x, top, w, 19, `Term ${term}`, { fill: C.navy, color: C.white, bold: true, size: 8, align: 'center' });
      for (let point = 0; point < 2; point++) {
        const a = columns[startIndex + point * 2].width; const b = columns[startIndex + point * 2 + 1].width;
        ctx.cell(x, top - 19, a + b, 22, point === 0 ? 'Start of term' : 'End of term', { fill: C.pale, bold: true, size: 8, align: 'center' });
        ctx.cell(x, top - 41, a, 29, 'Height\n(cm)', { fill: C.pale, bold: true, size: 7.5, align: 'center' });
        ctx.cell(x + a, top - 41, b, 29, 'Weight\n(kg)', { fill: C.pale, bold: true, size: 7.5, align: 'center' }); x += a + b;
      }
    }
  };
}
function nutrition(ctx, records, schools, filters) {
  const year = String(filters.year || yearOf(records[0] || {})); const term = Number(filters.term || 1); const checkpoint = filters.checkpoint === 'end' ? 'end' : 'start';
  const selectedSchools = schoolScope(schools, records, filters);
  const scope = `Year: ${year}    Summary checkpoint: Term ${term}, ${checkpoint}    Education Zone: Gampola`;
  ctx.newPage(scope);
  ctx.paragraph('Zonal measurement completion summary. A completed entry has both height and weight. Blank measurements are not zero and no clinical classification is calculated.', { size: 9 });
  if (!records.length) return ctx.paragraph('No submitted records for the selected scope.');
  const selected = latestBySchool(records.filter((r) => {
    const d = dataOf(r); return Number(d.term) === term && d.checkpoint === checkpoint;
  }));
  const summaryRows = selectedSchools.map((school) => {
    const r = selected.get(Number(school.id));
    if (!r) return [school.name, 'No submission', '—', '—', '—'];
    const children = dataOf(r).students || [];
    const completed = children.filter((s) => Number(s.height) > 0 && Number(s.weight) > 0).length;
    return [school.name, 'Submitted', children.length, completed, children.length ? `${(completed / children.length * 100).toFixed(1)}%` : 'No eligible roster'];
  });
  ctx.table([
    { label: 'School', width: ctx.contentWidth * .38 }, { label: 'Submission', width: ctx.contentWidth * .16 },
    { label: 'Eligible roster', width: ctx.contentWidth * .14, align: 'right' }, { label: 'Complete pairs', width: ctx.contentWidth * .14, align: 'right' }, { label: 'Completion', width: ctx.contentWidth * .18, align: 'right' },
  ], summaryRows);
  ctx.paragraph('The following authorized student tables preserve the source Annex 08 layout across all supplied terms and checkpoints. Ages are taken from each student’s most recent reported checkpoint.', { size: 8.5, color: C.muted });
  const children = new Map();
  const pointOrder = (r) => Number(dataOf(r).term) * 2 + (dataOf(r).checkpoint === 'end' ? 1 : 0);
  const sorted = [...records].sort((a, b) => yearOf(a).localeCompare(yearOf(b)) || pointOrder(a) - pointOrder(b) || Number(revisionOf(a)) - Number(revisionOf(b)));
  for (const r of sorted) {
    const d = dataOf(r);
    for (const s of d.students || []) {
      const key = `${r.schoolId}:${s.studentKey || `${s.name}:${s.grade}`}`;
      const child = children.get(key) || { schoolId: r.schoolId, school: schoolName(r, schools), studentKey: s.studentKey, points: {}, refs: new Set() };
      Object.assign(child, { name: s.name, grade: String(s.grade), ageYears: s.ageYears, ageMonths: s.ageMonths });
      child.points[`${Number(d.term)}-${d.checkpoint}`] = { height: s.height, weight: s.weight };
      child.refs.add(`${r.id}/v${revisionOf(r)}`); children.set(key, child);
    }
  }
  const groups = new Map();
  for (const child of children.values()) {
    const key = `${child.schoolId}:${child.grade}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(child);
  }
  for (const group of [...groups.values()].sort((a, b) => a[0].school.localeCompare(b[0].school) || Number(a[0].grade) - Number(b[0].grade))) {
    ctx.newPage(`School: ${group[0].school}    Grade: ${group[0].grade}    Year: ${year}`);
    ctx.paragraph('Height is measured in centimetres; weight in kilograms. A dash means no reported measurement. Individual records are restricted to authorized users.', { size: 8, color: C.muted });
    const columns = [{ label: 'Student', width: 145 }, { label: 'Age', width: 61 }, ...Array.from({ length: 12 }, () => ({ label: '', width: (ctx.contentWidth - 206) / 12, align: 'right' }))];
    const rows = group.sort((a, b) => String(a.name).localeCompare(String(b.name))).map((child) => [
      child.name, `${int(child.ageYears)} y ${int(child.ageMonths)} m`, ...[1, 2, 3].flatMap((t) => ['start', 'end'].flatMap((p) => [child.points[`${t}-${p}`]?.height, child.points[`${t}-${p}`]?.weight])),
    ]);
    ctx.table(columns, rows, { fontSize: 8, headerHeight: 70, customHeader: nutritionHeader(columns), rowMin: 25 });
    const refs = [...new Set(group.flatMap((child) => [...child.refs]))].join(', ');
    ctx.paragraph(`Source report / revision references: ${refs}`, { size: 7.5, color: C.muted });
  }
}

function expenditure(ctx, records, schools, filters) {
  const selectedSchools = schoolScope(schools, records, filters); const latest = latestBySchool(records);
  ctx.newPage(`Education Zone: Gampola    Month: ${value(filters.month || records[0]?.period)}`);
  ctx.paragraph('Record expenditure under the month to which it relates.', { size: 9, bold: true });
  if (!records.length) return ctx.paragraph('No submitted records for the selected scope.');
  ctx.paragraph(`${latest.size} submitted schools of ${selectedSchools.length} in scope. Missing submissions are shown separately from a submitted zero.`, { size: 8.5 });
  let total = 0n;
  const rows = selectedSchools.map((s, i) => {
    const r = latest.get(Number(s.id));
    if (!r) return [i + 1, `${s.name}\nNo submission`, '—'];
    const n = cents(dataOf(r).amount); if (n != null) total += n;
    return [i + 1, s.name, amount(n)];
  });
  rows.push(['', 'Total (submitted schools)', amount(total)]);
  ctx.table([{ label: 'No.', width: 30 }, { label: 'School', width: ctx.contentWidth - 156 }, { label: 'Expenditure (Rs.)', width: 126, align: 'right' }], rows, { fontSize: 9, rowMin: 25 });
  ctx.paragraph('I certify that the above information is true and correct.', { size: 9, bold: true });
  ctx.signatures(['Deputy Director / Assistant Director of Education (Nutrition)', 'Zonal Director of Education', 'Zonal Accountant']);
  ctx.paragraph(`Source report / revision references: ${[...latest.values()].map((r) => `${r.id}/v${revisionOf(r)}`).join(', ')}`, { size: 7.5, color: C.muted });
}

/** Build an annex report from records already scoped and authorized by the caller. */
function suppliers(ctx, records, schools, filters) {
  ctx.newPage(`Reporting period: ${value(periodLabel(filters, records))}    Education Zone: Gampola`);
  if (!records.length) return ctx.paragraph('No submitted records for the selected scope.');
  const fields = [...supplierFields, { label: 'School' }];
  const widths = [104, 66, 78, 57, 54, 44, 51, 59, 79, 79, 86];
  const scale = ctx.contentWidth / widths.reduce((total, width) => total + width, 0);
  ctx.table(fields.map((field, i) => ({ label: field.label, width: widths[i] * scale })),
    records.map(r => [...supplierFields.map(field => dataOf(r)[field.key]), schoolName(r, schools)]));
}

export async function buildReportPdf({ kind, records = [], schools = [], filters = {}, user = {}, single = false, readPhoto } = {}) {
  if (!Object.hasOwn(TITLES, kind)) throw new TypeError('Unknown report kind.');
  const pdf = await PDFDocument.create();
  pdf.setTitle(`NUTRITION ZEO – Gampola: ${TITLES[kind][0]}`);
  pdf.setAuthor('Zonal Education Office – Gampola');
  pdf.setSubject(`${TITLES[kind][1]} generated from saved school nutrition submissions`);
  pdf.setProducer('NUTRITION ZEO – Gampola'); pdf.setCreator('NUTRITION ZEO – Gampola');
  const fonts = await fontSet(pdf);
  const images = {};
  for (const [key, name] of [['emblem', 'government-emblem.jpeg'], ['zone', 'zone-logo.jpeg']]) {
    try { images[key] = await pdf.embedJpg(await readFile(path.join(ROOT, 'public/assets', name))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const pageSize = kind === 'students' ? A3_LANDSCAPE : kind === 'expenditure' ? A4 : A4_LANDSCAPE;
  const ctx = new ReportCanvas(pdf, fonts, images, kind, filters, user, pageSize);
  const selected = records.filter((r) => !r.kind || r.kind === kind);
  if (kind === 'monitoring') await monitoring(ctx, selected, schools, filters, single, readPhoto);
  if (kind === 'students') students(ctx, selected, schools, filters);
  if (kind === 'nutrition') nutrition(ctx, selected, schools, filters);
  if (kind === 'expenditure') expenditure(ctx, selected, schools, filters);
  if (kind === 'suppliers') suppliers(ctx, selected, schools, filters);
  ctx.footer();
  return Buffer.from(await pdf.save());
}
