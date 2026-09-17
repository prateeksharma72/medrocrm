import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The toolbar row belongs to the shell, its actions to the page: Sort by,
 * Filters, Me and the primary action sit beside the search field, as one row,
 * but only the page knows what they are. A page renders them inside
 * `ToolbarActions` and they appear in the shell's slot.
 */
const ToolbarSlot = createContext<HTMLElement | null>(null);

export function ToolbarSlotProvider({ children }: { children: (setSlot: (node: HTMLElement | null) => void) => ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return <ToolbarSlot.Provider value={slot}>{children(setSlot)}</ToolbarSlot.Provider>;
}

export function ToolbarActions({ children }: { children: ReactNode }) {
  const slot = useContext(ToolbarSlot);
  return slot ? createPortal(children, slot) : null;
}
