import ExcelJS from 'exceljs';
import { formatDateToBR } from './fefoDefaultData';

export interface ValidadeExcelRow {
  rank: number;
  codigo: string;
  descricao: string;
  quantidade: number;
  validade: string;
  stockAgeIndex: number;
  diasParaVencer: number;
  vendaMedia: number;
  diasEstoque: number;
  previsaoEscoamento: string;
  valorTotal: number;
  hlTotal?: number;
  faixa: 'critico' | 'atencao' | 'ok';
}

function populateSheet(
  worksheet: ExcelJS.Worksheet,
  rows: ValidadeExcelRow[]
) {
  // Define columns
  worksheet.columns = [
    { header: 'Rank', key: 'rank', width: 8 },
    { header: 'Cod SKU', key: 'codigo', width: 14 },
    { header: 'Descrição do Produto', key: 'descricao', width: 44 },
    { header: 'Qnd. SKU (cx)', key: 'quantidade', width: 15 },
    { header: 'Vencimento', key: 'validade', width: 14 },
    { header: 'Stock Age Index (%)', key: 'stockAgeIndex', width: 20 },
    { header: 'Dias p/ Venc.', key: 'diasParaVencer', width: 15 },
    { header: 'Venda Média', key: 'vendaMedia', width: 15 },
    { header: 'Dias Estoque', key: 'diasEstoque', width: 15 },
    { header: 'Previsão Escoamento', key: 'previsaoEscoamento', width: 22 },
    { header: 'Valor (R$)', key: 'valorTotal', width: 18 },
    { header: 'Faixa de Risco', key: 'faixaRisco', width: 18 },
  ];

  // Style Header Row (Row 1) - Orange/Amber matching UI (#f59e0b)
  const headerRow = worksheet.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF59E0B' } // Tailwind amber-500
    };
    cell.font = {
      name: 'Calibri',
      size: 11,
      bold: true,
      color: { argb: 'FF000000' }
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true
    };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FFD97706' } },
      bottom: { style: 'medium', color: { argb: 'FFD97706' } },
      left: { style: 'thin', color: { argb: 'FFD97706' } },
      right: { style: 'thin', color: { argb: 'FFD97706' } }
    };
  });

  const colorsByFaixa = {
    critico: {
      bg: 'FFFECDD3', // #fecdd3 (light red)
      font: 'FF9F1239' // #9f1239 (dark red)
    },
    atencao: {
      bg: 'FFFEF08A', // #fef08a (light yellow)
      font: 'FF854D0E' // #854d0e (dark yellow)
    },
    ok: {
      bg: 'FFFECDD3', // #fecdd3 (light red fill for Futuro Shelf)
      font: 'FF9F1239' // #9f1239 (dark red font for Futuro Shelf)
    }
  };

  const validRows = rows.filter(r => Number(r.quantidade) > 0);
  validRows.forEach((r, idx) => {
    const diasVencNum = Number(r.diasParaVencer) || 0;
    const isCritico = diasVencNum <= 30;
    const isAtencao = diasVencNum >= 31 && diasVencNum <= 60;
    const faixaKey = isCritico ? 'critico' : (isAtencao ? 'atencao' : 'ok');
    const faixaLabel = isCritico ? 'CRÍTICO (≤30d)' : (isAtencao ? 'ATENÇÃO (31-60d)' : 'FUTURO SHELF');

    const vendaMediaNum = typeof r.vendaMedia === 'number' && !isNaN(r.vendaMedia) ? Number(r.vendaMedia.toFixed(2)) : 0;
    const diasEstoqueNum = r.quantidade <= 0 ? 0 : (r.vendaMedia <= 0 || r.diasEstoque >= 999 ? 999 : Number(r.diasEstoque) || 0);
    const qtdNum = Number(r.quantidade) || 0;
    const stockAgeNum = Number(r.stockAgeIndex) || 0;
    const valorNum = typeof r.valorTotal === 'number' && !isNaN(r.valorTotal) ? Number(r.valorTotal.toFixed(2)) : 0;

    const row = worksheet.addRow({
      rank: idx + 1,
      codigo: String(r.codigo || ''),
      descricao: String(r.descricao || ''),
      quantidade: qtdNum,
      validade: formatDateToBR(r.validade),
      stockAgeIndex: stockAgeNum,
      diasParaVencer: diasVencNum,
      vendaMedia: vendaMediaNum,
      diasEstoque: diasEstoqueNum,
      previsaoEscoamento: String(r.previsaoEscoamento || ''),
      valorTotal: valorNum,
      faixaRisco: faixaLabel
    });

    row.height = 22;
    const rowColors = colorsByFaixa[faixaKey];

    row.eachCell((cell, colNumber) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: rowColors.bg }
      };

      cell.font = {
        name: 'Calibri',
        size: 10.5,
        bold: true,
        color: { argb: rowColors.font }
      };

      cell.border = {
        top: { style: 'thin', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } }
      };

      switch (colNumber) {
        case 1:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '0';
          break;
        case 2:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '@';
          break;
        case 3:
          cell.alignment = { vertical: 'middle', horizontal: 'left' };
          break;
        case 4:
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = '#,##0';
          break;
        case 5:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '@';
          break;
        case 6:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '0"%"';
          break;
        case 7:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '0';
          break;
        case 8:
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = '#,##0.00';
          break;
        case 9:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '0';
          break;
        case 10:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          break;
        case 11:
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = 'R$ #,##0.00';
          break;
        case 12:
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          if (String(cell.value).includes('FUTURO SHELF')) {
            cell.font = {
              name: 'Calibri',
              size: 11,
              bold: true,
              color: { argb: 'FF9F1239' }
            };
          }
          break;
      }
    });
  });

  // Regra de Formatação Condicional explícita para o Excel
  try {
    worksheet.addConditionalFormatting({
      ref: `L2:L${Math.max(100, validRows.length + 10)}`,
      rules: [
        {
          priority: 1,
          type: 'cellIs',
          operator: 'equal',
          formulae: ['"FUTURO SHELF"'],
          style: {
            fill: {
              type: 'pattern',
              pattern: 'solid',
              bgColor: { argb: 'FFFECDD3' }
            },
            font: {
              color: { argb: 'FF9F1239' },
              bold: true
            }
          }
        }
      ]
    });
  } catch (_) {}

  worksheet.autoFilter = {
    from: 'A1',
    to: 'L1'
  };
}

