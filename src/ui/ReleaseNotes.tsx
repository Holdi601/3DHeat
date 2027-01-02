import { t, useLang } from '../i18n';
import { noteParts, type NoteBlock } from './noteText';

function Blocks({ blocks }: { blocks: readonly NoteBlock[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        const said = b.spans.map((s, k) => (s.style === 'b' ? <b key={k}>{s.text}</b> : s.style === 'code' ? <code key={k}>{s.text}</code> : s.text));
        return b.kind === 'head' ? (
          <h4 key={i}>{said}</h4>
        ) : (
          <p key={i} className={b.kind === 'item' ? 'note-item' : undefined} style={b.depth ? { marginInlineStart: 14 * b.depth } : undefined}>
            {said}
          </p>
        );
      })}
    </>
  );
}

/** What a new version brings, as read text (`noteText.ts`); "Details" open on a click. Nothing at all when the release says nothing. */
export function ReleaseNotes({ notes, version, empty }: { notes: string | null | undefined; version?: string; empty?: string }) {
  useLang();
  const { short, more } = noteParts(notes ?? '', version);
  if (!short.length) return empty ? <div className="release-notes hint">{empty}</div> : null;
  return (
    <div className="release-notes" data-testid="release-notes">
      <Blocks blocks={short} />
      {more.length > 0 && (
        <details>
          <summary>{t('app.appUpdate.details')}</summary>
          <Blocks blocks={more} />
        </details>
      )}
    </div>
  );
}
