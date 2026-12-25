/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.fhir;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.Method;

import org.junit.Test;
import org.openmrs.annotation.OpenmrsProfile;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.fhir2.api.annotations.FhirInterceptor;

import ca.uhn.fhir.interceptor.api.Hook;
import ca.uhn.fhir.interceptor.api.Interceptor;
import ca.uhn.fhir.interceptor.api.Pointcut;
import ca.uhn.fhir.rest.server.exceptions.BaseServerResponseException;
import ca.uhn.fhir.rest.server.exceptions.InternalErrorException;

/**
 * SEC-1594 (1.8.2): guard refusals through fhir2 = 400 with the guard's words, privilege refusals = 403; no HAPI codes
 * or Java class names in the text; other errors left alone; registered the way fhir2 4.3.0 accepts contributed
 * interceptors (FhirInterceptor bean, hook order not ahead of fhir2's own, only with fhir2 loaded).
 */
public class FhirRefusalInterceptorTest {

	final FhirRefusalInterceptor i = new FhirRefusalInterceptor();

	/** What HAPI's method binding throws around a provider exception (HAPI-0389). */
	static InternalErrorException wrapped(Throwable cause) {
		return new InternalErrorException("HAPI-0389: Failed to call access method: " + cause, cause);
	}

	@Test
	public void guardRefusal_is400_withTheGuardsWords() {
		ValidationException v = new ValidationException(
		        "A dose record cannot be deleted; mark it entered in error instead (org.openmrs.api.ValidationException)");
		BaseServerResponseException e = i.map(wrapped(v));
		assertNotNull(e);
		assertEquals(400, e.getStatusCode());
		assertEquals("A dose record cannot be deleted; mark it entered in error instead ()", e.getMessage());
		assertFalse(e.getMessage().contains("HAPI-"));
		assertFalse(e.getMessage().contains("org.openmrs"));
	}

	@Test
	public void privilegeRefusal_is403() {
		BaseServerResponseException e = i.map(wrapped(new APIAuthenticationException("Privileges required: Delete Encounters")));
		assertEquals(403, e.getStatusCode());
		assertEquals("Privileges required: Delete Encounters", e.getMessage());
		assertEquals(FhirRefusalInterceptor.DEFAULT_FORBIDDEN, i.map(new APIAuthenticationException((String) null))
		        .getMessage());
	}

	@Test
	public void deepCause_direct_andOthersLeftAlone() {
		Throwable deep = new RuntimeException(new IllegalStateException(new ValidationException("refused by rule")));
		assertEquals(400, i.map(wrapped(deep)).getStatusCode());
		assertEquals(400, i.map(new ValidationException("x")).getStatusCode());
		assertNull(i.map(wrapped(new APIException("db"))));
		assertNull(i.map(wrapped(new NullPointerException())));
		assertNull(i.map(null));
	}

	@Test
	public void clean_removesInternals() {
		assertEquals("refused", FhirRefusalInterceptor.clean(
		    "HAPI-0389: Failed to call access method: org.openmrs.api.ValidationException: refused", "f"));
		assertEquals("a b", FhirRefusalInterceptor.clean("a\n\tjava.lang.IllegalStateException b", "f"));
		assertEquals("f", FhirRefusalInterceptor.clean("org.openmrs.api.ValidationException", "f"));
		assertEquals("f", FhirRefusalInterceptor.clean(null, "f"));
		StringBuilder big = new StringBuilder();
		for (int k = 0; k < 700; k++) {
			big.append('x');
		}
		assertEquals(FhirRefusalInterceptor.MAX, FhirRefusalInterceptor.clean(big.toString(), "f").length());
	}

	@Test
	public void registeredTheWayFhir2Accepts() throws Exception {
		Class<?> c = FhirRefusalInterceptor.class;
		assertNotNull(c.getAnnotation(FhirInterceptor.class));
		assertEquals("fhir2:*", c.getAnnotation(OpenmrsProfile.class).modules()[0]);
		Interceptor ia = c.getAnnotation(Interceptor.class);
		assertTrue("not ahead of fhir2's own interceptors", ia.order() >= Interceptor.DEFAULT_ORDER);
		Method m = c.getMethod("map", Throwable.class);
		Hook h = m.getAnnotation(Hook.class);
		assertEquals(Pointcut.SERVER_PRE_PROCESS_OUTGOING_EXCEPTION, h.value());
		assertTrue(h.order() >= Interceptor.DEFAULT_ORDER);
		assertTrue("no interface: HAPI must see the hooks on the bean", c.getInterfaces().length == 0);
	}
}
