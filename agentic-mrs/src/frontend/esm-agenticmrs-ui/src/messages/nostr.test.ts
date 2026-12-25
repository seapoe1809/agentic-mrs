/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import {
  chartLink,
  encodeNsec,
  groupThreads,
  identityFromNsec,
  mailtoHref,
  newIdentity,
  openWrap,
  pubkeyFromNpub,
  relayWsUrl,
  sealMessage,
  splitChartLinks,
} from './nostr';

describe('Nostr DM crypto (NIP-17, TASK-0021)', () => {
  const alice = newIdentity();
  const bob = newIdentity();
  const eve = newIdentity();

  it('round trip: encrypt to a colleague, the colleague decrypts, the sender keeps a readable copy', () => {
    const wraps = sealMessage(alice, bob.pubkey, 'Please review bed 4 when free (synthetic)');
    expect(wraps).toHaveLength(2);
    expect(wraps.every((w) => w.kind === 1059)).toBe(true);
    // the relay sees neither the text nor the sender
    expect(wraps.some((w) => w.content.includes('bed 4') || w.pubkey === alice.pubkey)).toBe(false);
    const atBob = wraps.map((w) => openWrap(w, bob)).filter(Boolean);
    expect(atBob).toHaveLength(1);
    expect(atBob[0]).toMatchObject({ from: alice.pubkey, peer: alice.pubkey, mine: false, text: 'Please review bed 4 when free (synthetic)' });
    const atAlice = wraps.map((w) => openWrap(w, alice)).filter(Boolean);
    expect(atAlice).toHaveLength(1);
    expect(atAlice[0]).toMatchObject({ peer: bob.pubkey, mine: true });
  });

  it('a third party cannot decrypt', () => {
    const wraps = sealMessage(alice, bob.pubkey, 'hello');
    expect(wraps.map((w) => openWrap(w, eve)).filter(Boolean)).toHaveLength(0);
  });

  it('rejects empty / oversized text and bad recipients', () => {
    expect(() => sealMessage(alice, bob.pubkey, '   ')).toThrow();
    expect(() => sealMessage(alice, bob.pubkey, 'x'.repeat(2001))).toThrow();
    expect(() => sealMessage(alice, 'npub-not-hex', 'hi')).toThrow();
  });

  it('keys: nsec -> identity, npub/hex -> pubkey, garbage -> null', () => {
    const again = identityFromNsec(encodeNsec(alice));
    expect(again?.pubkey).toBe(alice.pubkey);
    expect(identityFromNsec('nsec1garbage')).toBeNull();
    expect(identityFromNsec(undefined)).toBeNull();
    expect(pubkeyFromNpub(alice.npub)).toBe(alice.pubkey);
    expect(pubkeyFromNpub(alice.pubkey)).toBe(alice.pubkey);
    expect(pubkeyFromNpub(encodeNsec(alice))).toBeNull();
    // SEC-1786: the identity holds the secret once, as bytes; no nsec1 text copy to leak into state / logs
    expect(Object.values(alice).some((v) => typeof v === 'string' && v.startsWith('nsec1'))).toBe(false);
    expect(pubkeyFromNpub('npub1xyz')).toBeNull();
  });

  it('matches the seed script key derivation (fixed test vector, BIP-340)', () => {
    // secret key 1 -> generator x coordinate
    const one = identityFromNsec('nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsmhltgl');
    expect(one?.pubkey).toBe('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
  });
});

describe('threads, links, mailto', () => {
  const m = (id: string, peer: string, at: number, mine = false, text = id) => ({ id, from: mine ? 'me' : peer, peer, at, mine, text });

  it('groups by colleague, newest thread first, unread after last read, dedupes', () => {
    const threads = groupThreads([m('1', 'a', 10), m('2', 'a', 20), m('3', 'b', 30, true), m('2', 'a', 20), m('4', 'b', 5)], { a: 10 });
    expect(threads.map((t) => t.peer)).toEqual(['b', 'a']);
    expect(threads[1].messages.map((x) => x.id)).toEqual(['1', '2']);
    expect(threads[1].unread).toBe(1);
    expect(threads[0].unread).toBe(1); // '4' from b, nothing read yet; my own message never counts
    expect(threads[0].last.id).toBe('3');
  });

  it('relay URL follows the page scheme', () => {
    expect(relayWsUrl('/relay', { protocol: 'http:', host: '10.0.0.5' })).toBe('ws://10.0.0.5/relay');
    expect(relayWsUrl('/relay', { protocol: 'https:', host: 'clinic.example.org' })).toBe('wss://clinic.example.org/relay');
    expect(relayWsUrl('wss://relay.example.org', { protocol: 'http:', host: 'x' })).toBe('wss://relay.example.org');
  });

  it('chart link carries the patient UUID only and is split out for rendering', () => {
    const uuid = '0a1b2c3d-1111-4222-8333-444455556666';
    const link = chartLink(uuid, 'http://localhost', '/openmrs/spa/');
    expect(link).toBe(`http://localhost/openmrs/spa/agenticmrs/patient/${uuid}/summary`);
    const parts = splitChartLinks(`About this patient: ${link} thanks`);
    expect(parts).toEqual([
      { kind: 'text', text: 'About this patient: ' },
      { kind: 'chart', patientUuid: uuid, href: link },
      { kind: 'text', text: ' thanks' },
    ]);
    expect(splitChartLinks('no links')).toEqual([{ kind: 'text', text: 'no links' }]);
  });

  it('mailto has a subject and no body', () => {
    const href = mailtoHref('test.doctor-one@example.org', 'Message from Super User');
    expect(href).toBe('mailto:test.doctor-one@example.org?subject=Message%20from%20Super%20User');
    expect(href).not.toContain('body=');
  });
});
