/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.filter;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;

import javax.servlet.FilterChain;
import javax.servlet.ServletRequest;
import javax.servlet.ServletResponse;
import javax.servlet.http.HttpServletResponse;

import org.junit.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/**
 * SEC-1786 (1.8.2), SEC-1798 / SEC-1792 (1.8.3, every /ws/rest path): the Nostr secret key (and other secret-like keys) never leave in REST session / user JSON, for any
 * caller and at any depth; other properties and other paths are untouched. Synthetic key text only.
 */
public class UserPropertyRedactionFilterTest {

	static final String KEY = "nsec1syntheticsyntheticsyntheticsynthetic";

	final UserPropertyRedactionFilter filter = new UserPropertyRedactionFilter();

	MockHttpServletResponse run(String path, final String contentType, final String body, final boolean writer)
	        throws Exception {
		MockHttpServletRequest req = new MockHttpServletRequest("GET", "/openmrs" + path);
		req.setContextPath("/openmrs");
		MockHttpServletResponse res = new MockHttpServletResponse();
		filter.doFilter(req, res, new FilterChain() {

			@Override
			public void doFilter(ServletRequest rq, ServletResponse rs) throws IOException {
				HttpServletResponse r = (HttpServletResponse) rs;
				r.setContentType(contentType);
				byte[] b = body.getBytes(StandardCharsets.UTF_8);
				r.setContentLength(b.length);
				if (writer) {
					PrintWriter w = r.getWriter();
					w.write(body);
					w.flush();
				} else {
					r.getOutputStream().write(b);
				}
			}
		});
		return res;
	}

	static final String SESSION = "{\"authenticated\":true,\"user\":{\"uuid\":\"u1\",\"userProperties\":{\"defaultLocale\":\"en\","
	        + "\"agenticmrs.nostr.nsec\":\"" + KEY + "\",\"smtp.password\":\"pw\",\"defaultLocation\":\"loc-1\"}}}";

	@Test
	public void session_secretKeysRemoved_othersKept_lengthFixed() throws Exception {
		for (boolean writer : new boolean[] { false, true }) {
			MockHttpServletResponse res = run("/ws/rest/v1/session", "application/json;charset=UTF-8", SESSION, writer);
			String out = res.getContentAsString();
			assertFalse(out, out.contains(KEY));
			assertFalse(out.contains("agenticmrs.nostr.nsec"));
			assertFalse(out.contains("smtp.password"));
			assertTrue(out.contains("\"defaultLocale\":\"en\""));
			assertTrue(out.contains("\"defaultLocation\":\"loc-1\""));
			assertEquals(out.getBytes(StandardCharsets.UTF_8).length, res.getContentLength());
		}
	}

	@Test
	public void userList_andCustomRep_anyDepth() throws Exception {
		String list = "{\"results\":[{\"uuid\":\"a\",\"userProperties\":{\"agenticmrs.nostr.nsec\":\"" + KEY + "\"}},"
		        + "{\"uuid\":\"b\",\"person\":{\"x\":{\"userProperties\":{\"agenticmrs.nostr.nsec\":\"" + KEY
		        + "\",\"k\":\"v\"}}}}]}";
		for (String p : new String[] { "/ws/rest/v1/user", "/ws/rest/v1/user/abc", "/ws/rest/v1/user?v=full",
		        "/ws/rest/v1/session?v=custom:(user:(uuid,userProperties))" }) {
			String path = p.contains("?") ? p.substring(0, p.indexOf('?')) : p;
			String out = run(path, "application/json", list, false).getContentAsString();
			assertFalse(p, out.contains(KEY));
			assertTrue(p, out.contains("\"k\":\"v\""));
		}
	}

	@Test
	public void noSecret_sameBytes_anyPath() throws Exception {
		String plain = "{\"user\":{\"userProperties\":{\"defaultLocale\":\"en\"}}}";
		assertEquals(plain, run("/ws/rest/v1/session", "application/json", plain, false).getContentAsString());
		assertEquals(plain, run("/ws/rest/v1/patient", "application/json", plain, false).getContentAsString());
		String key = "{\"nsec\":\"" + KEY + "\",\"set\":true}";
		assertEquals("own messaging-key body has no userProperties: untouched", key,
		    run("/ws/rest/v1/agenticmrs/me/messaging-key", "application/json", key, false).getContentAsString());
	}

	// ── 1.8.3 SEC-1798: the bypasses of the security recheck, each reproduced ──────────────────────────────────

	static String creatorRep(String outer) {
		return "{\"results\":[{\"uuid\":\"r1\",\"" + outer + "\":{\"uuid\":\"admin-u\",\"userProperties\":{"
		        + "\"agenticmrs.nostr.nsec\":\"" + KEY + "\",\"defaultLocale\":\"en\"}}}]}";
	}

