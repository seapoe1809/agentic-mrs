/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;

/** Whole-word text helpers (deterministic; no fuzzy matching anywhere, so look-alike names never match). */
public final class Words {

	private Words() {
	}

	/** Lower-case tokens of letters / digits; accents removed; everything else separates words. */
	public static List<String> tokens(String text) {
		List<String> out = new ArrayList<String>();
		if (text == null) {
			return out;
		}
		String s = Normalizer.normalize(text, Normalizer.Form.NFD).replaceAll("\\p{M}+", "").toLowerCase(Locale.ROOT);
		StringBuilder b = new StringBuilder();
		for (int i = 0; i < s.length(); i++) {
			char ch = s.charAt(i);
			if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
				b.append(ch);
			} else if (b.length() > 0) {
				out.add(b.toString());
				b.setLength(0);
			}
		}
		if (b.length() > 0) {
			out.add(b.toString());
		}
		return out;
	}

	/** True when {@code phrase} occurs in {@code tokens} as consecutive whole words. */
	public static boolean containsPhrase(List<String> tokens, List<String> phrase) {
		if (phrase.isEmpty() || tokens.size() < phrase.size()) {
			return false;
		}
		for (int i = 0; i + phrase.size() <= tokens.size(); i++) {
			boolean ok = true;
			for (int j = 0; j < phrase.size(); j++) {
				if (!tokens.get(i + j).equals(phrase.get(j))) {
					ok = false;
					break;
				}
			}
			if (ok) {
				return true;
			}
		}
		return false;
	}

	public static boolean containsAny(List<String> tokens, Collection<List<String>> phrases) {
		for (List<String> p : phrases) {
			if (containsPhrase(tokens, p)) {
				return true;
			}
		}
		return false;
	}

	/** Joined tokens, a canonical form for equality ("Eye-Drops" == "eye drops"). */
	public static String canon(String text) {
		StringBuilder b = new StringBuilder();
		for (String t : tokens(text)) {
			if (b.length() > 0) {
				b.append(' ');
			}
			b.append(t);
		}
		return b.toString();
	}

	public static boolean hasDigit(String token) {
		for (int i = 0; i < token.length(); i++) {
			if (Character.isDigit(token.charAt(i))) {
				return true;
			}
		}
		return false;
	}
}
