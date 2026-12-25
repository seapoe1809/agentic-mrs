/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.HashMap;
import java.util.Map;

import org.junit.Test;

/** TASK-0077 / RFC 6068: reference-request mailto: placeholders, header-injection safety and percent-encoding. */
public class MailtoTest {

	@Test
	public void fill_replacesPlaceholders_andStripsControlCharacters() {
		Map<String, String> v = new HashMap<String, String>();
		v.put("provider", "Test Doctor-One");
		v.put("referee", "Ref\r\nBcc: evil@example.org");
		assertEquals("Reference for Test Doctor-One from Ref  Bcc: evil@example.org ",
		    Mailto.fill("Reference for {provider} from {referee} {unknown}", v, true));
		assertEquals("a\nb", Mailto.fill("a\r\nb", v, false));
	}

	@Test
	public void href_isPercentEncoded_withCrlfBody() {
		String h = Mailto.href("ref.one@example.org", "Reference & request?", "Line 1\nLine 2 100%");
		assertEquals("mailto:ref.one@example.org?subject=Reference%20%26%20request%3F&body=Line%201%0D%0ALine%202%20100%25", h);
		assertFalse(h.contains("+"));
		assertFalse(h.contains("\n"));
	}

	@Test
	public void href_refusesAnythingButOnePlainAddress() {
		for (String bad : new String[] { "a@example.org,b@example.org", "a@example.org?cc=b@example.org", "x", null }) {
			try {
				Mailto.href(bad, "s", "b");
				fail(bad);
			}
			catch (IllegalArgumentException expected) {
				assertTrue(true);
			}
		}
	}

	/** BUG-0383 (1.8.2): no reply address = the "Please reply to" sentence is left out, not "Please reply to .". */
	@Test
	public void fill_emptyPlaceholder_dropsItsSentence_onlyOnItsLine() {
		String t = "Dear {referee},\n\nA letter as a PDF is fine. Please reply to {reply_to}.\n\nThank you.\n\nKind regards,\n{sender}";
		Map<String, String> v = new HashMap<String, String>();
		v.put("referee", "Ref One");
		v.put("sender", "Clinic Admin");
		assertEquals("Dear Ref One,\n\nA letter as a PDF is fine.\n\nThank you.\n\nKind regards,\nClinic Admin",
		    Mailto.fill(t, v, false));
		v.put("reply_to", "  ");
		assertTrue(Mailto.fill(t, v, false).contains("is fine.\n\nThank you."));
		v.put("reply_to", "admin@example.org");
		assertTrue(Mailto.fill(t, v, false).contains("is fine. Please reply to admin@example.org.\n"));
		// mid-sentence and first-sentence cases; a line without a sentence end only loses the value
		assertEquals("Second one.", Mailto.fill("First {x}! Second one.", new HashMap<String, String>(), false));
		assertEquals("A. C.", Mailto.fill("A. B {x} b. C.", new HashMap<String, String>(), false));
		assertEquals("Dear ,\nok.", Mailto.fill("Dear {referee},\nok.", new HashMap<String, String>(), false));
		assertFalse(Mailto.fill(t, new HashMap<String, String>(), true).contains("reply to"));
	}
}
