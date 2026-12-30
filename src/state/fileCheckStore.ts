import { create } from 'zustand';
import type { FileCheck } from '../match/fileCheck';

/** The converter's verdict on the match loaded last (`match/fileCheck.ts`); none for a file without, or several matches. */
export const useFileCheck = create<{ check: FileCheck | null; matches: number }>(() => ({ check: null, matches: 0 }));

/** A match document was read: its verdict, kept while it is the only match of the load. */
export function noteFileCheck(check: FileCheck | null): void {
  const s = useFileCheck.getState();
  const matches = s.matches + 1;
  useFileCheck.setState({ check: matches === 1 ? check : null, matches });
}

/** A new load: nothing of the last one's verdict. */
export const clearFileCheck = (): void => useFileCheck.setState({ check: null, matches: 0 });
