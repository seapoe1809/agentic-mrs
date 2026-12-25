/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionDao;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * SEC-1624 (1.8.2): {@code POST /ws/rest/v1/agenticmrs/accounts/{userUuid}/revoke-sessions} ends every session of
 * that user (writes a new auth epoch; the module's session filter then answers 401 to the next request of any session
 * opened before). Admin only: Edit Users (what retiring a user or changing their roles needs anyway). For the account
 * tool's retire / move. Response {@code {"user":"<uuid>","revoked":true}}; unknown user = 404. No body.
 * 1.8.4 (SEC-1622): {@code GET .../{userUuid}/open-work} (read only, Edit Users), see {@link #openWork}.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/accounts")
public class AccountSessionController extends BaseRestController {

	protected AccountSessionService service() {
		return Context.getService(AccountSessionService.class);
	}

	protected boolean canEditUsers() {
		return Context.isAuthenticated() && Context.hasPrivilege(PrivilegeConstants.EDIT_USERS);
	}

	@RequestMapping(value = "/{userUuid}/revoke-sessions", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject revokeSessions(@PathVariable("userUuid") String userUuid) {
		if (!canEditUsers()) {
			throw new APIAuthenticationException("Privileges required: " + PrivilegeConstants.EDIT_USERS);
		}
		String u = ConsultController.ref(userUuid, "userUuid");
		if (u == null || service().revokeSessions(u) == null) {
			throw new ObjectNotFoundException();
		}
		SimpleObject out = new SimpleObject();
		out.add("user", u);
		out.add("revoked", true);
		return out;
	}

	/**
	 * 1.8.4 (SEC-1622): {@code GET /ws/rest/v1/agenticmrs/accounts/{userUuid}/open-work}, read only, Edit Users. What
	 * the user still owns before a retire: {@code {user, providers: [uuid], supervisedMidlevels: [username],
	 * defaultCosignerFor: [username], pendingCosigns / pendingSubmitted / openConsults: [{uuid, status, date}],
	 * activeOrdersAsOrderer: n, count: n, truncated: bool}} (no patient data, no order text; at most
	 * {@value AccountSessionDao#OPEN_WORK_LIMIT} rows per list). Unknown user = 404. Replaces the account tool's
	 * direct database reads ({@code AMRS_ACCOUNTS_SQL_CMD}) and its full userProperties fallback (SEC-1789).
	 */
	@RequestMapping(value = "/{userUuid}/open-work", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject openWork(@PathVariable("userUuid") String userUuid, HttpServletResponse response) {
		if (!canEditUsers()) {
			throw new APIAuthenticationException("Privileges required: " + PrivilegeConstants.EDIT_USERS);
		}
		String u = ConsultController.ref(userUuid, "userUuid");
		AccountSessionDao.OpenWork w = u == null ? null : service().openWork(u);
		if (w == null) {
			throw new ObjectNotFoundException();
		}
		if (response != null) {
			response.setHeader("Cache-Control", "no-store");
		}
		SimpleObject out = new SimpleObject();
		out.add("user", w.userUuid);
		out.add("providers", new ArrayList<String>(w.providerUuids));
		out.add("supervisedMidlevels", new ArrayList<String>(w.supervisedMidlevels));
		out.add("defaultCosignerFor", new ArrayList<String>(w.defaultCosignerFor));
		out.add("pendingCosigns", items(w.pendingCosigns));
		out.add("pendingSubmitted", items(w.pendingSubmitted));
		out.add("openConsults", items(w.openConsults));
		out.add("activeOrdersAsOrderer", w.activeOrdersAsOrderer);
		out.add("count", w.count());
		out.add("truncated", w.truncated);
		return out;
	}

	static List<Map<String, Object>> items(List<AccountSessionDao.Item> in) {
		List<Map<String, Object>> out = new ArrayList<Map<String, Object>>();
		SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss");
		for (AccountSessionDao.Item i : in) {
			Map<String, Object> m = new LinkedHashMap<String, Object>();
			m.put("uuid", i.uuid);
			m.put("status", i.status);
			m.put("date", i.date == null ? null : f.format(i.date));
			out.add(m);
		}
		return out;
	}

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
}
