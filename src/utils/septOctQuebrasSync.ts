import { QuebraRow } from '../types';
import { QuebrasRepository } from '../db';
import { saveJsonTable, getJsonTable } from '../utils/hybridJsonDatabase';

/**
 * Parses and syncs September and October 2026 Quebras from the CSV file,
 * overwriting any existing breaks for September and October 2026.
 */
export async function syncSeptOctQuebras(empresaId = 'demo'): Promise<{ count: number; success: boolean }> {
  try {
    const response = await fetch('/assets/aistudio/QUEBRAS_SETEMBRO_E_OUTUBRO_faa5d9c4.csv');
    if (!response.ok) {
      console.warn('[SeptOctQuebrasSync] Could not fetch CSV file:', response.statusText);
      return { count: 0, success: false };
    }

    const csvText = await response.text();
    const lines = csvText.split(/\r?\n/).filter(line => line.trim().length > 0);
    if (lines.length <= 1) {
      return { count: 0, success: false };
    }

    // Skip header line
    const dataLines = lines.slice(1);
    const newSeptOctRows: QuebraRow[] = [];

    dataLines.forEach((line, idx) => {
      const cols = line.split(';');
      if (cols.length < 10) return;

      const rawData = (cols[0] || '').trim(); // DD/MM/YYYY
      const codSku = (cols[1] || '').trim();
      const descricao = (cols[2] || '').trim();
      const qtdStr = (cols[3] || '').trim().replace(',', '.');
      const hlStr = (cols[4] || '').trim().replace(',', '.');
      const valStr = (cols[5] || '').trim().replace('R$', '').replace(/\s+/g, '').replace(/\./g, '').replace(',', '.');
      const area = (cols[6] || '').trim().toUpperCase();
      const turno = (cols[7] || '').trim().toUpperCase();
      const codQuebra = (cols[8] || '').trim();
      const motivo = (cols[9] || '').trim().toUpperCase();
      const colaborador = (cols[10] || '').trim();

      // Parse date DD/MM/YYYY -> YYYY-MM-DD
      let dataISO = '';
      let mesStr = '';
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(rawData)) {
        const [d, m, y] = rawData.split('/');
        dataISO = `${y}-${m}-${d}`;
        mesStr = `${m}/${y}`;
      } else {
        dataISO = '2026-09-01';
        mesStr = '09/2026';
      }

      const quantidade = parseFloat(qtdStr) || 1;
      const hlPerdido = parseFloat(hlStr) || 0.01;
      const valor = parseFloat(valStr) || 0;
      const cleanColab = (colaborador === '-' || colaborador === '0' || !colaborador) ? '' : colaborador;

      const rowId = `quebra_sept_oct_${dataISO}_${codSku}_${idx}`;

      const row: QuebraRow = {
        _docId: rowId,
        id: rowId,
        empresaId,
        data: rawData,
        dataISO,
        mes: mesStr,
        codProduto: codSku,
        descricao,
        quantidade,
        caixas: quantidade,
        hlPerdido,
        valor,
        valorTotal: valor,
        area: area || 'ARMAZÉM',
        turno: turno || 'GERAL',
        codQuebra: codQuebra || '539',
        motivo: motivo || 'VAZAMENTO',
        colaborador: cleanColab,
        colaboradorQuebrou: cleanColab,
        responsavel: cleanColab,
        _criadoEm: new Date().toISOString()
      };

      newSeptOctRows.push(row);
    });

    if (newSeptOctRows.length === 0) {
      return { count: 0, success: false };
    }

    // 1. Get existing quebras from LocalStorage / DB / Hybrid JSON
    let existingQuebras: QuebraRow[] = [];
    try {
      const savedLocal = localStorage.getItem(`quebras_${empresaId}`);
      if (savedLocal) {
        existingQuebras = JSON.parse(savedLocal);
      } else {
        const savedDemo = localStorage.getItem('quebras_demo');
        if (savedDemo) existingQuebras = JSON.parse(savedDemo);
      }
    } catch (e) {}

    if (existingQuebras.length === 0) {
      try {
        const jsonTable = await getJsonTable<QuebraRow>(empresaId, 'quebras');
        if (Array.isArray(jsonTable)) existingQuebras = jsonTable;
      } catch (e) {}
    }

    // 2. Filter out any existing records for September 2026 (2026-09) and October 2026 (2026-10)
    const filteredExisting = existingQuebras.filter(q => {
      const iso = q.dataISO || '';
      const mes = q.mes || '';
      const isSeptOct = iso.startsWith('2026-09') || iso.startsWith('2026-10') || mes.includes('09/2026') || mes.includes('10/2026');
      return !isSeptOct;
    });

    // 3. Combine filtered existing + new Sept/Oct rows
    const finalQuebras = [...filteredExisting, ...newSeptOctRows];

    // 4. Save to LocalStorage
    localStorage.setItem(`quebras_${empresaId}`, JSON.stringify(finalQuebras));
    localStorage.setItem('quebras_demo', JSON.stringify(finalQuebras));

    // 5. Save to Hybrid JSON table
    await saveJsonTable(empresaId, 'quebras', finalQuebras);

    // 6. Save to QuebrasRepository if available
    try {
      await QuebrasRepository.batchUpsert(finalQuebras, empresaId);
    } catch (e) {
      console.warn('[SeptOctQuebrasSync] QuebrasRepository batchUpsert warning:', e);
    }

    // 7. Dispatch update events
    window.dispatchEvent(new CustomEvent('quebras-db-updated', { detail: { count: finalQuebras.length } }));
    window.dispatchEvent(new CustomEvent('quebras-updated', { detail: { count: finalQuebras.length } }));
    window.dispatchEvent(new CustomEvent('empresa-data-reload'));

    console.info(`[SeptOctQuebrasSync] Successfully synced ${newSeptOctRows.length} September & October 2026 quebras records (overwriting previous). Total records now: ${finalQuebras.length}`);
    return { count: newSeptOctRows.length, success: true };
  } catch (err) {
    console.error('[SeptOctQuebrasSync] Error syncing Sept/Oct quebras:', err);
    return { count: 0, success: false };
  }
}
