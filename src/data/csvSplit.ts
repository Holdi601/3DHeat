/** A CSV line in fields, and which separator a file uses. */

export const DELIMITERS = [',', ';', '\t', '|'] as const;

/**
 * Delimiter detection by consistency, not frequency.
 *
 * Picking the most common character breaks on data where a text column contains
 * more semicolons than there are real commas. The delimiter that yields the same
 * field count on every sampled line is the delimiter.
 */
export function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 20);
  if (lines.length === 0) return ',';
  let best = ',';
  let bestScore = -1;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => splitCsvLine(l, d).length);
    const first = counts[0];
    if (first < 2) continue;
    const consistent = counts.every((c) => c === first);
    // Prefer consistent splits, then the one producing more columns.
    const score = (consistent ? 1000 : 0) + first;
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

/** Split one already-decoded line, honouring RFC4180 double-quote escaping. */
export function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  const n = line.length;
  let i = 0;
  // One iteration per field. A line always has at least one field, and a
  // trailing delimiter means the last field is empty — so the loop pushes after
  // consuming a field and only continues when it actually sees a delimiter.
  for (;;) {
    let field: string;
    if (i < n && line[i] === '"') {
      i++;
      let s = '';
      while (i < n) {
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            s += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          s += line[i++];
        }
      }
      field = s;
    } else {
      const next = line.indexOf(delimiter, i);
      if (next === -1) {
        field = line.slice(i);
        i = n;
      } else {
        field = line.slice(i, next);
        i = next;
      }
    }
    out.push(field.trim());
    if (i < n && line[i] === delimiter) {
      i++;
      continue;
    }
    return out;
  }
}
