/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import TodayScreen from './screens/today.component';

const PatientsScreen = lazy(() => import('./screens/patients.component'));
const TasksScreen = lazy(() => import('./screens/tasks.component'));
const MoreScreen = lazy(() => import('./screens/more.component'));
const SettingsScreen = lazy(() => import('./screens/settings.component'));
const LoginScreen = lazy(() => import('./screens/login.component'));
const PatientSummary = lazy(() => import('./patient-summary/patient-summary.component'));
const VitalsScreen = lazy(() => import('./screens/vitals.component'));
const VitalsHistoryScreen = lazy(() => import('./chart/vitals-history.component'));
const NotesScreen = lazy(() => import('./screens/notes.component'));
const NoteComposeScreen = lazy(() =>
  import('./screens/notes.component').then((m) => ({ default: m.NoteComposeScreen })),
);
const QueueScreen = lazy(() => import('./queue/queue.component'));
const PatientAppointments = lazy(() => import('./appointments/appointments.component'));
const OrdersScreen = lazy(() => import('./chart/chart-lists.component').then((m) => ({ default: m.OrdersScreen })));
const ResultsScreen = lazy(() => import('./chart/chart-lists.component').then((m) => ({ default: m.ResultsScreen })));
import AccessGate from './shell/access-gate.component';
const EditPatientScreen = lazy(() =>
  import('./screens/register.component').then((m) => ({ default: m.EditPatientScreen })),
);
const RegisterScreen = lazy(() => import('./screens/register.component'));
const VisitsScreen = lazy(() => import('./chart/visits.component'));
const ProgramsScreen = lazy(() => import('./chart/programs.component'));
const FormsScreen = lazy(() => import('./chart/forms.component'));
const FormFillScreen = lazy(() => import('./chart/forms.component').then((m) => ({ default: m.FormFillScreen })));
const LabScreen = lazy(() => import('./screens/lab.component'));
const DispensingScreen = lazy(() => import('./screens/dispensing.component'));
const WardsScreen = lazy(() => import('./screens/ward.component').then((m) => ({ default: m.WardsScreen })));
const WardScreen = lazy(() => import('./screens/ward.component').then((m) => ({ default: m.WardScreen })));
const AllergiesScreen = lazy(() =>
  import('./chart/allergies-problems.component').then((m) => ({ default: m.AllergiesScreen })),
);
const ProblemsScreen = lazy(() =>
  import('./chart/allergies-problems.component').then((m) => ({ default: m.ProblemsScreen })),
);
const MedicinesScreen = lazy(() => import('./chart/medicines.component'));
const NewOrderScreen = lazy(() => import('./chart/order-new.component'));
const Checkout = lazy(() => import('./checkout/checkout.component'));
const MessagesScreen = lazy(() => import('./messages/messages.component'));
const ThreadScreen = lazy(() => import('./messages/messages.component').then((m) => ({ default: m.ThreadScreen })));
const AlertsGallery = lazy(() => import('./design-gallery/alerts-gallery.component'));
const DesignScreens = lazy(() => import('./design-gallery/screens-gallery.component'));

function WithPatient({ render }: { render: (uuid: string) => React.ReactElement }) {
  const { patientUuid } = useParams();
  return render(patientUuid ?? '');
}

function WithFormFill() {
  const { patientUuid, formUuid } = useParams();
  return <FormFillScreen key={formUuid} patientUuid={patientUuid ?? ''} formUuid={formUuid ?? ''} />;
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
          <Routes>
            <Route path="today" element={<TodayScreen />} />
            <Route path="patients" element={<PatientsScreen />} />
            <Route path="tasks" element={<TasksScreen />} />
            <Route path="queue" element={<QueueScreen />} />
            <Route path="more" element={<MoreScreen />} />
            <Route path="settings" element={<SettingsScreen />} />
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
              element={<WithPatient render={(u) => <NoteComposeScreen patientUuid={u} />} />}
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
              element={<WithPatient render={(u) => <NewOrderScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/edit"
              element={<WithPatient render={(u) => <EditPatientScreen patientUuid={u} />} />}
            />
            <Route path="register" element={<RegisterScreen />} />
            <Route path="lab" element={<LabScreen />} />
            <Route path="dispensing" element={<DispensingScreen />} />
            <Route path="ward" element={<WardsScreen />} />
            <Route path="ward/:wardUuid" element={<WardScreen />} />
            <Route
              path="patient/:patientUuid/visits"
              element={<WithPatient render={(u) => <VisitsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/programs"
              element={<WithPatient render={(u) => <ProgramsScreen patientUuid={u} />} />}
            />
            <Route
              path="patient/:patientUuid/forms"
              element={<WithPatient render={(u) => <FormsScreen patientUuid={u} />} />}
            />
            <Route path="patient/:patientUuid/forms/:formUuid" element={<WithFormFill />} />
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
        </AccessGate>
      </Suspense>
    </BrowserRouter>
  );
}
