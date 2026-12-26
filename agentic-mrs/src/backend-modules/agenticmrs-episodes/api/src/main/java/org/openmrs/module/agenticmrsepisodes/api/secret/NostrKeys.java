/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.secret;

import java.math.BigInteger;

/**
 * The public address (npub) of a Nostr secret key (nsec): secp256k1, x-only public key (BIP-340), NIP-19 text. Same
 * calculation as docker/seed/seed_nostr.py. Used only to list the address of the key the server already stores.
 */
// SEC[P4|CRYPTO|SEC-1850]: BUG-0525: plain BigInteger arithmetic, not constant time; the time of a store / repair call can leak a little about the caller's own key. Goes away when the key stays on the device (SEC-1790, SEC-0219) (owner: schema)
public final class NostrKeys {

	static final BigInteger P = new BigInteger("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F", 16);

	static final BigInteger N = new BigInteger("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", 16);

	static final BigInteger[] G = { new BigInteger("79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798", 16),
	        new BigInteger("483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8", 16) };

	private NostrKeys() {
	}

	/** The npub of {@code nsec}, or null when it is not a usable secret key. */
	public static String npub(String nsec) {
		byte[] raw = Bech32.decode("nsec", nsec == null ? null : nsec.trim());
		if (raw == null) {
			return null;
		}
		BigInteger d = new BigInteger(1, raw);
		if (d.signum() == 0 || d.compareTo(N) >= 0) {
			return null;
		}
		return Bech32.encode("npub", bytes32(multiply(d)[0]));
	}

	private static BigInteger[] multiply(BigInteger k) {
		BigInteger[] r = null;
		BigInteger[] q = G;
		for (int i = 0; i < k.bitLength(); i++) {
			if (k.testBit(i)) {
				r = add(r, q);
			}
			q = add(q, q);
		}
		return r;
	}

	/** Affine addition; null is the point at infinity. */
	private static BigInteger[] add(BigInteger[] a, BigInteger[] b) {
		if (a == null) {
			return b;
		}
		if (b == null) {
			return a;
		}
		BigInteger slope;
		if (a[0].equals(b[0])) {
			if (!a[1].equals(b[1])) {
				return null;
			}
			slope = a[0].multiply(a[0]).multiply(BigInteger.valueOf(3)).multiply(a[1].shiftLeft(1).modInverse(P)).mod(P);
		} else {
			slope = b[1].subtract(a[1]).multiply(b[0].subtract(a[0]).mod(P).modInverse(P)).mod(P);
		}
		BigInteger x = slope.multiply(slope).subtract(a[0]).subtract(b[0]).mod(P);
		return new BigInteger[] { x, slope.multiply(a[0].subtract(x)).subtract(a[1]).mod(P) };
	}

	private static byte[] bytes32(BigInteger v) {
		byte[] b = v.toByteArray();
		byte[] out = new byte[32];
		int n = Math.min(32, b.length);
		System.arraycopy(b, b.length - n, out, 32 - n, n);
		return out;
	}
}
