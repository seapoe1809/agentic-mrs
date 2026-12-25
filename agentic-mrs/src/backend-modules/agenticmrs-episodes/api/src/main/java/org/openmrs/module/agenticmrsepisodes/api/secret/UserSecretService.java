/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.secret;

import org.openmrs.api.OpenmrsService;
import org.springframework.transaction.annotation.Transactional;

/**
 * SEC-1790 / SEC-1798 (1.8.3): per-user secrets (the phone's Nostr secret key) in the module table
 * agenticmrs_user_secret, NOT in user_property: no core REST representation of a User (session, user, the creator /
 * changedBy of any resource) can carry them. Callers decide who may act on which user (the own-settings endpoints act on
 * the signed-in user only; {@code SecretUserPropertyGuard} needs Edit Users for another user). No @Authorized: every
 * entry point checks first.
 */
@Transactional
public interface UserSecretService extends OpenmrsService {

	/** Kind of the Nostr secret key (the old user property agenticmrs.nostr.nsec). */
	String KIND_NOSTR_NSEC = "nostr.nsec";

	@Transactional(readOnly = true)
	String getSecret(Integer userId, String kind);

	/** Stores (or replaces) the value; a null / blank value removes it. */
	void setSecret(Integer userId, String kind, String value);

	boolean removeSecret(Integer userId, String kind);

	/**
	 * 1.8.3: the value of the old core copy (user_property {@code agenticmrs.nostr.nsec}) still stored for this user, or null.
	 * Read only, for {@code SecretUserPropertyGuard}: until changeset agenticmrsepisodes-20261224-39 is approved and run,
	 * the copied rows stay in user_property and a core save must neither delete them implicitly nor copy their (possibly
	 * older) value over the module table. Never returned to a client.
	 */
	@Transactional(readOnly = true)
	String getUserPropertyCopy(Integer userId);
}
