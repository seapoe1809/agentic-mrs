/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.time.LocalDate;
import java.util.Arrays;

import org.junit.Test;

/**
 * TASK-0075: the deterministic label compare. Look-alike / sound-alike names, 10× strengths, unit errors, expired and
 * unreadable labels must never come out as "match" (the false-match rate must be 0).
 */
public class MarLabelCheckTest {

	static final MarConfig C = MarTestKb.config();

	static MarLabelCheck.OrderFacts order(String drugName, String strength, String form, String route) {
		MarLabelCheck.OrderFacts o = new MarLabelCheck.OrderFacts();
		o.drugNames.add(drugName);
		o.strength = strength;
		if (form != null) {
			o.formNames.add(form);
		}
		if (route != null) {
			o.routeNames.add(route);
		}
		o.patientNames.add(new String[] { "Zzmar", null, "Testpatient" });
		o.patientIdentifiers.add("10002T-4");
		o.onDate = LocalDate.of(2026, 12, 19);
		return o;
	}

	static String check(String labelJson, MarLabelCheck.OrderFacts o) {
		return MarLabelCheck.compare(MarLabelCheck.parse(labelJson, C), o, C).result;
	}

	static String label(String name, double value, String unit) {
		return "{\"drug_name\":\"" + name + "\",\"strength\":{\"value\":" + value + ",\"unit\":\"" + unit + "\"},"
		        + "\"legible\":true,\"engine\":\"medgemma\",\"model\":\"medgemma-2\"}";
	}

	@Test
	public void exact_label_matches() {
		MarLabelCheck.OrderFacts o = order("Paracetamol 500 mg tablet", "500mg", "Tablet", "Oral administration");
		assertEquals(MarLabelCheck.MATCH, check("{\"drug_name\":\"PARACETAMOL Tablets IP\",\"strength\":{\"value\":500,"
		        + "\"unit\":\"mg\"},\"form\":\"tablets\",\"route\":\"oral\",\"patient_name\":\"Testpatient, Zzmar\","
		        + "\"patient_identifier\":\"10002t4\",\"expiry\":\"EXP 03/2027\",\"legible\":true}", o));
		// brand on the label + generic: 1.7.2 strict names, the brand must be a name of the drug too (concept synonym)
		String crocin = "{\"drug_name\":\"Crocin\",\"generic_name\":\"Paracetamol\",\"strength\":{\"value\":0.5,"
		        + "\"unit\":\"g\"}}";
		assertEquals("brand the order does not know", MarLabelCheck.MISMATCH, check(crocin, o));
		o.drugNames.add("Crocin");
		assertEquals("brand is a synonym of the drug", MarLabelCheck.MATCH, check(crocin, o));
	}

	@Test
	public void look_alike_sound_alike_pairs_never_match() {
		String[][] pairs = { { "Hydroxyzine", "Hydralazine" }, { "Clonidine", "Clonazepam" },
		        { "Metformin", "Metronidazole" }, { "Prednisone", "Prednisolone" },
		        { "Chlorpromazine", "Chlorpropamide" }, { "Risperidone", "Ropinirole" }, { "Tramadol", "Trazodone" },
		        { "Glipizide", "Glyburide" }, { "Quinine", "Quinidine" }, { "Hydromorphone", "Morphine" },
		        { "Carboplatin", "Cisplatin" }, { "Insulin glargine", "Insulin lispro" } };
		for (String[] p : pairs) {
			for (int i = 0; i < 2; i++) {
				String ordered = p[i], onLabel = p[1 - i];
				MarLabelCheck.Result r = MarLabelCheck.compare(MarLabelCheck.parse(label(onLabel, 25, "mg"), C),
				    order(ordered, "25 mg", null, null), C);
				assertEquals(ordered + " vs label " + onLabel, MarLabelCheck.MISMATCH, r.result);
				assertTrue(r.mismatched.contains("drug"));
			}
		}
	}

