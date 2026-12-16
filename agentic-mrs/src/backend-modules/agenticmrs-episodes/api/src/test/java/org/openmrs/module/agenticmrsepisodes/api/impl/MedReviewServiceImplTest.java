/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.Date;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.Drug;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.Order;
import org.openmrs.OrderType;
import org.openmrs.Patient;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.MedReview;
import org.openmrs.module.agenticmrsepisodes.MedReviewItem;
import org.openmrs.module.agenticmrsepisodes.api.db.MedReviewDao;

/** TASK-0041 item 5: validation and stamping of a medicine reconciliation. */
public class MedReviewServiceImplTest {

	private final Date now = new Date(1_800_000_000_000L);

	private User user = new User(3);

	private int saves;

	private final Patient patient = patient(7);

	private MedReviewServiceImpl service;

	private static Patient patient(int id) {
		Patient p = new Patient(id);
		p.setVoided(false);
		return p;
	}

	private DrugOrder drugOrder(int id, Patient p) {
		DrugOrder o = new DrugOrder(id);
		o.setPatient(p);
		o.setVoided(false);
		return o;
	}

	private MedReviewItem line(Order order, String status) {
		MedReviewItem i = new MedReviewItem();
		i.setOrder(order);
		i.setStatus(status);
		return i;
	}

	private MedReviewItem outside(String name, String status) {
		MedReviewItem i = new MedReviewItem();
		i.setMedicineName(name);
		i.setStatus(status);
		return i;
	}

	private MedReview review(MedReviewItem... items) {
		MedReview r = new MedReview();
		r.setPatient(patient);
		for (MedReviewItem i : items) {
			r.addItem(i);
		}
		return r;
	}

	@Before
	public void setUp() {
		service = new MedReviewServiceImpl() {

			@Override
			protected User currentUser() {
				return user;
			}

			@Override
			protected Date now() {
				return now;
			}
		};
		service.setDao(new MedReviewDao() {

			@Override
			public MedReview save(MedReview review) {
				saves++;
				return review;
			}
		});
	}

	private void expectInvalid(MedReview r, String fragment) {
		try {
			service.saveReview(r);
			fail("expected ValidationException containing: " + fragment);
		}
		catch (ValidationException e) {
			assertTrue(e.getMessage(), e.getMessage().contains(fragment));
		}
		assertEquals(0, saves);
	}

	@Test
	public void save_stampsUserAndServerTime_normalisesCodes() {
		MedReview r = review(line(drugOrder(1, patient), " taking differently "), outside(" Ashwagandha churna ", "taking"));
		r.getItems().get(0).setDoseText("1 tablet once a day");
		r.getItems().get(1).setSource("carer");
		r.getItems().get(1).setPrescriber("AYUSH practitioner");
		r.setDateReviewed(new Date(0)); // client value is ignored
		r.setNote("  ");
		MedReview saved = service.saveReview(r);
		assertSame(user, saved.getReviewedBy());
		assertEquals(now, saved.getDateReviewed());
		assertNull(saved.getNote());
		assertEquals("TAKING_DIFFERENTLY", saved.getItems().get(0).getStatus());
		assertEquals("Ashwagandha churna", saved.getItems().get(1).getMedicineName());
		assertEquals("CARER", saved.getItems().get(1).getSource());
		assertTrue(saved.getItems().get(1).isOutside());
		assertSame(saved, saved.getItems().get(1).getReview());
		assertEquals(1, saves);
	}

	@Test
	public void save_emptyListIsAReview() {
		assertEquals(0, service.saveReview(review()).getItems().size());
		assertEquals(1, saves);
	}

	@Test
	public void save_statusRequiredAndKnown() {
		expectInvalid(review(outside("Paracetamol", null)), "items[1].status is required");
		expectInvalid(review(outside("Paracetamol", "sometimes")), "items[1].status must be one of");
	}

