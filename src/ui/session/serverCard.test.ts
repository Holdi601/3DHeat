// The app's session listens on this PC only until the host invites people: the panel never offers the network's
// join links before they answer (seen 2026-12-20), and shows them once the session is open to the network.
import { describe, expect, it } from 'vitest';
import { cardOf, openedCard } from './SessionPanel';

const lan = ['https://10.20.30.40:7878/#join'];

describe("the server card's join links", () => {
  it('none while the session is on this PC only, the network ones once it is opened', () => {
    const local = cardOf({ joins: [], lanJoins: lan, network: 'local', firewall: 'windows' })!;
    expect(local.joins).toEqual([]);
    expect(local.network).toBe('local');
    const open = openedCard(local);
    expect(open.joins).toEqual(lan);
    expect(open.network).toBe('network');
  });

  it("an older server's card that listed them anyway is held back too", () => {
    const old = cardOf({ joins: lan, network: 'local' })!;
    expect(old.joins).toEqual([]);
    expect(openedCard(old).joins).toEqual(lan);
  });

  it('a server on the network from the start (3dheat.exe) lists them at once', () => {
    expect(cardOf({ joins: lan, lanJoins: lan, network: 'network' })!.joins).toEqual(lan);
    expect(cardOf(null)).toBeNull();
  });
});
