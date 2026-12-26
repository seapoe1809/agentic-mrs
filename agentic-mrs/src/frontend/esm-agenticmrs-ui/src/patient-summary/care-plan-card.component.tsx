/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useSummaryLoadPhase } from './summary-load-phase';
import React, { useMemo, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import { personAddAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import type { AgenticConfig } from '../config-schema';
import { showToast } from '../kit/overlays.component';
import { usePatientAppointments } from '../resources/appointments.resource';
import { upcomingAppointments, upcomingOrders, useCliniciansSeen } from '../resources/care-team.resource';
import { type OrderItem, useActiveOrders } from '../resources/chart-lists.resource';
import { addCarePlanChecked, endEnrollment, useCarePlans, useCarePlanTypes, type CarePlan } from '../resources/episodes.resource';
import { type CareTeam, createPersonOnce, setCareTeamLinkOnce, useCareTeam, usePersonSearch, useProviderSearch } from '../resources/relationships.resource';
import { renewAfter } from '../utils/client-uuid';
import { useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import type { ChartFacts } from '../notes-ai/charting-client';
import { useShowButton } from '../shell/buttons';
import { AiSummary } from './ai-summary.component';
import { AddCarePlanSheet, CompletePlanSheet, type CareRole, CarePlanSectionView, CareRoleSheet, todayIso } from './care-plan-section.component';

/** TASK-0038 #11: a drug order (by the configured order type, else the server's type name). */
export function isDrugOrder(o: OrderItem, drugOrderTypeUuid?: string): boolean {
  return drugOrderTypeUuid && o.orderTypeUuid ? o.orderTypeUuid === drugOrderTypeUuid : /drug/i.test(o.type);
}

/** Care plan card on the summary (TASK-0029): data, Add sheets, and the AI summary (display only). */
export default function CarePlanCard({
  patientUuid,
  online,
  deceased,
  aiFacts,
  careTeam,
  split,
  near = true,
}: {
  patientUuid: string;
  online: boolean;
  deceased: boolean;
  aiFacts: ChartFacts;
  careTeam?: TrackedResult<CareTeam>;
  /** TASK-0036 #9: render the care team as its own "Care team" section after Care plan. */
  split?: boolean;
  /**
   * TASK-0042 #15: false until the section is within about one screen of the viewport (the summary decides): the two
   * below-the-fold reads (active orders of every type, the last 50 encounters' clinicians) wait until then.
   */
  near?: boolean;
}) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const navigate = useNavigate();
  const revalidate = useRevalidatePatient();
  const planIds = useKeyedClientUuids(patientUuid); // TASK-0052: one care plan uuid per plan type being added
  const outcome = useSaveOutcomeCopy();
  const pc = config.patientChart;
  const base = `/patient/${encodeURIComponent(patientUuid)}`;

  const plans = useCarePlans(patientUuid, pc ?? {});
  const later = near ? patientUuid : '';
  const ordersRaw = useActiveOrders(later, config.orders?.careSettingUuid, config.paging?.listMaxPages);
  // TASK-0049: below the fold on the summary: wait for the summary's last load step (at once elsewhere)
  const apptsRaw = usePatientAppointments(useSummaryLoadPhase().later ? patientUuid : '');
  const seen = useCliniciansSeen(later, pc?.cliniciansSeenEncounters ?? 50);
  // TASK-0038 #11: active medicines are not "upcoming" (they are in Active medicines); only orders still to be done
  const drugType = config.orders?.drugOrderTypeUuid;
  const orders = useMemo(
    () => ({
      ...ordersRaw,
      data: ordersRaw.data ? upcomingOrders(ordersRaw.data).filter((o) => !isDrugOrder(o, drugType)) : undefined,
    }),
    [ordersRaw, drugType],
  );
  const appointments = useMemo(() => ({ ...apptsRaw, data: apptsRaw.data ? upcomingAppointments(apptsRaw.data) : undefined }), [apptsRaw]);

  const [addingPlan, setAddingPlan] = useState(false);
  const [role, setRole] = useState<CareRole | null>(null);
  const [completing, setCompleting] = useState<CarePlan | null>(null);
  const types = useCarePlanTypes(pc ?? {}, addingPlan);
  const providers = (q: string) => useProviderSearch(q);
  const people = (q: string) => usePersonSearch(q);

  const roleType = role === 'pcp' ? pc?.pcpRelationshipTypeUuid : role === 'proxy' ? pc?.proxyRelationshipTypeUuid : pc?.specialistRelationshipTypeUuid;
  const current = role === 'pcp' ? careTeam?.data?.pcp : role === 'proxy' ? careTeam?.data?.proxy : null;
  const roleAllowed: Record<CareRole, boolean> = { pcp: show('pcp.edit'), proxy: show('proxy.edit'), specialist: show('careTeam.add') };

  return (
    <>
      <CarePlanSectionView
        part={split ? 'plan' : 'all'}
        aiSummary={show('carePlan.aiSummary') && config.assistant?.enabled !== false ? <AiSummary patientUuid={patientUuid} facts={aiFacts} online={online} /> : undefined}
        carePlans={pc?.carePlanProgramUuids?.length ? plans : undefined}
        orders={orders}
        appointments={appointments}
        careTeam={careTeam}
        seen={seen}
        shown={pc?.upcomingShown ?? 3}
        online={online}
        onAddPlan={!deceased && show('carePlan.add') ? () => setAddingPlan(true) : undefined}
        // BUG-0019: the tap opens a confirm with the date; the write happens only from its button (once)
        onCompletePlan={!deceased && show('carePlan.add') ? (p: CarePlan) => setCompleting(p) : undefined}
        onSeeOrders={() => navigate(`${base}/orders`)}
        onAddOrder={!deceased && show('order.new') ? () => navigate(`${base}/orders/new`) : undefined}
        onSeeVisits={() => navigate(`${base}/appointments`)}
        onBookVisit={!deceased && show('appointment.book') ? () => navigate(`${base}/appointments`) : undefined}
        onSetRole={deceased ? undefined : (r) => (roleAllowed[r] ? setRole(r) : undefined)}
        roleAllowed={roleAllowed}
      />
      {split ? (
      <CarePlanSectionView
        part="team"
        aiSummary={show('carePlan.aiSummary') && config.assistant?.enabled !== false ? <AiSummary patientUuid={patientUuid} facts={aiFacts} online={online} /> : undefined}
        carePlans={pc?.carePlanProgramUuids?.length ? plans : undefined}
        orders={orders}
        appointments={appointments}
        careTeam={careTeam}
        seen={seen}
        shown={pc?.upcomingShown ?? 3}
        online={online}
        onAddPlan={!deceased && show('carePlan.add') ? () => setAddingPlan(true) : undefined}
        // BUG-0019: the tap opens a confirm with the date; the write happens only from its button (once)
        onCompletePlan={!deceased && show('carePlan.add') ? (p: CarePlan) => setCompleting(p) : undefined}
        onSeeOrders={() => navigate(`${base}/orders`)}
        onAddOrder={!deceased && show('order.new') ? () => navigate(`${base}/orders/new`) : undefined}
        onSeeVisits={() => navigate(`${base}/appointments`)}
        onBookVisit={!deceased && show('appointment.book') ? () => navigate(`${base}/appointments`) : undefined}
        onSetRole={deceased ? undefined : (r) => (roleAllowed[r] ? setRole(r) : undefined)}
        roleAllowed={roleAllowed}
      />
      ) : null}
      <CompletePlanSheet
        plan={completing}
        onClose={() => setCompleting(null)}
        online={online}
        onConfirm={(p, date) =>
        atSpot({ item: `enrolment:${p.uuid}`, what: `${t('markCompleted', 'Mark completed')}: ${p.title || p.type}`, record: `/patient/${encodeURIComponent(patientUuid)}/summary` }, async (spot) => {
          await endEnrollment(p.uuid, date);
          revalidate(patientUuid, ALLERGIES_STAY);
          spot.toast(t('carePlanCompleted', 'Care plan marked completed.'));
        })}
      />
      <AddCarePlanSheet
        open={addingPlan}
        onClose={() => setAddingPlan(false)}
        types={types}
        activePlans={plans.data?.filter((x) => x.active)}
        // BUG-0104: a plan with the uuid this sheet holds is its own lost-reply save, not "already active"
        pendingUuid={(programUuid) => planIds.peek(programUuid)}
        online={online}
        onSave={(d) =>
        atSpot({ what: t('addCarePlan', 'Add care plan'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: [d.description, ...d.goals].filter(Boolean).join('\n') }, async (spot) => {
          // BUG-0018: re-read the patient's plans right before the POST; an active plan of this type = nothing written
          let res: { outcome: 'saved' | 'already-saved' };
          try {
            // TASK-0052: the plan's client uuid (per type); a retry after a lost reply finds it instead of refusing
            res = await renewAfter(
              () => planIds.renew(d.programUuid),
              addCarePlanChecked({ patientUuid, cfg: pc ?? {}, programUuid: d.programUuid, date: d.date, locationUuid: session?.sessionLocation?.uuid, description: d.description, goals: d.goals, uuid: planIds.get(d.programUuid) }),
            );
          } catch (e) {
            revalidate(patientUuid, ALLERGIES_STAY);
            throw e;
          }
          revalidate(patientUuid, ALLERGIES_STAY);
          outcome.on(spot).announce(res.outcome, false, t('carePlanSaved', 'Care plan saved.'));
        })}
      />
      {role ? (
        <CareRoleSheet
          open={Boolean(role)}
          onClose={() => setRole(null)}
          role={role}
          current={current?.person.name}
          online={online}
          useSearch={role === 'proxy' ? people : providers}
          // TASK-0034: an outside doctor as PCP, or a relative as proxy, who is not in the record yet
          // BUG-0223: not offered to a session that may not create a person (Add People)
          onCreatePerson={role === 'specialist' || !personAddAllowed(session?.user as SessionUserLike | undefined) ? undefined : (input, uuid) => createPersonOnce(input, config.patientDetails?.phoneAttributeTypeUuid, uuid)}
          onSave={(p, uuid) =>
        atSpot({ what: t('leftCareTeam', 'Care team'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: p.name }, async (spot) => {
            const res = await setCareTeamLinkOnce({ patientUuid, personUuid: p.personUuid, typeUuid: roleType!, replace: current?.uuid, startDate: todayIso(), uuid });
            revalidate(patientUuid, ALLERGIES_STAY);
            outcome.on(spot).announce(res.outcome, false, t('careTeamSaved', 'Saved.'));
          })}
        />
      ) : null}
    </>
  );
}
