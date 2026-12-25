/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.fhir;

import java.util.regex.Pattern;

import org.openmrs.annotation.OpenmrsProfile;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.fhir2.api.annotations.FhirInterceptor;
import org.springframework.stereotype.Component;

import ca.uhn.fhir.interceptor.api.Hook;
import ca.uhn.fhir.interceptor.api.Interceptor;
import ca.uhn.fhir.interceptor.api.Pointcut;
import ca.uhn.fhir.rest.server.exceptions.BaseServerResponseException;
import ca.uhn.fhir.rest.server.exceptions.ForbiddenOperationException;
import ca.uhn.fhir.rest.server.exceptions.InvalidRequestException;

/**
 * SEC-1594 (1.8.2): fhir2 answers a refusal by this module's guards (MarGuard, MarFlushGuard, SupervisorGuard: a
 * {@link ValidationException}) or a missing core privilege ({@link APIAuthenticationException}) with HTTP 500 and an
 * OperationOutcome that names HAPI internals and Java classes ("HAPI-0389: Failed to call access method:
 * org.openmrs.api.ValidationException: ..."). This HAPI interceptor, contributed to fhir2's servlets through fhir2's
 * {@link FhirInterceptor} hook (registered after fhir2's own interceptors, authentication included), maps them before
 * the response is written: ValidationException = 400 (InvalidRequestException), APIAuthenticationException = 403
 * (ForbiddenOperationException), with the refusal's own words and no class names, HAPI codes or stack. Anything else
 * is left to fhir2 / HAPI. Created only when fhir2 is loaded ({@link OpenmrsProfile}; config.xml aware_of_modules).
 */
@Component("agenticmrsepisodes.FhirRefusalInterceptor")
@OpenmrsProfile(modules = { "fhir2:*" })
@FhirInterceptor
@Interceptor
public class FhirRefusalInterceptor {

	static final String DEFAULT_REFUSAL = "The request was refused.";

	static final String DEFAULT_FORBIDDEN = "You do not have permission to do this.";

	static final int MAX = 500;

	/** HAPI message codes ("HAPI-0389: "). */
	private static final Pattern HAPI_CODE = Pattern.compile("HAPI-\\d+:\\s*");

	/** Java class names ("org.openmrs.api.ValidationException:", "java.lang.IllegalStateException"). */
	private static final Pattern CLASS_NAME = Pattern
	        .compile("\\b(?:[a-z_][a-z0-9_]*\\.)+[A-Z][A-Za-z0-9_$]*(?:Exception|Error|Throwable)\\b:?\\s*");

	private static final Pattern ACCESS_METHOD = Pattern.compile("Failed to call access method:?\\s*",
	    Pattern.CASE_INSENSITIVE);

	@Hook(Pointcut.SERVER_PRE_PROCESS_OUTGOING_EXCEPTION)
	public BaseServerResponseException map(Throwable exception) {
		return translate(exception);
	}

	/** The 400 / 403 for a guard or privilege refusal anywhere in the cause chain, else null (fhir2 decides). */
	static BaseServerResponseException translate(Throwable exception) {
		int depth = 0;
		for (Throwable t = exception; t != null && depth < 16; t = t.getCause(), depth++) {
			if (t instanceof APIAuthenticationException) {
				return new ForbiddenOperationException(clean(t.getMessage(), DEFAULT_FORBIDDEN));
			}
			if (t instanceof ValidationException) {
				return new InvalidRequestException(clean(t.getMessage(), DEFAULT_REFUSAL));
			}
			if (t.getCause() == t) {
				break;
			}
		}
		return null;
	}

	/** The refusal text without HAPI codes, Java class names or line breaks; {@code fallback} when nothing is left. */
	static String clean(String message, String fallback) {
		if (message == null) {
			return fallback;
		}
		String m = HAPI_CODE.matcher(message).replaceAll("");
		m = ACCESS_METHOD.matcher(m).replaceAll("");
		m = CLASS_NAME.matcher(m).replaceAll("");
		m = m.replaceAll("[\\r\\n\\t]+", " ").replaceAll("\\s{2,}", " ").trim();
		if (m.isEmpty()) {
			return fallback;
		}
		return m.length() > MAX ? m.substring(0, MAX - 1) + "\u2026" : m;
	}
}
