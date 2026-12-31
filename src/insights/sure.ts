/** How sure a difference is, in three steps that have plain words (`insights.sure.*`). */
export type SureLevel = 'high' | 'medium' | 'low';

/** By a test's q: the chance that a find like it is only chance, with all that was looked at allowed for. */
export const sureOf = (q: number): SureLevel => (q < 0.01 ? 'high' : q < 0.05 ? 'medium' : 'low');
