import { createContext } from 'react';

export type Interface = 'classic' | 'new';
export const InterfaceChoice = createContext<{
  current: Interface;
  choose: (next: Interface) => void;
} | undefined>(undefined);
