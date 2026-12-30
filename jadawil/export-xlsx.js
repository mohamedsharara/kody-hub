/* بناء ملف الإكسل من الجداول — مع كشف أعمدة المعادلات تلقائيًا من البيانات نفسها
   منفصل عن الواجهة عشان ينفع نختبره لوحده. */

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const TOL = 0.011;          // فرق مسموح بين القيمة المطبوعة والناتج المحسوب
const MIN_ROWS = 5;         // أقل عدد صفوف يقدر يثبت علاقة
const MIN_SHARE = 0.7;      // نسبة الصفوف المطابقة المطلوبة عشان نعتبر العلاقة حقيقية

const ID_HEADER_HINTS = ['رقم', 'الاسم', 'الفصل', 'ملاحظات', 'اسم'];

function toLatin(s) {
  return String(s).replace(/[٠-٩]/g, d => String(AR_DIGITS.indexOf(d)));
}

export function isNum(v) {
  if (typeof v === 'number') return Number.isFinite(v);
  const t = toLatin(String(v ?? '')).replace(/[٫،,]/g, '.').trim();
  if (!t || !/\d/.test(t)) return false;
  return Number.isFinite(Number(t));
}

export function num(v) {
  if (typeof v === 'number') return v;
  return Number(toLatin(String(v ?? '')).replace(/[٫،,]/g, '.').trim());
}

