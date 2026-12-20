/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Fixed uuids of the medication administration record (TASK-0074, TASK-0075, ADR 0018). They match the Initializer
 * rows in docker/initializer/{encountertypes,encounterroles,privileges,concepts}/ (MarConceptsCsvTest keeps them in
 * step). One encounter of {@link #ENCOUNTER_TYPE} per dose, holding one obs group {@link #GROUP} whose obs carry
 * {@code Obs.order} = the drug order.
 */
public final class MarConcepts {

	private MarConcepts() {
	}

	public static final String ENCOUNTER_TYPE = "5c0a1f57-0074-4a10-9a01-000000000001";

	public static final String ROLE_ADMINISTERED_BY = "5c0a1f57-0074-4a10-9a05-000000000001";

	public static final String ROLE_SECOND_CHECKER = "5c0a1f57-0074-4a10-9a05-000000000002";

	public static final String PRIV_ADMINISTER = "AgenticMRS: Administer Medications";

	public static final String PRIV_CORRECT = "AgenticMRS: Correct Medication Administration";

	static final String P = "3a7d0174-0000-4000-8000-000000000";

	// answers
	public static final String GIVEN = P + "011";

	public static final String NOT_GIVEN = P + "012";

	public static final String HELD = P + "013";

	public static final String NG_REFUSED = P + "021";

	public static final String NG_NOT_ON_WARD = P + "022";

	public static final String NG_NIL_BY_MOUTH = P + "023";

	public static final String NG_UNABLE = P + "024";

	public static final String NG_NOT_AVAILABLE = P + "025";

	public static final String NG_NO_IV_ACCESS = P + "026";

	public static final String NG_MISSED = P + "027";

	public static final String NG_OTHER = P + "028";

	public static final String HELD_OBS_LIMITS = P + "031";

	public static final String HELD_PRESCRIBER = P + "032";

	public static final String HELD_WAITING_RESULT = P + "033";

	public static final String HELD_OTHER = P + "034";

	public static final String ON_TIME = P + "041";

	public static final String EARLY = P + "042";

	public static final String LATE = P + "043";

	public static final String ALLERGY_RECEIVED_BEFORE = P + "051";

	public static final String ALLERGY_WILL_MONITOR = P + "052";

	public static final String ALLERGY_OTHER = P + "053";

	public static final String LABEL_MATCH = P + "061";

	public static final String LABEL_MISMATCH = P + "062";

	public static final String LABEL_UNREADABLE = P + "063";

	public static final String LABEL_NOT_DONE = P + "064";

	public static final String LABEL_OVERRIDE_CHECKED = P + "071";

	// the obs group and its questions
	public static final String GROUP = P + "100";

	public static final String OUTCOME = P + "101";

	public static final String REASON_NOT_GIVEN = P + "102";

	public static final String DOSE_GIVEN = P + "103";

	public static final String ROUTE_GIVEN = P + "104";

	public static final String SITE = P + "105";

	public static final String SCHEDULED_TIME = P + "106";

	public static final String TIMING = P + "107";

	public static final String TIMING_REASON = P + "108";

	public static final String GIVEN_FOR = P + "109";

	public static final String WEIGHT_USED = P + "110";

	public static final String WARNINGS = P + "111";

	public static final String OVERRIDE_REASON = P + "112";

	public static final String NOTE = P + "113";

	public static final String ALLERGY_OVERRIDE = P + "114";

	public static final String ALLERGY_OVERRIDE_NOTE = P + "115";

	public static final String LABEL_RESULT = P + "116";

	public static final String LABEL_FIELDS = P + "117";

	public static final String LABEL_EXTRACTED = P + "118";

	public static final String LABEL_ENGINE = P + "119";

	public static final String LABEL_OVERRIDE = P + "120";

	public static final String LABEL_OVERRIDE_NOTE = P + "121";

	/** Members the server writes itself; a client-sent value is replaced (never trusted). */
	public static final Set<String> SERVER_WRITTEN = set(TIMING, WEIGHT_USED, WARNINGS, LABEL_RESULT, LABEL_FIELDS,
	    LABEL_ENGINE);

	/** Every member question of the group, in CSV order. */
	public static final Set<String> MEMBERS = set(OUTCOME, REASON_NOT_GIVEN, DOSE_GIVEN, ROUTE_GIVEN, SITE,
	    SCHEDULED_TIME, TIMING, TIMING_REASON, GIVEN_FOR, WEIGHT_USED, WARNINGS, OVERRIDE_REASON, NOTE, ALLERGY_OVERRIDE,
	    ALLERGY_OVERRIDE_NOTE, LABEL_RESULT, LABEL_FIELDS, LABEL_EXTRACTED, LABEL_ENGINE, LABEL_OVERRIDE,
	    LABEL_OVERRIDE_NOTE);

	public static final Set<String> NOT_GIVEN_REASONS = set(NG_REFUSED, NG_NOT_ON_WARD, NG_NIL_BY_MOUTH, NG_UNABLE,
	    NG_NOT_AVAILABLE, NG_NO_IV_ACCESS, NG_MISSED, NG_OTHER);

	public static final Set<String> HELD_REASONS = set(HELD_OBS_LIMITS, HELD_PRESCRIBER, HELD_WAITING_RESULT,
	    HELD_OTHER);

	public static final Set<String> ALLERGY_REASONS = set(ALLERGY_RECEIVED_BEFORE, ALLERGY_WILL_MONITOR, ALLERGY_OTHER);

	/** Every concept the module needs (answers + questions + group); a missing one = not configured. */
	public static final Set<String> ALL = set(GIVEN, NOT_GIVEN, HELD, NG_REFUSED, NG_NOT_ON_WARD, NG_NIL_BY_MOUTH,
	    NG_UNABLE, NG_NOT_AVAILABLE, NG_NO_IV_ACCESS, NG_MISSED, NG_OTHER, HELD_OBS_LIMITS, HELD_PRESCRIBER,
	    HELD_WAITING_RESULT, HELD_OTHER, ON_TIME, EARLY, LATE, ALLERGY_RECEIVED_BEFORE, ALLERGY_WILL_MONITOR,
	    ALLERGY_OTHER, LABEL_MATCH, LABEL_MISMATCH, LABEL_UNREADABLE, LABEL_NOT_DONE, LABEL_OVERRIDE_CHECKED, GROUP,
	    OUTCOME, REASON_NOT_GIVEN, DOSE_GIVEN, ROUTE_GIVEN, SITE, SCHEDULED_TIME, TIMING, TIMING_REASON, GIVEN_FOR,
	    WEIGHT_USED, WARNINGS, OVERRIDE_REASON, NOTE, ALLERGY_OVERRIDE, ALLERGY_OVERRIDE_NOTE, LABEL_RESULT, LABEL_FIELDS,
	    LABEL_EXTRACTED, LABEL_ENGINE, LABEL_OVERRIDE, LABEL_OVERRIDE_NOTE);

	private static Set<String> set(String... s) {
		return Collections.unmodifiableSet(new LinkedHashSet<String>(Arrays.asList(s)));
	}
}
