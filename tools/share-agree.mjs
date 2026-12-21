/**
 * The smokes' host agreeing to share maps and models: presses "I may share them: share" where the panel's question
 * is open (`src/ui/session/ShareAgreement.tsx`). The room's own question has its own buttons (`room-host-share`,
 * `room-host-decline`), which the smokes press themselves. Nothing happens where nothing is asked (the host's own
 * matches, assets agreed to already).
 */
export async function tickAgreement(page) {
  const said = await page
    .evaluate(() => {
      const yes = document.querySelector('[data-testid="agree-yes"]:not(:disabled)');
      yes?.click();
      return yes ? 1 : 0;
    })
    .catch(() => 0);
  if (said) await new Promise((r) => setTimeout(r, 100));
  return said;
}
