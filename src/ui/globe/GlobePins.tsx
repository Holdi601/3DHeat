import { useState } from 'react';
import { t, useLang } from '../../i18n';
import { formatLatLon } from '../../world/mgrs';
import { PIN_TEXT, useGlobePins } from '../../globe/pins';
import { useGlobeStore } from '../../globe/store';
import { browserKey, isMine, useMarks } from '../../session/marks';
import { rankOf, useSessionStore } from '../../session/store';
import { Icon } from '../shell/Icon';
import { Section } from '../controls';

/**
 * Places marked on the World map (`globe/pins.ts`): the button on the view, the words asked for where was clicked, and
 * the list in the panel, from where one flies to a place, renames it or takes it off.
 */

const useMayDraw = () => useSessionStore((s) => s.state !== 'joined' || rankOf(s.role) >= rankOf('draw'));

export function GlobePinButton() {
  useLang();
  const placing = useGlobePins((s) => s.placing);
  const may = useMayDraw();
  return (
    <button
      type="button"
      className={placing ? 'on' : ''}
      aria-pressed={placing}
      disabled={!may}
      title={t(may ? 'globe.pins.buttonTitle' : 'globe.pins.notAllowed')}
      data-usage="globe:pin"
      data-testid="globe-pin"
      onClick={() => useGlobePins.setState({ placing: !placing, ask: null })}
    >
      {t('globe.pins.button')}
    </button>
  );
}

/** The words for the place just clicked. */
export function GlobePinAsk() {
  useLang();
  const ask = useGlobePins((s) => s.ask);
  return ask && <AskForm key={`${ask.lat},${ask.lon}`} {...ask} />;
}

function AskForm({ lat, lon, x, y }: { lat: number; lon: number; x: number; y: number }) {
  const [text, setText] = useState('');
  const close = () => useGlobePins.setState({ ask: null });
  return (
    <form
      className="session-pin-ask"
      style={{ left: x, top: y }}
      onSubmit={(e) => {
        e.preventDefault();
        useGlobePins.getState().add({ lat, lon, text, color: useMarks.getState().color, author: useSessionStore.getState().name || '', key: browserKey() });
        close();
      }}
    >
      <input
        autoFocus
        value={text}
        maxLength={PIN_TEXT}
        placeholder={t('session.marks.pinText')}
        aria-label={t('session.marks.pinText')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          close();
        }}
      />
      <button type="submit" className="primary small">
        {t('session.marks.setPin')}
      </button>
    </form>
  );
}

export function GlobePinList() {
  useLang();
  const pins = useGlobePins((s) => s.doc.pins);
  const role = useSessionStore((s) => s.role);
  const joined = useSessionStore((s) => s.state === 'joined');
  const may = (key: string) => !joined || rankOf(role) >= rankOf('elevated') || (rankOf(role) >= rankOf('draw') && isMine(key));
  return (
    <Section title={t('globe.pins.title')} defaultOpen>
      {!pins.length && <p className="hint">{t('globe.pins.empty')}</p>}
      <ul className="globe-pins" data-testid="globe-pins">
        {pins.map((p) => (
          <li key={p.id}>
            <i style={{ background: `rgb(${p.color.map((c) => Math.round(c * 255)).join()})` }} />
            <PinText id={p.id} text={p.text} place={formatLatLon(p.lat, p.lon)} may={may(p.key)} author={p.author} />
            <button type="button" className="small" title={t('globe.pins.fly')} aria-label={t('globe.pins.fly')} data-usage="globe:pinFly" onClick={() => useGlobeStore.getState().flyTo(p.lat, p.lon, 3000)}>
              <Icon name="pin" size={13} />
            </button>
            {may(p.key) && (
              <button type="button" className="small" title={t('globe.pins.remove')} aria-label={t('globe.pins.remove')} data-usage="globe:pinRemove" onClick={() => useGlobePins.getState().remove(p.id)}>
                <Icon name="trash" size={13} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Its words, typed over in place; said once typing ends, so the others do not read half a word. */
function PinText({ id, text, place, may, author }: { id: string; text: string; place: string; may: boolean; author: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  const done = () => {
    if (typed !== null) useGlobePins.getState().setText(id, typed.trim());
    setTyped(null);
  };
  return (
    <input
      type="text"
      readOnly={!may}
      value={typed ?? text}
      placeholder={place}
      maxLength={PIN_TEXT}
      title={author ? `${place} — ${author}` : place}
      aria-label={t('globe.pins.words')}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}