	@Test
	public void save_sourceKnown() {
		MedReviewItem i = outside("Paracetamol", "TAKING");
		i.setSource("neighbour");
		expectInvalid(review(i), "items[1].source must be one of");
	}

	@Test
	public void save_outsideNeedsAName() {
		expectInvalid(review(outside(" ", "TAKING")), "needs an order, or for an outside medicine");
		MedReviewItem d = outside(null, "TAKING");
		d.setDrug(new Drug(5));
		service.saveReview(review(d));
		MedReviewItem c = outside(null, "UNKNOWN");
		c.setConcept(new Concept(6));
		service.saveReview(review(c));
		assertEquals(2, saves);
	}

	@Test
	public void save_orderLineRules() {
		MedReviewItem mixed = line(drugOrder(1, patient), "TAKING");
		mixed.setMedicineName("x");
		expectInvalid(review(mixed), "an order line takes no drug");
		expectInvalid(review(line(drugOrder(1, patient(8)), "TAKING")), "order belongs to another patient");
		DrugOrder voided = drugOrder(2, patient);
		voided.setVoided(true);
		expectInvalid(review(line(voided, "TAKING")), "order is voided");
		TestOrder lab = new TestOrder();
		lab.setOrderId(3);
		lab.setPatient(patient);
		lab.setVoided(false);
		expectInvalid(review(line(lab, "TAKING")), "not a drug order");
		DrugOrder same = drugOrder(4, patient);
		expectInvalid(review(line(same, "TAKING"), line(same, "NOT_TAKING")), "items[2].order appears twice");
	}

	@Test
	public void drugOrderByOrderType_forProxies() {
		Order o = new Order(9);
		OrderType t = new OrderType();
		t.setJavaClassName(DrugOrder.class.getName());
		o.setOrderType(t);
		assertTrue(MedReviewServiceImpl.isDrugOrderType(o));
	}

	@Test
	public void save_visitAndEncounterMustBeThePatients() {
		MedReview r = review();
		Visit v = new Visit(1);
		v.setPatient(patient(8));
		v.setVoided(false);
		r.setVisit(v);
		expectInvalid(r, "visit belongs to another patient");

		MedReview r2 = review();
		Visit mine = new Visit(2);
		mine.setPatient(patient);
		mine.setVoided(false);
		Visit other = new Visit(3);
		other.setPatient(patient);
		other.setVoided(false);
		Encounter e = new Encounter(4);
		e.setPatient(patient);
		e.setVisit(other);
		e.setVoided(false);
		r2.setVisit(mine);
		r2.setEncounter(e);
		expectInvalid(r2, "encounter is not part of this visit");
	}

	@Test
	public void save_lengthsAndRequiredPatient() {
		StringBuilder b = new StringBuilder();
		for (int i = 0; i < 256; i++) {
			b.append('x');
		}
		MedReviewItem i = outside("Paracetamol", "TAKING");
		i.setDoseText(b.toString());
		expectInvalid(review(i), "items[1].doseText is longer than 255");
		MedReview r = new MedReview();
		expectInvalid(r, "patient is required");
	}

	@Test
	public void save_existingReviewIsNotEdited() {
		MedReview r = review();
		r.setId(5);
		expectInvalid(r, "not edited");
	}

	@Test(expected = APIAuthenticationException.class)
	public void save_needsLogin() {
		user = null;
		service.saveReview(review());
	}

	@Test
	public void void_cascadesToLinesAndIsIdempotent() {
		MedReview r = review(outside("Paracetamol", "TAKING"), outside("ORS", "NOT_TAKING"));
		service.voidReview(r, " entered in error ");
		assertTrue(r.getVoided());
		assertEquals("entered in error", r.getVoidReason());
		assertSame(user, r.getVoidedBy());
		for (MedReviewItem i : r.getItems()) {
			assertTrue(i.getVoided());
			assertEquals(now, i.getDateVoided());
		}
		service.voidReview(r, "again");
		assertEquals("entered in error", r.getVoidReason());
		assertEquals(1, saves);
	}
}
