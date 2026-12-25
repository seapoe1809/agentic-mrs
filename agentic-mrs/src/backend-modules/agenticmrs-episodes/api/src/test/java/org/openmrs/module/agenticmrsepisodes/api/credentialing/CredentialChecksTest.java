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

import java.time.LocalDate;
import java.util.Arrays;

import org.junit.Test;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks.Result;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks.Values;

/**
 * TASK-0077: every deterministic credential check (DEA format + check digit, NPI Luhn with the 80840 prefix, dates,
 * required fields, schedules, lengths, effective / summary status, holder-name match, email) on the real
 * knowledgebase configuration. Numbers are textbook / generated examples, not real registrations.
 */
public class CredentialChecksTest {

	static final LocalDate TODAY = LocalDate.of(2026, 12, 24);

	final CredentialingConfig cfg = CredTestKb.config();

	static Values v(String type, String number) {
		Values v = new Values();
		v.type = type;
		v.number = number;
		v.status = "active";
		v.jurisdiction = "CA";
		v.issuedOn = LocalDate.of(2025, 1, 1);
		v.expiresOn = LocalDate.of(2028, 1, 1);
		return v;
	}

	static Values dea(String number) {
		Values v = v("dea", number);
		v.deaSchedules = Arrays.asList("2", "2N", "3");
		return v;
	}

	Result check(Values v) {
		return CredentialChecks.check(cfg, v, TODAY, "Bell");
	}

