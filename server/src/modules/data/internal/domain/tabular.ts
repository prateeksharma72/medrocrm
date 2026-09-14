import ExcelJS from 'exceljs';
import Papa from 'papaparse';

/**
 * CSV and XLSX into one shape: a header row and string cells (FR-12.2).
 *
 * Everything is a string here. Typing a cell — is "0044" a number? is
 * "2026-01-02" a date? — is the mapping's job, done against the field it lands
 * in, not a guess made before anyone knows.
 *
 * `exceljs`, not `xlsx`: the npm `xlsx` package is frozen at a release with
 * open high-severity advisories, which the CI dependency audit (NFR-04) fails.
 */
export interface ParsedTable {
  readonly format: 'csv' | 'xlsx';
  readonly headers: string[];
  readonly rows: string[][];
}

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 50_000;

export class TabularError extends Error {}

export function formatOf(filename: string): 'csv' | 'xlsx' | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  return null;
}

export async function parseTable(filename: string, body: Uint8Array): Promise<ParsedTable> {
  const format = formatOf(filename);
  if (!format) throw new TabularError('Upload a .csv or .xlsx file.');
  if (body.byteLength > MAX_IMPORT_BYTES) {
    throw new TabularError('An import file may be at most 10 MB.');
  }

  const grid = format === 'csv' ? parseCsv(body) : await parseXlsx(body);
  const [headerRow, ...rest] = grid;
  if (!headerRow || headerRow.every((cell) => cell.trim() === '')) {
    throw new TabularError('The file has no header row.');
  }

  const rows = rest.filter((row) => row.some((cell) => cell.trim() !== ''));
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new TabularError(`An import may have at most ${MAX_IMPORT_ROWS} rows.`);
  }

  // A blank or repeated header would make the mapping ambiguous.
  const seen = new Map<string, number>();
  const headers = headerRow.map((raw, index) => {
    const base = raw.trim() || `Column ${index + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });

  return { format, headers, rows };
}

function parseCsv(body: Uint8Array): string[][] {
  const text = Buffer.from(body).toString('utf8').replace(/^﻿/, '');
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' });
  return parsed.data.map((row) => row.map((cell) => String(cell ?? '')));
}

async function parseXlsx(body: Uint8Array): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(body) as unknown as ArrayBuffer);
  } catch {
    throw new TabularError('The .xlsx file could not be read.');
  }

  const sheet = workbook.worksheets[0];
  if (!sheet) return [];

  const width = sheet.columnCount;
  const grid: string[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    for (let column = 1; column <= width; column += 1) {
      // `.text` is the displayed value — a formula's result, never the formula.
      cells.push(row.getCell(column).text ?? '');
    }
    grid.push(cells);
  });
  return grid;
}
