/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.util.Map;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.api.ValidationException;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.response.ConversionException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.MainResourceController;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * Serves namespaced resources under /ws/rest/v1/agenticmrs/** (e.g. agenticmrs/episodeencounter).
 * <p>
 * BUG-0021: errors from this namespace keep the standard REST envelope {"error":{"message","code",...}} but without
 * the Java stack trace ("detail") and class:line "code" that the core handlers add. The handlers below override the
 * inherited ones (same signatures), so Spring resolves exactly one handler per exception type.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs")
public class AgenticmrsRestController extends MainResourceController {

	static final String ERROR_CODE = "agenticmrs.error";

	@Override
	public String getNamespace() {
		return RestConstants.VERSION_1 + "/agenticmrs";
	}

	@Override
	@ExceptionHandler(Exception.class)
	@ResponseBody
	public SimpleObject handleException(Exception ex, HttpServletRequest request, HttpServletResponse response)
	        throws Exception {
		return clean(super.handleException(ex, request, response));
	}

	@Override
	@ExceptionHandler(ValidationException.class)
	@ResponseBody
	public SimpleObject validationExceptionHandler(ValidationException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return clean(super.validationExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(ConversionException.class)
	@ResponseBody
	public SimpleObject conversionExceptionHandler(ConversionException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return clean(super.conversionExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(HttpMessageNotReadableException.class)
	@ResponseBody
	public SimpleObject httpMessageNotReadableExceptionHandler(HttpMessageNotReadableException ex,
	        HttpServletRequest request, HttpServletResponse response) {
		return clean(super.httpMessageNotReadableExceptionHandler(ex, request, response));
	}

	/** Drops the stack trace and the class:line code from a REST error body; message (and field errors) stay. */
	@SuppressWarnings("unchecked")
	static SimpleObject clean(SimpleObject body) {
		if (body == null) {
			return null;
		}
		Object err = body.get("error");
		if (err instanceof Map) {
			Map<String, Object> e = (Map<String, Object>) err;
			e.remove("detail");
			Object code = e.get("code");
			if (code instanceof String && ((String) code).matches(".*[A-Za-z0-9_$.]+:\\d+$")) {
				e.put("code", ERROR_CODE);
			}
		}
		return body;
	}
}
