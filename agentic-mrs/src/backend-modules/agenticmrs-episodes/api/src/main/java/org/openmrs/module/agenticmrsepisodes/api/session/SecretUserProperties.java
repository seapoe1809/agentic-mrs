/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * SEC-1786 (1.8.2): which user properties are secrets. They are removed from every REST JSON response under
 * /ws/rest (module filter, 1.8.3 SEC-1798: every path). 1.8.3 (SEC-1790): {@link #NSEC} is no longer stored as a user
 * property at all: {@code SecretUserPropertyGuard} moves every write of it into the module table agenticmrs_user_secret.
 */
public final class SecretUserProperties {

	/** The phone's Nostr secret key (messaging.resource.ts NSEC_USER_PROPERTY, seed_nostr.py). */
	public static final String NSEC = "agenticmrs.nostr.nsec";

	/** Secret keys the guard protects by name (it needs exact keys to read the stored value). */
	public static final List<String> PROTECTED = Collections.unmodifiableList(Arrays.asList(NSEC));

	private static final List<String> MARKERS = Arrays.asList("nsec", "secret", "password", "passwd", "privatekey",
	    "private_key", "private.key", "apikey", "api_key", "token");

	private SecretUserProperties() {
	}

	/**
	 * 1.9.4 (TASK-0088): flags whose NAME matches a marker but whose value is not a secret. {@code forcePassword}
	 * (core OpenmrsConstants.USER_PROPERTY_CHANGE_PASSWORD, "true" until the user sets a new password) must reach the
	 * phone on its session user, so the sign-in screen can ask for a new password first.
	 */
	public static final List<String> NOT_SECRET = Collections.unmodifiableList(Arrays.asList("forcePassword"));

	/**
	 * True for a key that looks like a secret (redacted from REST): the nsec and *secret*, *password*, *token*, ...;
	 * never for an exact {@link #NOT_SECRET} key.
	 */
	public static boolean isSecret(String key) {
		if (key == null || NOT_SECRET.contains(key)) {
			return false;
		}
		String k = key.toLowerCase(Locale.ROOT);
		for (String m : MARKERS) {
			if (k.contains(m)) {
				return true;
			}
		}
		return false;
	}
}
