/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useParams } from 'react-router-dom';
import { useSession } from '@openmrs/esm-framework';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChipFilter, ChoiceList, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { useShowButton } from '../shell/buttons';
import { keyMentions, useRevalidate } from '../resources/revalidate';
import {
  type AdtConfig,
  type Bed,
  type Inpatient,
  type Ward,
  type WardRequest,
  BedNotFreed,
  adtSupport,
  admit,
  discharge,
  requestTransfer,
  useAdtConfig,
  useInpatients,
  useWardBeds,
  useWardRequests,
  useWards,
} from '../resources/ward.resource';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import { formatClinicalDateTime } from '../utils/format';
import editStyles from '../patient-summary/summary-edit.scss';

type Loaded<T> = { data?: T; error?: Error; isLoading: boolean; retry: () => void };

const name = (x: { patientName: string; patientId?: string }) => [x.patientName, x.patientId].filter(Boolean).join(' · ');

// ---------------- ward list ----------------

export interface WardsViewProps {
  wards: Loaded<Array<Ward>> & { bedsModule?: boolean };
  inpatients: Loaded<Array<Inpatient>>;
  requests: Loaded<Array<WardRequest>>;
  onOpen: (w: Ward) => void;
}

/** Ward / bed management (TASK-0026 P8): every ward with patients, waiting requests and beds. */
export function WardsView({ wards, inpatients, requests, onOpen }: WardsViewProps) {
  const { t } = useTranslation();
  let body: React.ReactNode;
  if (wards.error) {
    body = <SectionError blocking message={t('wardsFailed', "Wards didn't load. Try again.")} onRetry={wards.retry} />;
  } else if (!wards.data) {
    body = <SkeletonList rows={4} label={t('loadingWards', 'Loading wards')} />;
  } else if (!wards.data.length) {
    body = <EmptyLine>{t('wardsEmpty', 'No wards are set up. Ask your system admin to tag the inpatient locations "Admission Location".')}</EmptyLine>;
  } else {
    body = (
      <List label={t('wards', 'Wards')}>
        {wards.data.map((w) => {
          const n = inpatients.data?.filter((p) => p.wardUuid === w.uuid).length;
          const waiting = requests.data?.filter((r) => r.toUuid === w.uuid).length;
          return (
            <ListRow
              key={w.uuid}
              title={w.name}
              subtitle={
                n === undefined
                  ? undefined
                  : [
                      t('wardPatientCount', '{{count}} patients', { count: n }),
                      w.totalBeds ? t('wardBedsUsed', '{{used}} of {{total}} beds used', { used: w.occupiedBeds ?? 0, total: w.totalBeds }) : undefined,
                    ]
                      .filter(Boolean)
                      .join(' · ')
              }
              extra={waiting ? <AlertBadge level="info">{t('wardWaitingCount', '{{count}} waiting', { count: waiting })}</AlertBadge> : undefined}
              onClick={() => onOpen(w)}
              ariaLabel={t('openWard', 'Open {{ward}}', { ward: w.name, interpolation: { escapeValue: false } })}
            />
          );
        })}
      </List>
    );
  }
  return (
    <AppShell title={t('wards', 'Wards')} crumb={t('wardsCrumb', 'Inpatients and beds')}>
      {inpatients.error || requests.error ? (
        <SectionError
          message={t('wardCountsFailed', "Patient counts didn't load. Try again.")}
          onRetry={() => {
            inpatients.retry();
            requests.retry();
          }}
        />
      ) : null}
      {body}
      {wards.data && wards.bedsModule === false ? (
        <p className={kitStyles.small}>{t('wardNoBedModule', 'Bed management is not installed on this server, so beds are not shown.')}</p>
      ) : null}
    </AppShell>
  );
}

// ---------------- one ward ----------------

type Tab = 'patients' | 'requests' | 'beds';
type Can = { admit: boolean; transfer: boolean; discharge: boolean };

export interface WardViewProps {
  ward?: Ward;
  wards: Loaded<Array<Ward>>;
  inpatients: Loaded<Array<Inpatient>>;
  requests: Loaded<Array<WardRequest>>;
  beds: Loaded<Array<Bed>>;
  showBeds: boolean;
  config: Loaded<AdtConfig>;
  online: boolean;
  can: Can;
  onAdmit: (r: WardRequest) => Promise<void>;
  onTransfer: (p: Inpatient, to: Ward) => Promise<void>;
  onDischarge: (p: Inpatient, bed?: Bed) => Promise<void>;
  now?: Date;
}

