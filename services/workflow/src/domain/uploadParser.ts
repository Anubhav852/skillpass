import { parse } from "csv-parse/sync";
import ExcelJS from "exceljs";

// Reads a CSV or XLSX file and checks every row. It never stops at the first problem:
// the centre gets the full list of errors in one go. It touches no database,
// so an invalid file cannot leave partial data behind.

export interface UploadOptions {
  requirePractical: boolean;
  maxBytes: number;
  maxRows: number;
}

export interface ParsedRow {
  row: number; // the row number as the centre sees it in their spreadsheet (header is row 1)
  name: string;
  phone: string;
  attendance: number;
  marks: number;
  practicalMarks: number | null;
}

export interface RowError {
  row: number | null; // null for problems with the whole file
  field: string | null;
  code: string;
  message: string;
}

export type UploadResult = { ok: true; rows: ParsedRow[] } | { ok: false; errors: RowError[] };

interface RawRow {
  row: number;
  cells: string[];
}

const REQUIRED_HEADERS = ["name", "phone", "attendance_percent", "marks"];
const PRACTICAL_HEADER = "practical_marks";

function fileError(code: string, message: string): UploadResult {
  return { ok: false, errors: [{ row: null, field: null, code, message }] };
}

function isBlank(cells: string[]): boolean {
  return cells.every((c) => c.trim() === "");
}

function readCsv(data: Buffer): RawRow[] {
  const records = parse(data, {
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
    info: true,
  }) as unknown as { record: string[]; info: { lines: number } }[];
  return records.map((r) => ({ row: r.info.lines, cells: r.record })).filter((r) => !isBlank(r.cells));
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("richText" in value) return value.richText.map((t) => t.text).join("").trim();
    if ("text" in value) return String(value.text).trim();
  }
  return "";
}

async function readXlsx(data: Buffer): Promise<RawRow[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];
  const rows: RawRow[] = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = [];
    for (let c = 1; c <= row.cellCount; c++) cells.push(cellText(row.getCell(c).value));
    if (!isBlank(cells)) rows.push({ row: rowNumber, cells });
  });
  return rows;
}

function parseScore(
  raw: string,
  field: string,
  row: number,
  required: boolean,
  errors: RowError[],
): number | null {
  if (raw === "") {
    if (required) errors.push({ row, field, code: "REQUIRED", message: `${field} is required` });
    return null;
  }
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    errors.push({ row, field, code: "NOT_A_NUMBER", message: `${field} must be a number, found "${raw}"` });
    return null;
  }
  const n = Number(raw);
  if (n < 0 || n > 100) {
    errors.push({ row, field, code: "OUT_OF_RANGE", message: `${field} must be between 0 and 100, found ${raw}` });
    return null;
  }
  return n;
}

function validateTable(table: RawRow[], opts: UploadOptions): UploadResult {
  if (table.length === 0) return fileError("MISSING_HEADER", "The file has no header row");

  const headers = table[0].cells.map((h) => h.trim().toLowerCase());
  const needed = opts.requirePractical ? [...REQUIRED_HEADERS, PRACTICAL_HEADER] : REQUIRED_HEADERS;
  const missing = needed.filter((h) => !headers.includes(h));
  if (missing.length > 0) {
    return {
      ok: false,
      errors: missing.map((h) => ({
        row: table[0].row,
        field: h,
        code: "MISSING_HEADER",
        message: `Missing required column "${h}"`,
      })),
    };
  }

  const dataRows = table.slice(1);
  if (dataRows.length === 0) return fileError("NO_ROWS", "The file has a header but no candidate rows");
  if (dataRows.length > opts.maxRows) {
    return fileError("TOO_MANY_ROWS", `The file has ${dataRows.length} rows. The limit is ${opts.maxRows}`);
  }

  const col = (name: string) => headers.indexOf(name);
  const errors: RowError[] = [];
  const rows: ParsedRow[] = [];
  const firstRowForPhone = new Map<string, number>();

  for (const raw of dataRows) {
    const get = (name: string) => (col(name) >= 0 ? (raw.cells[col(name)] ?? "").trim() : "");
    const before = errors.length;

    const name = get("name");
    if (name === "") errors.push({ row: raw.row, field: "name", code: "REQUIRED", message: "name is required" });
    else if (name.length > 100) {
      errors.push({ row: raw.row, field: "name", code: "NAME_TOO_LONG", message: "name must be at most 100 characters" });
    }

    const phone = get("phone").replace(/[\s-]/g, "");
    if (phone === "") {
      errors.push({ row: raw.row, field: "phone", code: "REQUIRED", message: "phone is required" });
    } else if (!/^\+?\d{10,15}$/.test(phone)) {
      errors.push({
        row: raw.row,
        field: "phone",
        code: "INVALID_PHONE",
        message: "phone must be 10 to 15 digits, optionally starting with +",
      });
    } else if (firstRowForPhone.has(phone)) {
      errors.push({
        row: raw.row,
        field: "phone",
        code: "DUPLICATE_CANDIDATE",
        message: `This phone number already appears in row ${firstRowForPhone.get(phone)}`,
      });
    } else {
      firstRowForPhone.set(phone, raw.row);
    }

    const attendance = parseScore(get("attendance_percent"), "attendance_percent", raw.row, true, errors);
    const marks = parseScore(get("marks"), "marks", raw.row, true, errors);
    const practical = parseScore(get(PRACTICAL_HEADER), PRACTICAL_HEADER, raw.row, opts.requirePractical, errors);

    if (errors.length === before && attendance !== null && marks !== null) {
      rows.push({ row: raw.row, name, phone, attendance, marks, practicalMarks: practical });
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, rows };
}

export async function parseUpload(file: { filename: string; data: Buffer }, opts: UploadOptions): Promise<UploadResult> {
  const ext = file.filename.toLowerCase().split(".").pop();
  if (ext !== "csv" && ext !== "xlsx") {
    return fileError("FILE_TYPE_UNSUPPORTED", "Only .csv and .xlsx files are accepted");
  }
  if (file.data.length === 0) return fileError("FILE_EMPTY", "The file is empty");
  if (file.data.length > opts.maxBytes) {
    return fileError("FILE_TOO_LARGE", `The file is larger than ${Math.round(opts.maxBytes / 1024 / 1024)} MB`);
  }

  let table: RawRow[];
  try {
    table = ext === "csv" ? readCsv(file.data) : await readXlsx(file.data);
  } catch {
    return fileError("FILE_UNREADABLE", "The file could not be read. Check that it is a valid CSV or XLSX file");
  }
  return validateTable(table, opts);
}
