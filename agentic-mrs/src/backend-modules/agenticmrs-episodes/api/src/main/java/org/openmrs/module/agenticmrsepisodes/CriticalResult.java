/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import java.util.ArrayList;
import java.util.List;

import org.openmrs.Obs;
import org.openmrs.Person;

/**
 * Read-only view (not persisted): a critical obs, its active acknowledgements and the newest later result of the same
 * test (context only: a later normal result never closes a critical, research 2026-12-06 §6 / BUG-0005).
 */
public class CriticalResult {

	private final Obs obs;

	private final List<CriticalResultAck> acknowledgements;

	private Obs laterObs;

	public CriticalResult(Obs obs, List<CriticalResultAck> acknowledgements) {
		this.obs = obs;
		this.acknowledgements = acknowledgements == null ? new ArrayList<CriticalResultAck>() : acknowledgements;
	}

	public String getUuid() {
		return obs.getUuid();
	}

	public Obs getObs() {
		return obs;
	}

	/** The obs' person (the patient; TASK-0040 cross-patient list). */
	public Person getPatient() {
		return obs.getPerson();
	}

	public List<CriticalResultAck> getAcknowledgements() {
		return acknowledgements;
	}

	/** True when at least one active (not voided) acknowledgement exists, by anyone. */
	public boolean getAcknowledged() {
		for (CriticalResultAck a : acknowledgements) {
			if (!Boolean.TRUE.equals(a.getVoided())) {
				return true;
			}
		}
		return false;
	}

	public Obs getLaterObs() {
		return laterObs;
	}

	public void setLaterObs(Obs laterObs) {
		this.laterObs = laterObs;
	}
}