function useRun(online: boolean, onDone: () => void) {
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const run = async (write: () => Promise<void>) => {
    if (busy.current || !online) {
      return;
    }
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      await write();
      onDone();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return { run, saving, error, setError };
}

function Facts({ rows }: { rows: Array<[string, React.ReactNode | undefined]> }) {
  return (
    <dl className={kitStyles.small} style={{ display: 'grid', gap: 6, margin: 0 }}>
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            <dt>{k}</dt>
            <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

function RequestSheet({ ward, item, onClose, online, canAdmit, onAdmit }: { ward?: Ward; item: WardRequest | null; onClose: () => void; online: boolean; canAdmit: boolean; onAdmit: (r: WardRequest) => Promise<void> }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { run, saving, error, setError } = useRun(online, onClose);
  useEffect(() => setError(null), [item?.key, setError]);
  const r = item;
  return (
    <Sheet
      open={Boolean(r)}
      onClose={onClose}
      title={r?.type === 'TRANSFER' ? t('wardTransferRequest', 'Transfer request') : t('wardAdmissionRequest', 'Admission request')}
      kicker={r ? name(r) : undefined}
      footer={
        r && canAdmit ? (
          <Button variant="primary" onClick={() => run(() => onAdmit(r))} disabled={saving || !online || !r.visitUuid}>
            {saving ? t('saving', 'Saving…') : t('wardAdmitTo', 'Admit to {{ward}}', { ward: ward?.name ?? '', interpolation: { escapeValue: false } })}
          </Button>
        ) : null
      }
    >
      {r ? (
        <div className={editStyles.form}>
          <Facts
            rows={[
              [t('wardRequestFrom', 'From'), r.fromName],
              [t('wardRequestTo', 'To'), r.toName],
              [t('wardDisposition', 'Decision'), r.disposition],
              [t('wardRequested', 'Requested'), r.requested ? formatClinicalDateTime(r.requested, t) : undefined],
              [t('wardRequestedBy', 'Requested by'), r.requestedBy],
            ]}
          />
          {!r.visitUuid ? (
            <Alert level="warning" role="status" title={t('wardNoVisit', 'This patient has no active visit, so they cannot be admitted. Start a visit first.')} />
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => navigate(`/patient/${encodeURIComponent(r.patientUuid)}/summary`)}>
            {t('wardOpenPatient', 'Open patient')}
          </Button>
          {!online ? <OfflineNote text={t('offlineWard', 'Offline. Connect to admit, transfer or discharge.')} /> : null}
          <SaveErrorAlert
            error={error}
            forbidden={t('noWardAccess', "You don't have access to admit, transfer or discharge. Ask your clinic admin if you need it.")}
            failed={t('wardNotSaved', 'Not saved. Try again.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

function PatientSheet({
  ward,
  item,
  bed,
  otherWards,
  onClose,
  online,
  can,
  onTransfer,
  onDischarge,
}: {
  ward?: Ward;
  item: Inpatient | null;
  bed?: Bed;
  otherWards: Array<Ward>;
  onClose: () => void;
  online: boolean;
  can: Can;
  onTransfer: (p: Inpatient, to: Ward) => Promise<void>;
  onDischarge: (p: Inpatient, bed?: Bed) => Promise<void>;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'view' | 'transfer' | 'discharge'>('view');
  const [to, setTo] = useState<string | undefined>(undefined);
  const [touched, setTouched] = useState(false);
  const { run, saving, error, setError } = useRun(online, onClose);
  useEffect(() => {
    setMode('view');
    setTo(undefined);
    setTouched(false);
    setError(null);
  }, [item?.patientUuid, setError]);
  const p = item;
  const requestWord = (r?: Inpatient['request']) =>
    !r
      ? undefined
      : r.type === 'TRANSFER'
        ? t('wardTransferTo', 'Transfer to {{ward}} requested', { ward: r.to ?? '', interpolation: { escapeValue: false } })
        : r.type === 'DISCHARGE'
          ? t('wardDischargeRequested', 'Discharge requested')
          : r.type;

  let footer: React.ReactNode = null;
  if (p && mode === 'transfer') {
    footer = (
      <>
        <Button onClick={() => setMode('view')} disabled={saving}>
          {t('back', 'Back')}
        </Button>
        <Button
          variant="primary"
          disabled={saving || !online}
          onClick={() => {
            setTouched(true);
            const w = otherWards.find((x) => x.uuid === to);
            if (w) {
              run(() => onTransfer(p, w));
            }
          }}
        >
          {saving ? t('saving', 'Saving…') : t('wardRequestTransfer', 'Request transfer')}
        </Button>
      </>
    );
  } else if (p && mode === 'discharge') {
    footer = (
      <>
        <Button onClick={() => setMode('view')} disabled={saving}>
          {t('back', 'Back')}
        </Button>
        <Button variant="danger" onClick={() => run(() => onDischarge(p, bed))} disabled={saving || !online}>
          {saving ? t('saving', 'Saving…') : t('wardDischargeConfirm', 'Confirm discharge')}
        </Button>
      </>
    );
  } else if (p && (can.transfer || can.discharge)) {
    footer = (
      <>
        {can.transfer ? (
          <Button onClick={() => setMode('transfer')} disabled={!online || p.request?.type === 'TRANSFER'}>
            {t('wardTransfer', 'Transfer')}
          </Button>
        ) : null}
        {can.discharge ? (
          <Button variant="primary" onClick={() => setMode('discharge')} disabled={!online}>
            {t('wardDischarge', 'Discharge')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <Sheet open={Boolean(p)} onClose={onClose} title={p?.patientName ?? ''} kicker={p?.patientId} footer={footer}>
      {p ? (
        <div className={editStyles.form}>
          <Facts
            rows={[
              [t('wardWard', 'Ward'), p.wardName],
              [t('wardBed', 'Bed'), bed?.number],
              [t('wardOnWardSince', 'On this ward since'), p.since ? formatClinicalDateTime(p.since, t) : undefined],
              [t('wardAdmitted', 'Admitted'), p.admitted && p.admitted !== p.since ? formatClinicalDateTime(p.admitted, t) : undefined],
              [t('wardOpenRequest', 'Open request'), requestWord(p.request)],
            ]}
          />
          {mode === 'transfer' ? (
            <fieldset className={editStyles.group}>
              <legend>{t('wardTransferWhere', 'Transfer to which ward?')}</legend>
              {otherWards.length ? (
                <ChoiceList<string> label={t('wardTransferWhere', 'Transfer to which ward?')} value={to} onChange={setTo} options={otherWards.map((w) => ({ key: w.uuid, label: w.name }))} />
              ) : (
                <Alert level="info" role="status" title={t('wardNoOtherWards', 'There is no other ward to transfer to.')} />
              )}
              {touched && !to ? <span className={editStyles.error}>{t('wardChooseWard', 'Choose a ward.')}</span> : null}
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('wardTransferNote', 'The receiving ward sees the request and admits the patient. Until then the patient stays here.')}
              </p>
            </fieldset>
          ) : null}
          {mode === 'discharge' ? (
            <Alert level="warning" role="status" title={t('wardDischargeAsk', 'Discharge {{name}} from {{ward}}?', { name: p.patientName, ward: ward?.name ?? '', interpolation: { escapeValue: false } })}>
              {bed
                ? t('wardDischargeBed', 'Bed {{bed}} is freed. The visit stays open until it is ended.', { bed: bed.number, interpolation: { escapeValue: false } })
                : t('wardDischargeVisit', 'The visit stays open until it is ended.')}
            </Alert>
          ) : null}
          {mode === 'view' ? (
            <Button variant="ghost" size="sm" onClick={() => navigate(`/patient/${encodeURIComponent(p.patientUuid)}/summary`)}>
              {t('wardOpenPatient', 'Open patient')}
            </Button>
          ) : null}
          {!online ? <OfflineNote text={t('offlineWard', 'Offline. Connect to admit, transfer or discharge.')} /> : null}
          <SaveErrorAlert
            error={error}
            forbidden={t('noWardAccess', "You don't have access to admit, transfer or discharge. Ask your clinic admin if you need it.")}
            failed={t('wardNotSaved', 'Not saved. Try again.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

/** One ward: patients (with bed and open requests), admission/transfer requests waiting here, beds. */
export function WardView({ ward, wards, inpatients, requests, beds, showBeds, config, online, can, onAdmit, onTransfer, onDischarge, now }: WardViewProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('patients');
  const [openPatient, setOpenPatient] = useState<string | null>(null);
  const [openRequest, setOpenRequest] = useState<string | null>(null);
  const support = adtSupport(config.data);
  const allowed: Can = { admit: can.admit && support.admit, transfer: can.transfer && support.transfer, discharge: can.discharge && support.discharge };
  const here = (inpatients.data ?? []).filter((p) => p.wardUuid === ward?.uuid);
  const waiting = (requests.data ?? []).filter((r) => r.toUuid === ward?.uuid);
  const bedOf = (patientUuid: string) => (beds.data ?? []).find((b) => b.patients.some((x) => x.uuid === patientUuid));
  const patient = here.find((p) => p.patientUuid === openPatient) ?? null;
  const request = waiting.find((r) => r.key === openRequest) ?? null;

  let body: React.ReactNode;
  const failed = tab === 'patients' ? inpatients : tab === 'requests' ? requests : beds;
  if (!ward && wards.data) {
    body = <EmptyLine>{t('wardNotFound', 'This ward was not found. Go back to Wards and choose another.')}</EmptyLine>;
  } else if (wards.error || failed.error) {
    body = <SectionError blocking message={t('wardFailed', "The ward didn't load. Try again.")} onRetry={wards.error ? wards.retry : failed.retry} />;
  } else if (!ward || !failed.data) {
    body = <SkeletonList rows={4} label={t('loadingWard', 'Loading ward')} />;
  } else if (tab === 'patients') {
    body = here.length ? (
      <List label={t('wardPatients', 'Patients')}>
        {here.map((p) => {
          const bed = bedOf(p.patientUuid);
          return (
            <ListRow
              key={p.patientUuid}
              title={p.patientName}
              subtitle={[p.patientId, bed ? t('wardBedN', 'Bed {{bed}}', { bed: bed.number, interpolation: { escapeValue: false } }) : undefined].filter(Boolean).join(' · ')}
              end={p.since ? formatClinicalDateTime(p.since, t, now) : undefined}
              extra={
                p.request ? (
                  <AlertBadge level="info">{p.request.type === 'TRANSFER' ? t('wardBadgeTransfer', 'Transfer requested') : t('wardBadgeDischarge', 'Discharge requested')}</AlertBadge>
                ) : undefined
              }
              onClick={() => setOpenPatient(p.patientUuid)}
              ariaLabel={t('openInpatient', 'Open {{patient}}', { patient: p.patientName, interpolation: { escapeValue: false } })}
            />
          );
        })}
      </List>
    ) : (
      <EmptyLine>{t('wardNoPatients', 'No patients on this ward.')}</EmptyLine>
    );
  } else if (tab === 'requests') {
    body = waiting.length ? (
      <List label={t('wardRequests', 'Requests')}>
        {waiting.map((r) => (
          <ListRow
            key={r.key}
            title={r.patientName}
            subtitle={[r.patientId, r.type === 'TRANSFER' ? t('wardFromWard', 'Transfer from {{ward}}', { ward: r.fromName ?? '', interpolation: { escapeValue: false } }) : t('wardAdmit', 'Admission')]
              .filter(Boolean)
              .join(' · ')}
            end={r.requested ? formatClinicalDateTime(r.requested, t, now) : undefined}
            onClick={() => setOpenRequest(r.key)}
            ariaLabel={t('openWardRequest', 'Open request for {{patient}}', { patient: r.patientName, interpolation: { escapeValue: false } })}
          />
        ))}
      </List>
    ) : (
      <EmptyLine>{t('wardNoRequests', 'No admission or transfer requests for this ward.')}</EmptyLine>
    );
  } else {
    body = (beds.data ?? []).length ? (
      <List label={t('wardBeds', 'Beds')}>
        {(beds.data ?? []).map((b) => (
          <ListRow
            key={b.uuid}
            title={t('wardBedN', 'Bed {{bed}}', { bed: b.number, interpolation: { escapeValue: false } })}
            subtitle={b.patients.length ? b.patients.map((x) => x.name).join(', ') : t('wardBedFree', 'Free')}
          />
        ))}
      </List>
    ) : (
      <EmptyLine>{t('wardNoBeds', 'No beds are set up for this ward. Patients are admitted to the ward without a bed.')}</EmptyLine>
    );
  }

  const tabs: Array<{ key: Tab; label: string; count?: number }> = [
    { key: 'patients', label: t('wardPatients', 'Patients'), count: inpatients.data ? here.length : undefined },
    { key: 'requests', label: t('wardRequests', 'Requests'), count: requests.data ? waiting.length : undefined },
    ...(showBeds ? [{ key: 'beds' as const, label: t('wardBeds', 'Beds'), count: beds.data?.length }] : []),
  ];

  return (
    <AppShell title={ward?.name ?? t('ward', 'Ward')} crumb={t('wards', 'Wards')} back={{ label: t('wards', 'Wards'), to: -1, fallback: '/ward' }}>
      <ChipFilter<Tab> label={t('wardView', 'Ward view')} value={tab} onChange={setTab} options={tabs} />
      {config.error ? <SectionError message={t('wardConfigFailed', "Admit, transfer and discharge settings didn't load. Try again.")} onRetry={config.retry} /> : null}
      {body}
      <PatientSheet
        ward={ward}
        item={patient}
        bed={patient ? bedOf(patient.patientUuid) : undefined}
        otherWards={(wards.data ?? []).filter((w) => w.uuid !== ward?.uuid)}
        onClose={() => setOpenPatient(null)}
        online={online}
        can={allowed}
        onTransfer={onTransfer}
        onDischarge={onDischarge}
      />
      <RequestSheet ward={ward} item={request} onClose={() => setOpenRequest(null)} online={online} canAdmit={allowed.admit} onAdmit={onAdmit} />
    </AppShell>
  );
}

// ---------------- routes ----------------

export function WardsScreen() {
  const navigate = useNavigate();
  const wards = useWards();
  const inpatients = useInpatients();
  const requests = useWardRequests();
  return <WardsView wards={wards} inpatients={inpatients} requests={requests} onOpen={(w) => navigate(`/ward/${encodeURIComponent(w.uuid)}`)} />;
}

export function WardScreen() {
  const { t } = useTranslation();
  const { wardUuid } = useParams();
  const session = useSession();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidate();
  const wards = useWards();
  const ward = wards.data?.find((w) => w.uuid === wardUuid);
  const inpatients = useInpatients();
  const requests = useWardRequests();
  const beds = useWardBeds(wardUuid, wards.bedsModule);
  const config = useAdtConfig();
  const who = { providerUuid: session?.currentProvider?.uuid };
  const refresh = async (patientUuid: string, msg: string, level?: 'warning') => {
    await revalidate((key) => keyMentions(key, '/emrapi/inpatient/') || keyMentions(key, '/admissionLocation') || keyMentions(key, patientUuid));
    showToast(msg, level);
  };
  const c = config.data ?? {};
  return (
    <WardView
      ward={ward}
      wards={wards}
      inpatients={inpatients}
      requests={requests}
      beds={beds}
      showBeds={wards.bedsModule && Boolean(ward?.totalBeds)}
      config={config}
      online={online}
      can={{ admit: show('ward.admit'), transfer: show('ward.transfer'), discharge: show('ward.discharge') }}
      onAdmit={async (r) => {
        await admit(r, wardUuid!, c, who);
        await refresh(r.patientUuid, t('wardAdmittedToast', '{{name}} admitted to {{ward}}.', { name: r.patientName, ward: ward?.name ?? '', interpolation: { escapeValue: false } }));
      }}
      onTransfer={async (p, to) => {
        await requestTransfer(p, wardUuid!, to.uuid, c, who);
        await refresh(p.patientUuid, t('wardTransferToast', 'Transfer to {{ward}} requested.', { ward: to.name, interpolation: { escapeValue: false } }));
      }}
      onDischarge={async (p, bed) => {
        try {
          await discharge(p, wardUuid!, c, who, bed?.id);
        } catch (e) {
          if (e instanceof BedNotFreed) {
            await refresh(p.patientUuid, t('wardBedNotFreed', 'Discharged. The bed is still marked taken: free it in Bed management.'), 'warning');
            return;
          }
          throw e;
        }
        await refresh(p.patientUuid, t('wardDischargedToast', '{{name}} discharged.', { name: p.patientName, interpolation: { escapeValue: false } }));
      }}
    />
  );
}

export default WardsScreen;
