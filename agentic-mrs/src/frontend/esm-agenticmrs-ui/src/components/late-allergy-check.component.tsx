/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import { useTranslation } from '../utils/i18n';
import { isPermissionDenied } from '../utils/errors';
import type { AgenticConfig } from '../config-schema';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';
import { type AllergyItem, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { allergyHits, normaliseAllergyClasses } from '../utils/allergy-match';
import { Alert } from './alert.component';

// BUG-0445: Sign, Send and Cosign stay available while the allergies are loading (owner decision, TASK-0089 O1). So the
// check that could not be made before the tap is made after it: the orders are kept here (memory only) until a current
// allergy list answers, on whatever screen the user is by then. A match is told in a sheet that stays until it is
// answered; no match is not told. Nothing is stopped or changed here: that is the user's decision.

export type OrderStep = 'sign' | 'send' | 'cosign';
interface Unchecked {
  id: number;
  /** BUG-0476: user uuid of who signed, sent or cosigned. The warning says "you": it is shown to nobody else. */
  by: string | undefined;
  step: OrderStep;
  patientUuid: string;
  patientName: string;
  medicines: Array<{ name: string; names: Array<string | undefined>; /** Allergies already shown for it before the tap. */ seen: Array<string> }>;
}

/** Asked again this often while the list does not answer. */
export const LATE_CHECK_RETRY_MS = 30_000;

// SEC[P2|PHI-ACCESS|SEC-1953]: a check that waits for its signer stays in this phone's memory (patient name, medicine names) while another user is signed in; it is not shown to them, and a page reload drops it, so the signer is then never warned. Needs a server-side task for the signer before production (owner decision)
let waiting: Array<Unchecked> = [];
let nextId = 1;
const listeners = new Set<() => void>();
const set = (next: Array<Unchecked>) => {
  waiting = next;
  listeners.forEach((l) => l());
};

/** Was the allergy list complete and current? If not, no order was fully checked against it. */
export const allergiesComplete = (a: TrackedResult<Array<AllergyItem>> | undefined) => Boolean(a?.data && !a.updating && !a.error);

/** After a confirmed Sign / Send / Cosign whose medicines could not be checked against a complete allergy list. */
export function checkAllergiesLater(x: Omit<Unchecked, 'id'>) {
  if (x.patientUuid && x.medicines.length) {
    set([...waiting, { ...x, id: nextId++ }]);
  }
}
export const resetLateAllergyChecksForTests = () => set([]);

const done = (id: number) => set(waiting.filter((x) => x.id !== id));

function LateCheck({ item }: { item: Unchecked }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const config = useConfig<AgenticConfig>();
  const allergies = useAllergies(item.patientUuid);
  const complete = allergiesComplete(allergies);
  const refused = Boolean(allergies.error && isPermissionDenied(allergies.error)); // Review said so; asking again can't help
  const classes = normaliseAllergyClasses(config?.allergyClasses);
  const found = complete
    ? item.medicines
        .map((m) => ({ name: m.name, hits: allergyHits(m.names, allergies.data, classes).filter((h) => !m.seen.includes(h.allergy.id)) }))
        .filter((m) => m.hits.length)
    : [];
  const over = refused || (complete && !found.length);
  useEffect(() => {
    if (over) {
      done(item.id);
    }
  }, [over, item.id]);
  const retry = useRef(allergies.retry);
  retry.current = allergies.retry;
  useEffect(() => {
    if (complete || refused) {
      return undefined;
    }
    const id = setInterval(() => retry.current(), LATE_CHECK_RETRY_MS);
    return () => clearInterval(id);
  }, [complete, refused]);
  return (
    <Sheet
      open={found.length > 0}
      onClose={() => done(item.id)}
      kicker={item.patientName}
      title={t('lateAllergyTitle', 'Check this order again')}
      footer={
        <>
          <Button onClick={() => done(item.id)}>{t('lateAllergyChecked', 'I have checked it')}</Button>
          <Button
            variant="primary"
            onClick={() => {
              done(item.id);
              navigate(`/patient/${encodeURIComponent(item.patientUuid)}/orders`);
            }}
          >
            {t('lateAllergyOpenOrders', 'Open orders')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 12 }} data-testid="late-allergy-check">
        {found.map((m) => (
          <Alert
            key={m.name}
            level="critical"
            role="alert"
            word={t('allergyAlert', 'Allergy alert')}
            title={t('allergyHitTitle', '{{drug}}: patient is allergic to {{allergen}}', {
              drug: m.name,
              allergen: Array.from(new Set(m.hits.map((h) => h.allergy.allergen))).join(', '),
              interpolation: { escapeValue: false },
            })}
          />
        ))}
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {item.step === 'send'
            ? t('lateAllergySent', 'You sent this for cosign before the allergies had loaded. It is not active until a doctor cosigns it. If it is not safe, withdraw it or tell the cosigner.')
            : item.step === 'cosign'
              ? t('lateAllergyCosigned', 'You cosigned this before the allergies had loaded. It is active now. If it is not safe, stop it.')
              : t('lateAllergySigned', 'You signed this before the allergies had loaded. It is active now. If it is not safe, stop it.')}
        </p>
      </div>
    </Sheet>
  );
}

/** In the app shell, so it is there on every screen. */
export default function LateAllergyChecks() {
  const user = useSession()?.user?.uuid;
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => waiting,
    () => waiting,
  );
  return (
    <>
      {/* another user's stay here, unread and not asked for, until that user signs in again (as components/left-saves) */}
      {list.filter((x) => x.by === user).map((x) => (
        <LateCheck key={x.id} item={x} />
      ))}
    </>
  );
}
