/**
 * The smokes' host agreeing to share game assets: ticks the box under the notice ("I hold the rights ...",
 * `src/ui/session/ShareAgreement.tsx`) wherever it is asked - the room's card or the dialog - as Share stays off
 * without it. Nothing happens where it is not asked (the host's own matches, assets agreed to already).
 */
export async function tickAgreement(page) {
  const ticked = await page
    .evaluate(() => {
      const open = [...document.querySelectorAll('[data-testid="agree-tick"]')].filter((b) => !b.checked && !b.disabled);
      for (const b of open) b.click();
      return open.length;
    })
    .catch(() => 0);
  // The page draws Share on again.
  if (ticked) await new Promise((r) => setTimeout(r, 100));
  return ticked;
}
