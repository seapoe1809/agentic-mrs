/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.util.ArrayList;
import java.util.List;

import org.openmrs.Provider;
import org.openmrs.api.ValidationException;
import org.springframework.validation.Errors;

/**
 * TASK-0088: a 400 of "Add staff member" that carries details for the phone: the possible duplicates (name + birth
 * date; send {@code confirmDuplicate: true} to add anyway) or a free username suggestion ({@code usernameTaken}).
 */
public class StaffAddException extends ValidationException {

	private static final long serialVersionUID = 1L;

	public final List<Provider> duplicates = new ArrayList<Provider>();

	public final String suggestion;

	public StaffAddException(String message, Errors errors, List<Provider> duplicates, String suggestion) {
		super(message, errors);
		if (duplicates != null) {
			this.duplicates.addAll(duplicates);
		}
		this.suggestion = suggestion;
	}
}
