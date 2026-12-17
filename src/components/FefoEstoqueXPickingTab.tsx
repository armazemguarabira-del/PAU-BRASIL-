import React from 'react';
import { Usuario, Empresa, ValidadeRow } from '../types';
import { FefoQuebrasAnualWorkspace } from './FefoQuebrasAnualWorkspace';

interface FefoEstoqueXPickingTabProps {
  validadesList: ValidadeRow[];
  user: Usuario;
  empresa: Empresa | null;
  onRefresh?: () => void;
}

export const FefoEstoqueXPickingTab: React.FC<FefoEstoqueXPickingTabProps> = ({
  validadesList,
  user,
  empresa,
  onRefresh
}) => {
  return (
    <FefoQuebrasAnualWorkspace
      mode="ESTOQUE_X_PICKING"
      validadesList={validadesList}
      user={user}
      empresa={empresa}
      onRefresh={onRefresh}
    />
  );
};

export default FefoEstoqueXPickingTab;
