import React, { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  ShelfItem,
  PncItem,
  getProductConversionData,
  saveShelfItem,
  savePncItem,
  importShelfItemsBulk
} from '../utils/pncManager';
import { lookupProductByCode, getUnifiedCatalogList } from '../utils/productCatalogData';
import { 
  X, 
  Plus, 
  Upload, 
  Check, 
  AlertTriangle, 
  FileSpreadsheet, 
  Info,
  Sparkles
} from 'lucide-react';

// =========================================================================
// MODAL 1: NOVO ITEM SHELF LIFE (MANUAL COM CÁLCULOS AUTOMÁTICOS)
// =========================================================================
interface NewShelfItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (item: ShelfItem) => void;
  empresaId: string;
}

export const NewShelfItemModal: React.FC<NewShelfItemModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  empresaId
}) => {
  const todayISO = new Date().toISOString().substring(0, 10);
  
  const [data, setData] = useState<string>(todayISO);
  const [codigo, setCodigo] = useState<string>('');
  const [descricao, setDescricao] = useState<string>('');
  const [manualDescEdited, setManualDescEdited] = useState<boolean>(false);
  const [catalogMatched, setCatalogMatched] = useState<boolean>(false);
  const [quantidadeUnidades, setQuantidadeUnidades] = useState<number | ''>('');
  const [lote, setLote] = useState<string>('');
  const [validade, setValidade] = useState<string>(todayISO);
  const [codigoMotivo] = useState<string>('533');
  const [departamento] = useState<string>('ARMAZEM');
  const [motivoDescricao] = useState<string>('PRODUTO VENCIDO - ARMAZEM');
  const [localizacao] = useState<string>('Armazém Central');
  const [bloco] = useState<string>('Bloco B');
  const [statusDespejo, setStatusDespejo] = useState<'Pendente' | 'Concluído' | 'Em Andamento'>('Pendente');
  const [observacoes, setObservacoes] = useState<string>('');

  // Auto-calculated fields
  const [fatorHectoPorUnidade, setFatorHectoPorUnidade] = useState<number>(0.0035);
  const [precoUnitario, setPrecoUnitario] = useState<number>(2.50);

  const catalogProducts = useMemo(() => getUnifiedCatalogList(empresaId), [empresaId]);

  // Resetar ao abrir modal
  useEffect(() => {
    if (isOpen) {
      setManualDescEdited(false);
    }
  }, [isOpen]);

  // Recalcular e preencher descrição automaticamente sempre que o código SKU mudar
  useEffect(() => {
    const trimmed = codigo.trim();
    if (!trimmed) {
      setCatalogMatched(false);
      if (!manualDescEdited) setDescricao('');
      return;
    }

    const conv = getProductConversionData(trimmed, undefined, empresaId);
    const lookup = lookupProductByCode(trimmed, empresaId);
    const matched = Boolean(lookup || conv.foundInCatalog);
    setCatalogMatched(matched);

    if (matched) {
      if (!manualDescEdited) {
        setDescricao(lookup?.descricao || conv.descricao);
      }
      setFatorHectoPorUnidade(conv.fatorHectoPorUnidade);
      setPrecoUnitario(conv.precoUnitario);
    } else if (!manualDescEdited) {
      setDescricao('');
      setFatorHectoPorUnidade(conv.fatorHectoPorUnidade);
      setPrecoUnitario(conv.precoUnitario);
    }
  }, [codigo, empresaId, manualDescEdited]);

  if (!isOpen) return null;

  const qtdNum = Number(quantidadeUnidades) || 0;
  const calculatedHectolitros = Number((qtdNum * fatorHectoPorUnidade).toFixed(4));
  const calculatedValorTotal = Number((qtdNum * precoUnitario).toFixed(2));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!codigo.trim() || qtdNum <= 0) {
      alert('Por favor, informe o SKU e a quantidade em unidades.');
      return;
    }

    const conv = getProductConversionData(codigo.trim(), descricao || undefined, empresaId);
    const finalDesc = descricao.trim() || conv.descricao;

    const saved = saveShelfItem({
      data,
      codigo: codigo.trim(),
      descricao: finalDesc,
      quantidadeUnidades: qtdNum,
      codigoMotivo,
      departamento,
      motivoDescricao,
      precoUnitario,
      valorTotal: calculatedValorTotal,
      hectolitros: calculatedHectolitros,
      fatorHectoPorUnidade,
      lote: lote || `LOTE-${Date.now().toString().substring(8)}`,
      validade: validade || data,
      localizacao,
      bloco,
      statusDespejo,
      dataDespejo: statusDespejo === 'Concluído' ? todayISO : undefined,
      executadoPor: statusDespejo === 'Concluído' ? 'Ajudante de Armazém' : undefined,
      observacoes
    }, empresaId);

    setCodigo('');
    setDescricao('');
    setManualDescEdited(false);
    setQuantidadeUnidades('');
    setLote('');
    setObservacoes('');

    onSuccess(saved);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-[#151b23] border border-slate-200 dark:border-[#222d3a] rounded-3xl max-w-2xl w-full shadow-2xl overflow-hidden my-8 animate-in fade-in zoom-in-95 duration-150">
        <div className="p-5 border-b border-slate-200 dark:border-[#222d3a] flex items-center justify-between bg-gradient-to-r from-red-500/10 to-transparent">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-red-600 text-white shadow-md">
              <Plus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-sm uppercase text-slate-900 dark:text-white tracking-wider">
                Novo Item em Shelf Life (Produto Vencido)
              </h3>
              <p className="text-[11px] text-slate-400">
                Digite o código SKU para preencher a descrição, fator hL e valor automaticamente
              </p>
            </div>
          </div>
          <button 
            onClick={onClose} 
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* SKU / Código */}
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Código SKU *
              </label>
              <input
                type="text"
                list="shelf-products-list"
                required
                value={codigo}
                onChange={(e) => {
                  setManualDescEdited(false);
                  setCodigo(e.target.value);
                }}
                placeholder="Ex: 4293, 19321, 29580, 2008..."
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-red-500 outline-hidden"
              />
              <datalist id="shelf-products-list">
                {catalogProducts.map((p, idx) => (
                  <option key={`shelf-opt-${p.codigo}-${idx}`} value={p.codigo}>{p.descricao}</option>
                ))}
              </datalist>
            </div>

            {/* Data do Registro / Vencimento */}
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Data de Vencimento / Registro *
              </label>
              <input
                type="date"
                required
                value={data}
                onChange={(e) => {
                  setData(e.target.value);
                  setValidade(e.target.value);
                }}
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-red-500 outline-hidden"
              />
            </div>

            {/* Descrição do Produto */}
            <div className="md:col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400">
                  Descrição do Produto
                </label>
                {catalogMatched && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                    <Sparkles className="w-3 h-3" /> Preenchido automaticamente pelo catálogo
                  </span>
                )}
              </div>
              <input
                type="text"
                value={descricao}
                onChange={(e) => {
                  setManualDescEdited(true);
                  setDescricao(e.target.value);
                }}
                placeholder="Preenchimento automático ao informar o SKU..."
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 outline-hidden"
              />
            </div>

            {/* Quantidade em UNIDADES */}
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Quantidade em UNIDADES *
              </label>
              <input
                type="number"
                min="1"
                required
                value={quantidadeUnidades}
                onChange={(e) => setQuantidadeUnidades(e.target.value ? Number(e.target.value) : '')}
                placeholder="Ex: 144, 14, 12, 4..."
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono font-bold focus:ring-2 focus:ring-red-500 outline-hidden"
              />
            </div>

            {/* Lote */}
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Número do Lote
              </label>
              <input
                type="text"
                value={lote}
                onChange={(e) => setLote(e.target.value)}
                placeholder="Ex: L25350P, L25380G..."
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-red-500 outline-hidden"
              />
            </div>

            {/* Preço Unitário Manual / Fator Hecto Manual */}
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Preço Unitário (R$)
              </label>
              <input
                type="number"
                step="0.01"
                value={precoUnitario}
                onChange={(e) => setPrecoUnitario(Number(e.target.value))}
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-red-500 outline-hidden"
              />
            </div>

            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Fator Hectolitro/Unidade (hL)
              </label>
              <input
                type="number"
                step="0.0001"
                value={fatorHectoPorUnidade}
                onChange={(e) => setFatorHectoPorUnidade(Number(e.target.value))}
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-red-500 outline-hidden"
              />
            </div>

            {/* Motivo & Centro */}
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Código & Motivo
              </label>
              <input
                type="text"
                value={`${codigoMotivo} - ${departamento} - ${motivoDescricao}`}
                readOnly
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-100 dark:bg-[#0d1117]/50 border border-slate-200 dark:border-[#222d3a] text-slate-600 dark:text-slate-400 font-medium outline-hidden"
              />
            </div>

            {/* Status de Despejo */}
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Status de Despejo Operacional *
              </label>
              <select
                value={statusDespejo}
                onChange={(e) => setStatusDespejo(e.target.value as any)}
                className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-bold focus:ring-2 focus:ring-red-500 outline-hidden"
              >
                <option value="Pendente">🚨 Pendente (Aguardando Despejo na Baia)</option>
                <option value="Concluído">✅ Despejado (Concluído pelo Ajudante)</option>
                <option value="Em Andamento">⏳ Em Andamento</option>
              </select>
            </div>
          </div>

          {/* CARD DE CÁLCULO DINÂMICO EM TEMPO REAL */}
          <div className="p-4 rounded-2xl bg-gradient-to-r from-red-500/10 via-amber-500/10 to-blue-500/10 border border-red-200 dark:border-red-900/40 flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-2">
              <Info className="w-4 h-4 text-red-500" />
              <span className="text-xs font-black uppercase text-slate-800 dark:text-slate-200">
                Cálculos de Engenharia do Armazém:
              </span>
            </div>
            <div className="flex items-center gap-6 font-mono text-xs">
              <div>
                <span className="text-[10px] text-slate-400 uppercase block font-sans">Volume Calculado:</span>
                <strong className="text-blue-600 dark:text-blue-400 text-sm">{calculatedHectolitros} hL</strong>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 uppercase block font-sans">Perda Financeira:</span>
                <strong className="text-red-600 dark:text-red-400 text-sm">
                  {calculatedValorTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                </strong>
              </div>
            </div>
          </div>

          {/* Observações */}
          <div>
            <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
              Observações / Laudo
            </label>
            <input
              type="text"
              value={observacoes}
              onChange={(e) => setObservacoes(e.target.value)}
              placeholder="Ex: Produto vencido segregado na baia de descarte..."
              className="w-full px-3.5 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 outline-hidden"
            />
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-[#222d3a] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-red-600 hover:bg-red-500 text-white shadow-md transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Salvar Item em Shelf</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// =========================================================================
// MODAL 2: IMPORTAÇÃO EM MASSA DE SHELF LIFE (CSV, EXCEL, JSON, TABELA COLADA)
// =========================================================================
interface ImportShelfBulkModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (count: number) => void;
  empresaId: string;
}

const normalizeDateToISO = (raw: any, fallbackISO: string): string => {
  if (!raw) return fallbackISO;
  if (typeof raw === 'number' && raw > 25000 && raw < 80000) {
    // Excel serial date
    const utcDays = Math.floor(raw - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) return d.toISOString().substring(0, 10);
  }
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.substring(0, 10);
  if (str.includes('/')) {
    const parts = str.split('/');
    if (parts.length === 3) {
      const d = parts[0].padStart(2, '0');
      const m = parts[1].padStart(2, '0');
      const y = parts[2].length === 2 ? `20${parts[2]}` : parts[2].substring(0, 4);
      return `${y}-${m}-${d}`;
    }
  }
  return fallbackISO;
};

const parseNumericPT = (val: any): number => {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val || '').replace(/R\$|hL|un|cx/gi, '').trim();
  if (!s) return 0;
  // Detect PT-BR format like 1.234,56 vs US 149.74
  if (s.includes(',') && s.includes('.')) {
    return Number(s.replace(/\./g, '').replace(',', '.')) || 0;
  }
  if (s.includes(',')) {
    return Number(s.replace(',', '.')) || 0;
  }
  return Number(s) || 0;
};

export const ImportShelfBulkModal: React.FC<ImportShelfBulkModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  empresaId
}) => {
  const [pasteText, setPasteText] = useState<string>('');
  const [parsedItems, setParsedItems] = useState<Partial<ShelfItem>[]>([]);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const sampleFormat = `18/01/2026\t4293\tPEPSI BLACK PET 200ML SH C/12\t144\t533 ARMAZEM PRODUTO VENCIDO - ARMAZEM\t1.04\t149.74\t0.2880\n11/02/2026\t19321\tGUARANA ANTARCTICA ZERO PET 200ML SH C/12\t144\t533 ARMAZEM PRODUTO VENCIDO - ARMAZEM\t1.07\t154.14\t0.2880\n17/02/2026\t29580\tSTELLA ARTOIS PURE GOLD LONG NECK 330ML SP SH C/4\t14\t533 ARMAZEM PRODUTO VENCIDO - ARMAZEM\t4.46\t62.39\t0.0462\n21/02/2026\t2008\tANTARCTICA SUBZERO LATA 350ML SH C/12 NPAL\t12\t533 ARMAZEM PRODUTO VENCIDO - ARMAZEM\t2.25\t27.01\t0.0420\n22/02/2026\t2008\tANTARCTICA SUBZERO LATA 350ML SH C/12 NPAL\t4\t533 ARMAZEM PRODUTO VENCIDO - ARMAZEM\t2.25\t9.00\t0.0140`;

  const buildShelfItemFromFields = (fields: {
    data?: any;
    codigo?: any;
    descricao?: any;
    quantidade?: any;
    preco?: any;
    valor?: any;
    hectolitros?: any;
    motivo?: any;
    lote?: any;
  }): Partial<ShelfItem> | null => {
    const todayISO = new Date().toISOString().substring(0, 10);
    const rawCod = String(fields.codigo ?? '').trim();
    const qtdUn = Math.round(parseNumericPT(fields.quantidade));
    if (!rawCod || qtdUn <= 0) return null;

    const dataISO = normalizeDateToISO(fields.data, todayISO);
    const rawDesc = String(fields.descricao ?? '').trim();
    const lookup = lookupProductByCode(rawCod, empresaId);
    const conv = getProductConversionData(rawCod, rawDesc || lookup?.descricao || undefined, empresaId);
    const resolvedDesc = rawDesc || lookup?.descricao || conv.descricao;

    const cleanPrice = fields.preco !== undefined && String(fields.preco).trim() !== ''
      ? parseNumericPT(fields.preco)
      : conv.precoUnitario;
    const cleanValor = fields.valor !== undefined && String(fields.valor).trim() !== ''
      ? parseNumericPT(fields.valor)
      : Number((qtdUn * cleanPrice).toFixed(2));
    const cleanHecto = fields.hectolitros !== undefined && String(fields.hectolitros).trim() !== ''
      ? parseNumericPT(fields.hectolitros)
      : Number((qtdUn * conv.fatorHectoPorUnidade).toFixed(4));

    return {
      data: dataISO,
      codigo: rawCod,
      descricao: resolvedDesc,
      quantidadeUnidades: qtdUn,
      codigoMotivo: '533',
      departamento: 'ARMAZEM',
      motivoDescricao: String(fields.motivo || 'PRODUTO VENCIDO - ARMAZEM').trim(),
      precoUnitario: cleanPrice,
      valorTotal: cleanValor,
      hectolitros: cleanHecto,
      fatorHectoPorUnidade: conv.fatorHectoPorUnidade,
      lote: fields.lote ? String(fields.lote).trim() : undefined,
      statusDespejo: 'Pendente',
      validade: dataISO
    };
  };

  const parseJsonRecords = (rawJson: any): Partial<ShelfItem>[] => {
    const arr = Array.isArray(rawJson)
      ? rawJson
      : Array.isArray(rawJson?.itens)
      ? rawJson.itens
      : Array.isArray(rawJson?.items)
      ? rawJson.items
      : Array.isArray(rawJson?.registros)
      ? rawJson.registros
      : [];

    return arr
      .map((obj: any) =>
        buildShelfItemFromFields({
          data: obj.data || obj.dataISO || obj.dataRegistro || obj.validade,
          codigo: obj.codigo || obj.codProduto || obj.sku || obj.SKU,
          descricao: obj.descricao || obj.produto || obj.nome,
          quantidade: obj.quantidadeUnidades ?? obj.quantidade ?? obj.qtd ?? obj.unidades,
          preco: obj.precoUnitario ?? obj.preco,
          valor: obj.valorTotal ?? obj.valor,
          hectolitros: obj.hectolitros ?? obj.hlTotal ?? obj.hl,
          motivo: obj.motivoDescricao || obj.motivo,
          lote: obj.lote
        })
      )
      .filter((x: Partial<ShelfItem> | null): x is Partial<ShelfItem> => Boolean(x));
  };

  const parseDelimitedLines = (text: string): Partial<ShelfItem>[] => {
    const trimmed = text.trim();
    if (!trimmed) return [];

    // Support direct JSON paste
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        return parseJsonRecords(parsed);
      } catch {
        // fallback to line parsing
      }
    }

    const lines = trimmed.split(/\r?\n/);
    const items: Partial<ShelfItem>[] = [];

    lines.forEach((line, idx) => {
      if (!line.trim()) return;
      let cols = line.split('\t');
      if (cols.length < 2) cols = line.split(';');
      if (cols.length < 2) cols = line.split('|');
      if (cols.length < 2) cols = line.split(',');
      cols = cols.map(c => c.trim().replace(/^"|"$/g, ''));

      // Skip header row
      if (idx === 0) {
        const headerJoined = cols.join(' ').toLowerCase();
        if (headerJoined.includes('sku') || headerJoined.includes('código') || headerJoined.includes('codigo')) {
          return;
        }
      }

      const firstCol = cols[0] || '';
      const looksLikeDate = /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(firstCol) || /^\d{4}-\d{2}-\d{2}/.test(firstCol);

      let built: Partial<ShelfItem> | null = null;

      if (!looksLikeDate && cols.length === 2) {
        // Formato curto: SKU | Qtd (Descrição preenchida pelo código)
        built = buildShelfItemFromFields({
          codigo: cols[0],
          quantidade: cols[1]
        });
      } else if (looksLikeDate && cols.length === 3) {
        // Formato curto: Data | SKU | Qtd (Descrição preenchida pelo código)
        built = buildShelfItemFromFields({
          data: cols[0],
          codigo: cols[1],
          quantidade: cols[2]
        });
      } else if (looksLikeDate) {
        // Formato completo ou com descrição vazia: Data | SKU | Descrição (opcional) | Qtd | Motivo | Preço | Valor | Hectolitros
        const col2IsQtyOnly = cols.length >= 3 && /^\d+$/.test(cols[2]) && (!cols[3] || Number(cols[3]) === 0);
        built = buildShelfItemFromFields({
          data: cols[0],
          codigo: cols[1],
          descricao: col2IsQtyOnly ? '' : cols[2],
          quantidade: col2IsQtyOnly ? cols[2] : cols[3],
          motivo: cols[4],
          preco: cols[5],
          valor: cols[6],
          hectolitros: cols[7]
        });
      } else {
        // SKU | Descrição (opcional) | Qtd | Data | Preço
        const col1IsQtyOnly = /^\d+$/.test(cols[1] || '');
        built = buildShelfItemFromFields({
          codigo: cols[0],
          descricao: col1IsQtyOnly ? '' : cols[1],
          quantidade: col1IsQtyOnly ? cols[1] : cols[2],
          data: cols[3]
        });
      }

      if (built) items.push(built);
    });

    return items;
  };

  const handleParse = () => {
    if (!pasteText.trim()) {
      setErrorMsg('Por favor, cole as linhas da tabela ou carregue um arquivo Excel/CSV/JSON.');
      return;
    }

    try {
      const items = parseDelimitedLines(pasteText);
      if (items.length === 0) {
        setErrorMsg('Nenhuma linha válida foi identificada. Verifique se cada linha contém ao menos o Código SKU e a Quantidade.');
      } else {
        setErrorMsg('');
        setParsedItems(items);
      }
    } catch (e: any) {
      setErrorMsg(`Erro ao processar dados: ${e.message}`);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');

    try {
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(buffer, { type: 'array' });
        const sheetName = wb.SheetNames[0];
        const ws = wb.Sheets[sheetName];
        const rows = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' });

        const mapped = rows
          .map((row) => {
            const keys = Object.keys(row);
            const findVal = (patterns: string[]) => {
              const k = keys.find(key => patterns.some(p => key.toLowerCase().includes(p)));
              return k ? row[k] : undefined;
            };
            return buildShelfItemFromFields({
              data: findVal(['data', 'vencimento', 'date']),
              codigo: findVal(['sku', 'código', 'codigo', 'cod']),
              descricao: findVal(['descri', 'produto', 'nome']),
              quantidade: findVal(['quant', 'qtd', 'unid']),
              preco: findVal(['preço', 'preco', 'unit']),
              valor: findVal(['valor', 'total', 'perda']),
              hectolitros: findVal(['hecto', 'hl']),
              motivo: findVal(['motivo']),
              lote: findVal(['lote'])
            });
          })
          .filter((x): x is Partial<ShelfItem> => Boolean(x));

        if (mapped.length === 0) {
          setErrorMsg('Nenhum registro válido encontrado na planilha Excel.');
        } else {
          setParsedItems(mapped);
          setPasteText(
            mapped
              .map(i => `${i.data}\t${i.codigo}\t${i.descricao}\t${i.quantidadeUnidades}\t533 ARMAZEM PRODUTO VENCIDO\t${i.precoUnitario}\t${i.valorTotal}\t${i.hectolitros}`)
              .join('\n')
          );
        }
      } else {
        const text = await file.text();
        setPasteText(text);
        const items = parseDelimitedLines(text);
        if (items.length === 0) {
          setErrorMsg('Arquivo lido, mas nenhum SKU/Quantidade válido foi identificado.');
        } else {
          setParsedItems(items);
        }
      }
    } catch (err: any) {
      setErrorMsg(`Erro ao ler arquivo: ${err?.message || 'formato inválido'}`);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleImportAll = () => {
    if (parsedItems.length === 0) return;

    const result = importShelfItemsBulk(parsedItems, empresaId);
    const affectedCount = result.importedCount + result.updatedCount || parsedItems.length;
    setPasteText('');
    setParsedItems([]);
    onSuccess(affectedCount);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-[#151b23] border border-slate-200 dark:border-[#222d3a] rounded-3xl max-w-4xl w-full shadow-2xl overflow-hidden my-8 animate-in fade-in zoom-in-95 duration-150">
        <div className="p-5 border-b border-slate-200 dark:border-[#222d3a] flex items-center justify-between bg-gradient-to-r from-red-500/10 to-transparent">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-red-600 text-white shadow-md">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-sm uppercase text-slate-900 dark:text-white tracking-wider">
                Importação em Massa - Shelf Life (Itens Vencidos)
              </h3>
              <p className="text-[11px] text-slate-400">
                Envie Excel/CSV/JSON ou cole linhas (a descrição é preenchida automaticamente pelo código SKU)
              </p>
            </div>
          </div>
          <button 
            onClick={onClose} 
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <label className="block text-xs font-black uppercase text-slate-700 dark:text-slate-300">
              Carregar planilha / JSON ou colar linhas abaixo:
            </label>
            <div className="flex items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,.json,.txt"
                onChange={handleFileUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 rounded-xl text-[11px] font-black uppercase bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer flex items-center gap-1.5 shadow-xs"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Selecionar Excel / CSV / JSON</span>
              </button>
              <button
                type="button"
                onClick={() => setPasteText(sampleFormat)}
                className="text-[11px] font-bold text-red-600 dark:text-red-400 hover:underline cursor-pointer flex items-center gap-1"
              >
                Inserir Exemplo dos 5 Itens Oficiais
              </button>
            </div>
          </div>

          <textarea
            rows={6}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Aceita: Data | SKU | Descrição (opcional) | Qtd ... OU apenas Data | SKU | Qtd ... OU SKU | Qtd"
            className="w-full p-3.5 rounded-2xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-red-500 outline-hidden"
          />

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={handleParse}
              className="px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-800 dark:hover:bg-slate-700 transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Processar & Validar Linhas</span>
            </button>

            {parsedItems.length > 0 && (
              <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                ✅ {parsedItems.length} itens identificados e calculados
              </span>
            )}
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 text-xs font-medium flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* TABELA PRÉ-VISUALIZAÇÃO */}
          {parsedItems.length > 0 && (
            <div className="border border-slate-200 dark:border-[#222d3a] rounded-2xl overflow-hidden max-h-60 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-100 dark:bg-[#0d1117] text-[10px] font-black uppercase text-slate-500">
                    <th className="p-2.5">Data</th>
                    <th className="p-2.5">SKU</th>
                    <th className="p-2.5">Descrição</th>
                    <th className="p-2.5 text-right">Qtd (Un)</th>
                    <th className="p-2.5 text-right">Preço</th>
                    <th className="p-2.5 text-right">Valor Total</th>
                    <th className="p-2.5 text-right">Hectolitros</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#222d3a] font-mono">
                  {parsedItems.map((item, i) => (
                    <tr key={i} className="hover:bg-slate-50 dark:hover:bg-[#161b22]">
                      <td className="p-2.5 text-slate-500">{item.data}</td>
                      <td className="p-2.5 font-bold text-red-600">{item.codigo}</td>
                      <td className="p-2.5 truncate max-w-[200px] font-sans">{item.descricao}</td>
                      <td className="p-2.5 text-right font-bold text-slate-900 dark:text-white">{item.quantidadeUnidades} un</td>
                      <td className="p-2.5 text-right">R$ {Number(item.precoUnitario).toFixed(2)}</td>
                      <td className="p-2.5 text-right font-bold text-red-500">R$ {Number(item.valorTotal).toFixed(2)}</td>
                      <td className="p-2.5 text-right font-bold text-blue-500">{Number(item.hectolitros).toFixed(4)} hL</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 dark:border-[#222d3a] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={parsedItems.length === 0}
              onClick={handleImportAll}
              className="px-5 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-red-600 hover:bg-red-500 disabled:opacity-50 disabled:cursor-not-allowed text-white shadow-md transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Importar {parsedItems.length} Itens para Shelf</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// =========================================================================
// MODAL 3: IMPORTAÇÃO EM MASSA DE PNC (CSV, EXCEL, TABELA COLADA)
// =========================================================================
interface ImportPncBulkModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (count: number) => void;
  empresaId: string;
}

export const ImportPncBulkModal: React.FC<ImportPncBulkModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  empresaId
}) => {
  const todayISO = new Date().toISOString().substring(0, 10);
  const [pasteText, setPasteText] = useState<string>('');
  const [parsedItems, setParsedItems] = useState<Partial<PncItem>[]>([]);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const handleParse = () => {
    if (!pasteText.trim()) {
      setErrorMsg('Por favor, cole as linhas da tabela antes de processar.');
      return;
    }

    try {
      const lines = pasteText.trim().split(/\r?\n/);
      const items: Partial<PncItem>[] = [];

      lines.forEach((line, idx) => {
        if (!line.trim()) return;
        let cols = line.split('\t');
        if (cols.length < 2) cols = line.split(';');
        if (cols.length < 2) cols = line.split('|');
        if (cols.length < 2) cols = line.split(',');
        cols = cols.map(c => c.trim().replace(/^"|"$/g, ''));

        if (idx === 0 && cols.join(' ').toLowerCase().includes('sku')) return;

        const rawCod = cols[0] || '';
        // Permitir formato curto sem descrição: SKU | Lote | Validade | Qtd | Motivo
        const col2IsDate = /^\d{4}-\d{2}-\d{2}/.test(cols[2] || '') || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(cols[2] || '');
        const hasOmittedDesc = col2IsDate && cols.length >= 4 && /^\d+$/.test((cols[3] || '').replace(/[^0-9]/g, ''));

        const rawDescInput = hasOmittedDesc ? '' : (cols[1] || '');
        const rawLote = hasOmittedDesc ? (cols[1] || `LOTE-${Date.now().toString().substring(8)}`) : (cols[2] || `LOTE-${Date.now().toString().substring(8)}`);
        const rawVal = hasOmittedDesc ? (cols[2] || todayISO) : (cols[3] || todayISO);
        const rawQtd = hasOmittedDesc ? (cols[3] || '') : (cols[4] || '');
        const rawMotivo = hasOmittedDesc ? (cols[4] || 'Validade Crítica (≤ 30d)') : (cols[5] || 'Validade Crítica (≤ 30d)');

        if (!rawCod || !rawQtd) return;

        const lookup = lookupProductByCode(rawCod, empresaId);
        const resolvedDesc = rawDescInput || lookup?.descricao || `Produto ${rawCod}`;
        const validadeISO = normalizeDateToISO(rawVal, todayISO);
        const qtdNum = Number(rawQtd.replace(/[^0-9]/g, '')) || 0;

        if (qtdNum <= 0) return;

        items.push({
          codigo: rawCod,
          descricao: resolvedDesc,
          lote: rawLote,
          validade: validadeISO,
          quantidade: qtdNum,
          motivo: rawMotivo,
          dataEntradaPnc: todayISO,
          status: 'Em Quarentena / PNC',
          tratativaEscoamento: 'Venda Acelerada',
          statusEscoamento: 'Em Quarentena'
        });
      });

      if (items.length === 0) {
        setErrorMsg('Nenhuma linha válida foi identificada.');
      } else {
        setErrorMsg('');
        setParsedItems(items);
      }
    } catch (e: any) {
      setErrorMsg(`Erro ao processar: ${e.message}`);
    }
  };

  const handleImportAll = () => {
    if (parsedItems.length === 0) return;
    
    parsedItems.forEach(item => {
      savePncItem(item, empresaId);
    });

    onSuccess(parsedItems.length);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-[#151b23] border border-slate-200 dark:border-[#222d3a] rounded-3xl max-w-4xl w-full shadow-2xl overflow-hidden my-8 animate-in fade-in zoom-in-95 duration-150">
        <div className="p-5 border-b border-slate-200 dark:border-[#222d3a] flex items-center justify-between bg-gradient-to-r from-blue-500/10 to-transparent">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-blue-600 text-white shadow-md">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-sm uppercase text-slate-900 dark:text-white tracking-wider">
                Importação em Massa - Área de PNC (Quarentena)
              </h3>
              <p className="text-[11px] text-slate-400">
                Cole itens para a quarentena do PNC com controle do limite de 30 dias
              </p>
            </div>
          </div>
          <button 
            onClick={onClose} 
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <label className="block text-xs font-black uppercase text-slate-700 dark:text-slate-300">
            Cole as linhas da planilha (SKU | Descrição | Lote | Validade | Quantidade cx | Motivo):
          </label>

          <textarea
            rows={6}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="20815	BRAHMA CHOPP LT 350ML 12UN	L24110A	2026-08-30	144	Validade Crítica"
            className="w-full p-3.5 rounded-2xl text-xs bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-[#222d3a] text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-blue-500 outline-hidden"
          />

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={handleParse}
              className="px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-800 dark:hover:bg-slate-700 transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Processar & Validar Linhas</span>
            </button>

            {parsedItems.length > 0 && (
              <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                ✅ {parsedItems.length} itens identificados
              </span>
            )}
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 text-xs font-medium flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* TABELA PRÉ-VISUALIZAÇÃO */}
          {parsedItems.length > 0 && (
            <div className="border border-slate-200 dark:border-[#222d3a] rounded-2xl overflow-hidden max-h-60 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-100 dark:bg-[#0d1117] text-[10px] font-black uppercase text-slate-500">
                    <th className="p-2.5">SKU</th>
                    <th className="p-2.5">Descrição</th>
                    <th className="p-2.5">Lote</th>
                    <th className="p-2.5">Validade</th>
                    <th className="p-2.5 text-right">Qtd (CX)</th>
                    <th className="p-2.5">Motivo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#222d3a] font-mono">
                  {parsedItems.map((item, i) => (
                    <tr key={i} className="hover:bg-slate-50 dark:hover:bg-[#161b22]">
                      <td className="p-2.5 font-bold text-blue-600">{item.codigo}</td>
                      <td className="p-2.5 truncate max-w-[200px] font-sans">{item.descricao}</td>
                      <td className="p-2.5 text-slate-500">{item.lote}</td>
                      <td className="p-2.5 text-slate-500">{item.validade}</td>
                      <td className="p-2.5 text-right font-bold text-slate-900 dark:text-white">{item.quantidade} cx</td>
                      <td className="p-2.5 text-slate-400 font-sans truncate max-w-[150px]">{item.motivo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 dark:border-[#222d3a] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={parsedItems.length === 0}
              onClick={handleImportAll}
              className="px-5 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white shadow-md transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Importar {parsedItems.length} Itens para PNC</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