export function colLetter(c) {
  let n = c + 1, s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function headerText(h) {
  return String(h ?? '').replace(/\s+/g, ' ').trim();
}

function looksLikeId(h) {
  const t = headerText(h);
  if (!t) return false;
  if (t === 'م' || t === '#' || t === 'No' || t === 'no') return true;
  return ID_HEADER_HINTS.some(k => t.includes(k));
}

/* الأعمدة المرشحة: أغلب خاناتها أرقام ومش أعمدة تعريف */
function numericColumns(columns, rows) {
  const out = [];
  for (let c = 0; c < columns.length; c++) {
    if (looksLikeId(columns[c])) continue;
    let nums = 0, filled = 0;
    const seen = new Set();
    for (const r of rows) {
      const v = r[c];
      if (v === null || v === undefined || String(v).trim() === '') continue;
      filled++;
      if (isNum(v)) { nums++; seen.add(num(v)); }
    }
    if (filled >= 3 && nums / filled >= 0.6 && seen.size >= 3) out.push(c);
  }
  return out;
}

function subsets(arr, size) {
  const res = [];
  const walk = (start, cur) => {
    if (cur.length === size) { res.push(cur.slice()); return; }
    for (let i = start; i < arr.length; i++) { cur.push(arr[i]); walk(i + 1, cur); cur.pop(); }
  };
  walk(0, []);
  return res;
}

/* كشف علاقة عمود على أعمدة تانية من البيانات نفسها.
   بيرجع Map: index العمود -> {kind, parts, k, rows:[أرقام الصفوف المطابقة], support, share} */
export function detectRelations(columns, rows) {
  const rels = new Map();
  const cand = numericColumns(columns, rows);
  if (cand.length < 2 || !rows.length) return rels;

  for (const outCol of cand) {
    const outVals = rows.map(r => (isNum(r[outCol]) ? num(r[outCol]) : null));
    const evaluable = outVals.filter(v => v !== null).length;
    if (evaluable < MIN_ROWS) continue;

    const inputs = cand.filter(c => c !== outCol);
    let best = null;

    const consider = (kind, parts, k) => {
      const matchRows = [];
      let checked = 0;
      for (let i = 0; i < rows.length; i++) {
        if (outVals[i] === null) continue;
        const vals = parts.map(p => (isNum(rows[i][p]) ? num(rows[i][p]) : null));
        if (vals.some(v => v === null)) continue;
        checked++;
        let calc;
        if (kind === 'sum') calc = vals.reduce((a, b) => a + b, 0);
        else if (kind === 'diff') calc = vals[0] - vals[1];
        else calc = vals[0] / k;
        if (Math.abs(calc - outVals[i]) <= TOL) matchRows.push(i);
      }
      if (checked < MIN_ROWS) return;
      const share = matchRows.length / checked;
      if (share < MIN_SHARE) return;
      const score = [matchRows.length, -parts.length];
      if (!best || score[0] > best.support || (score[0] === best.support && parts.length < best.parts.length)) {
        best = { kind, parts, k, rows: matchRows, support: matchRows.length, checked, share };
      }
    };

    // جمع: 1..4 أعمدة
    for (let size = 1; size <= Math.min(4, inputs.length); size++) {
      for (const s of subsets(inputs, size)) consider('sum', s);
      if (best && best.share >= 0.999 && size >= 2) break; // لقينا علاقة كاملة بسيطة
    }

    // فرق: عمودين
    if (!best) for (const s of subsets(inputs, 2)) consider('diff', s);

    // نسبة: عمود واحد ÷ ثابت
    if (!best) {
      for (const a of inputs) {
        const ratios = [];
        for (let i = 0; i < rows.length; i++) {
          if (outVals[i] === null || !isNum(rows[i][a])) continue;
          const d = num(rows[i][a]);
          if (d === 0) continue;
          ratios.push(d / outVals[i]);
        }
        if (ratios.length < MIN_ROWS) continue;
        const k = ratios[0];
        if (Math.abs(k) < 1e-9) continue;
        if (ratios.every(x => Math.abs(x - k) <= Math.abs(k) * 1e-4 + 1e-6)) consider('ratio', [a], k);
      }
    }

    if (best) rels.set(outCol, best);
  }
  return rels;
}

function formulaFor(rel, rn) {
  const refs = rel.parts.map(c => colLetter(c) + rn);
  if (rel.kind === 'sum') return refs.join('+');
  if (rel.kind === 'diff') return `${refs[0]}-${refs[1]}`;
  const k = Math.round(rel.k * 10000) / 10000;
  return `${refs[0]}/${k}`;
}

function valueFor(rel, row) {
  const vals = rel.parts.map(p => num(row[p]));
  if (rel.kind === 'sum') return vals.reduce((a, b) => a + b, 0);
  if (rel.kind === 'diff') return vals[0] - vals[1];
  return vals[0] / rel.k;
}

/* يحوّل ورقة واحدة إلى صفوف + خلايا معادلات */
export function buildSheetData(sh, { asNumbers = true } = {}) {
  const cols = (sh.columns || []).slice();
  const review = null; // من غير عمود إضافي
  const rawRows = sh.rows || [];
  const rels = sh.relations instanceof Map ? sh.relations : detectRelations(cols, rawRows);

  const rows = rawRows.map((r, ri) => {
    const out = [];
    for (let c = 0; c < cols.length; c++) {
      const v = String(r[c] ?? '');
      if (review && c === cols.length - 1) { out.push(review[ri] || ''); continue; }
      out.push(asNumbers && v.trim() !== '' && isNum(v) ? num(v) : v);
    }
    return out;
  });

  const formulas = [];
  rels.forEach((rel, outCol) => {
    const set = new Set(rel.rows);
    rel.rows.forEach(i => {
      const rn = i + 2; // الصف الأول عناوين
      formulas.push({ r: rn, c: outCol, f: formulaFor(rel, rn), v: valueFor(rel, rawRows[i]) });
    });
    // أي صف مش مطابق يفضل قيمة زي ما هي
    void set;
  });

  return { header: cols, rows, formulas, relations: rels };
}

/* وصف مختصر للعلاقات — للعرض في الواجهة */
export function describeRelations(header, rels) {
  const out = [];
  rels.forEach((rel, col) => {
    const name = headerText(header[col]);
    const parts = rel.parts.map(p => headerText(header[p])).join(' + ');
    const kindTxt = rel.kind === 'sum' ? `مجموع (${parts})` : rel.kind === 'diff' ? `فرق (${parts})` : `نسبة من ${parts}`;
    out.push({ col, name, text: `عمود «${name}» = ${kindTxt} — اتحوّل لمعادلة في ${rel.support} صف من ${rel.checked}` });
  });
  return out;
}

/* يبني workbook كامل من أوراق التطبيق */
export function makeWorkbook(XLSX, sheets, usedNames = new Set()) {
  const wb = XLSX.utils.book_new();

  sheets.forEach((sh, idx) => {
    const data = buildSheetData(sh);
    const groups = Array.isArray(sh.headerGroups) ? sh.headerGroups : [];
    const twoLevel = groups.length > 0;
    const groupRow = twoLevel ? data.header.map(() => '') : null;
    if (twoLevel) groups.forEach(g => { groupRow[g.from] = g.name; });
    const aoa = twoLevel ? [groupRow, data.header, ...data.rows] : [data.header, ...data.rows];
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    const rowShift = twoLevel ? 1 : 0;
    data.formulas.forEach(f => {
      const addr = colLetter(f.c) + (f.r + rowShift);
      const cell = ws[addr] || {};
      cell.t = 'n';
      cell.f = f.f;
      if (Number.isFinite(f.v)) cell.v = f.v;
      if (f.z) cell.z = f.z;
      ws[addr] = cell;
    });

    const dir = (sh.dir === 'ltr' || sh.dir === 'rtl') ? sh.dir : 'rtl';
    ws['!views'] = [{ RTL: dir === 'rtl' }];

    ws['!cols'] = data.header.map((h, c) => {
      const lens = [String(h).length * 1.3, ...data.rows.slice(0, 200).map(r => String(r[c] ?? '').length)];
      return { wch: Math.min(42, Math.max(7, Math.ceil(Math.max(...lens)) + 2)) };
    });

    const lastCol = Math.max(0, data.header.length - 1);
    const lastRow = Math.max(1, aoa.length - 1);
    ws['!autofilter'] = { ref: `${colLetter(0)}${1 + rowShift}:${colLetter(lastCol)}${lastRow}` };
    if (twoLevel) {
      const merges = [];
      groups.forEach(g => { if (g.to > g.from) merges.push({ s: { r: 0, c: g.from }, e: { r: 0, c: g.to } }); });
      // أعمدة التعريف تمتد عموديًا على صفّي العناوين
      const inGroup = new Set();
      groups.forEach(g => { for (let c = g.from; c <= g.to; c++) inGroup.add(c); });
      data.header.forEach((h, c) => { if (!inGroup.has(c)) merges.push({ s: { r: 0, c }, e: { r: 1, c } }); });
      ws['!merges'] = merges;
    }

    let name = String(sh.name || `ورقة${idx + 1}`).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 28).trim() || `ورقة${idx + 1}`;
    const base = name;
    let k = 2;
    while (usedNames.has(name)) name = `${base.slice(0, 25)} ${k++}`;
    usedNames.add(name);

    XLSX.utils.book_append_sheet(wb, ws, name);
  });

  return wb;
}
