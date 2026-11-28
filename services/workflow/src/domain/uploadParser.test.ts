import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseUpload, type UploadOptions } from "./uploadParser";

const opts: UploadOptions = { requirePractical: false, maxBytes: 5 * 1024 * 1024, maxRows: 2000 };
const csv = (text: string, filename = "batch.csv") => ({ filename, data: Buffer.from(text, "utf8") });
const HEADER = "name,phone,attendance_percent,marks";

async function xlsx(rows: (string | number)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("upload parser", () => {
  it("accepts a valid CSV and keeps spreadsheet row numbers", async () => {
    const result = await parseUpload(
      csv(`${HEADER}\nAsha Menon,+910000000011,90,70\nRavi Kumar,0000000012 0,80.5,45`),
      opts,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0]).toMatchObject({ row: 2, name: "Asha Menon", attendance: 90, marks: 70, practicalMarks: null });
      expect(result.rows[1]).toMatchObject({ row: 3, phone: "00000000120", attendance: 80.5 });
    }
  });

  it("A1: reports every bad row at once, with row, field and code", async () => {
    const text = [
      HEADER,
      "Good One,+910000000011,90,70", // row 2 ok
      "Low Attend,+910000000012,120,70", // row 3 out of range
      "Bad Marks,+910000000013,90,abc", // row 4 not a number
      ",+910000000014,90,70", // row 5 missing name
      "Bad Phone,12345,90,70", // row 6 invalid phone
      "Dup Phone,+910000000011,90,70", // row 7 duplicate of row 2
    ].join("\n");
    const result = await parseUpload(csv(text), opts);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const found = result.errors.map((e) => `${e.row}:${e.field}:${e.code}`);
      expect(found).toEqual([
        "3:attendance_percent:OUT_OF_RANGE",
        "4:marks:NOT_A_NUMBER",
        "5:name:REQUIRED",
        "6:phone:INVALID_PHONE",
        "7:phone:DUPLICATE_CANDIDATE",
      ]);
      expect(result.errors[4].message).toContain("row 2");
    }
  });

  it("reports several problems in the same row", async () => {
    const result = await parseUpload(csv(`${HEADER}\n,abc,200,-5`), opts);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBe(4);
  });

  it("reports missing columns and stops there", async () => {
    const result = await parseUpload(csv("name,phone\nAsha,+910000000011"), opts);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((e) => e.code)).toEqual(["MISSING_HEADER", "MISSING_HEADER"]);
      expect(result.errors.map((e) => e.field)).toEqual(["attendance_percent", "marks"]);
    }
  });

  it("ignores header case and spacing", async () => {
    const result = await parseUpload(csv(" Name , PHONE ,Attendance_Percent, Marks \nAsha,+910000000011,90,70"), opts);
    expect(result.ok).toBe(true);
  });

  it("requires the practical column only when the rule has a practical criterion", async () => {
    const needsPractical = { ...opts, requirePractical: true };
    const noColumn = await parseUpload(csv(`${HEADER}\nAsha,+910000000011,90,70`), needsPractical);
    expect(noColumn.ok).toBe(false);
    if (!noColumn.ok) expect(noColumn.errors[0]).toMatchObject({ code: "MISSING_HEADER", field: "practical_marks" });

    const blankCell = await parseUpload(csv(`${HEADER},practical_marks\nAsha,+910000000011,90,70,`), needsPractical);
    expect(blankCell.ok).toBe(false);
    if (!blankCell.ok) expect(blankCell.errors[0]).toMatchObject({ row: 2, code: "REQUIRED", field: "practical_marks" });

    const good = await parseUpload(csv(`${HEADER},practical_marks\nAsha,+910000000011,90,70,65`), needsPractical);
    expect(good.ok && good.rows[0].practicalMarks).toBe(65);
  });

  it("skips blank lines and a BOM but keeps true row numbers", async () => {
    const text = `\uFEFF${HEADER}\nGood,+910000000011,90,70\n\nBad,+910000000012,150,70`;
    const result = await parseUpload(csv(text), opts);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0].row).toBe(4);
  });

  it("rejects wrong file types, empty files, oversize files and too many rows", async () => {
    const wrongType = await parseUpload(csv("x", "batch.pdf"), opts);
    expect(!wrongType.ok && wrongType.errors[0].code).toBe("FILE_TYPE_UNSUPPORTED");

    const empty = await parseUpload(csv("", "batch.csv"), opts);
    expect(!empty.ok && empty.errors[0].code).toBe("FILE_EMPTY");

    const big = await parseUpload(csv(`${HEADER}\nAsha,+910000000011,90,70`), { ...opts, maxBytes: 10 });
    expect(!big.ok && big.errors[0].code).toBe("FILE_TOO_LARGE");

    const many = await parseUpload(
      csv(`${HEADER}\nA,+910000000011,90,70\nB,+910000000012,90,70\nC,+910000000013,90,70`),
      { ...opts, maxRows: 2 },
    );
    expect(!many.ok && many.errors[0].code).toBe("TOO_MANY_ROWS");

    const noRows = await parseUpload(csv(HEADER), opts);
    expect(!noRows.ok && noRows.errors[0].code).toBe("NO_ROWS");
  });

  it("reads a valid XLSX file, including numeric phone cells", async () => {
    const data = await xlsx([
      ["name", "phone", "attendance_percent", "marks"],
      ["Asha", 919876543210, 90, 70],
    ]);
    const result = await parseUpload({ filename: "batch.xlsx", data }, opts);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rows[0]).toMatchObject({ phone: "919876543210", attendance: 90, marks: 70 });
  });

  it("reports XLSX errors with the real row number even when rows are skipped", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow(["name", "phone", "attendance_percent", "marks"]);
    ws.addRow(["Asha", "+910000000011", 90, 70]);
    ws.getRow(5).values = ["Bad", "+910000000012", 150, 70];
    const data = Buffer.from(await wb.xlsx.writeBuffer());
    const result = await parseUpload({ filename: "batch.xlsx", data }, opts);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toMatchObject({ row: 5, code: "OUT_OF_RANGE" });
  });

  it("returns FILE_UNREADABLE for a corrupt XLSX", async () => {
    const result = await parseUpload({ filename: "batch.xlsx", data: Buffer.from("not a zip file") }, opts);
    expect(!result.ok && result.errors[0].code).toBe("FILE_UNREADABLE");
  });
});
