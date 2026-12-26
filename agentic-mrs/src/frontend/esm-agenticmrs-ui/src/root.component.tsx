/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useHref, useLocation, useParams } from 'react-router-dom';
import { ScreenBoundary, ScreenLoading, lazyScreen, registerChartPrefetch, registerSummaryPrefetch } from './shell/screen-loading.component';
import TodayScreen from './screens/today.component';
import { ScreenFallbackShell } from './shell/screen-frame.component';
import { useColdStartBackStack, useHistoryTrail } from './hooks/useLeaveGuard';
import { assistantPart } from './shell/app-shell.component';

const PatientsScreen = lazyScreen(() => import('./screens/patients.component'));
const TasksScreen = lazyScreen(() => import('./screens/tasks.component'));
const MoreScreen = lazyScreen(() => import('./screens/more.component'));
const SettingsScreen = lazyScreen(() => import('./screens/settings.component'));
// TASK-0077: Settings › Credentialing (staff administrators only; the screens check the privilege themselves)
const CredentialingHomeScreen = lazyScreen(() => import('./credentialing/credentialing-home.component'));
const CredentialingStaffScreen = lazyScreen(() => import('./credentialing/staff-detail.component'));
// TASK-0084: Settings › Order templates (Manage OrderTemplates only; the screen checks the privilege itself)
const OrderTemplatesScreen = lazyScreen(() => import('./order-templates/order-templates-home.component'));
// TASK-0083: More › Signed under my supervision (doctor / admin; the screen checks the switch, privilege and module)
const SupervisedListScreen = lazyScreen(() => import('./screens/supervised-list.component'));
const LoginScreen = lazyScreen(() => import('./screens/login.component'));
const loadSummary = () => import('./patient-summary/patient-summary.component');
const PatientSummary = lazyScreen(loadSummary);
// BUG-0076: patient rows fetch the summary chunk in idle time (prefetchSummaryChunk), before the tap
registerSummaryPrefetch(loadSummary);
const VitalsScreen = lazyScreen(() => import('./screens/vitals.component'));
const VitalsHistoryScreen = lazyScreen(() => import('./chart/vitals-history.component'));
const NotesScreen = lazyScreen(() => import('./screens/notes.component'));
const NoteComposeScreen = lazyScreen(() =>
  import('./screens/notes.component').then((m) => ({ default: m.NoteComposeScreen })),
);
const QueueScreen = lazyScreen(() => import('./queue/queue.component'));
const ManageQueuesScreen = lazyScreen(() => import('./queue/manage-queues.component'));
const PatientAppointments = lazyScreen(() => import('./appointments/appointments.component'));
const OrdersScreen = lazyScreen(() => import('./chart/chart-lists.component').then((m) => ({ default: m.OrdersScreen })));
const ResultsScreen = lazyScreen(() => import('./chart/chart-lists.component').then((m) => ({ default: m.ResultsScreen })));
import AccessGate from './shell/access-gate.component';
// BUG-0170: hidden-entry routes (New order, New note, Register, Edit patient, Fill form) follow the persona switches
import RoleGate from './shell/role-gate.component';
import ReauthSheet from './components/reauth-sheet.component';
import { SupervisorSync } from './components/supervisor.component';
const EditPatientScreen = lazyScreen(() =>
  import('./screens/register.component').then((m) => ({ default: m.EditPatientScreen })),
);
const RegisterScreen = lazyScreen(() => import('./screens/register.component'));
const VisitsScreen = lazyScreen(() => import('./chart/visits.component'));
const ImmunizationsScreen = lazyScreen(() => import('./chart/immunizations.component'));
const ProgramsScreen = lazyScreen(() => import('./chart/programs.component'));
const RecordsScreen = lazyScreen(() => import('./chart/records.component'));
const FormsScreen = lazyScreen(() => import('./chart/forms.component'));
const FormFillScreen = lazyScreen(() => import('./chart/forms.component').then((m) => ({ default: m.FormFillScreen })));
const LabScreen = lazyScreen(() => import('./screens/lab.component'));
const DispensingScreen = lazyScreen(() => import('./screens/dispensing.component'));
// TASK-0070: Awaiting cosign (inbox) and one pending order (Cosign / Edit and cosign / Return; Withdraw / Edit and resend)
const CosignInboxScreen = lazyScreen(() => import('./screens/cosign.component'));
const PendingOrderScreen = lazyScreen(() => import('./screens/cosign.component').then((m) => ({ default: m.PendingOrderScreen })));
// TASK-0072: internal consults (Consults for me, My consult requests, one consult, the chart's Consults, Request a consult)
const ConsultInboxScreen = lazyScreen(() => import('./screens/consult.component'));
const MyConsultsScreen = lazyScreen(() => import('./screens/consult.component').then((m) => ({ default: m.MyConsultsScreen })));
const ConsultScreen = lazyScreen(() => import('./screens/consult.component').then((m) => ({ default: m.ConsultScreen })));
const PatientConsultsScreen = lazyScreen(() => import('./screens/consult.component').then((m) => ({ default: m.PatientConsultsScreen })));
const ConsultRequestScreen = lazyScreen(() => import('./chart/consult-new.component'));
const WardsScreen = lazyScreen(() => import('./screens/ward.component').then((m) => ({ default: m.WardsScreen })));
const WardScreen = lazyScreen(() => import('./screens/ward.component').then((m) => ({ default: m.WardScreen })));
const AllergiesScreen = lazyScreen(() =>
  import('./chart/allergies-problems.component').then((m) => ({ default: m.AllergiesScreen })),
);
const ProblemsScreen = lazyScreen(() =>
  import('./chart/allergies-problems.component').then((m) => ({ default: m.ProblemsScreen })),
);
const MedicinesScreen = lazyScreen(() => import('./chart/medicines.component'));
const NewOrderScreen = lazyScreen(() => import('./chart/order-new.component'));
const Checkout = lazyScreen(() => import('./checkout/checkout.component'));
const MessagesScreen = lazyScreen(() => import('./messages/messages.component'));
const ThreadScreen = lazyScreen(() => import('./messages/messages.component').then((m) => ({ default: m.ThreadScreen })));
const AlertsGallery = lazyScreen(() => import('./design-gallery/alerts-gallery.component'));
const DesignScreens = lazyScreen(() => import('./design-gallery/screens-gallery.component'));

