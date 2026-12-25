/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The reference-request {@code mailto:} link (TASK-0077; RFC 6068). Subject and body come from the knowledgebase
 * template; placeholder values are stripped of control characters (no header can be added through a name), the
 * address must pass {@link CredentialChecks#email}, every part is percent-encoded (space = %20) and body line breaks
 * become CRLF as RFC 6068 section 5 asks. The server only builds the link: the user's own mail app sends it.
 */
// SEC[P3|PHI-IN-TRANSIT|SEC-1773]: the mailto body leaves the system through the user's own mail account (staff name, the admin's reply address); content is limited to the knowledgebase template + names, but nothing stops an admin from adding PII to the template or the mail being sent from a personal account. Review the template wording and the allowed sender accounts before production (owner: security + credentialing)
public final class Mailto {

	static final Pattern PLACEHOLDER = Pattern.compile("\\{([a-z_]+)\\}");

	private Mailto() {
	}

	/**
	 * Replaces {name} with the value (control characters removed); unknown placeholders become empty. BUG-0383
	 * (1.8.2): a placeholder without a value takes its whole sentence with it when that sentence ends on the same line
	 * ("Please reply to {reply_to}." with no reply address is left out, never "Please reply to ."); a placeholder on a
	 * line with no sentence end ("Dear {referee},") just becomes empty.
	 */
	public static String fill(String template, Map<String, String> values, boolean oneLine) {
		template = dropEmptySentences(template, values);
		Matcher m = PLACEHOLDER.matcher(template);
		StringBuffer out = new StringBuffer();
		while (m.find()) {
			String v = values.get(m.group(1));
			v = v == null ? "" : v.replaceAll("\\p{Cntrl}", " ").trim();
			m.appendReplacement(out, Matcher.quoteReplacement(v));
		}
		m.appendTail(out);
		String s = out.toString();
		return oneLine ? s.replaceAll("[\\r\\n]+", " ") : s.replace("\r\n", "\n");
	}

	static String value(Map<String, String> values, String name) {
		String v = values.get(name);
		return v == null ? "" : v.replaceAll("\\p{Cntrl}", " ").trim();
	}

	/** Removes each sentence (same line, up to its . ! or ?) that holds a placeholder with no value. */
	static String dropEmptySentences(String template, Map<String, String> values) {
		String t = template;
		Matcher m = PLACEHOLDER.matcher(t);
		int from = 0;
		while (m.find(from)) {
			if (!value(values, m.group(1)).isEmpty()) {
				from = m.end();
				continue;
			}
			int lineEnd = t.indexOf('\n', m.end());
			lineEnd = lineEnd < 0 ? t.length() : lineEnd;
			int end = -1;
			for (int i = m.end(); i < lineEnd; i++) {
				char c = t.charAt(i);
				if (c == '.' || c == '!' || c == '?') {
					end = i + 1;
					break;
				}
			}
			if (end < 0) {
				from = m.end();
				continue;
			}
			int start = m.start();
			while (start > 0) {
				char c = t.charAt(start - 1);
				if (c == '\n' || ((c == '.' || c == '!' || c == '?') && start < t.length())) {
					break;
				}
				start--;
			}
			String before = t.substring(0, start);
			String after = t.substring(end);
			if (before.isEmpty() || before.endsWith("\n")) {
				after = after.replaceAll("^ +", ""); // the line's first sentence: no leading space left
			}
			t = before + after;
			m = PLACEHOLDER.matcher(t);
			from = Math.min(start, t.length());
		}
		return t;
	}

	public static String encode(String s) {
		try {
			return URLEncoder.encode(s, "UTF-8").replace("+", "%20").replace("*", "%2A").replace("%7E", "~");
		}
		catch (UnsupportedEncodingException e) {
			throw new IllegalStateException(e);
		}
	}

	/** {@code mailto:<to>?subject=..&body=..}; {@code to} must already be a checked single address. */
	public static String href(String to, String subject, String body) {
		if (!CredentialChecks.email(to)) {
			throw new IllegalArgumentException("not a single plain email address");
		}
		return "mailto:" + encode(to).replace("%40", "@") + "?subject=" + encode(subject) + "&body="
		        + encode(body.replace("\n", "\r\n"));
	}
}
