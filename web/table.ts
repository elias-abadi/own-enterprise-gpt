/** Reads a Markdown table. The first line holds the column names. */
export function parseTable(markdown: string) {
  const rows = markdown
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .map((line) =>
      line
        .trim()
        .replace(/^\||(?<!\\)\|$/g, "")
        .split(/(?<!\\)\|/)
        .map((cell) => cell.replaceAll("\\|", "|").trim()),
    );
  return rows.filter((_, i) => i !== 1);
}

/** A cell the way preview and Excel need it. Text has no value. sign stands before the number, unit after it: €5 or 5 €. */
export type Cell = { text: string; value?: number; sign?: string; unit?: string; decimals?: number; formula?: string };

export function toCells(rows: string[][]): Cell[][] {
  const cells: Cell[][] = rows.map((row) => row.map(toCell));
  for (const row of cells) {
    row.forEach((cell, column) => {
      const [, from, to] = cell.text.match(/^=SUM\([A-Z](\d+):[A-Z](\d+)\)$/i) ?? [];
      if (!from || !to) return;
      const summed = cells.slice(Number(from) - 1, Number(to)).flatMap((r) => (r[column]?.value === undefined ? [] : [r[column]]));
      const decimals = Math.max(0, ...summed.map((c) => c.decimals ?? 0));
      const { sign = "", unit = "" } = summed.find((c) => c.sign || c.unit) ?? {};
      const value = Number(summed.reduce((sum, c) => sum + c.value!, 0).toFixed(decimals));
      const text = sign + value.toLocaleString("en-US", { minimumFractionDigits: decimals }) + (unit && ` ${unit}`);
      const letter = String.fromCharCode(65 + column);
      row[column] = { text, value, sign, unit, decimals, formula: `SUM(${letter}${from}:${letter}${to})` };
    });
  }
  return cells;
}

/** Recognizes English and German numbers. "1,690" is read the English way. Leading zeros stay text, otherwise postal codes would break. */
function toCell(text: string): Cell {
  const [, sign = "", number = "", unit = ""] = text.match(/^([€$£]?)\s*(-?[\d.,]+)\s*(€|\$|EUR|USD|%)?$/) ?? [];
  let plain: string | undefined;
  if (/^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(number)) plain = number.replaceAll(",", "");
  else if (/^-?(\d+|\d{1,3}(\.\d{3})+)(,\d+)?$/.test(number)) plain = number.replaceAll(".", "").replace(",", ".");
  if (!plain || /^-?0\d/.test(plain)) return { text };
  return { text, value: Number(plain), sign, unit, decimals: plain.split(".")[1]?.length ?? 0 };
}
