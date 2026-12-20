/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.openmrs.DrugOrder;
import org.openmrs.Patient;

/** Results of the due list ({@code GET /agenticmrs/mar}); built by MarServiceImpl, rendered by MarController. */
public final class MarDue {

	private MarDue() {
	}

	/** One active drug order with its slots. */
	public static class Item {

		public DrugOrder order;

		public MarSchedule.Plan plan;

		public boolean highAlert;

		public final List<String> highAlertClasses = new ArrayList<String>();

		public boolean allergyMatch;

		public final List<MarSchedule.Slot> slots = new ArrayList<MarSchedule.Slot>();

		/** PRN orders only. */
		public MarSchedule.PrnState prn;

		/** Machine codes, e.g. NO_SET_TIMES, SAME_DRUG_OTHER_ORDER, HIGH_ALERT, ALLERGY_MATCH. */
		public final Set<String> warnings = new LinkedHashSet<String>();

		/** Every record of this order in the period (newest last). */
		public final List<MarSchedule.Record> records = new ArrayList<MarSchedule.Record>();
	}

	/** The due list of one patient. */
	public static class PatientList {

		public Patient patient;

		public boolean configured;

		public Date from, to, now;

		public String secondCheckMode;

		/** ALLERGIES_NOT_RECORDED, PAEDIATRIC, ... */
		public final Set<String> warnings = new LinkedHashSet<String>();

		public final List<Item> items = new ArrayList<Item>();

		/** Count per status (overdue includes "not recorded"). */
		public Map<String, Integer> counts() {
			Map<String, Integer> m = new LinkedHashMap<String, Integer>();
			for (String s : new String[] { MarSchedule.OVERDUE, MarSchedule.DUE_NOW, MarSchedule.DUE_SOON,
			        MarSchedule.PRN, MarSchedule.NO_SET_TIMES, MarSchedule.LATER, MarSchedule.GIVEN,
			        MarSchedule.NOT_GIVEN, MarSchedule.HELD }) {
				m.put(s, 0);
			}
			for (Item i : items) {
				if (i.plan.kind == MarSchedule.Kind.PRN) {
					m.put(MarSchedule.PRN, m.get(MarSchedule.PRN) + 1);
				} else if (i.plan.kind == MarSchedule.Kind.UNSCHEDULED) {
					m.put(MarSchedule.NO_SET_TIMES, m.get(MarSchedule.NO_SET_TIMES) + 1);
				}
				for (MarSchedule.Slot s : i.slots) {
					m.put(s.status, m.get(s.status) + 1);
				}
			}
			return m;
		}

		/** A high-alert or time-critical order with a slot due now / overdue. */
		public boolean flag(boolean highAlert) {
			for (Item i : items) {
				if (highAlert ? !i.highAlert : !i.plan.timeCritical) {
					continue;
				}
				for (MarSchedule.Slot s : i.slots) {
					if (MarSchedule.OVERDUE.equals(s.status) || MarSchedule.DUE_NOW.equals(s.status)
					        || MarSchedule.DUE_SOON.equals(s.status)) {
						return true;
					}
				}
			}
			return false;
		}
	}
}
