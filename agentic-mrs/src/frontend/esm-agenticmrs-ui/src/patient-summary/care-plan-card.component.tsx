/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { showToast } from '../kit/overlays.component';
import { usePatientAppointments } from '../resources/appointments.resource';
import { upcomingAppointments, upcomingOrders, useCliniciansSeen } from '../resources/care-team.resource';
import { useActiveOrders } from '../resources/chart-lists.resource';
import { addCarePlanChecked, endEnrollment, useCarePlans, useCarePlanTypes, type CarePlan } from '../resources/episodes.resource';
import { type CareTeam, createPerson, setCareTeamLink, useCareTeam, usePersonSearch, useProviderSearch } from '../resources/relationships.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useRevalidatePatient } from '../resources/revalidate';
import type { ChartFacts } from '../notes-ai/charting-client';
import { useShowButton } from '../shell/buttons';
import { AiSummary } from './ai-summary.component';
import { AddCarePlanSheet, CompletePlanSheet, type CareRole, CarePlanSectionView, CareRoleSheet, todayIso } from './care-plan-section.component';

/** Care plan card on the summary (TASK-0029): data, Add sheets, and the AI summary (display only). */
export default function CarePlanCard({
  patientUuid,
  online,
  deceased,
  aiFacts,
  careTeam,
  split,
}: {
  patientUuid: string;
  online: boolean;
  deceased: boolean;
  aiFacts: ChartFacts;
  careTeam?: TrackedResult<CareTeam>;
  /** TASK-0036 #9: render the care team as its own "Care team" section after Care plan. */
  split?: boolean;
}) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const navigate = useNavigate();
  const revalidate = useRevalidatePatient();
  const pc = config.patientChart;
  const base = `/patient/${encodeURIComponent(patientUuid)}`;

  const plans = useCarePlans(patientUuid, pc ?? {});
  const ordersRaw = useActiveOrders(patientUuid, config.orders?.careSettingUuid, config.paging?.listMaxPages);
  const apptsRaw = usePatientAppointments(patientUuid);
  const seen = useCliniciansSeen(patientUuid, pc?.cliniciansSeenEncounters ?? 50);
  const orders = useMemo(() => ({ ...ordersRaw, data: ordersRaw.data ? upcomingOrders(ordersRaw.data) : undefined }), [ordersRaw]);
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
        onConfirm={async (p, date) => {
          await endEnrollment(p.uuid, date);
          await revalidate(patientUuid);
          showToast(t('carePlanCompleted', 'Care plan marked completed.'));
        }}
      />
      <AddCarePlanSheet
        open={addingPlan}
        onClose={() => setAddingPlan(false)}
        types={types}
        activePlans={plans.data?.filter((x) => x.active)}
        online={online}
        onSave={async (d) => {
          // BUG-0018: re-read the patient's plans right before the POST; an active plan of this type = nothing written
          try {
            await addCarePlanChecked({ patientUuid, cfg: pc ?? {}, programUuid: d.programUuid, date: d.date, locationUuid: session?.sessionLocation?.uuid, description: d.description, goals: d.goals });
          } catch (e) {
            await revalidate(patientUuid);
            throw e;
          }
          await revalidate(patientUuid);
          showToast(t('carePlanSaved', 'Care plan saved.'));
        }}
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
          onCreatePerson={role === 'specialist' ? undefined : (input) => createPerson(input, config.patientDetails?.phoneAttributeTypeUuid)}
          onSave={async (p) => {
            await setCareTeamLink({ patientUuid, personUuid: p.personUuid, typeUuid: roleType!, replace: current?.uuid, startDate: todayIso() });
            await revalidate(patientUuid);
            showToast(t('careTeamSaved', 'Saved.'));
          }}
        />
      ) : null}
    </>
  );
}