	@Test
	public void sec1798_nestedUserReps_onOtherResources_redacted() throws Exception {
		// location?v=custom:(uuid,creator:(userProperties)), relationshiptype creator:full, person / provider creator,
		// changedBy, auditInfo.creator
		String[][] cases = { { "/ws/rest/v1/location", "creator" }, { "/ws/rest/v1/relationshiptype", "creator" },
		        { "/ws/rest/v1/person", "creator" }, { "/ws/rest/v1/provider", "changedBy" },
		        { "/ws/rest/v1/encountertype/x", "retiredBy" } };
		for (String[] c : cases) {
			String out = run(c[0], "application/json", creatorRep(c[1]), false).getContentAsString();
			assertFalse(c[0], out.contains(KEY));
			assertFalse(c[0], out.contains("agenticmrs.nostr.nsec"));
			assertTrue(c[0], out.contains("\"defaultLocale\":\"en\""));
		}
		String audit = "{\"uuid\":\"p\",\"auditInfo\":{\"creator\":{\"userProperties\":{\"agenticmrs.nostr.nsec\":\""
		        + KEY + "\"}}}}";
		assertFalse(run("/ws/rest/v1/patient/p", "application/json", audit, false).getContentAsString().contains(KEY));
	}

	@Test
	public void sec1798_encodedAndParameterisedPaths_redacted() throws Exception {
		for (String p : new String[] { "/ws/rest/v1/%75ser", "/ws/rest/v1/%75ser/abc", "/ws/rest/v1/user;a=b",
		        "/ws/rest/v1/user;a=b/abc", "/ws/rest/v1/%73ession", "/ws/rest/v1/session;a=b", "/ws/rest/v1//user",
		        "/ws/rest/v1/./user", "/ws/rest/v1/USER" }) {
			String out = run(p, "application/json", SESSION, false).getContentAsString();
			assertFalse(p, out.contains(KEY));
			assertTrue(p, out.contains("\"defaultLocale\":\"en\""));
		}
	}

	@Test
	public void sec1798_xmlOrText_namingTheKey_refusedOnEveryPath() throws Exception {
		String xml = "<user><userProperties><entry><string>agenticmrs.nostr.nsec</string><string>" + KEY
		        + "</string></entry></userProperties></user>";
		for (String p : new String[] { "/ws/rest/v1/%75ser/abc", "/ws/rest/v1/location", "/ws/rest/v1/session;a=b" }) {
			MockHttpServletResponse res = run(p, "application/xml", xml, true);
			assertEquals(p, 500, res.getStatus());
			assertFalse(p, res.getContentAsString().contains(KEY));
		}
	}

	@Test
	public void binaryDownloads_streamThrough_unbuffered() throws Exception {
		String pdf = "%PDF-1.4 agenticmrs.nostr.nsec is just text inside a document";
		MockHttpServletResponse res = run("/ws/rest/v1/agenticmrs/credentialing/document/d1/file", "application/pdf", pdf,
		    false);
		assertEquals(200, res.getStatus());
		assertEquals(pdf, res.getContentAsString());
		assertEquals(pdf.length(), res.getContentLength());
	}

	// ── 1.8.3 SEC-1792: unmapped REST path = 200 + serialized exception ───────────────────────────────────────

	@Test
	public void sec1792_serializedException_becomesPlain404() throws Exception {
		String ex = "{\"cause\":null,\"stackTrace\":[{\"className\":\"org.springframework.web.servlet.DispatcherServlet\","
		        + "\"lineNumber\":1}],\"message\":\"No adapter for handler [UnknownResourceController]\","
		        + "\"localizedMessage\":\"No adapter\",\"suppressed\":[]}";
		MockHttpServletResponse res = run("/ws/rest/v1/x/y/z/w/v", "application/json", ex, false);
		assertEquals(404, res.getStatus());
		String out = res.getContentAsString();
		assertFalse(out.contains("stackTrace"));
		assertFalse(out.contains("UnknownResourceController"));
		assertEquals(UserPropertyRedactionFilter.NOT_FOUND, out);
	}

	@Test
	public void sec1792_errorBodies_loseStackFrames_resultsUntouched() throws Exception {
		String err = "{\"error\":{\"message\":\"[bad]\",\"code\":\"x\",\"detail\":\"java...\",\"stackTrace\":[\"a\"]}}";
		String out = run("/ws/rest/v1/systemsetting", "application/json", err, false).getContentAsString();
		assertFalse(out.contains("stackTrace"));
		assertFalse(out.contains("detail"));
		assertTrue(out.contains("\"message\":\"[bad]\""));
		String result = "{\"uuid\":\"u\",\"stackTrace\":[1]}";
		assertEquals("a resource with a stackTrace field is not an exception", result,
		    run("/ws/rest/v1/thing/u", "application/json", result, false).getContentAsString());
	}
	@Test
	public void unparseable_withTheKeyName_refused() throws Exception {
		MockHttpServletResponse res = run("/ws/rest/v1/session", "application/json", "{broken agenticmrs.nostr.nsec "
		        + KEY, false);
		assertEquals(500, res.getStatus());
		assertFalse(res.getContentAsString().contains(KEY));
		MockHttpServletResponse ok = run("/ws/rest/v1/session", "text/plain", "hello", false);
		assertEquals("hello", ok.getContentAsString());
	}
}
