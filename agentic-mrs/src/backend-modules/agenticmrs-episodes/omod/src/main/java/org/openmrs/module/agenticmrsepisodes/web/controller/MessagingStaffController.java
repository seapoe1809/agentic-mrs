/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.Provider;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.secret.Bech32;
import org.openmrs.module.agenticmrsepisodes.api.secret.MessagingKeyService;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.ConversionUtil;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.representation.CustomRepresentation;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * 1.9.9: {@code GET /ws/rest/v1/agenticmrs/messagingstaff?npub=npub1...,npub1...} = the active staff who list one of these
 * messaging addresses (comma separated, repeated, or both), so the phone can name a sender without reading every page of GET /provider. Same fields as the
 * phone's staff list there, made by the same converter, and the same privilege (Get Providers).
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/messagingstaff")
public class MessagingStaffController extends BaseRestController {

	static final int MAX = 50;

	/** DIRECTORY_FIELDS of the phone (messaging.resource.ts). */
	static final String FIELDS = "(uuid,identifier,retired,person:(uuid,display,attributes:(value,voided,"
	        + "attributeType:(uuid,display))),attributes:(value,voided,attributeType:(uuid)))";

	@RequestMapping(method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject byAddress(@RequestParam(value = "npub", required = false) List<String> npub) {
		Set<String> wanted = new LinkedHashSet<String>();
		if (npub != null) {
			// BUG-0535: core's REST binding has no conversion service, so "a,b" arrives as ONE entry
			for (String n : String.join(",", npub).split(",")) {
				String address = n.trim();
				if (address.isEmpty()) {
					continue;
				}
				if (!Bech32.isKey("npub", address)) {
					throw new IllegalRequestException("npub must be a list of NIP-19 npubs (bech32, 32-byte key)");
				}
				wanted.add(address.toLowerCase());
			}
		}
		if (wanted.isEmpty() || wanted.size() > MAX) {
			throw new IllegalRequestException("npub: 1 to " + MAX + " addresses");
		}
		List<Object> rows = new ArrayList<Object>();
		for (Provider p : find(wanted)) {
			rows.add(represent(p));
		}
		SimpleObject out = new SimpleObject();
		out.add("results", rows);
		return out;
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected List<Provider> find(Set<String> npubs) {
		return Context.getService(MessagingKeyService.class).getProvidersByNpub(npubs);
	}

	protected Object represent(Provider p) {
		return ConversionUtil.convertToRepresentation(p, new CustomRepresentation(FIELDS));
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
}
