// Laboratory reports as small PDF files, written by hand: one page, built-in fonts.

/** @param {string} s */
const escape = (s) => s.replace(/[\\()]/g, '\\$&');

/**
 * @param {{ title: string, subtitle: string, facts: [string, string][], table: { head: string[], rows: string[][] }, notes: string[] }} report
 * @returns {Buffer}
 */
export function reportPDF({ title, subtitle, facts, table, notes }) {
  let out = '';
  const text = (x, y, size, value, font = 'F1', color = '0.055 0.165 0.18') => (out += `BT ${color} rg /${font} ${size} Tf ${x} ${y} Td (${escape(value)}) Tj ET\n`);
  const line = (y, width = 0.5) => (out += `0.6 0.72 0.71 RG ${width} w 56 ${y} m 539 ${y} l S\n`);

  out += '0.055 0.165 0.18 rg 0 752 595 90 re f\n';
  text(56, 800, 11, 'Gluon Springs   /   Spring laboratory', 'F1', '0.78 0.9 0.9');
  text(56, 772, 22, title, 'F2', '1 1 1');
  text(56, 724, 11, subtitle);
  let y = 694;
  for (const [name, value] of facts) {
    text(56, y, 10, name, 'F1', '0.3 0.4 0.4');
    text(210, y, 10, value);
    y -= 17;
  }
  y -= 16;
  const columns = [56, ...table.head.slice(1).map((_, i) => 230 + (i * 309) / (table.head.length - 1))];
  table.head.forEach((h, i) => text(columns[i], y, 9, h, 'F2'));
  line((y -= 7), 1.5);
  for (const row of table.rows) {
    y -= 17;
    row.forEach((cell, i) => text(columns[i], y, 10, cell, i ? 'F1' : 'F2'));
    line(y - 6);
  }
  y -= 40;
  for (const note of notes) {
    text(56, y, 9.5, note, 'F1', '0.3 0.4 0.4');
    y -= 14;
  }

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(out, 'latin1')} >>\nstream\n${out}endstream`,
    `<< /Title (${escape(title)}) /Author (Gluon Springs) >>`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(pdf, 'latin1');
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const start = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