// TASK-0044 #1: the chart screens' code, fetched in idle time once a chart opens online (prefetchChartScreens), so a
// connection lost mid-visit doesn't strand the clinician on the summary. Same import() calls as the routes (same chunks).
registerChartPrefetch(
  () => import('./screens/vitals.component'),
  () => import('./chart/vitals-history.component'),
  () => import('./screens/notes.component'),
  () => import('./chart/chart-lists.component'),
  () => import('./chart/medicines.component'),
  () => import('./chart/order-new.component'),
  () => import('./chart/visits.component'),
  () => import('./chart/allergies-problems.component'),
  () => import('./chart/immunizations.component'),
  () => import('./appointments/appointments.component'),
  // TASK-0056: the assistant sheet's code is no longer in the shell chunk; fetch it with the chart screens
  () => assistantPart.preload(),
);

/** TASK-0044 #1: one error boundary per screen (reset on route change) + a visible loading state. */
function ScreenFrame({ children }: { children: React.ReactNode }) {
  const { pathname, search, hash } = useLocation();
  // TASK-0051: opened straight onto a chart screen or sheet (deep link, cold start): put its parents under it, so the
  // phone's Back goes up (sheet -> summary -> patient list) instead of out of the app. Before the trail is recorded.
  useColdStartBackStack(pathname, search, hash, useHref('/'));
  // BUG-0083: remember which path each history entry showed, for the app-bar "Back to <parent>" chevrons
  // (TASK-0051: with the query, so a link-opened sheet knows whether the plain summary is under it)
  useHistoryTrail(pathname, search);
  return (
    // BUG-0069: loading and "not on this phone yet" show inside the app shell (title, back, patient banner, tab bar)
    <ScreenBoundary resetKey={pathname} frame={(content) => <ScreenFallbackShell earlyReads={false}>{content}</ScreenFallbackShell>}>
      <Suspense
        fallback={
          <ScreenFallbackShell>
            <ScreenLoading />
          </ScreenFallbackShell>
        }
      >
        {children}
      </Suspense>
    </ScreenBoundary>
  );
}

function WithPatient({ render }: { render: (uuid: string) => React.ReactElement }) {
  const { patientUuid } = useParams();
  // BUG-0450: a new patient is a new screen: nothing typed or half-saved for one patient is ever shown under another
  return <React.Fragment key={patientUuid}>{render(patientUuid ?? '')}</React.Fragment>;
}

function WithProvider() {
  const { providerUuid } = useParams();
  return <CredentialingStaffScreen key={providerUuid} providerUuid={providerUuid ?? ''} />;
}

function WithFormFill() {
  const { patientUuid, formUuid } = useParams();
  return <FormFillScreen key={`${patientUuid}|${formUuid}`} patientUuid={patientUuid ?? ''} formUuid={formUuid ?? ''} />;
}

/**
 * The AgenticMRS phone app under ${openmrsSpaBase}agenticmrs/ (TASK-0011). Stock O3 pages are untouched;
 * phones are sent here from the O3 home and login (src/shell/phone-redirect.ts).
 */
