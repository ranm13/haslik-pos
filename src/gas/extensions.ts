/** Sheets added after stage 1. Each stage appends its own ensureSheet calls here. */
import { ensurePosSheets } from './pos';

export function schemaExtensions(): string[] {
  return ensurePosSheets(); // NFC cashier (D32)
}