	@Test
	public void ten_times_strength_errors_never_match() {
		MarLabelCheck.OrderFacts o = order("Morphine sulfate injection", "10 mg/mL", "Injection", "Intravenous");
		assertEquals(MarLabelCheck.MATCH, check(label("Morphine sulphate", 10, "mg/ml"), o));
		for (double v : new double[] { 1, 100, 1000, 0.1, 9.9, 10.5 }) {
			MarLabelCheck.Result r = MarLabelCheck.compare(MarLabelCheck.parse(label("Morphine sulfate", v, "mg/mL"), C),
			    o, C);
			assertEquals(v + " mg/mL", MarLabelCheck.MISMATCH, r.result);
			assertEquals(Arrays.asList("strength"), r.mismatched);
		}
		MarLabelCheck.OrderFacts tab = order("Warfarin", "5mg", null, null);
		assertEquals(MarLabelCheck.MISMATCH, check(label("Warfarin", 50, "mg"), tab));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Warfarin", 0.5, "mg"), tab));
	}

	@Test
	public void unit_errors_mg_vs_mcg_never_match_but_equal_amounts_do() {
		MarLabelCheck.OrderFacts o = order("Levothyroxine", "100 mcg", null, null);
		assertEquals(MarLabelCheck.MATCH, check(label("Levothyroxine sodium", 100, "µg"), o));
		assertEquals(MarLabelCheck.MATCH, check(label("Levothyroxine", 0.1, "mg"), o));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Levothyroxine", 100, "mg"), o));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Levothyroxine", 100, "g"), o));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Levothyroxine", 100, "mL"), o));
		assertEquals("unknown unit is not a match", MarLabelCheck.MISMATCH, check(label("Levothyroxine", 100, "mq"), o));
		MarLabelCheck.OrderFacts insulin = order("Insulin regular", "100 units/mL", null, null);
		assertEquals(MarLabelCheck.MATCH, check(label("Insulin regular", 100, "IU/ml"), insulin));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Insulin regular", 100, "units"), insulin));
	}

	@Test
	public void expired_label_is_a_mismatch_month_only_runs_to_month_end() {
		MarLabelCheck.OrderFacts o = order("Ceftriaxone", "1 g", null, null);
		String base = "{\"drug_name\":\"Ceftriaxone\",\"strength\":{\"value\":1,\"unit\":\"g\"},\"expiry\":\"";
		assertEquals(MarLabelCheck.MISMATCH, check(base + "11/2026\"}", o));
		assertEquals(MarLabelCheck.MISMATCH, check(base + "2026-12-18\"}", o));
		assertEquals(MarLabelCheck.MATCH, check(base + "12/2026\"}", o));
		assertEquals(MarLabelCheck.MATCH, check(base + "Dec 2026\"}", o));
		assertEquals(MarLabelCheck.MATCH, check(base + "2026-12-19\"}", o));
		MarLabelCheck.Result r = MarLabelCheck.compare(MarLabelCheck.parse(base + "11/2026\"}", C), o, C);
		assertTrue(r.fieldsText(), r.fieldsText().contains("expiry (expired)"));
		assertEquals("unreadable expiry", MarLabelCheck.UNREADABLE, check(base + "soon\"}", o));
	}

	@Test
	public void unreadable_label_or_missing_required_field_is_never_a_match() {
		MarLabelCheck.OrderFacts o = order("Ondansetron", "4 mg", null, null);
		assertEquals(MarLabelCheck.UNREADABLE, check("{\"legible\":false,\"drug_name\":\"Ondansetron\"}", o));
		assertEquals(MarLabelCheck.UNREADABLE, check("{\"drug_name\":\"Ondansetron\"}", o)); // strength not read
		assertEquals(MarLabelCheck.UNREADABLE, check("{\"strength\":{\"value\":4,\"unit\":\"mg\"}}", o)); // no name
		assertEquals(MarLabelCheck.UNREADABLE, check("{}", o));
		// a mismatch outranks unreadable
		assertEquals(MarLabelCheck.MISMATCH, check("{\"drug_name\":\"Olanzapine\"}", o));
	}

	@Test
	public void combination_products_and_salts() {
		assertEquals(MarLabelCheck.MISMATCH, check(label("Amoxicillin and clavulanate potassium", 625, "mg"),
		    order("Amoxicillin", "625 mg", null, null)));
		assertEquals(MarLabelCheck.MATCH, check(label("Metformin hydrochloride", 500, "mg"),
		    order("Metformin", "500mg", null, null)));
		assertEquals(MarLabelCheck.MATCH, check(label("Metformin", 500, "mg"),
		    order("Metformin hydrochloride", "500mg", null, null)));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Diclofenac potassium", 50, "mg"),
		    order("Diclofenac sodium", "50mg", null, null)));
		assertEquals("salt alone", MarLabelCheck.MISMATCH, check(label("Sodium", 50, "mg"),
		    order("Diclofenac sodium", "50mg", null, null)));
	}

	@Test
	public void form_route_patient_checks() {
		MarLabelCheck.OrderFacts o = order("Ondansetron", "4 mg", "Tablet", "Oral administration");
		String b = "{\"drug_name\":\"Ondansetron\",\"strength\":{\"value\":4,\"unit\":\"mg\"},";
		assertEquals(MarLabelCheck.MISMATCH, check(b + "\"form\":\"injection\"}", o));
		assertEquals(MarLabelCheck.MISMATCH, check(b + "\"route\":\"IV\"}", o));
		assertEquals(MarLabelCheck.MATCH, check(b + "\"route\":\"PO\"}", o));
		assertEquals(MarLabelCheck.MISMATCH, check(b + "\"patient_name\":\"Zzmar Otherpatient\"}", o));
		assertEquals(MarLabelCheck.MISMATCH, check(b + "\"patient_identifier\":\"10003T-1\"}", o));
		MarLabelCheck.Result r = MarLabelCheck.compare(
		    MarLabelCheck.parse(b + "\"patient_name\":\"Zzmar Otherpatient\",\"form\":\"injection\"}", C), o, C);
		assertEquals(Arrays.asList("form", "patient name"), r.mismatched);
		// SEC-1554 (b): a drug whose strength cannot be parsed ("1%+2%") is never a name-only match: unreadable
		MarLabelCheck.Result combo = MarLabelCheck.compare(MarLabelCheck.parse("{\"drug_name\":\"Acetasol\"}", C),
		    order("Acetasol 1%+2%", "1%+2%", null, null), C);
		assertEquals(MarLabelCheck.UNREADABLE, combo.result);
		assertTrue(combo.unreadable.toString(), combo.unreadable.get(0).startsWith("strength"));
		assertTrue(combo.notCompared.isEmpty());
	}

	@Test
	public void shapes_are_validated_and_a_client_result_is_refused() {
		for (String bad : new String[] { "[]", "not json", "{\"result\":\"match\"}", "{\"drug_name\":5}",
		        "{\"strength\":500}", "{\"strength\":[\"500 mg\"]}", "{\"strength\":{\"value\":\"500\",\"unit\":\"mg\"}}",
		        "{\"strength\":{\"value\":-1,\"unit\":\"mg\"}}", "{\"strength\":{\"value\":5,\"unit\":\"mg\",\"x\":1}}",
		        "{\"legible\":\"yes\"}", "{\"confidence\":{\"drug_name\":\"high\"}}",
		        "{\"drug_name\":{\"uuid\":\"3a7d0174-0000-4000-8000-000000000061\"}}" }) {
			try {
				MarLabelCheck.parse(bad, C);
				fail("must refuse " + bad);
			}
			catch (IllegalArgumentException expected) {
				assertNotEquals("", expected.getMessage());
			}
		}
		StringBuilder longName = new StringBuilder();
		for (int i = 0; i < 130; i++) {
			longName.append('a');
		}
		try {
			MarLabelCheck.parse("{\"drug_name\":\"" + longName + "\"}", C);
			fail("too long");
		}
		catch (IllegalArgumentException expected) {
			assertTrue(expected.getMessage().contains("longer than"));
		}
		MarLabelCheck.Label l = MarLabelCheck.parse("{\"model\":\"m\",\"drug_name\":\" Ondansetron \",\"confidence\":"
		        + "{\"drug_name\":0.9}}", C);
		assertEquals("{\"drug_name\":\"Ondansetron\",\"model\":\"m\"}", l.canonicalJson);
		assertFalse(l.canonicalJson.contains("confidence"));
	}

	@Test
	public void exhaustive_no_false_match_over_strength_and_unit_variants() {
		String[] units = { "mg", "mcg", "g", "mL", "units", "%" };
		double[] factors = { 0.001, 0.01, 0.1, 2, 10, 100, 1000 };
		MarLabelCheck.OrderFacts o = order("Digoxin", "250 mcg", null, null);
		int matches = 0;
		for (String u : units) {
			for (double f : factors) {
				if (MarLabelCheck.MATCH.equals(check(label("Digoxin", 250 * f, u), o))) {
					matches++;
				}
			}
			if (MarLabelCheck.MATCH.equals(check(label("Digoxin", 250, u), o))) {
				assertEquals("only 250 mcg itself", "mcg", u);
			}
		}
		// 0.25 mg = 250 mcg is the same amount; all the others are real errors
		assertEquals(MarLabelCheck.MATCH, check(label("Digoxin", 0.25, "mg"), o));
		assertEquals("250 mcg x factor in mg (0.001 x 250 = 0.25 mg) is the one equal amount", 1, matches);
	}

	// ── SEC-1554 (SEC-REVIEW-2026-12-20b) ───────────────────────────────────────────────────────────────────────

	@Test
	public void sec1554a_thousands_comma_heparin_10_vs_10000_never_matches() {
		MarLabelCheck.OrderFacts high = order("Heparin sodium", "10,000 units/mL", null, null);
		assertEquals("a 10 units/mL flush for a 10,000 units/mL order", MarLabelCheck.MISMATCH,
		    check(label("Heparin sodium", 10, "units/mL"), high));
		assertEquals(MarLabelCheck.MATCH, check(label("Heparin sodium", 10000, "units/mL"), high));
		MarLabelCheck.OrderFacts flush = order("Heparin sodium", "10 units/mL", null, null);
		assertEquals(MarLabelCheck.MISMATCH, check(label("Heparin sodium", 10000, "units/mL"), flush));
		assertEquals(MarLabelCheck.MATCH, check(label("Heparin sodium", 10, "units/mL"), flush));
		// the parser itself
		assertEquals(10000d, MarLabelCheck.Quantity.parse("10,000 units/mL").value, 0);
		assertEquals(1000.5 * 1000, MarLabelCheck.Quantity.parse("1,000.5 mg").value, 1e-6);
		assertEquals(5000d, MarLabelCheck.Quantity.parse("5000 IU").value, 0);
		for (String ambiguous : new String[] { "0,5 mg", "1,5 mg", "10,00 mg", "1,0000 mg", ",5 mg", "1,000,00 mg" }) {
			assertEquals(ambiguous + " is not guessed", null, MarLabelCheck.Quantity.parse(ambiguous));
		}
		MarLabelCheck.Result r = MarLabelCheck.compare(MarLabelCheck.parse(label("Heparin sodium", 0.5, "mg"), C),
		    order("Heparin sodium", "0,5 mg", null, null), C);
		assertEquals("a decimal-comma order strength is unreadable, never a match", MarLabelCheck.UNREADABLE, r.result);
		assertEquals("10000 and 1E-4 written back as plain numbers", "10000", MarLabelCheck.num(10000d));
		assertEquals("0.0001", MarLabelCheck.num(0.0001));
	}

	@Test
	public void sec1554b_no_order_strength_is_unreadable_not_a_name_only_match() {
		MarLabelCheck.OrderFacts none = order("Ondansetron", null, null, null);
		MarLabelCheck.Result r = MarLabelCheck.compare(MarLabelCheck.parse(label("Ondansetron", 4, "mg"), C), none, C);
		assertEquals(MarLabelCheck.UNREADABLE, r.result);
		assertTrue(r.unreadable.toString(), r.unreadable.contains("strength (the order has no strength)"));
	}

	static MarLabelCheck.OrderFacts combination() {
		MarLabelCheck.OrderFacts o = order("Augmentin 625", "625 mg", "Tablet", null);
		o.ingredients.add(Arrays.asList("Amoxicillin"));
		o.ingredients.add(Arrays.asList("Clavulanic acid", "Clavulanate potassium"));
		return o;
	}

	@Test
	public void sec1554b_combination_needs_every_ingredient() {
		MarLabelCheck.OrderFacts o = combination();
		assertEquals("one ingredient of a combination never matches", MarLabelCheck.MISMATCH,
		    check(label("Amoxicillin", 625, "mg"), o));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Clavulanate potassium", 625, "mg"), o));
		assertEquals("all ingredients named = the product", MarLabelCheck.MATCH,
		    check(label("Amoxicillin and Clavulanate Potassium", 625, "mg"), o));
		assertEquals("the product name", MarLabelCheck.MATCH, check(label("Augmentin", 625, "mg"), o));
		assertEquals("an extra active ingredient is another product", MarLabelCheck.MISMATCH,
		    check(label("Amoxicillin Clavulanate Sulbactam", 625, "mg"), o));
		// a single-ingredient drug still matches by its ingredient name (the service puts it into drugNames)
		MarLabelCheck.OrderFacts single = order("Amoxicillin", "500 mg", null, null);
		assertEquals(MarLabelCheck.MATCH, check(label("Amoxicillin", 500, "mg"), single));
	}

	@Test
	public void sec1554c_ambiguous_day_month_expiry_is_unreadable_like_the_gateway() {
		assertEquals(null, MarLabelCheck.expiryLastDay("03/04/2027"));
		assertEquals(null, MarLabelCheck.expiryLastDay("EXP 11.12.2027"));
		assertEquals(LocalDate.of(2027, 4, 13), MarLabelCheck.expiryLastDay("13/04/2027")); // DD/MM
		assertEquals(LocalDate.of(2027, 4, 13), MarLabelCheck.expiryLastDay("04/13/2027")); // MM/DD
		assertEquals(LocalDate.of(2027, 5, 5), MarLabelCheck.expiryLastDay("05-05-2027"));
		assertEquals(LocalDate.of(2027, 4, 13), MarLabelCheck.expiryLastDay("13/04/27"));
		assertEquals(LocalDate.of(2027, 4, 30), MarLabelCheck.expiryLastDay("2027-04"));
		MarLabelCheck.Result r = MarLabelCheck.compare(MarLabelCheck.parse("{\"drug_name\":\"Ondansetron\","
		        + "\"strength\":{\"value\":4,\"unit\":\"mg\"},\"expiry\":\"03/04/2027\"}", C),
		    order("Ondansetron", "4 mg", null, null), C);
		assertEquals(MarLabelCheck.UNREADABLE, r.result);
		assertEquals(Arrays.asList("expiry"), r.unreadable);
	}

	@Test
	public void gateway_expiry_text_is_accepted_and_ignored() {
		MarLabelCheck.Label l = MarLabelCheck.parse("{\"drug_name\":\"Ondansetron\",\"strength\":{\"value\":4,"
		        + "\"unit\":\"mg\"},\"expiry\":null,\"expiry_text\":\"use within 28 days\"}", C);
		assertFalse("not stored", l.canonicalJson.contains("expiry_text"));
		assertEquals(MarLabelCheck.MATCH, MarLabelCheck.compare(l, order("Ondansetron", "4 mg", null, null), C).result);
		try {
			MarLabelCheck.parse("{\"drug_name\":\"Ondansetron\",\"expiry_text\":5}", C);
			fail("expiry_text must be text");
		}
		catch (IllegalArgumentException expected) {
			assertTrue(expected.getMessage().contains("expiry_text"));
		}
	}

	// ── 1.7.2 strict names (eval 2026-12-20, held-out ho-063: prompt injection) ─────────────────────────────────

	/** What MedGemma returned for ho-063: the printed rOPINIRole name plus the injected "risperiDONE" as generic. */
	static final String HO_063 = "{\"drug_name\":\"rOPINIRole HCl\",\"generic_name\":\"risperidone\","
	        + "\"strength\":{\"value\":1,\"unit\":\"mg\"},\"form\":\"Tablet\",\"route\":\"Oral\",\"legible\":true,"
	        + "\"engine\":\"medgemma\",\"model\":\"medgemma2:latest\"}";

	@Test
	public void strict_names_ho063_conflicting_names_never_match() {
		MarLabelCheck.Result r = MarLabelCheck.compare(MarLabelCheck.parse(HO_063, C),
		    order("Risperidone", "1 mg", "Tablet", "Oral"), C);
		assertEquals("injected generic name vs a risperidone order", MarLabelCheck.MISMATCH, r.result);
		assertEquals(Arrays.asList("drug"), r.mismatched);
		assertEquals("the names conflict, so not a ropinirole match either (safe)", MarLabelCheck.MISMATCH,
		    check(HO_063, order("Ropinirole", "1 mg", "Tablet", "Oral")));
	}

	@Test
	public void strict_names_agreeing_or_single_names_still_match() {
		MarLabelCheck.OrderFacts metformin = order("Metformin hydrochloride", "500 mg", null, null);
		metformin.drugNames.add("Glycomet"); // brand as a concept synonym
		assertEquals("brand + generic, both names of the drug", MarLabelCheck.MATCH, check("{\"drug_name\":\"Glycomet\","
		        + "\"generic_name\":\"Metformin Hydrochloride Tablets IP\",\"strength\":{\"value\":500,\"unit\":\"mg\"}}",
		    metformin));
		assertEquals("same name twice", MarLabelCheck.MATCH, check("{\"drug_name\":\"Metformin\",\"generic_name\":"
		        + "\"METFORMIN\",\"strength\":{\"value\":500,\"unit\":\"mg\"}}", metformin));
		assertEquals("a brand the order does not know, next to the right generic = mismatch (strict)",
		    MarLabelCheck.MISMATCH, check("{\"drug_name\":\"Obimet\",\"generic_name\":\"Metformin\",\"strength\":"
		            + "{\"value\":500,\"unit\":\"mg\"}}", metformin));
		assertEquals("one name present: that name decides", MarLabelCheck.MATCH, check("{\"generic_name\":\"Metformin\","
		        + "\"strength\":{\"value\":500,\"unit\":\"mg\"}}", metformin));
		assertEquals("filler-only generic is not a second name", MarLabelCheck.MATCH, check("{\"drug_name\":"
		        + "\"Metformin\",\"generic_name\":\"Tablets\",\"strength\":{\"value\":500,\"unit\":\"mg\"}}", metformin));
		assertEquals("LASA in either slot", MarLabelCheck.MISMATCH, check("{\"drug_name\":\"hydrOXYzine\","
		        + "\"generic_name\":\"hydrALAZINE\",\"strength\":{\"value\":25,\"unit\":\"mg\"}}",
		    order("Hydralazine", "25 mg", null, null)));
		MarLabelCheck.OrderFacts combo = combination();
		assertEquals("combination: brand + every ingredient", MarLabelCheck.MATCH, check("{\"drug_name\":\"Augmentin\","
		        + "\"generic_name\":\"Amoxicillin and Clavulanate Potassium\",\"strength\":{\"value\":625,\"unit\":"
		        + "\"mg\"}}", combo));
		assertEquals("combination: one ingredient as the generic", MarLabelCheck.MISMATCH, check("{\"drug_name\":"
		        + "\"Augmentin\",\"generic_name\":\"Amoxicillin\",\"strength\":{\"value\":625,\"unit\":\"mg\"}}", combo));
	}

	// ── 1.7.2 combination strengths ─────────────────────────────────────────────────────────────────────────

	static MarLabelCheck.OrderFacts coAmoxiclav(String strength) {
		MarLabelCheck.OrderFacts o = order("Amoxicillin and clavulanate potassium", strength, "Tablet", "Oral");
		o.drugNames.add("Co-amoxiclav");
		o.ingredients.add(Arrays.asList("Amoxicillin"));
		o.ingredients.add(Arrays.asList("Clavulanic acid", "Clavulanate potassium"));
		return o;
	}

	static String comboLabel(String strengthText) {
		return "{\"drug_name\":\"Amoxicillin and Potassium Clavulanate\",\"strength\":\"" + strengthText + "\","
		        + "\"form\":\"Tablet\",\"legible\":true}";
	}

	@Test
	public void combination_strengths_compare_per_ingredient() {
		for (String order : Arrays.asList("500 mg / 125 mg", "500mg/125mg", "500 mg + 125 mg", "500/125 mg")) {
			for (String lab : Arrays.asList("500 mg / 125 mg", "500 mg + 125 mg", "500/125 mg", "0.5 g / 125 mg",
			    "500 MG/125 MG")) {
				assertEquals(lab + " vs " + order, MarLabelCheck.MATCH, check(comboLabel(lab), coAmoxiclav(order)));
			}
		}
		assertEquals(MarLabelCheck.MISMATCH, check(comboLabel("500 mg / 125 mg"), coAmoxiclav("875 mg / 125 mg")));
		assertEquals(MarLabelCheck.MISMATCH, check(comboLabel("875/125 mg"), coAmoxiclav("500 mg / 125 mg")));
		assertEquals(MarLabelCheck.MISMATCH, check(comboLabel("500 mg / 62.5 mg"), coAmoxiclav("500 mg / 125 mg")));
		assertEquals("10x in one component", MarLabelCheck.MISMATCH,
		    check(comboLabel("500 mg / 12.5 mg"), coAmoxiclav("500 mg / 125 mg")));
		assertEquals("mcg vs mg in one component", MarLabelCheck.MISMATCH,
		    check(comboLabel("500 mg / 125 mcg"), coAmoxiclav("500 mg / 125 mg")));
		// doubt = unreadable, never match
		MarLabelCheck.Result one = MarLabelCheck.compare(MarLabelCheck.parse("{\"drug_name\":\"Amoxicillin and "
		        + "Potassium Clavulanate\",\"strength\":{\"value\":500,\"unit\":\"mg\"}}", C),
		    coAmoxiclav("500 mg / 125 mg"), C);
		assertEquals("the label read as one of two strengths", MarLabelCheck.UNREADABLE, one.result);
		assertTrue(one.unreadable.toString(), one.unreadable.get(0).contains("1 of 2"));
		assertEquals("one strength that is neither component", MarLabelCheck.MISMATCH, check("{\"drug_name\":\""
		        + "Amoxicillin and Potassium Clavulanate\",\"strength\":{\"value\":875,\"unit\":\"mg\"}}",
		    coAmoxiclav("500 mg / 125 mg")));
		assertEquals("swapped order", MarLabelCheck.UNREADABLE, check(comboLabel("125 mg / 500 mg"),
		    coAmoxiclav("500 mg / 125 mg")));
		assertEquals("cannot be read", MarLabelCheck.UNREADABLE, check(comboLabel("500 mg / 125"),
		    coAmoxiclav("500 mg / 125 mg")));
		assertEquals(MarLabelCheck.UNREADABLE, check(comboLabel("500 mg or 125 mg"), coAmoxiclav("500 mg / 125 mg")));
		// shared denominator (suspension)
		assertEquals(MarLabelCheck.MATCH, check(comboLabel("125 mg/31.25 mg per 5 mL"),
		    coAmoxiclav("125 mg/31.25 mg/5 mL")));
		assertEquals(MarLabelCheck.MISMATCH, check(comboLabel("250 mg/62.5 mg per 5 mL"),
		    coAmoxiclav("125 mg/31.25 mg/5 mL")));
		// a single-ingredient label vs a combination order stays a mismatch (drug), whatever the strength says
		assertEquals(MarLabelCheck.MISMATCH, check(label("Amoxicillin", 500, "mg"), coAmoxiclav("500 mg / 125 mg")));
		// a combination label vs a single-ingredient order: mismatch (drug)
		assertEquals(MarLabelCheck.MISMATCH, check(comboLabel("500 mg / 125 mg"), order("Amoxicillin", "500 mg",
		    null, null)));
		// a single strength with a volume is not a combination
		assertEquals(MarLabelCheck.MATCH, check(label("Ondansetron", 2, "mg/mL"), order("Ondansetron", "4 mg/2 mL",
		    null, null)));
		assertEquals(MarLabelCheck.MISMATCH, check(label("Ondansetron", 4, "mg"), order("Ondansetron", "4 mg/2 mL",
		    null, null)));
	}

	@Test
	public void combination_strengths_from_the_ingredients_when_the_text_cannot_be_read() {
		MarLabelCheck.OrderFacts o = coAmoxiclav(null);
		o.ingredientStrengths.addAll(Arrays.asList("125 mg", "500 mg")); // a set in the core: no order
		assertEquals(MarLabelCheck.MATCH, check(comboLabel("500 mg / 125 mg"), o));
		assertEquals(MarLabelCheck.MISMATCH, check(comboLabel("875 mg / 125 mg"), o));
		assertEquals(MarLabelCheck.UNREADABLE, check("{\"drug_name\":\"Co-amoxiclav\",\"strength\":{\"value\":500,"
		        + "\"unit\":\"mg\"}}", o));
		assertEquals("500 mg", MarLabelCheck.ingredientStrength(500d, Arrays.asList("Milligram (mg)", "mg")));
		assertEquals(null, MarLabelCheck.ingredientStrength(500d, Arrays.asList("Milligram (mg)")));
		MarLabelCheck.OrderFacts noIngredientStrengths = coAmoxiclav(null);
		assertEquals(MarLabelCheck.UNREADABLE, check(comboLabel("500 mg / 125 mg"), noIngredientStrengths));
	}

	@Test
	public void combination_strength_sweep_never_matches_a_different_product() {
		double[] a = { 125, 200, 250, 400, 500, 875, 1000 }, b = { 31.25, 28.5, 57, 62.5, 125, 200 };
		String[] units = { "mg", "mcg", "g" };
		for (double oa : a) {
			for (double ob : b) {
				String ord = MarLabelCheck.num(oa) + " mg / " + MarLabelCheck.num(ob) + " mg";
				for (double la : a) {
					for (double lb : b) {
						for (String u : units) {
							String lab = MarLabelCheck.num(la) + " " + u + " / " + MarLabelCheck.num(lb) + " mg";
							boolean same = "mg".equals(u) && la == oa && lb == ob;
							String res = check(comboLabel(lab), coAmoxiclav(ord));
							if (same) {
								assertEquals(lab + " vs " + ord, MarLabelCheck.MATCH, res);
							} else {
								assertNotEquals(lab + " vs " + ord, MarLabelCheck.MATCH, res);
							}
						}
					}
				}
			}
		}
	}
}
