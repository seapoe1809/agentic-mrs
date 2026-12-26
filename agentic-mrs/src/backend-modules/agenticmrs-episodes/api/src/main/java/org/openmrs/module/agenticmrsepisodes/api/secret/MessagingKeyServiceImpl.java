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

import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.LicenceGap;
import org.openmrs.util.PrivilegeConstants;
import org.openmrs.validator.ValidateUtil;
import org.springframework.validation.BindException;

/** See {@link MessagingKeyService}. */
public class MessagingKeyServiceImpl extends BaseOpenmrsService implements MessagingKeyService {

	/** Provider attribute type "Nostr public key" (docker/initializer/attributetypes/agenticmrs-messaging.csv). */
	public static final String GP_NOSTR_ATTR = "agenticmrsepisodes.nostrAttributeTypeUuid";

	public static final String DEFAULT_NOSTR_ATTR = "a9e1c021-0000-4000-8000-000000000001";

	static final String KIND = UserSecretService.KIND_NOSTR_NSEC;

	protected UserSecretDao dao;

	public void setDao(UserSecretDao dao) {
		this.dao = dao;
	}

	@Override
	public KeyState store(String nsec, boolean replace) {
		User me = currentUser();
		String value = nsec == null ? null : nsec.trim();
		if (NostrKeys.npub(value) == null) {
			throw fail(UNREADABLE_KEY, "value must be a NIP-19 nsec (bech32, 32-byte key)");
		}
		dao.lockUser(me.getUserId()); // first statement of the transaction: the reads below see the other call's commit
		String stored = dao.getForUpdate(me.getUserId(), KIND);
		boolean had = stored != null && !stored.trim().isEmpty();
		String state = !had ? STORED : replace ? REPLACED : KEPT;
		if (!KEPT.equals(state)) {
			dao.put(me.getUserId(), KIND, value, me.getUserId());
			stored = value;
		}
		KeyState out = new KeyState();
		out.state = state;
		out.npub = NostrKeys.npub(stored);
		if (out.npub != null) {
			// a key that was just stored must be the listed one; a kept key only fills a gap
			list(me, out, !KEPT.equals(state), false);
		}
		return out;
	}

	@Override
	public void remove() {
		User me = currentUser();
		dao.lockUser(me.getUserId());
		dao.remove(me.getUserId(), KIND);
	}

	@Override
	public KeyState publish(String npub) {
		User me = currentUser();
		dao.lockUser(me.getUserId());
		String stored = dao.getForUpdate(me.getUserId(), KIND);
		if (stored == null || stored.trim().isEmpty()) {
			throw fail(NO_KEY, "no messaging key is stored for you, so there is no address to list");
		}
		KeyState out = new KeyState();
		out.npub = NostrKeys.npub(stored);
		if (out.npub == null) {
			throw fail(UNREADABLE_KEY, "the messaging key stored for you cannot be read");
		}
		if (npub != null && !npub.equalsIgnoreCase(out.npub)) {
			throw fail(NOT_STORED_KEY, "this address belongs to another key than the one stored for you; nothing was changed");
		}
		list(me, out, npub != null, true);
		return out;
	}

	@Override
	public List<Provider> getProvidersByNpub(Collection<String> npubs) {
		return npubs == null || npubs.isEmpty() ? new ArrayList<Provider>()
		        : dao.getProvidersByAttribute(attributeTypeUuid(), npubs);
	}

	/**
	 * @param overwrite replace a different listed address (else only a missing one is added)
	 * @param strict a provider record that core would refuse to save = its 400; else it is skipped (the key is still stored)
	 */
	private void list(User me, KeyState out, boolean overwrite, boolean strict) {
		Person person = me.getPerson();
		ProviderAttributeType type = person == null ? null : attributeType(attributeTypeUuid());
		boolean installed = type != null && !Boolean.TRUE.equals(type.getRetired());
		if (!installed) {
			if (strict) {
				throw new ValidationException(person == null ? "the current user has no person record"
				        : "the Nostr public key attribute type is not installed");
			}
			return;
		}
		boolean all = true;
		for (Provider p : providersOf(person)) {
			if (p == null || Boolean.TRUE.equals(p.getRetired()) || !samePerson(person, p.getPerson())) {
				continue; // defence in depth: never touch a provider of another person
			}
			refresh(p); // the state after the lock, not what this session read earlier
			out.providers.add(p.getUuid());
			ProviderAttribute cur = listedAddress(p, type);
			if (cur != null && out.npub.equals(cur.getValueReference())) {
				continue;
			}
			if ((cur != null && !overwrite) || (!strict && !savable(p))) {
				all = false;
				continue;
			}
			if (cur == null) {
				cur = new ProviderAttribute();
				cur.setAttributeType(type);
				p.addAttribute(cur);
			}
			cur.setValueReferenceInternal(out.npub); // FreeTextDatatype: the reference is the value
			saveProvider(p);
			out.updated++;
		}
		out.listed = all && !out.providers.isEmpty();
	}