export default function Root() {
  return (
    <BrowserRouter basename={`${window.getOpenmrsSpaBase()}agenticmrs`}>
      <Suspense fallback={null}>
        <AccessGate>
          {/* TASK-0071: a mid-level's supervising doctor, kept for every order / note save (nothing for anyone else) */}
          <SupervisorSync />
          <ScreenFrame>
          <Routes>
            <Route path="today" element={<TodayScreen />} />
            <Route path="patients" element={<PatientsScreen />} />
            <Route path="tasks" element={<TasksScreen />} />
            <Route path="queue" element={<QueueScreen />} />
            <Route path="queue/manage" element={<ManageQueuesScreen />} />
            <Route path="more" element={<MoreScreen />} />
            <Route path="supervised" element={<SupervisedListScreen />} />
            <Route path="settings" element={<SettingsScreen />} />
            <Route path="settings/credentialing" element={<CredentialingHomeScreen />} />
            <Route path="settings/credentialing/:providerUuid" element={<WithProvider />} />
            <Route path="settings/order-templates" element={<OrderTemplatesScreen />} />
            <Route path="login" element={<LoginScreen />} />
            <Route path="messages" element={<MessagesScreen />} />
            <Route path="messages/:pubkey" element={<ThreadScreen />} />
            <Route
              path="patient/:patientUuid/summary"
              element={<WithPatient render={(u) => <PatientSummary patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/vitals"
              element={<WithPatient render={(u) => <VitalsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/vitals/history"
              element={<WithPatient render={(u) => <VitalsHistoryScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/notes"
              element={<WithPatient render={(u) => <NotesScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/notes/new"
              element={<RoleGate screen="newNote"><WithPatient render={(u) => <NoteComposeScreen patientUuid={u} />} /></RoleGate>}
            />
            <Route
              path="patient/:patientUuid/appointments"
              element={<WithPatient render={(u) => <PatientAppointments patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/orders"
              element={<WithPatient render={(u) => <OrdersScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/orders/new"
              element={<RoleGate screen="newOrder"><WithPatient render={(u) => <NewOrderScreen patientUuid={u} />} /></RoleGate>}
            />
            <Route
              path="patient/:patientUuid/edit"
              element={<RoleGate screen="editPatient"><WithPatient render={(u) => <EditPatientScreen patientUuid={u} />} /></RoleGate>}
            />
            <Route path="register" element={<RoleGate screen="register"><RegisterScreen /></RoleGate>} />
            <Route path="lab" element={<LabScreen />} />
            <Route path="dispensing" element={<DispensingScreen />} />
            <Route path="cosign" element={<CosignInboxScreen />} />
            <Route path="cosign/:pendingUuid" element={<PendingOrderScreen />} />
            <Route path="consults" element={<ConsultInboxScreen />} />
            <Route path="consults/mine" element={<MyConsultsScreen />} />
            <Route path="consult/:consultUuid" element={<ConsultScreen />} />
            <Route
              path="patient/:patientUuid/consults"
              element={<WithPatient render={(u) => <PatientConsultsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/consults/new"
              element={<WithPatient render={(u) => <ConsultRequestScreen key={u} patientUuid={u} />} />}
            />
            <Route path="ward" element={<WardsScreen />} />
            <Route path="ward/:wardUuid" element={<WardScreen />} />
            <Route
              path="patient/:patientUuid/immunizations"
              element={<WithPatient render={(u) => <ImmunizationsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/visits"
              element={<WithPatient render={(u) => <VisitsScreen patientUuid={u} />} />}
            />
            <Route path="patient/:patientUuid/records" element={<WithPatient render={(u) => <RecordsScreen patientUuid={u} />} />} />
            <Route
              path="patient/:patientUuid/programs"
              element={<WithPatient render={(u) => <ProgramsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/forms"
              element={<WithPatient render={(u) => <FormsScreen patientUuid={u} />} />}
            />
            <Route path="patient/:patientUuid/forms/:formUuid" element={<RoleGate screen="formFill"><WithFormFill /></RoleGate>} />
            <Route
              path="patient/:patientUuid/allergies"
              element={<WithPatient render={(u) => <AllergiesScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/problems"
              element={<WithPatient render={(u) => <ProblemsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/medicines"
              element={<WithPatient render={(u) => <MedicinesScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/results"
              element={<WithPatient render={(u) => <ResultsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/checkout"
              element={<WithPatient render={(u) => <Checkout patientUuid={u} />} />}
            />
            <Route path="design/alerts" element={<AlertsGallery />} />
            <Route path="design/:screen" element={<DesignScreens />} />
            <Route path="*" element={<Navigate to="/today" replace />} />
          </Routes>
          </ScreenFrame>
          {/* TASK-0052: "Sign in again" over any screen when a save's check got 401 (the form stays) */}
          <ReauthSheet />
        </AccessGate>
      </Suspense>
    </BrowserRouter>
  );
}
