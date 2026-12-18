/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.io.ByteArrayOutputStream;

/**
 * NIP-19 bech32 keys (npub / nsec): format check only (BIP-173 checksum, 32-byte payload). Same algorithm as
 * docker/seed/seed_nostr.py. TASK-0058.
 */
final class Bech32 {

	private static final String CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

	private static final int[] GEN = { 0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3 };

	private Bech32() {
	}

	/** True if {@code s} is a bech32 string with prefix {@code hrp} that decodes to exactly 32 bytes. */
	static boolean isKey(String hrp, String s) {
		return decode(hrp, s) != null;
	}

	/** The 32-byte payload, or null if {@code s} is not a valid bech32 key with prefix {@code hrp}. */
	static byte[] decode(String hrp, String s) {
		if (s == null || s.length() > 120 || !(s.equals(s.toLowerCase()) || s.equals(s.toUpperCase()))) {
			return null; // BIP-173: mixed case is invalid
		}
		String v = s.toLowerCase();
		int sep = v.lastIndexOf('1');
		if (sep < 1 || !v.substring(0, sep).equals(hrp) || v.length() - sep - 1 < 7) {
			return null;
		}
		int[] data = new int[v.length() - sep - 1];
		for (int i = 0; i < data.length; i++) {
			int d = CHARSET.indexOf(v.charAt(sep + 1 + i));
			if (d < 0) {
				return null;
			}
			data[i] = d;
		}
		if (polymod(concat(hrpExpand(hrp), data)) != 1) {
			return null;
		}
		int[] payload = new int[data.length - 6];
		System.arraycopy(data, 0, payload, 0, payload.length);
		int[] bytes = convertBits(payload, 5, 8, false);
		if (bytes == null || bytes.length != 32) {
			return null;
		}
		byte[] out = new byte[32];
		for (int i = 0; i < 32; i++) {
			out[i] = (byte) bytes[i];
		}
		return out;
	}

	/** Encodes 32 bytes (used by the tests to build valid keys). */
	static String encode(String hrp, byte[] key) {
		int[] in = new int[key.length];
		for (int i = 0; i < key.length; i++) {
			in[i] = key[i] & 0xff;
		}
		int[] data = convertBits(in, 8, 5, true);
		int pm = polymod(concat(concat(hrpExpand(hrp), data), new int[6])) ^ 1;
		StringBuilder sb = new StringBuilder(hrp).append('1');
		for (int d : data) {
			sb.append(CHARSET.charAt(d));
		}
		for (int i = 0; i < 6; i++) {
			sb.append(CHARSET.charAt((pm >> 5 * (5 - i)) & 31));
		}
		return sb.toString();
	}

	private static int polymod(int[] values) {
		int chk = 1;
		for (int v : values) {
			int top = chk >>> 25;
			chk = (chk & 0x1FFFFFF) << 5 ^ v;
			for (int i = 0; i < 5; i++) {
				if (((top >> i) & 1) != 0) {
					chk ^= GEN[i];
				}
			}
		}
		return chk;
	}

	private static int[] hrpExpand(String hrp) {
		int[] out = new int[hrp.length() * 2 + 1];
		for (int i = 0; i < hrp.length(); i++) {
			out[i] = hrp.charAt(i) >> 5;
			out[hrp.length() + 1 + i] = hrp.charAt(i) & 31;
		}
		return out;
	}

	private static int[] concat(int[] a, int[] b) {
		int[] out = new int[a.length + b.length];
		System.arraycopy(a, 0, out, 0, a.length);
		System.arraycopy(b, 0, out, a.length, b.length);
		return out;
	}

	private static int[] convertBits(int[] data, int from, int to, boolean pad) {
		int acc = 0;
		int bits = 0;
		int maxv = (1 << to) - 1;
		ByteArrayOutputStream out = new ByteArrayOutputStream();
		for (int b : data) {
			acc = (acc << from) | b;
			bits += from;
			while (bits >= to) {
				bits -= to;
				out.write((acc >> bits) & maxv);
			}
		}
		if (pad && bits > 0) {
			out.write((acc << (to - bits)) & maxv);
		} else if (!pad && (bits >= from || ((acc << (to - bits)) & maxv) != 0)) {
			return null;
		}
		byte[] raw = out.toByteArray();
		int[] res = new int[raw.length];
		for (int i = 0; i < raw.length; i++) {
			res[i] = raw[i] & 0xff;
		}
		return res;
	}
}
