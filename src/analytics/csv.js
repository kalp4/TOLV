export function escapeCsvCell(value) {
  let text = String(value ?? '');
  // Prefix formula-trigger characters to mitigate CSV spreadsheet injection.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
