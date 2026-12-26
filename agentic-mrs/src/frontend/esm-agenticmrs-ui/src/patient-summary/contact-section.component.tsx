/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useNone } from '../hooks/useNone';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useSummaryLoadPhase } from './summary-load-phase';
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { EmptyNote, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import {
  ADDRESS_FIELDS,
  type AddressField,
  type AddressValues,
  type ContactDetails,
  PHONE_RE,
  contactDiff,
  saveContact,
  useContactDetails,
} from '../resources/patient-details.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { useShowButton } from '../shell/buttons';

// Contact details on the summary (TASK-0020): phone + preferred address, edited in a sheet. Save = one human tap.

function useAddressLabels() {
  const { t } = useTranslation();
  return (f: AddressField) =>
    ({
      address1: t('address1', 'Address line 1'),
      address2: t('address2', 'Address line 2'),
      cityVillage: t('cityVillage', 'City or village'),
      stateProvince: t('stateProvince', 'State'),
      postalCode: t('postalCode', 'Postal code'),
      country: t('country', 'Country'),
    })[f];
}

export interface ContactSectionViewProps {
  contact: TrackedResult<ContactDetails>;
  online: boolean;
  canEdit?: boolean;
  savedAtStamp?: Date;
  onSave: (before: ContactDetails, after: { phone: string; address: AddressValues }) => Promise<void>;
}

export function ContactSectionView({ contact, online, canEdit = true, savedAtStamp, onSave }: ContactSectionViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const [editing, setEditing] = useState(false);
  const c = contact.data;
  const open = () => setEditing(true);
  const hasContact = Boolean(
    c && (c.phone || [c.address.address1, c.address.address2, c.address.cityVillage, c.address.stateProvince, c.address.postalCode, c.address.country].some(Boolean)),
  );

  let body: React.ReactNode;
  if (contact.error && !c) {
    body = <SectionError message={t('contactFailed', "Contact details didn't load. Try again.")} onRetry={contact.retry} error={contact.error} />;
  } else if (!c) {
    body = <SectionSkeleton lines={2} label={t('loadingContact', 'Loading contact details')} />;
  } else {
    const addressLines = [c.address.address1, c.address.address2, [c.address.cityVillage, c.address.stateProvince, c.address.postalCode].filter(Boolean).join(', '), c.address.country].filter(Boolean);
    body =
      !c.phone && addressLines.length === 0 ? (
        <EmptyNote>{t('noContact', 'No phone or address recorded.')}</EmptyNote>
      ) : (
        <div style={{ display: 'grid', gap: 6 }}>
          <p>
            <span className={kitStyles.small}>{t('phone', 'Phone')}: </span>
            {c.phone ? <a className={kitStyles.link} href={`tel:${c.phone.replace(/[^\d+]/g, '')}`}>{c.phone}</a> : none.say(t('notRecorded', 'Not recorded'))}
          </p>
          <p>
            <span className={kitStyles.small}>{t('address', 'Address')}: </span>
            {addressLines.length ? addressLines.join(' · ') : none.say(t('notRecorded', 'Not recorded'))}
          </p>
        </div>
      );
  }

  return (
    <Section
      id="amrs-contact"
      title={t('contactDetails', 'Contact details')}
      savedAtStamp={savedAtStamp}
      action={
        // TASK-0036 #9: one section pattern, the action in the head
        canEdit && c ? (
          <Button variant="secondary" size="sm" onClick={open} aria-label={hasContact ? t('editContact', 'Edit contact details') : t('addContact', 'Add contact details')}>
            {hasContact ? t('edit', 'Edit') : t('add', 'Add')}
          </Button>
        ) : undefined
      }
    >
      {body}
      <ContactEditSheet open={editing} onClose={() => setEditing(false)} contact={c} online={online} onSave={onSave} />
    </Section>
  );
}

/** Edit phone + address (TASK-0020); also opened from the patient photo sheet (TASK-0029). Save = one human tap. */
function ContactEditSheetBody({
  open,
  onClose,
  contact: c,
  online,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  contact?: ContactDetails;
  online: boolean;
  onSave: ContactSectionViewProps['onSave'];
}) {
  const { t } = useTranslation();
  const label = useAddressLabels();
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState<AddressValues>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'failed' | 'unknown' | 'forbidden' | null>(null);
  useEffect(() => {
    if (open) {
      setPhone(c?.phone ?? '');
      setAddress({ ...(c?.address ?? {}) });
      setError(null);
    }
    // only when the sheet opens: typing must not be reset by a background refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const phoneError =
    phone.trim() && !PHONE_RE.test(phone.trim())
      ? t('phoneInvalid', 'Use digits, spaces and + - ( ) only, at least 6 digits.')
      : !phone.trim() && c?.phone
        ? t('phoneRequiredOnce', 'A recorded phone number can be changed here, not removed.')
        : undefined;
  const changed = c ? contactDiff(c, { phone, address }) : {};
  const hasChange = changed.phone !== undefined || changed.address !== undefined;

  const submit = async () => {
    if (!c || phoneError || !hasChange || !online) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(c, { phone, address });
      onClose();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
        open={open}
        onClose={onClose}
        title={t('editContact', 'Edit contact details')}
        footer={
          <>
            <LeaveButton saving={saving} onLeave={onClose}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
            <Button variant="primary" onClick={submit} disabled={saving || !hasChange || Boolean(phoneError) || !online}>
              {saving ? t('saving', 'Saving…') : t('save', 'Save')}
            </Button>
          </>
        }
      >
        <div style={{ display: 'grid', gap: 12 }}>
          <Field label={t('phone', 'Phone')} type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} error={phoneError} disabled={saving} />
          {ADDRESS_FIELDS.map((f) => (
            <Field key={f} label={label(f)} autoComplete="off" value={address[f] ?? ''} onChange={(e) => setAddress((p) => ({ ...p, [f]: e.target.value }))} maxLength={255} disabled={saving} />
          ))}
          {!online ? <Alert level="info" role="status" title={t('offlineContact', 'Offline. Connect to save contact details.')} /> : null}
          {error === 'unknown' ? (
            <NotConfirmed />
          ) : error ? (
            <Alert
              level="critical"
              role="alert"
              title={
                error === 'forbidden'
                  ? t('noContactAccess', "You don't have access to edit patient details. Ask your clinic admin if you need it.")
                  : t('contactNotSaved', 'Contact details not saved. The server did not respond. Your entries are kept. Try again.')
              }
            />
          ) : null}
        </div>
      </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const ContactEditSheet = perOpening(ContactEditSheetBody, (p) => ({ open: p.open }));

/**
 * Contact details for one patient + the Save handler (summary section and the photo sheet share it).
 * TASK-0049: `load` false = don't read yet (summary below-the-fold step); Save always targets `patientUuid`.
 */
export function usePatientContact(patientUuid: string, load = true) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const phoneType = config.patientDetails?.phoneAttributeTypeUuid ?? '';
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const contact = useContactDetails(load ? patientUuid : '', phoneType);
  const revalidate = useRevalidatePatient();
  const onSave: ContactSectionViewProps['onSave'] = (before, after) =>
    atSpot({ what: t('leftContact', 'Contact details'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: [after.phone, ...Object.values(after.address)].filter(Boolean).join('\n') }, async (spot) => {
    await saveContact(patientUuid, phoneType, before, contactDiff(before, after));
    revalidate(patientUuid, ALLERGIES_STAY); // BUG-0001, in the background (BUG-0415)
    spot.toast(t('contactSaved', 'Contact details saved.'));
  });
  return { contact, onSave };
}

export default function ContactSection({ patientUuid, online, deceased, savedAtStamp }: { patientUuid: string; online: boolean; deceased?: boolean; savedAtStamp?: Date }) {
  const show = useShowButton();
  // TASK-0049: below the fold on the summary: read in the summary's last step (always at once elsewhere)
  const { contact, onSave } = usePatientContact(patientUuid, useSummaryLoadPhase().later);
  return (
    <ContactSectionView
      contact={contact}
      online={online}
      canEdit={!deceased && show('contact.edit')}
      savedAtStamp={savedAtStamp}
      onSave={onSave}
    />
  );
}