export async function exportValidadesToStyledExcel(
  rows: ValidadeExcelRow[],
  filenamePrefix = 'Validades_Recolhidas_FEFO',
  futuroShelfRowsInput?: ValidadeExcelRow[]
) {
  if (!rows || rows.length === 0) {
    alert('Nenhum dado de validade disponível para exportar.');
    return;
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Sistema FEFO & Armazém';
  workbook.lastModifiedBy = 'Sistema FEFO & Armazém';
  workbook.created = new Date();
  workbook.modified = new Date();

  // Guia 1: Validades FEFO
  const wsValidades = workbook.addWorksheet('Validades FEFO', {
    views: [{ state: 'frozen', ySplit: 1, activeCell: 'A2' }],
    properties: { defaultRowHeight: 22 }
  });
  populateSheet(wsValidades, rows);

  // Guia 2: Futuro Shelf (apenas itens > 60 dias com risco de escoamento ou venda media < 1 SKU)
  const futuroShelfRows = futuroShelfRowsInput || rows.filter(r => 
    r.diasParaVencer > 60 && (
      (r.diasEstoque > (r.diasParaVencer - 30)) ||
      (r.vendaMedia < 1.0)
    )
  );

  const wsFuturoShelf = workbook.addWorksheet('Futuro Shelf', {
    views: [{ state: 'frozen', ySplit: 1, activeCell: 'A2' }],
    properties: { defaultRowHeight: 22 }
  });
  populateSheet(wsFuturoShelf, futuroShelfRows.length > 0 ? futuroShelfRows : rows.filter(r => r.diasParaVencer > 60));

  // Write and trigger download
  const dateStr = new Date().toISOString().substring(0, 10);
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${filenamePrefix}_${dateStr}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export interface CheckValidadeExcelRow {
  codigo: string;
  descricao: string;
  quantidade: number;
  validade: string;
  diasParaVencer: number;
  faixa?: 'critico' | 'atencao' | 'ok';
}

export async function exportCheckValidadesExcel(
  rows: CheckValidadeExcelRow[],
  filenamePrefix = 'Check_Validades_FEFO'
) {
  const filteredRows = (rows || [])
    .filter((r) => {
      const qty = Number(r.quantidade) || 0;
      const dias = Number(r.diasParaVencer);
      const isVermelhoOuAmarelo =
        r.faixa === 'critico' ||
        r.faixa === 'atencao' ||
        (!Number.isNaN(dias) && dias <= 60);
      return qty > 0 && isVermelhoOuAmarelo;
    })
    .sort((a, b) => (Number(a.diasParaVencer) || 0) - (Number(b.diasParaVencer) || 0));

  if (filteredRows.length === 0) {
    return false;
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Sistema FEFO & Armazém';
  workbook.lastModifiedBy = 'Sistema FEFO & Armazém';
  workbook.created = new Date();
  workbook.modified = new Date();

  const worksheet = workbook.addWorksheet('Check Validades', {
    views: [{ state: 'frozen', ySplit: 1, activeCell: 'A2' }],
    properties: { defaultRowHeight: 20 },
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      paperSize: 9
    }
  });

  worksheet.columns = [
    { header: 'Cod SKU', key: 'codigo', width: 14 },
    { header: 'Descrição do Produto', key: 'descricao', width: 48 },
    { header: 'Qnd. SKU (cx)', key: 'quantidade', width: 16 },
    { header: 'SKU CORRETO', key: 'skuCorreto', width: 18 },
    { header: 'Vencimento', key: 'validade', width: 16 },
    { header: 'VENCIMENTO CORRETO', key: 'vencimentoCorreto', width: 18 }
  ];

  const thinBlackBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FF000000' } },
    bottom: { style: 'thin', color: { argb: 'FF000000' } },
    left: { style: 'thin', color: { argb: 'FF000000' } },
    right: { style: 'thin', color: { argb: 'FF000000' } }
  };

  // Cabeçalho (Linha 1) — Laranja/Âmbar conforme padrão
  const headerRow = worksheet.getRow(1);
  headerRow.height = 34;
  headerRow.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF59E0B' }
    };
    cell.font = {
      name: 'Calibri',
      size: 11,
      bold: true,
      color: { argb: 'FF000000' }
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true
    };
    cell.border = thinBlackBorder;
  });

  // Linhas de dados — Vermelho (<= 30d) e Amarelo (31 a 60d)
  filteredRows.forEach((r) => {
    const dias = Number(r.diasParaVencer) || 0;
    const isCritico = r.faixa === 'critico' || dias <= 30;
    const rowBg = isCritico ? 'FFFECDD3' : 'FFFEF08A';
    const rowFontColor = isCritico ? 'FF9F1239' : 'FF451A03';

    const rawCode = String(r.codigo || '').trim();
    const parsedCode = /^\d+$/.test(rawCode) ? Number(rawCode) : rawCode;

    const row = worksheet.addRow({
      codigo: parsedCode,
      descricao: String(r.descricao || ''),
      quantidade: Number(r.quantidade) || 0,
      skuCorreto: '',
      validade: formatDateToBR(r.validade),
      vencimentoCorreto: ''
    });

    row.height = 20;

    for (let col = 1; col <= 6; col++) {
      const cell = row.getCell(col);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: rowBg }
      };
      cell.font = {
        name: 'Calibri',
        size: 10.5,
        bold: false,
        color: { argb: rowFontColor }
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: 'center'
      };
      cell.border = thinBlackBorder;

      if (col === 1 && typeof parsedCode === 'number') {
        cell.numFmt = '0';
      } else if (col === 3) {
        cell.numFmt = '#,##0';
      } else if (col === 5) {
        cell.numFmt = '@';
      }
    }
  });

  // Linha de OBS no final da tabela
  const obsRowIndex = filteredRows.length + 2;
  const obsRow = worksheet.getRow(obsRowIndex);
  obsRow.height = 24;

  const obsLabelCell = obsRow.getCell(1);
  obsLabelCell.value = 'OBS';
  obsLabelCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFFFFF00' }
  };
  obsLabelCell.font = {
    name: 'Calibri',
    size: 11,
    bold: true,
    color: { argb: 'FF000000' }
  };
  obsLabelCell.alignment = {
    vertical: 'middle',
    horizontal: 'center'
  };
  obsLabelCell.border = thinBlackBorder;

  worksheet.mergeCells(`B${obsRowIndex}:F${obsRowIndex}`);
  for (let col = 2; col <= 6; col++) {
    const c = obsRow.getCell(col);
    if (col === 2) {
      c.value = 'SE A QUANTIDADE OU A VALIDADE ESTIVEREM CORRETAS COLOQUE APENAS O CHECK, CASO NÃO, INSIRA O CORRETO AO LADO.';
    }
    c.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFFFFFF' }
    };
    c.font = {
      name: 'Calibri',
      size: 10.5,
      bold: true,
      color: { argb: 'FF000000' }
    };
    c.alignment = {
      vertical: 'middle',
      horizontal: 'left',
      wrapText: true
    };
    c.border = thinBlackBorder;
  }

  const dateStr = new Date().toISOString().substring(0, 10);
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${filenamePrefix}_${dateStr}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
  return true;
}
