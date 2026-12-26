/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.secret;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;

import org.openmrs.Provider;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.transaction.annotation.Transactional;

/**
 * BUG-0525 / BUG-0526 (1.9.9): the signed-in user's messaging key and its public address, kept together. Every write
 * holds a row lock on the user, so two phones run one after the other, and the listed address is always worked out from
 * the stored key. No method takes a user: the target is the authenticated user (401 when nobody is signed in).
 */
@Transactional
public interface MessagingKeyService extends OpenmrsService {

	String STORED = "stored", KEPT = "kept", REPLACED = "replaced";

	/** Error codes (global error of a ValidationException = 400). */
	String CODE = "agenticmrs.messaging.", NO_KEY = CODE + "noKey", UNREADABLE_KEY = CODE + "unreadableKey",
	        NOT_STORED_KEY = CODE + "notStoredKey";

	/** What is stored and listed after a call. Never carries the secret key. */
	class KeyState {

		/** {@link #STORED} | {@link #KEPT} | {@link #REPLACED}; null for {@link #publish}. */
		public String state;

		/** The address of the stored key; null when the stored key cannot be read. */
		public String npub;

		/** Every active provider record of the user (at least one) shows {@link #npub}. */
		public boolean listed;

		/** The active provider records of the user, and how many were changed. */
		public final List<String> providers = new ArrayList<String>();

		public int updated;
	}

	/**
	 * Stores the key when the user has none, and lists its address in the same transaction. A key that is there already is
	 * kept (then only a missing address is added) unless {@code replace}, the deliberate change.
	 */
	KeyState store(String nsec, boolean replace);

	/** Removes the user's key (as before 1.9.9: the listed address is not touched). */
	void remove();

	/**
	 * Lists the address of the user's stored key. {@code npub} null: only a missing address is added, a different one that
	 * is listed stays. {@code npub} given: it must be the stored key's own address, and it replaces a different one.
	 */
	KeyState publish(String npub);

	/** Active providers that list one of these addresses (lower case npub). */
	@Transactional(readOnly = true)
	@Authorized(PrivilegeConstants.GET_PROVIDERS)
	List<Provider> getProvidersByNpub(Collection<String> npubs);
}
