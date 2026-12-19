/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.After;
import org.junit.Test;
import org.openmrs.Encounter;
import org.openmrs.Order;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UserContext;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;

/**
 * TASK-0070 defect 2 / defect 1 guards on the omod side.
 * <p>
 * A full context test (BaseModuleWebContextSensitiveTest + the standard dataset + the real EncounterResource2_2)
 * needs openmrs-api:tests, openmrs-test, webservices.rest-omod and their H2 / dbunit tree, none of which are in the
 * offline Maven cache. So this test runs the real REST module conversion code that IS on the classpath
 * (webservices.rest-omod-common 3.6.0 {@code DelegatingCrudResource.convert} → {@code newDelegate} →
 * {@code buildCreatableProperties} → {@code setConvertedProperties}) on a minimal Encounter resource, and the
 * service test (api, PendingOrderServiceImplTest) checks the link step on an encounter shaped exactly as
 * EncounterResource1_9 leaves it.
 */
public class PendingOrderEncounterBuilderTest {

	/** Minimal Encounter resource: same base class and newDelegate as EncounterResource1_8, one creatable property. */
	static class MiniEncounterResource extends DataDelegatingCrudResource<Encounter> {

		int newDelegateCalls;

		@Override
		public Encounter newDelegate() {
			newDelegateCalls++;
			Encounter e = new Encounter();
			e.setOrders(new LinkedHashSet<Order>());
			return e;
		}

		@Override
		public DelegatingResourceDescription getCreatableProperties() {
			DelegatingResourceDescription d = new DelegatingResourceDescription();
			d.addProperty("uuid");
			return d;
		}

		@Override
		public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
			return null;
		}

		@Override
		public Encounter save(Encounter delegate) {
			throw new AssertionError("the builder must not save; the service saves inside its transaction");
		}

		@Override
		public Encounter getByUniqueId(String uniqueId) {
			return null;
		}

		@Override
		protected void delete(Encounter delegate, String reason, RequestContext context) {
		}

		@Override
		public void purge(Encounter delegate, RequestContext context) {
		}
	}

	@After
	public void tearDown() {
		Context.clearUserContext();
	}

	@Test
	public void convertEncounter_runsTheRestConvertPath_withoutSaving_andLeavesThePayloadAlone() {
		// buildCreatableProperties asks Context.hasPrivilege (property-level privileges); the cosigner holds Add Orders
		Context.setUserContext(new UserContext(null) {

			@Override
			public boolean hasPrivilege(String privilege) {
				return true;
			}
		});
		MiniEncounterResource res = new MiniEncounterResource();
		Map<String, Object> payload = new LinkedHashMap<String, Object>();
		payload.put("uuid", "enc-from-payload");
		Encounter e = PendingOrderController.convertEncounter(res, payload);
		assertNotNull(e);
		assertEquals(1, res.newDelegateCalls);
		assertEquals("enc-from-payload", e.getUuid());
		assertNotNull(e.getOrders());
		assertEquals(1, payload.size()); // converted from a copy (SimpleObject), the stored basket map is not touched
	}

	/** TASK-0070 defect 1: core aborts its whole privilege sync on a description over 250 characters. */
	@Test
	public void configXml_privilegeDescriptions_fitCoreLimit() throws Exception {
		InputStream in = getClass().getClassLoader().getResourceAsStream("config.xml");
		assertNotNull("config.xml on the test classpath", in);
		String xml;
		try {
			xml = new String(readAll(in), "UTF-8");
		}
		finally {
			in.close();
		}
		Matcher m = Pattern.compile("<privilege>\\s*<name>(.*?)</name>\\s*<description>(.*?)</description>",
		    Pattern.DOTALL).matcher(xml);
		int n = 0;
		while (m.find()) {
			n++;
			String desc = m.group(2).replace("&quot;", "\"").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;",
			    ">");
			assertTrue(m.group(1) + " description is " + desc.length() + " chars (max 250)", desc.length() <= 250);
			assertTrue(m.group(1) + " name is over 250 chars", m.group(1).length() <= 250);
		}
		assertTrue("expected the module privileges in config.xml", n >= 4);
	}

	private static byte[] readAll(InputStream in) throws java.io.IOException {
		java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
		byte[] buf = new byte[8192];
		int r;
		while ((r = in.read(buf)) != -1) {
			out.write(buf, 0, r);
		}
		return out.toByteArray();
	}
}
