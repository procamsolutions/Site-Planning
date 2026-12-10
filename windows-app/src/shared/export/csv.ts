/** Quotes a field when it contains a comma, quote, or line break; doubles embedded quotes. */
export const csvField = (value: string): string => (/[,"\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)

/** For text a person typed: spreadsheets run cells starting with = + - @ as formulas, so
 *  those get a leading apostrophe. Plain numbers are left alone. Differs from the Apple
 *  export only for such values. */
export const spreadsheetSafe = (value: string): string =>
  /^[=+\-@\t\r]/.test(value) && !/^[+-]?\d+(\.\d+)?$/.test(value) ? `'${value}` : value

/** UTF-8 BOM and CRLF, so Excel and Numbers open it cleanly. */
export const csvDocument = (lines: string[][]): string =>
  '﻿' + lines.map((line) => line.map(csvField).join(',')).join('\r\n') + '\r\n'

/** RFC 4180 parsing; CRLF, LF or CR line endings. */
export function parseCSV(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], field = '', inQuotes = false
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (inQuotes) {
      if (c !== '"') field += c
      else if (source[i + 1] === '"') { field += '"'; i++ }
      else inQuotes = false
    } else if (c === '"') inQuotes = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && source[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field || row.length) { row.push(field); rows.push(row) }
  return rows
}
