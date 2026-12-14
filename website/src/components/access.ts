import { createContext, useContext } from 'react';

export type AccessInterest = 'individual' | 'team';

export interface AccessApi {
  openAccess: (interest?: AccessInterest) => void;
  openReport: () => void;
}

export const AccessContext = createContext<AccessApi>({ openAccess: () => {}, openReport: () => {} });
export const useAccess = () => useContext(AccessContext);