	// ── DEA ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void dea_checkDigit_textbookExample() {
		// 1+3+5 = 9; 2 x (2+4+6) = 24; 33 -> 3 = last digit
		assertTrue(CredentialChecks.deaCheckDigit("AB1234563"));
		assertFalse(CredentialChecks.deaCheckDigit("AB1234564"));
		assertTrue(CredentialChecks.deaCheckDigit("M91234563")); // mid-level, business 9
	}

	@Test
	public void dea_format() {
		assertTrue(CredentialChecks.deaFormat("AB1234563"));
		assertFalse(CredentialChecks.deaFormat("A11234563"));
		assertFalse(CredentialChecks.deaFormat("AB123456"));
		assertFalse(CredentialChecks.deaFormat("AB12345633"));
		assertFalse(CredentialChecks.deaFormat("ab1234563"));
		assertFalse(CredentialChecks.deaFormat(null));
	}

	@Test
	public void dea_errorsAndWarnings_onSave() {
		assertTrue(check(dea("AB1234563")).ok());
		assertTrue(check(dea("AB1234564")).hasError("deaCheckDigit"));
		assertTrue(check(dea("AB12345")).hasError("deaFormat"));
		Result r = check(dea("AS1234563"));
		assertTrue(r.ok());
		assertTrue("2nd letter S vs last name Bell", r.hasWarning("deaNameInitial"));
		assertFalse(check(dea("A91234563")).hasWarning("deaNameInitial"));
	}

	@Test
	public void dea_schedules_required_and_known() {
		Values none = v("dea", "AB1234563");
		assertTrue(check(none).hasError("schedulesRequired"));
		Values bad = dea("AB1234563");
		bad.deaSchedules = Arrays.asList("1");
		assertTrue(check(bad).hasError("unknownSchedule"));
		Values lic = v("medical_licence", "MD-1");
		lic.deaSchedules = Arrays.asList("2");
		assertTrue(check(lic).hasError("schedulesNotAllowed"));
	}

	// ── NPI ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void npi_luhn_withPrefix80840() {
		assertTrue(CredentialChecks.npiCheckDigit("1234567893")); // CMS example
		assertFalse(CredentialChecks.npiCheckDigit("1234567890"));
		assertFalse(CredentialChecks.npiFormat("3234567893"));
		assertFalse(CredentialChecks.npiFormat("123456789"));
		assertTrue(CredentialChecks.luhn("808401234567893"));
	}

	@Test
	public void npi_onSave() {
		Values n = v("npi", "1234567893");
		n.expiresOn = null;
		n.jurisdiction = null;
		assertTrue(check(n).errors.toString(), check(n).ok());
		n.number = "1234567894";
		assertTrue(check(n).hasError("npiCheckDigit"));
		n.number = "12345";
		assertTrue(check(n).hasError("npiFormat"));
		n.number = "1234567893";
		n.expiresOn = LocalDate.of(2030, 1, 1);
		assertTrue("NPI has no expiry", check(n).hasError("invalid"));
	}

	// ── dates, required, lengths ─────────────────────────────────────────────────────────────────────────────

	@Test
	public void expiry_mustBeAfterIssue() {
		Values x = v("medical_licence", "MD-1");
		x.expiresOn = x.issuedOn;
		assertTrue(check(x).hasError("expiryBeforeIssue"));
		x.expiresOn = x.issuedOn.minusDays(1);
		assertTrue(check(x).hasError("expiryBeforeIssue"));
		x.expiresOn = x.issuedOn.plusDays(1);
		assertFalse(check(x).hasError("expiryBeforeIssue"));
	}

	@Test
	public void issuedAndVerified_notInFuture() {
		Values x = v("medical_licence", "MD-1");
		x.issuedOn = TODAY.plusDays(1);
		x.verifiedOn = TODAY.plusDays(1);
		Result r = check(x);
		assertTrue(r.hasError("issuedInFuture"));
		assertTrue(r.hasError("verifiedInFuture"));
	}

	@Test
	public void required_number_expiry_jurisdiction_perType() {
		Values x = v("medical_licence", null);
		x.expiresOn = null;
		x.jurisdiction = null;
		Result r = check(x);
		assertTrue(r.hasError("numberRequired"));
		assertTrue(r.hasError("expiryRequired"));
		assertTrue(r.hasError("invalid"));
		Values bls = v("bls", null);
		bls.jurisdiction = null;
		assertTrue(check(bls).errors.toString(), check(bls).ok());
	}

	@Test
	public void unknownType_status_method_and_tooLong() {
		assertTrue(check(v("pilot_licence", "X")).hasError("unknownType"));
		Values x = v("medical_licence", "MD-1");
		x.status = "lapsed";
		x.verificationMethod = "telepathy";
		x.notes = new String(new char[3000]).replace('\0', 'n');
		Result r = check(x);
		assertTrue(r.hasError("unknownStatus"));
		assertTrue(r.hasError("unknownVerificationMethod"));
		assertTrue(r.hasError("tooLong"));
	}

	@Test
	public void pastExpiry_activeIsWarning_notError() {
		Values x = v("bls", null);
		x.issuedOn = LocalDate.of(2023, 1, 1);
		x.expiresOn = LocalDate.of(2025, 1, 1);
		Result r = check(x);
		assertTrue(r.ok());
		assertTrue(r.hasWarning("expired"));
	}

	// ── status ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void effectiveStatus_expiresAfterTheLastDay() {
		assertEquals("active", CredentialChecks.effectiveStatus("active", TODAY, TODAY));
		assertEquals("expired", CredentialChecks.effectiveStatus("active", TODAY.minusDays(1), TODAY));
		assertEquals("expired", CredentialChecks.effectiveStatus("pending", TODAY.minusDays(1), TODAY));
		assertEquals("suspended", CredentialChecks.effectiveStatus("suspended", TODAY.minusDays(1), TODAY));
		assertEquals("active", CredentialChecks.effectiveStatus("active", null, TODAY));
	}

	@Test
	public void summaryStatus_mapsToAttributeValues() {
		assertEquals("verified", CredentialChecks.summaryStatus("active", TODAY));
		assertEquals("pending", CredentialChecks.summaryStatus("active", null));
		assertEquals("pending", CredentialChecks.summaryStatus("pending", TODAY));
		assertEquals("expired", CredentialChecks.summaryStatus("expired", TODAY));
		assertEquals("suspended", CredentialChecks.summaryStatus("revoked", TODAY));
		assertEquals("suspended", CredentialChecks.summaryStatus("suspended", null));
	}

	// ── names, email ─────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void holderName_match_ignoresOrderTitlesAccents() {
		assertTrue(CredentialChecks.nameMatches("Dr. Test Doctor-One", "Test", "Doctor-One"));
		assertTrue(CredentialChecks.nameMatches("DOCTOR-ONE, TEST M.", "Test", "Doctor-One"));
		assertTrue(CredentialChecks.nameMatches("Renée O'Neil", "Renee", "ONeil"));
		assertFalse(CredentialChecks.nameMatches("Test Doctor-Two", "Test", "Doctor-One"));
		assertFalse(CredentialChecks.nameMatches("Other Doctor-One", "Test", "Doctor-One"));
		assertFalse(CredentialChecks.nameMatches("", "Test", "Doctor-One"));
	}

	@Test
	public void email_singlePlainAddressOnly() {
		assertTrue(CredentialChecks.email("ref.one@example.org"));
		assertFalse(CredentialChecks.email("a@example.org,b@example.org"));
		assertFalse(CredentialChecks.email("a@example.org?bcc=x@y.z"));
		assertFalse(CredentialChecks.email("a@example.org\r\nBcc: x@y.z"));
		assertFalse(CredentialChecks.email("A Name <a@example.org>"));
		assertFalse(CredentialChecks.email("a@localhost"));
		assertFalse(CredentialChecks.email("a%40b@example.org"));
	}

	@Test
	public void compact_removesSpacesAndDashes() {
		assertEquals("AB1234563", CredentialChecks.compact(" ab 123-4563 "));
	}
}
