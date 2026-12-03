import { QuebraRow } from '../types';
import { loadSeptOctCsvRows } from './quebrasUnifiedStore';

/**
 * Loads September and October 2026 Quebras from the official CSV file
 * using cached, non-clobbering unified storage (no event loops).
 */
export async function syncSeptOctQuebras(empresaId = 'demo'): Promise<{ count: number; success: boolean; rows?: QuebraRow[] }> {
  try {
    const rows = await loadSeptOctCsvRows(empresaId);
    return { count: rows.length, success: rows.length > 0, rows };
  } catch (err) {
    console.warn('[SeptOctQuebrasSync] Warning loading CSV:', err);
    return { count: 0, success: false };
  }
}