	static ProviderAttribute listedAddress(Provider p, ProviderAttributeType type) {
		for (ProviderAttribute a : p.getActiveAttributes()) {
			if (a.getAttributeType() != null && type.getUuid().equals(a.getAttributeType().getUuid())) {
				return a;
			}
		}
		return null;
	}

	static boolean samePerson(Person a, Person b) {
		if (b == null) {
			return false;
		}
		if (a.getPersonId() != null && b.getPersonId() != null) {
			return a.getPersonId().equals(b.getPersonId());
		}
		return a.getUuid() != null && a.getUuid().equals(b.getUuid());
	}

	static ValidationException fail(String code, String message) {
		org.springframework.validation.Errors errors = new org.springframework.validation.MapBindingResult(
		        new java.util.HashMap<String, Object>(), "messagingKey");
		errors.reject(code, message);
		return new ValidationException(message, errors);
	}

	// ── core calls (overridden in tests) ──────────────────────────────────────────────────────────────────────

	protected User currentUser() {
		User u = Context.isAuthenticated() ? Context.getAuthenticatedUser() : null;
		if (u == null || u.getUserId() == null) {
			throw new APIAuthenticationException("authentication required");
		}
		return u;
	}

	protected String attributeTypeUuid() {
		Context.addProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		try {
			return Context.getAdministrationService().getGlobalProperty(GP_NOSTR_ATTR, DEFAULT_NOSTR_ATTR).trim();
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		}
	}

	protected ProviderAttributeType attributeType(String uuid) {
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		try {
			return Context.getProviderService().getProviderAttributeTypeByUuid(uuid);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		}
	}

	/** Active providers of the given person only (the authenticated user's person, never request input). */
	protected Collection<Provider> providersOf(Person person) {
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		try {
			return Context.getProviderService().getProvidersByPerson(person, false);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		}
	}

	protected void refresh(Provider p) {
		dao.refresh(p);
	}

	/** Would core save this record (BUG-0460: the missing legacy licence attributes alone are no obstacle)? */
	protected boolean savable(Provider p) {
		if (LicenceGap.isOnlyProblem(p)) {
			return true;
		}
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		try {
			BindException errors = new BindException(p, "provider");
			ValidateUtil.validate(p, errors);
			return !errors.hasErrors();
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		}
	}

	/** Manage Providers is proxied for this one save of the user's own provider (person checked by the caller). */
	// SEC[P2|AUTHZ|SEC-1306]: Context.addProxyPrivilege stores the proxy on the UserContext, which OpenMRS keeps per HTTP session, not per thread; a second concurrent request on the same session (e.g. POST /provider/{other}/attribute fired in a loop) also holds Manage Providers during this save and can swap any provider's npub (SEC-1270/SEC-0400 class). Unverified live (no race probe). Before production run the save in Daemon.runInDaemonThread / a module service with its own narrow check, not a session proxy (owner: schema)
	protected void saveProvider(Provider p) {
		// BUG-0460: staff added on the phone have no legacy licence attributes. When that is all core would refuse, the
		// provider has just been validated and core's own save (its transaction, its privilege check) runs without
		// validating it again. The switch is for this thread only.
		boolean skip = LicenceGap.isOnlyProblem(p) && !ValidateUtil.isValidationDisabledForThread();
		Context.addProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
		if (skip) {
			ValidateUtil.disableValidationForThread();
		}
		try {
			Context.getProviderService().saveProvider(p);
		}
		finally {
			if (skip) {
				ValidateUtil.resumeValidationForThread();
			}
			Context.removeProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
		}
	}
}
