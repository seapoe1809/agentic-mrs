/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';

// TASK-0052 (ADR 0014): an assistant write card mints its record uuid when it is shown (executors.cardClientUuid).
// Its tap only opens the prefilled form (CLAUDE.md rule 3); the uuid is handed to that form here, in memory, for the
// path the card opened, and taken once by the form (useCardUuid). The form's own Save / Sign tap then saves under the
// card's uuid, so tapping the same card twice, or retrying, cannot make a second record. Unsent uuids stay in memory
// only (SEC-0070).

const OFFER_MS = 60_000;
const offers = new Map<string, { uuid: string; at: number }>();
const pathOnly = (to: string) => to.split(/[?#]/)[0];

/** The card opened `to` (a path, maybe with a query): its uuid waits there for the form. */
export function offerCardUuid(to: string, uuid: string): void {
  offers.set(pathOnly(to), { uuid, at: Date.now() });
}

/** Takes (once) the uuid a card left for `pathname`, if it was left in the last minute. */
export function takeCardUuid(pathname: string): string | undefined {
  const o = offers.get(pathOnly(pathname));
  offers.delete(pathOnly(pathname));
  return o && Date.now() - o.at <= OFFER_MS ? o.uuid : undefined;
}

/** The uuid of the assistant card that opened this screen (once per navigation), else undefined. */
export function useCardUuid(): string | undefined {
  const location = useLocation();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per navigation (a new card opening this mounted screen)
  return useMemo(() => takeCardUuid(location.pathname), [location.key]);
}
