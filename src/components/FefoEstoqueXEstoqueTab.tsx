import React from 'react';
import { Usuario, Empresa, ValidadeRow } from '../types';
import { FefoQuebrasAnualWorkspace } from './FefoQuebrasAnualWorkspace';

interface FefoEstoqueXEstoqueTabProps {
  validadesList: ValidadeRow[];
  user: Usuario;
  empresa: Empresa | null;
  onRefresh?: () => void;
}

export const FefoEstoqueXEstoqueTab: React.FC<FefoEstoqueXEstoqueTabProps> = ({
  validadesList,
  user,
  empresa,
  onRefresh
}) => {
  return (
    <FefoQuebrasAnualWorkspace
      mode="ESTOQUE_X_ESTOQUE"
      validadesList={validadesList}
      user={user}
      empresa={empresa}
      onRefresh={onRefresh}
    />
  );
};

export default FefoEstoqueXEstoqueTab;
