/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.apache.commons.lang3.StringUtils;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.LicenceGap;
import org.openmrs.validator.ValidateUtil;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.secret.UserSecretService;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.response.ConversionException;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * "My own settings" (TASK-0058, SEC-1270): lets a signed-in user change only their own whitelisted user properties
 * and publish their own Nostr npub on their own provider record(s), so staff roles need neither Edit Users / Get Users
 * nor Manage Providers. There is no user or provider uuid in the request: the target is always the authenticated user.
 * <ul>
 * <li>{@code POST /ws/rest/v1/agenticmrs/me/userproperty} {@code {"key":"defaultLocation","value":"<uuid>"}}</li>
 * <li>{@code POST /ws/rest/v1/agenticmrs/me/npub} {@code {"npub":"npub1...","attributeType":"<optional uuid>"}}</li>
 * <li>1.8.2 (SEC-1786): {@code GET /ws/rest/v1/agenticmrs/me/messaging-key} = the caller's own Nostr secret key
 * ({@code Cache-Control: no-store}); {@code GET /ws/rest/v1/agenticmrs/me/userproperty?key=defaultLocation} = one
 * allow-listed, non-secret property of the caller. The secret key is no longer in GET /session or GET /user.</li>
 * </ul>
 * Literal paths win over the {resource}/{uuid} patterns of {@link AgenticmrsRestController}.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/me")
public class MySettingsController extends BaseRestController {

	/** User property the phone keeps the Nostr secret key in (messaging.resource.ts NSEC_USER_PROPERTY, seed_nostr.py). */
	static final String NSEC_PROPERTY = "agenticmrs.nostr.nsec";

	/** O3 "remember location" (session.resource.ts saveDefaultLocation, login). */
	static final String DEFAULT_LOCATION = "defaultLocation";

	/** O3 user language (esm-framework setUserProperties / user menu). */
	static final String DEFAULT_LOCALE = "defaultLocale";

	/** Provider attribute type "Nostr public key" (docker/initializer/attributetypes/agenticmrs-messaging.csv). */
	static final String GP_NOSTR_ATTR = "agenticmrsepisodes.nostrAttributeTypeUuid";

	static final String DEFAULT_NOSTR_ATTR = "a9e1c021-0000-4000-8000-000000000001";

	private static final Pattern LOCATION_UUID = Pattern.compile("^[A-Za-z0-9-]{1,38}$");

	private static final Pattern LOCALE = Pattern.compile("^[a-z]{2,3}([_-][A-Za-z0-9]{2,8}){0,3}$");

	/** The only keys this endpoint writes. Anything else (login stamps, roles, ...) is 400. */
	static final Set<String> KEYS = Collections
	        .unmodifiableSet(new HashSet<String>(Arrays.asList(DEFAULT_LOCATION, DEFAULT_LOCALE, NSEC_PROPERTY)));

	/** Keys GET me/userproperty returns (never a secret: the key has its own endpoint). */
	static final Set<String> READ_KEYS = Collections
	        .unmodifiableSet(new HashSet<String>(Arrays.asList(DEFAULT_LOCATION, DEFAULT_LOCALE)));

	// ── GET me/userproperty, GET me/messaging-key (1.8.2, SEC-1786) ───────────────────────────────────────────

