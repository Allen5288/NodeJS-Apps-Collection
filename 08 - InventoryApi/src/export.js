// export.js — CSV export for the InventoryApi case.
// Why a separate module: turning items into CSV text is a pure
// formatting job, not HTTP and not storage, so it lives on its own
// and can be tested without starting a server. The shop owner
// opens the file in a spreadsheet to do Monday's reorder, so the
// output has to be valid CSV: a name with a comma in it ("Mug,
// speckled") must come out quoted, or the spreadsheet reads it as
// two columns. The csv module does not exist in Node's stdlib, so
// the quoting rule is written out here — it is one rule, and it is
// the whole of RFC 4180 that this export needs: quote a field that
// contains a comma, a quote, or a newline, and double any quotes
// inside it. lineValueAud is quantity x price, rounded to cents,
// the same rounding the store's stockValue() uses.

function csvEscape(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text.trimStart())) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

// One row per item, in id order (the store's list order), plus a
// header row. No totals row: a totals row is not an item, and a
// spreadsheet that sums the column would double-count it. The
// shelf total already lives at GET /summary.
function toCsv(items) {
  const lines = ['id,name,quantity,priceAud,lineValueAud'];
  for (const item of items) {
    const lineValue = Math.round(item.quantity * item.priceAud * 100) / 100;
    lines.push(
      [
        item.id,
        csvEscape(item.name),
        item.quantity,
        item.priceAud,
        lineValue,
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

export { csvEscape, toCsv };