	/**
	 * One allow-listed user property of the authenticated user: {@code {"key":"defaultLocation","value":"<uuid>"|null}}.
	 * Other keys (the secret key included) = 400.
	 */
	@RequestMapping(value = "/userproperty", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject getUserProperty(@RequestParam(value = "key", required = false) String key,
	        HttpServletResponse response) {
		User me = currentUser();
		String k = StringUtils.trimToNull(key);
		if (k == null || !READ_KEYS.contains(k)) {
			throw new IllegalRequestException("key must be one of " + new TreeSet<String>(READ_KEYS));
		}
		noStore(response);
		SimpleObject out = new SimpleObject();
		out.add("key", k);
		out.add("value", ownProperty(me, k));
		return out;
	}

	/**
	 * The authenticated user's own Nostr secret key for the messaging relay: {@code {"nsec":"nsec1..."|null,
	 * "set":true|false}}, {@code Cache-Control: no-store}. Nobody can read another user's key here (no parameter).
	 */
	// SEC[P2|SECRETS|SEC-1790]: narrowed 1.8.3: the key is no longer written to user_property (module table agenticmrs_user_secret; security 2026-12-24 live: own write and Edit Users write land in the table only, a login without Edit Users gets 403 on another user's key), but it is still stored in plaintext there and this endpoint hands it to any holder of the user's session (same custody as SEC-1291 / SEC-0219); and while -39 is off the 6 old plaintext copies stay in user_property (3 superseded, readable through SEC-1798). Encrypt per user or keep it on the device (keystore / NIP-46) before production (owner: schema + humanizer)
	@RequestMapping(value = "/messaging-key", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject messagingKey(HttpServletResponse response) {
		User me = currentUser();
		noStore(response);
		String nsec = ownSecret(me);
		SimpleObject out = new SimpleObject();
		out.add("nsec", nsec);
		out.add("set", nsec != null);
		return out;
	}

	static void noStore(HttpServletResponse response) {
		if (response != null) {
			response.setHeader("Cache-Control", "no-store");
			response.setHeader("Pragma", "no-cache");
		}
	}

	/** The signed-in user's own value (the session's user object, which core updates on the user's own saves). */
	protected String ownProperty(User me, String key) {
		return me.getUserProperties() == null ? null : StringUtils.trimToNull(me.getUserProperties().get(key));
	}

	// ── POST me/userproperty ───────────────────────────────────────────────────────────────────────────────────

	/**
	 * Sets (or, with a null / blank value, removes) one whitelisted user property of the authenticated user.
	 * Response: {@code {"key":"...","set":true|false}} (the value is never echoed: it may be the secret key).
	 */
	@RequestMapping(value = "/userproperty", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject setUserProperty(@RequestBody SimpleObject body) {
		onlyFields(body, "key", "value");
		User me = currentUser();
		String key = text(body.get("key"));
		if (key == null || !KEYS.contains(key)) {
			throw new IllegalRequestException("key must be one of " + new TreeSet<String>(KEYS));
		}
		String value = text(body.get("value"));
		if (value != null) {
			checkValue(key, value);
		}
		if (NSEC_PROPERTY.equals(key)) {
			storeSecret(me, value); // 1.8.3 (SEC-1790 / SEC-1798): same contract for the phone, module table
		} else {
			storeUserProperty(me, key, value);
		}
		SimpleObject out = new SimpleObject();
		out.add("key", key);
		out.add("set", value != null);
		return out;
	}

	static void checkValue(String key, String value) {
		boolean ok;
		if (DEFAULT_LOCATION.equals(key)) {
			ok = LOCATION_UUID.matcher(value).matches();
		} else if (DEFAULT_LOCALE.equals(key)) {
			ok = LOCALE.matcher(value).matches();
		} else {
			ok = Bech32.isKey("nsec", value);
		}
		if (!ok) {
			throw new IllegalRequestException("invalid value for " + key);
		}
	}

	// ── POST me/npub ──────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Publishes the authenticated user's npub on every non-retired provider linked to their person (only those).
	 * Response: {@code {"npub":"npub1...","providers":["<uuid>",...],"updated":<count changed>}}.
	 */
	// SEC[P3|AUDIT|SEC-1292]: a key change is only visible as provider-attribute audit columns (changedBy/dateChanged); no change alert to colleagues or key pinning (SEC-0400), so a stolen session can still re-key its own provider and receive new DMs; add a key-change notice / TOFU pin before production
	@RequestMapping(value = "/npub", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject setNpub(@RequestBody SimpleObject body) {
		onlyFields(body, "npub", "attributeType");
		User me = currentUser();
		String typeUuid = npubTypeUuid();
		String asked = text(body.get("attributeType"));
		if (asked != null && !asked.equals(typeUuid)) {
			throw new IllegalRequestException("attributeType must be the Nostr public key type " + typeUuid);
		}
		String npub = text(body.get("npub"));
		if (npub == null || !Bech32.isKey("npub", npub)) {
			throw new IllegalRequestException("npub must be a NIP-19 npub (bech32, 32-byte key)");
		}
		npub = npub.toLowerCase();
		Person person = me.getPerson();
		if (person == null) {
			throw new IllegalRequestException("the current user has no person record");
		}
		ProviderAttributeType type = npubType(typeUuid);
		if (type == null || type.getRetired()) {
			throw new IllegalRequestException("Nostr public key attribute type " + typeUuid + " is not installed");
		}
		List<String> uuids = new ArrayList<String>();
		int updated = 0;
		for (Provider p : providersOf(person)) {
			if (p == null || p.getRetired() || p.getPerson() == null || !samePerson(person, p.getPerson())) {
				continue; // defence in depth: never touch a provider of another person
			}
			uuids.add(p.getUuid());
			if (applyNpub(p, type, npub)) {
				saveProvider(p);
				updated++;
			}
		}
		if (uuids.isEmpty()) {
			throw new ObjectNotFoundException("no provider record is linked to the current user");
		}
		SimpleObject out = new SimpleObject();
		out.add("npub", npub);
		out.add("providers", uuids);
		out.add("updated", updated);
		return out;
	}

	/** Sets the single npub attribute (maxOccurs 1): updates the live one in place or adds one. True if changed. */
	static boolean applyNpub(Provider p, ProviderAttributeType type, String npub) {
		ProviderAttribute cur = null;
		for (ProviderAttribute a : p.getActiveAttributes()) {
			if (a.getAttributeType() != null && type.getUuid().equals(a.getAttributeType().getUuid())) {
				cur = a;
				break;
			}
		}
		if (cur != null && npub.equals(cur.getValueReference())) {
			return false;
		}
		if (cur == null) {
			cur = new ProviderAttribute();
			cur.setAttributeType(type);
			p.addAttribute(cur);
		}
		cur.setValueReferenceInternal(npub); // FreeTextDatatype: the reference is the value
		return true;
	}

	static boolean samePerson(Person a, Person b) {
		if (a.getPersonId() != null && b.getPersonId() != null) {
			return a.getPersonId().equals(b.getPersonId());
		}
		return a.getUuid() != null && a.getUuid().equals(b.getUuid());
	}

	// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────

	static void onlyFields(SimpleObject body, String... allowed) {
		if (body == null) {
			throw new IllegalRequestException("request body required");
		}
		Set<String> ok = new HashSet<String>(Arrays.asList(allowed));
		for (String k : body.keySet()) {
			if (!ok.contains(k)) {
				throw new IllegalRequestException("unknown field '" + k + "' (allowed: " + Arrays.toString(allowed)
				        + "); this endpoint only acts on the signed-in user");
			}
		}
	}

	static String text(Object o) {
		if (o != null && !(o instanceof String)) {
			throw new IllegalRequestException("values must be strings");
		}
		return StringUtils.trimToNull((String) o);
	}

	// ── service calls (overridden in tests) ───────────────────────────────────────────────────────────────────

	/** The authenticated user; 401 when nobody is signed in (403 is not possible: no privilege is required). */
	protected User currentUser() {
		User u = Context.isAuthenticated() ? Context.getAuthenticatedUser() : null;
		if (u == null) {
			throw new APIAuthenticationException("authentication required");
		}
		return u;
	}

	/**
	 * Core UserService.setUserProperty / removeUserProperty only act on the authenticated user unless the caller holds
	 * Edit Users, and they add the "Edit Users" proxy privilege around their own saveUser internally; so no proxy is
	 * added here. The authenticated user object is updated in place, so the next session response has the new value.
	 */
	// SEC[P2|SECRETS|SEC-1291]: narrowed 1.8.3: POST me/userproperty with key agenticmrs.nostr.nsec still accepts the Nostr secret key for server custody (now the module table agenticmrs_user_secret via storeSecret, plaintext; dev custody, same gap as SEC-0801/SEC-0213/SEC-0219); production must keep the key on the device (keystore / NIP-46) and drop nsec from the whitelist
	protected void storeUserProperty(User me, String key, String value) {
		if (value == null) {
			Context.getUserService().removeUserProperty(me, key);
		} else {
			Context.getUserService().setUserProperty(me, key, value);
		}
	}

	/** 1.8.3: the signed-in user's own Nostr secret key from the module table (never from user_property). */
	protected String ownSecret(User me) {
		return Context.getService(UserSecretService.class).getSecret(me.getUserId(), UserSecretService.KIND_NOSTR_NSEC);
	}

	/** 1.8.3: stores (null = removes) the signed-in user's own Nostr secret key in the module table. */
	protected void storeSecret(User me, String value) {
		Context.getService(UserSecretService.class).setSecret(me.getUserId(), UserSecretService.KIND_NOSTR_NSEC, value);
		if (me.getUserProperties() != null) {
			me.getUserProperties().remove(NSEC_PROPERTY); // a session user loaded before the move
		}
	}

	protected String npubTypeUuid() {
		Context.addProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		try {
			return Context.getAdministrationService().getGlobalProperty(GP_NOSTR_ATTR, DEFAULT_NOSTR_ATTR).trim();
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		}
	}

	protected ProviderAttributeType npubType(String uuid) {
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		try {
			return Context.getProviderService().getProviderAttributeTypeByUuid(uuid);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		}
	}

	/** Providers of the given person only (lookup by the authenticated user's person, never by request input). */
	protected Collection<Provider> providersOf(Person person) {
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		try {
			return Context.getProviderService().getProvidersByPerson(person, false);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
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

	// ── error bodies: same envelope as AgenticmrsRestController (no stack trace, BUG-0021) ─────────────────────

	@Override
	@ExceptionHandler(APIAuthenticationException.class)
	@ResponseBody
	public SimpleObject apiAuthenticationExceptionHandler(Exception ex, HttpServletRequest request,
	        HttpServletResponse response) throws Exception {
		return AgenticmrsRestController.clean(super.apiAuthenticationExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(Exception.class)
	@ResponseBody
	public SimpleObject handleException(Exception ex, HttpServletRequest request, HttpServletResponse response)
	        throws Exception {
		return AgenticmrsRestController.clean(super.handleException(ex, request, response));
	}

	@Override
	@ExceptionHandler(ValidationException.class)
	@ResponseBody
	public SimpleObject validationExceptionHandler(ValidationException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.validationExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(ConversionException.class)
	@ResponseBody
	public SimpleObject conversionExceptionHandler(ConversionException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.conversionExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(HttpMessageNotReadableException.class)
	@ResponseBody
	public SimpleObject httpMessageNotReadableExceptionHandler(HttpMessageNotReadableException ex,
	        HttpServletRequest request, HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.httpMessageNotReadableExceptionHandler(ex, request, response));
	}
}
