/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.sql.SQLIntegrityConstraintViolationException;
import java.util.Set;

import org.hibernate.exception.ConstraintViolationException;
import org.junit.Before;
import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.EncounterType;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.Consult;
import org.openmrs.module.agenticmrsepisodes.ConsultEvent;
import org.openmrs.module.agenticmrsepisodes.api.ConsultService;
import org.openmrs.module.agenticmrsepisodes.api.db.ConsultDao;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.util.RoleConstants;

/**
 * TASK-0072 / ADR 0017: request (colleague / service), duplicate-safe re-POST (ADR 0014), every transition (accept,
 * decline, answer, close, withdraw) with its requester-only / assignee-only rule, service membership, the consult-note
 * checks, idempotent repeats, the consultant search, the services list, the lists and the read privilege.
 */
public class ConsultServiceImplTest {

	static final String VISIT_NOTE = "d7151f82-c1f3-4152-a605-2f9ea7414a79";

	static final String SET_UUID = "a9e1c072-0000-4000-8000-000000000001";

	static final String ATTR_UUID = "a9e1c072-0000-4000-8000-000000000002";

	/** Client-minted consult uuids (ADR 0014): real UUIDs (SEC-1504 b). */
	static final String U1 = "5b1f0c2e-7d2a-4c1b-9e3f-0000000000c1";

	static final String U2 = "5b1f0c2e-7d2a-4c1b-9e3f-0000000000c2";

	static final String U3 = "5b1f0c2e-7d2a-4c1b-9e3f-0000000000c3";

	private final Date requestedAt = new Date(1_800_000_000_000L);

	private Date now = requestedAt;

	private final Map<String, Object> registry = new HashMap<String, Object>();

	private final List<User> users = new ArrayList<User>();

	private final List<Provider> providers = new ArrayList<Provider>();

	private final Map<Integer, Set<String>> userPrivileges = new HashMap<Integer, Set<String>>();

	private final Map<Provider, List<String>> memberships = new HashMap<Provider, List<String>>();

	private final List<Consult> rows = new ArrayList<Consult>();

	private final List<ConsultEvent> events = new ArrayList<ConsultEvent>();

	private final List<Role> roles = new ArrayList<Role>();

	private final Map<String, String> gps = new HashMap<String, String>();

	private Set<String> privileges;

	private User current;

	private final Patient patient = new Patient(7);

	private final Patient otherPatient = new Patient(8);

	private final Visit visit = new Visit(9);

	private final Visit otherVisit = new Visit(10);

	private final Concept serviceSet = new Concept(500);

	private final Concept medicine = new Concept(501);

	private final Concept pharmacy = new Concept(502);

	private final Concept retiredService = new Concept(503);

	private final Concept notInSet = new Concept(504);

	private User doctor;

	private User doctor2;

	private User pharmacist;

	private User pharmacist2;

	private User nurse;

	private Provider doctorP;

	private Provider doctor2P;

	private Provider pharmacistP;

	private Provider pharmacist2P;

	private Provider nurseP;

	private ConsultServiceImpl service;

	private int encounterIds = 900;

	/** Simulates two parallel transactions: the duplicate-note read does not see the other's uncommitted link. */
	private boolean parallelSnapshot;

	static final Set<String> BOTH = new HashSet<String>(
	        Arrays.asList(ConsultService.PRIV_REQUEST, ConsultService.PRIV_RESPOND));

	static final Set<String> RESPOND = new HashSet<String>(Arrays.asList(ConsultService.PRIV_RESPOND));

	static final Set<String> NONE = new HashSet<String>();

	private User user(int id, String given, String family, Set<String> privs) {
		Person person = new Person(100 + id);
		person.setUuid("person-" + id);
		person.addName(new PersonName(given, null, family));
		User u = new User(id);
		u.setUuid("user-" + id);
		u.setPerson(person);
		users.add(u);
		userPrivileges.put(id, privs);
		return u;
	}

	private Provider provider(int id, User u) {
		Provider p = new Provider(id);
		p.setUuid("prov-" + id);
		p.setPerson(u.getPerson());
		p.setIdentifier("P" + id);
		p.setRetired(false);
		providers.add(p);
		registry.put(p.getUuid(), p);
		return p;
	}

	private Concept concept(Concept c, String uuid) {
		c.setUuid(uuid);
		c.setRetired(false);
		registry.put(uuid, c);
		return c;
	}

	private void as(User u) {
		current = u;
		privileges = new HashSet<String>(userPrivileges.get(u.getUserId()));
	}

	@Before
	public void setUp() {
		patient.setUuid("pat-uuid");
		patient.setVoided(false);
		otherPatient.setUuid("other-pat");
		otherPatient.setVoided(false);
		visit.setUuid("visit-uuid");
		visit.setPatient(patient);
		visit.setVoided(false);
		otherVisit.setUuid("other-visit");
		otherVisit.setPatient(otherPatient);
		otherVisit.setVoided(false);
		for (Object o : new Object[] { patient, otherPatient, visit, otherVisit }) {
			registry.put(o instanceof Patient ? ((Patient) o).getUuid() : ((Visit) o).getUuid(), o);
		}
		concept(serviceSet, SET_UUID);
		concept(medicine, "svc-medicine");
		concept(pharmacy, "svc-pharmacy");
		concept(retiredService, "svc-retired").setRetired(true);
		concept(notInSet, "svc-other");
		serviceSet.addSetMember(medicine);
		serviceSet.addSetMember(pharmacy);
		serviceSet.addSetMember(retiredService);

		doctor = user(1, "Ada", "Okafor", BOTH);
		doctor2 = user(2, "Ben", "Okonkwo", BOTH);
		pharmacist = user(3, "Pia", "Okoro", RESPOND);
		pharmacist2 = user(4, "Raj", "Pharma", RESPOND);
		nurse = user(5, "Nia", "Okeke", NONE);
		doctorP = provider(11, doctor);
		doctor2P = provider(12, doctor2);
		pharmacistP = provider(13, pharmacist);
		pharmacist2P = provider(14, pharmacist2);
		nurseP = provider(15, nurse);
		memberships.put(pharmacistP, Arrays.asList("svc-pharmacy"));
		memberships.put(pharmacist2P, Arrays.asList("svc-pharmacy"));
		memberships.put(doctor2P, Arrays.asList("svc-medicine"));
		memberships.put(doctorP, Arrays.asList("svc-medicine")); // the requester is also a member: never their own

		gps.put(ConsultService.GP_SERVICE_SET, SET_UUID);
		gps.put(ConsultService.GP_SERVICE_ATTRIBUTE, ATTR_UUID);
		gps.put(ConsultService.GP_NOTE_TYPES, VISIT_NOTE + ", other-note-type");
		as(doctor);

		service = new ConsultServiceImpl() {

			@Override
			protected User currentUser() {
				return current;
			}

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}

			@Override
			protected boolean userHasPrivilege(User user, String privilege) {
				Set<String> p = userPrivileges.get(user.getUserId());
				return p != null && p.contains(privilege);
			}

			@Override
			protected boolean roleHasPrivilege(Role role, String privilege) {
				return role.getDescription() != null && role.getDescription().contains(privilege);
			}

			@Override
			protected String globalProperty(String name) {
				return gps.get(name);
			}
		};
		service.setDao(new ConsultDao() {

			@Override
			public Consult getByUuid(String uuid) {
				for (Consult c : rows) {
					if (uuid.equals(c.getUuid())) {
						return c;
					}
				}
				return null;
			}

			@Override
			public Consult lock(Consult c) {
				return c;
			}

			@Override
			public Consult save(Consult c) {
				if (!rows.contains(c)) {
					c.setId(rows.size() + 1);
					rows.add(c);
				}
				return c;
			}

			/** As the DB: the unique index agenticmrs_consult_response_encounter_uq refuses a second link. */
			@Override
			public Consult saveAndFlush(Consult c) {
				if (c.getResponseEncounter() != null) {
					for (Consult o : rows) {
						if (o != c && o.getResponseEncounter() == c.getResponseEncounter()) {
							throw new ConstraintViolationException("could not execute statement",
							        new SQLIntegrityConstraintViolationException("Duplicate entry '"
							                + c.getResponseEncounter().getEncounterId() + "' for key '"
							                + ConsultDao.RESPONSE_UNIQUE + "'", "23000", 1062),
							        null);
						}
					}
				}
				return save(c);
			}

			@Override
			public ConsultEvent saveEvent(ConsultEvent e) {
				events.add(e);
				return e;
			}

			@Override
			public List<ConsultEvent> getEvents(Consult c) {
				List<ConsultEvent> out = new ArrayList<ConsultEvent>();
				for (ConsultEvent e : events) {
					if (e.getConsult() == c) {
						out.add(e);
					}
				}
				return out;
			}

			@Override
			public Consult getByResponseEncounter(Encounter e) {
				if (parallelSnapshot) {
					return null; // a parallel transaction's link is not committed yet: the unlocked read misses it
				}
				for (Consult c : rows) {
					if (c.getResponseEncounter() == e) {
						return c;
					}
				}
				return null;
			}

			@Override
			public List<String> getServiceMemberships(Collection<Provider> ps, String attributeTypeUuid) {
				assertEquals(ATTR_UUID, attributeTypeUuid);
				List<String> out = new ArrayList<String>();
				for (Provider p : ps) {
					List<String> m = memberships.get(p);
					if (m != null) {
						out.addAll(m);
					}
				}
				return out;
			}

			/** The HQL semantics of ConsultDao.listHql (checked separately in ConsultDaoHqlTest). */
			@Override
			public List<Consult> list(Party party, User me, Collection<Provider> mine, Collection<String> svc, Object pat,
			        Collection<String> statuses, int start, int limit) {
				if (party == Party.ASSIGNEE) {
					assertTrue("the caller checks mine / services", !mine.isEmpty() || !svc.isEmpty());
				}
				List<Consult> out = new ArrayList<Consult>();
				for (Consult c : rows) {
					boolean match;
					if (party == Party.ASSIGNEE) {
						match = c.getRequestedBy() != me && (mine.contains(c.getAssignee()) || (c.getAssignee() == null
						        && c.getServiceConcept() != null && svc.contains(c.getServiceConcept().getUuid())));
					} else if (party == Party.REQUESTER) {
						match = c.getRequestedBy() == me;
					} else {
						match = c.getPatient() == pat;
					}
					match = match && !Boolean.TRUE.equals(c.getPatient().getVoided()); // HQL: pt.voided = false
					if (match && (statuses == null || statuses.isEmpty() || statuses.contains(c.getStatus()))) {
						out.add(c);
					}
				}
				return out;
			}

			@Override
			public long count(Party party, User me, Collection<Provider> mine, Collection<String> svc, Object pat,
			        Collection<String> statuses) {
				return list(party, me, mine, svc, pat, statuses, 0, 0).size();
			}
		});
		service.setLookups(new PendingOrderDao() {

			@Override
			public <T> T find(Class<T> type, String uuid) {
				Object o = uuid == null ? null : registry.get(uuid);
				return type.isInstance(o) ? type.cast(o) : null;
			}

			@Override
			public List<Provider> getProvidersOf(Person person) {
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					if (p.getPerson() == person && !p.getRetired()) {
						out.add(p);
					}
				}
				return out;
			}

			@Override
			public List<User> getUsersOf(Person person) {
				List<User> out = new ArrayList<User>();
				for (User u : users) {
					if (u.getPerson() == person) {
						out.add(u);
					}
				}
				return out;
			}

			@Override
			public List<Role> getAllRoles() {
				return roles;
			}

			@Override
			public List<Provider> searchCosignerCandidates(String prefix, boolean byFamily, Collection<String> roleA,
			        Collection<String> roleB, int max) {
				assertNull("consultants need one privilege only", roleB);
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					PersonName n = p.getPerson().getPersonName();
					String v = (byFamily ? n.getFamilyName() : n.getGivenName()).toLowerCase();
					if (v.startsWith(prefix)) {
						out.add(p);
					}
				}
				Collections.sort(out, (a, b) -> a.getPerson().getPersonName().getFamilyName()
				        .compareTo(b.getPerson().getPersonName().getFamilyName()));
				return out;
			}
		});
		Role responder = new Role("Organizational: Doctor");
		responder.setDescription(ConsultService.PRIV_RESPOND);
		roles.add(responder);
	}

	// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────

	interface Call {

		void run();
	}

	static void expect400(Call c) {
		try {
			c.run();
			fail("expected 400");
		}
		catch (ValidationException expected) {
			// ok
		}
	}

	static String expect400Message(Call c) {
		try {
			c.run();
		}
		catch (ValidationException expected) {
			return expected.getMessage();
		}
		fail("expected 400");
		return null;
	}

	static void expect403(Call c) {
		try {
			c.run();
			fail("expected 403");
		}
		catch (APIAuthenticationException expected) {
			// ok
		}
	}

	private Consult toColleague(String uuid) {
		return service.request(uuid, "pat-uuid", "visit-uuid", null, pharmacistP.getUuid(), "Interaction check?", "urgent",
		    "on warfarin");
	}

	private Consult toService(String uuid, String serviceUuid) {
		return service.request(uuid, "pat-uuid", "visit-uuid", serviceUuid, null, "Please review", null, null);
	}

	/** A note encounter of {@code p}, written by {@code author} (creator + encounter provider) at {@code created}. */
	private Encounter note(Patient p, User author, Provider authorP, Date created, String typeUuid) {
		Encounter e = new Encounter(encounterIds++);
		e.setUuid("enc-" + e.getEncounterId());
		e.setPatient(p);
		EncounterType t = new EncounterType();
		t.setUuid(typeUuid);
		e.setEncounterType(t);
		e.setCreator(author);
		e.setDateCreated(created);
		e.setVoided(false);
		if (authorP != null) {
			EncounterProvider ep = new EncounterProvider(); // not Encounter.addProvider: that needs a Context user
			ep.setEncounter(e);
			ep.setEncounterRole(new EncounterRole(1));
			ep.setProvider(authorP);
			ep.setVoided(false);
			e.setEncounterProviders(new HashSet<EncounterProvider>(Collections.singletonList(ep)));
		}
		registry.put(e.getUuid(), e);
		return e;
	}

	private Date later(int minutes) {
		return new Date(requestedAt.getTime() + minutes * 60_000L);
	}

	private List<String> actions(Consult c) {
		List<String> out = new ArrayList<String>();
		for (ConsultEvent e : service.getEvents(c)) {
			out.add(e.getAction());
		}
		return out;
	}

	// ── request ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void request_toColleague_isAssignedToThem() {
		Consult c = toColleague(U1);
		assertEquals(U1, c.getUuid());
		assertEquals(Consult.REQUESTED, c.getStatus());
		assertSame(patient, c.getPatient());
		assertSame(visit, c.getVisit());
		assertSame(doctor, c.getRequestedBy());
		assertSame(doctorP, c.getRequesterProvider());
		assertSame(pharmacistP, c.getConsultant());
		assertSame(pharmacistP, c.getAssignee());
		assertNull(c.getServiceConcept());
		assertEquals("Interaction check?", c.getQuestion());
		assertEquals(Consult.URGENT, c.getUrgency());
		assertEquals("on warfarin", c.getContextNote());
		assertEquals(requestedAt, c.getDateRequested());
		assertEquals(Arrays.asList(Consult.REQUESTED), actions(c));
		assertSame(doctorP, events.get(0).getProvider());
	}

	@Test
	public void request_toService_waitsUnassigned_routineByDefault() {
		Consult c = toService(null, "svc-pharmacy");
		assertSame(pharmacy, c.getServiceConcept());
		assertNull(c.getAssignee());
		assertNull(c.getConsultant());
		assertEquals(Consult.ROUTINE, c.getUrgency());
	}

	@Test
	public void request_duplicateSafe_sameUserSamePatient_returnsSameRow() {
		Consult first = toColleague(U1);
		Consult again = toColleague(U1);
		assertSame(first, again);
		assertEquals(1, rows.size());
		assertEquals(1, events.size());
		// the same uuid by anyone else, or for another patient = 400
		as(doctor2);
		expect400(() -> toColleague(U1));
		as(doctor);
		expect400(() -> service.request(U1, "other-pat", null, null, pharmacistP.getUuid(), "q", null, null));
		assertEquals(1, rows.size());
	}

	@Test
	public void request_validation() {
		String p = pharmacistP.getUuid();
		expect400(() -> service.request(null, null, null, null, p, "q", null, null));
		expect400(() -> service.request(null, "pat-uuid", null, null, p, "  ", null, null));
		expect400(() -> service.request(null, "pat-uuid", null, null, p, new String(new char[2049]).replace('\0', 'x'),
		    null, null));
		expect400(() -> service.request(null, "pat-uuid", null, null, p, "q", null,
		    new String(new char[2049]).replace('\0', 'x')));
		expect400(() -> service.request(null, "pat-uuid", null, null, p, "q", "asap", null));
		expect400(() -> service.request(null, "nobody", null, null, p, "q", null, null));
		expect400(() -> service.request(null, "pat-uuid", "nowhere", null, p, "q", null, null));
		assertTrue(expect400Message(() -> service.request(null, "pat-uuid", "other-visit", null, p, "q", null, null))
		        .contains("not this patient's"));
		// exactly one target
		expect400(() -> service.request(null, "pat-uuid", null, null, null, "q", null, null));
		expect400(() -> service.request(null, "pat-uuid", null, "svc-pharmacy", p, "q", null, null));
		// services: members of the configured set only, retired members excluded
		expect400(() -> service.request(null, "pat-uuid", null, "svc-other", null, "q", null, null));
		expect400(() -> service.request(null, "pat-uuid", null, "svc-retired", null, "q", null, null));
		// consultant: known, eligible (Respond To Consults), never yourself
		expect400(() -> service.request(null, "pat-uuid", null, null, "prov-404", "q", null, null));
		assertTrue(expect400Message(() -> service.request(null, "pat-uuid", null, null, nurseP.getUuid(), "q", null, null))
		        .contains(ConsultService.PRIV_RESPOND));
		assertTrue(expect400Message(() -> service.request(null, "pat-uuid", null, null, doctorP.getUuid(), "q", null, null))
		        .contains("yourself"));
		assertTrue(rows.isEmpty());
		assertTrue(events.isEmpty());
	}

	@Test
	public void request_noServicesConfigured_serviceConsultRefused() {
		gps.remove(ConsultService.GP_SERVICE_SET);
		assertTrue(expect400Message(() -> toService(null, "svc-pharmacy")).contains("no consult services"));
		assertNotNull(toColleague(null)); // colleague consults still work
	}

	@Test
	public void request_privilegeAndProvider() {
		as(pharmacist); // Respond only
		expect403(() -> toColleague(null));
		as(doctor);
		providers.remove(doctorP);
		expect403(() -> toColleague(null));
		assertTrue(rows.isEmpty());
	}

	@Test
	public void request_retiredConsultant_isNotEligible() {
		pharmacistP.setRetired(true);
		expect400(() -> toColleague(null));
	}

	// ── accept / decline ──────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void accept_byNamedConsultant_idempotent() {
		Consult c = toColleague(U1);
		as(pharmacist);
		now = later(5);
		service.accept(c);
		assertEquals(Consult.ACCEPTED, c.getStatus());
		assertSame(pharmacist, c.getAcceptedBy());
		assertEquals(later(5), c.getDateAccepted());
		assertSame(pharmacistP, c.getAssignee());
		service.accept(c);
		assertEquals(Arrays.asList(Consult.REQUESTED, Consult.ACCEPTED), actions(c));
	}

	@Test
	public void accept_assigneeOnly() {
		Consult c = toColleague(U1);
		as(pharmacist2); // a pharmacist, but this consult is named to someone else
		expect403(() -> service.accept(c));
		as(doctor2);
		expect403(() -> service.accept(c));
		as(doctor); // the requester (holds Respond too) never responds to their own consult
		expect403(() -> service.accept(c));
		as(nurse);
		expect403(() -> service.accept(c));
		as(pharmacist);
		privileges.remove(ConsultService.PRIV_RESPOND);
		expect403(() -> service.accept(c));
		assertEquals(Consult.REQUESTED, c.getStatus());
	}

	@Test
	public void accept_serviceConsult_firstMemberTakesIt() {
		Consult c = toService(U1, "svc-pharmacy");
		as(doctor2); // a medicine member, not pharmacy
		expect403(() -> service.accept(c));
		as(pharmacist2);
		service.accept(c);
		assertSame(pharmacist2P, c.getAssignee());
		as(pharmacist); // another pharmacy member: already taken
		assertTrue(expect400Message(() -> service.accept(c)).contains("already accepted by Raj Pharma"));
		expect400(() -> service.decline(c, "busy"));
	}

	@Test
	public void request_byServiceMember_neverTheirOwnInboxOrAction() {
		Consult c = toService(U1, "svc-medicine"); // the doctor is a medicine member
		expect403(() -> service.accept(c));
		assertTrue(service.getForMeAsAssignee(null, 0, 0).isEmpty());
		as(doctor2);
		assertEquals(Arrays.asList(c), service.getForMeAsAssignee(null, 0, 0));
		service.accept(c);
		assertSame(doctor2P, c.getAssignee());
	}

	@Test
	public void decline_needsReason_assigneeOnly_idempotent() {
		Consult c = toColleague(U1);
		as(pharmacist);
		expect400(() -> service.decline(c, " "));
		as(pharmacist2);
		expect403(() -> service.decline(c, "not mine"));
		as(pharmacist);
		now = later(3);
		service.decline(c, "Not a pharmacy question");
		assertEquals(Consult.DECLINED, c.getStatus());
		assertEquals("Not a pharmacy question", c.getDeclineReason());
		assertEquals(later(3), c.getDateClosed());
		assertSame(pharmacist, c.getClosedBy());
		service.decline(c, "again");
		assertEquals("Not a pharmacy question", c.getDeclineReason());
		assertEquals(Arrays.asList(Consult.REQUESTED, Consult.DECLINED), actions(c));
		assertEquals("Not a pharmacy question", events.get(1).getDetail());
		// a declined consult takes no more transitions
		expect400(() -> service.accept(c));
		expect400(() -> service.answer(c, "enc-x", false));
		as(doctor);
		expect400(() -> service.withdraw(c, null));
		expect400(() -> service.close(c));
	}

	@Test
	public void decline_unassignedServiceConsult_recordsWhoDeclined() {
		Consult c = toService(U1, "svc-pharmacy");
		as(pharmacist);
		service.decline(c, "Ask the ward pharmacist");
		assertSame(pharmacistP, c.getAssignee());
		assertEquals(Consult.DECLINED, c.getStatus());
	}

	@Test
	public void decline_afterAccept_isAllowed() {
		Consult c = toColleague(U1);
		as(pharmacist);
		service.accept(c);
		service.decline(c, "on leave");
		assertEquals(Consult.DECLINED, c.getStatus());
	}

	// ── answer ────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void answer_fromRequested_acceptsThenAnswers() {
		Consult c = toColleague(U1);
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(10), VISIT_NOTE);
		now = later(11);
		service.answer(c, e.getUuid(), false);
		assertEquals(Consult.ANSWERED, c.getStatus());
		assertSame(e, c.getResponseEncounter());
		assertSame(pharmacist, c.getAnsweredBy());
		assertSame(pharmacist, c.getAcceptedBy());
		assertEquals(later(11), c.getDateAnswered());
		assertEquals(Arrays.asList(Consult.REQUESTED, Consult.ACCEPTED, Consult.ANSWERED), actions(c));
		assertEquals(e.getUuid(), events.get(2).getDetail());
		// a retry with the same note = unchanged; another note = 400
		service.answer(c, e.getUuid(), false);
		assertEquals(3, events.size());
		Encounter e2 = note(patient, pharmacist, pharmacistP, later(12), VISIT_NOTE);
		assertTrue(expect400Message(() -> service.answer(c, e2.getUuid(), false)).contains("another note"));
		expect400(() -> service.answer(c, null, false));
	}

	@Test
	public void answer_withClose_closesInOneStep_andRetryCloses() {
		Consult c = toService(U1, "svc-pharmacy");
		as(pharmacist);
		service.accept(c);
		Encounter e = note(patient, pharmacist, null, later(1), VISIT_NOTE); // creator only, no encounter provider
		service.answer(c, e.getUuid(), true);
		assertEquals(Consult.CLOSED, c.getStatus());
		assertSame(pharmacist, c.getClosedBy());
		assertEquals(Arrays.asList(Consult.REQUESTED, Consult.ACCEPTED, Consult.ANSWERED, Consult.CLOSED), actions(c));
		service.answer(c, e.getUuid(), true); // closed + same note = unchanged
		assertEquals(4, events.size());

		as(doctor);
		Consult c2 = toColleague(U2);
		as(pharmacist);
		Encounter e2 = note(patient, pharmacist, pharmacistP, later(2), VISIT_NOTE);
		service.answer(c2, e2.getUuid(), false);
		service.answer(c2, e2.getUuid(), true); // the retry asks to close: it closes
		assertEquals(Consult.CLOSED, c2.getStatus());
	}

	@Test
	public void answer_noteChecks() {
		Consult c = toColleague(U1);
		as(pharmacist);
		expect400(() -> service.answer(c, "enc-unknown", false));
		Encounter other = note(otherPatient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		assertTrue(expect400Message(() -> service.answer(c, other.getUuid(), false)).contains("another patient"));
		Encounter notMine = note(patient, doctor2, doctor2P, later(1), VISIT_NOTE);
		assertTrue(expect400Message(() -> service.answer(c, notMine.getUuid(), false)).contains("one you wrote"));
		Encounter old = note(patient, pharmacist, pharmacistP, new Date(requestedAt.getTime() - 1000), VISIT_NOTE);
		assertTrue(expect400Message(() -> service.answer(c, old.getUuid(), false)).contains("after the consult"));
		Encounter vitals = note(patient, pharmacist, pharmacistP, later(1), "vitals-type");
		assertTrue(expect400Message(() -> service.answer(c, vitals.getUuid(), false)).contains("consult note type"));
		Encounter voided = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		voided.setVoided(true);
		expect400(() -> service.answer(c, voided.getUuid(), false));
		assertEquals(Consult.REQUESTED, c.getStatus());
		assertEquals(1, events.size());
		// any type when the GP is empty
		gps.put(ConsultService.GP_NOTE_TYPES, "");
		service.answer(c, vitals.getUuid(), false);
		assertEquals(Consult.ANSWERED, c.getStatus());
	}

	@Test
	public void answer_oneNoteAnswersOneConsult() {
		Consult c1 = toColleague(U1);
		Consult c2 = toColleague(U2);
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		service.answer(c1, e.getUuid(), false);
		assertTrue(expect400Message(() -> service.answer(c2, e.getUuid(), false)).contains("another consult"));
	}

	@Test
	public void answer_assigneeOnly() {
		Consult c = toColleague(U1);
		as(pharmacist2);
		Encounter e = note(patient, pharmacist2, pharmacist2P, later(1), VISIT_NOTE);
		expect403(() -> service.answer(c, e.getUuid(), false));
		as(doctor);
		Encounter mine = note(patient, doctor, doctorP, later(1), VISIT_NOTE);
		expect403(() -> service.answer(c, mine.getUuid(), false));
		assertEquals(Consult.REQUESTED, c.getStatus());
	}

	@Test
	public void answer_afterWithdraw_refused() {
		Consult c = toColleague(U1);
		service.withdraw(c, "resolved");
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		expect400(() -> service.answer(c, e.getUuid(), false));
	}

	// ── close / withdraw ──────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void close_byRequesterOrAssignee_onlyWhenAnswered() {
		Consult c = toColleague(U1);
		assertTrue(expect400Message(() -> service.close(c)).contains("withdraw"));
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		service.answer(c, e.getUuid(), false);
		as(doctor2);
		expect403(() -> service.close(c));
		as(nurse);
		expect403(() -> service.close(c));
		as(doctor);
		now = later(30);
		service.close(c);
		assertEquals(Consult.CLOSED, c.getStatus());
		assertSame(doctor, c.getClosedBy());
		assertSame(doctorP, events.get(events.size() - 1).getProvider());
		service.close(c);
		assertEquals(Consult.CLOSED, events.get(events.size() - 1).getAction());
		assertEquals(4, events.size()); // REQUESTED, ACCEPTED, ANSWERED, CLOSED; the repeat wrote nothing
	}

	@Test
	public void close_byAssignee() {
		Consult c = toColleague(U1);
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		service.answer(c, e.getUuid(), false);
		service.close(c);
		assertEquals(Consult.CLOSED, c.getStatus());
		assertSame(pharmacist, c.getClosedBy());
	}

	@Test
	public void withdraw_requesterOnly_whileOpen_idempotent() {
		Consult c = toColleague(U1);
		as(pharmacist);
		expect403(() -> service.withdraw(c, "x"));
		as(doctor2);
		expect403(() -> service.withdraw(c, "x"));
		as(doctor);
		expect400(() -> service.withdraw(c, new String(new char[1025]).replace('\0', 'x')));
		service.withdraw(c, "Patient discharged");
		assertEquals(Consult.WITHDRAWN, c.getStatus());
		assertSame(doctor, c.getClosedBy());
		service.withdraw(c, null);
		assertEquals(Arrays.asList(Consult.REQUESTED, Consult.WITHDRAWN), actions(c));
		assertEquals("Patient discharged", events.get(1).getDetail());
		as(pharmacist);
		expect400(() -> service.accept(c));
	}

	@Test
	public void withdraw_afterAccept_ok_afterAnswer_refused() {
		Consult c = toColleague(U1);
		as(pharmacist);
		service.accept(c);
		as(doctor);
		service.withdraw(c, null);
		assertEquals(Consult.WITHDRAWN, c.getStatus());
		Consult c2 = toColleague(U2);
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		service.answer(c2, e.getUuid(), false);
		as(doctor);
		expect400(() -> service.withdraw(c2, null));
	}

	// ── allowed actions ───────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void allowedActions_perPartyAndStatus() {
		Consult c = toService(U1, "svc-pharmacy");
		assertEquals(Arrays.asList(ConsultServiceImpl.ACTION_WITHDRAW), service.allowedActions(c));
		as(pharmacist);
		assertEquals(Arrays.asList(ConsultServiceImpl.ACTION_ACCEPT, ConsultServiceImpl.ACTION_DECLINE,
		    ConsultServiceImpl.ACTION_ANSWER), service.allowedActions(c));
		as(doctor2);
		assertTrue(service.allowedActions(c).isEmpty());
		as(pharmacist);
		service.accept(c);
		assertEquals(Arrays.asList(ConsultServiceImpl.ACTION_DECLINE, ConsultServiceImpl.ACTION_ANSWER),
		    service.allowedActions(c));
		as(pharmacist2);
		assertTrue(service.allowedActions(c).isEmpty());
		as(pharmacist);
		service.answer(c, note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE).getUuid(), false);
		assertEquals(Arrays.asList(ConsultServiceImpl.ACTION_CLOSE), service.allowedActions(c));
		as(doctor);
		assertEquals(Arrays.asList(ConsultServiceImpl.ACTION_CLOSE), service.allowedActions(c));
		service.close(c);
		assertTrue(service.allowedActions(c).isEmpty());
	}

	// ── lists / reads ─────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void lists_assigneeRequesterPatient() {
		Consult direct = toColleague(U1);
		Consult svc = toService(U2, "svc-pharmacy");
		Consult med = toService(U3, "svc-medicine");
		as(pharmacist);
		assertEquals(Arrays.asList(direct, svc), service.getForMeAsAssignee(null, 0, 0));
		assertEquals(2L, service.countForMeAsAssignee(null));
		as(pharmacist2);
		assertEquals(Arrays.asList(svc), service.getForMeAsAssignee(Arrays.asList("requested"), 0, 0));
		service.accept(svc);
		as(pharmacist); // taken by a colleague: gone from the pharmacist's inbox
		assertEquals(Arrays.asList(direct), service.getForMeAsAssignee(null, 0, 0));
		as(doctor2);
		assertEquals(Arrays.asList(med), service.getForMeAsAssignee(null, 0, 0));
		assertTrue(service.getForMeAsRequester(null, 0, 0).isEmpty());
		as(doctor);
		assertEquals(Arrays.asList(direct, svc, med), service.getForMeAsRequester(null, 0, 0));
		assertEquals(Arrays.asList(svc), service.getForMeAsRequester(Arrays.asList("ACCEPTED"), 0, 0));
		assertEquals(3L, service.countForPatient(patient, null));
		assertTrue(service.getForPatient(otherPatient, null, 0, 0).isEmpty());
		assertTrue(service.getForPatient(null, null, 0, 0).isEmpty());
		expect400(() -> service.getForMeAsRequester(Arrays.asList("OPEN"), 0, 0));
	}

	@Test
	public void lists_noProvider_emptyInbox() {
		toColleague(U1);
		as(pharmacist);
		providers.remove(pharmacistP);
		assertTrue(service.getForMeAsAssignee(null, 0, 0).isEmpty());
		assertEquals(0L, service.countForMeAsAssignee(null));
	}

	@Test
	public void reads_needRequestOrRespond() {
		Consult c = toColleague(U1);
		as(nurse);
		expect403(() -> service.getByUuid(U1));
		expect403(() -> service.getEvents(c));
		expect403(() -> service.getForMeAsAssignee(null, 0, 0));
		expect403(() -> service.getForMeAsRequester(null, 0, 0));
		expect403(() -> service.getForPatient(patient, null, 0, 0));
		expect403(() -> service.getServices());
		expect403(() -> service.searchConsultants("ok", 0));
		expect403(() -> service.allowedActions(c));
		as(pharmacist);
		assertSame(c, service.getByUuid(" " + U1 + " "));
		assertNull(service.getByUuid(" "));
	}

	// ── pickers ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void searchConsultants_eligibleOnly_neverSelf() {
		// "ok": Okafor (me), Okeke (nurse, not eligible), Okonkwo, Okoro
		assertEquals(Arrays.asList(doctor2P, pharmacistP), service.searchConsultants("OK", 0));
		assertEquals(Arrays.asList(doctor2P), service.searchConsultants("ok", 1));
		assertEquals(Arrays.asList(pharmacistP), service.searchConsultants("pi", 0)); // given name
		expect400(() -> service.searchConsultants("o", 0));
		expect400(() -> service.searchConsultants("%_", 0));
		as(pharmacist);
		assertEquals(Arrays.asList(doctorP, doctor2P), service.searchConsultants("ok", 0));
		roles.clear(); // no role grants Respond: nobody
		assertTrue(service.searchConsultants("ok", 0).isEmpty());
		Role auth = new Role(RoleConstants.AUTHENTICATED); // granted to everyone: the role filter is dropped
		auth.setDescription(ConsultService.PRIV_RESPOND);
		roles.add(auth);
		assertEquals(Arrays.asList(doctorP, doctor2P), service.searchConsultants("ok", 0));
	}

	@Test
	public void services_configuredSetMembers_notRetired() {
		assertEquals(Arrays.asList(medicine, pharmacy), service.getServices());
		assertEquals(Arrays.asList("svc-medicine"), service.getMyServiceUuids());
		as(pharmacist);
		assertEquals(Arrays.asList("svc-pharmacy"), service.getMyServiceUuids());
		gps.put(ConsultService.GP_SERVICE_SET, "unknown-set");
		assertTrue(service.getServices().isEmpty());
		gps.remove(ConsultService.GP_SERVICE_ATTRIBUTE);
		assertTrue(service.getMyServiceUuids().isEmpty());
	}

	@Test
	public void eligibility_andRoleLabel() {
		assertTrue(service.isEligibleConsultant(pharmacistP));
		assertTrue(!service.isEligibleConsultant(nurseP));
		assertTrue(!service.isEligibleConsultant(null));
		Role r = new Role("Organizational: Pharmacist");
		pharmacist.addRole(r);
		assertEquals("Pharmacist", service.roleLabel(pharmacistP));
	}

	// ── 1.6.1 security fixes (SEC-1503, SEC-1504 a / b / d) ──────────────────────────────────────────────────

	@Test
	public void answer_colleaguesNote_withMeAddedAsProvider_is400() {
		Consult c = toColleague(U1);
		as(pharmacist);
		// SEC-1503: doctor2 created the note; the pharmacist's provider was added to it afterwards (Edit Encounters)
		Encounter colleagues = note(patient, doctor2, pharmacistP, later(1), VISIT_NOTE);
		assertTrue(expect400Message(() -> service.answer(c, colleagues.getUuid(), false)).contains("one you wrote"));
		assertEquals(Consult.REQUESTED, c.getStatus());
		assertEquals(1, events.size());
		// the creator counts even without an encounter provider of theirs
		Encounter mine = note(patient, pharmacist, doctor2P, later(2), VISIT_NOTE);
		service.answer(c, mine.getUuid(), false);
		assertSame(mine, c.getResponseEncounter());
	}

	@Test
	public void answer_parallel_twoConsultsOneNote_secondGets400() {
		Consult c1 = toColleague(U1);
		Consult c2 = toColleague(U2);
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		service.answer(c1, e.getUuid(), false);
		parallelSnapshot = true; // the second answer's check runs before the first commits, so it passes ...
		String msg = expect400Message(() -> service.answer(c2, e.getUuid(), false)); // ... and the unique index refuses it
		assertEquals(ConsultServiceImpl.NOTE_TAKEN, msg);
		assertSame(e, c1.getResponseEncounter()); // (c2's in-memory changes are rolled back with the transaction)
	}

	@Test
	public void answer_otherFlushErrors_areNotMaskedAs400() {
		Consult c = toColleague(U1);
		as(pharmacist);
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		ConsultServiceImpl s = service;
		ConsultDao failing = new ConsultDao() {

			@Override
			public Consult lock(Consult x) {
				return x;
			}

			@Override
			public ConsultEvent saveEvent(ConsultEvent ev) {
				return ev;
			}

			@Override
			public Consult getByResponseEncounter(Encounter enc) {
				return null;
			}

			@Override
			public Consult saveAndFlush(Consult x) {
				throw new ConstraintViolationException("fk", new SQLIntegrityConstraintViolationException(
				        "Cannot add or update a child row: agenticmrs_consult_answered_by_fk"), null);
			}
		};
		s.setDao(failing);
		try {
			s.answer(c, e.getUuid(), false);
			fail("expected the DB error");
		}
		catch (ConstraintViolationException expected) {
			// not a 400: only the response-encounter unique key is reported as "already answers"
		}
	}

	@Test
	public void request_clientUuid_mustBeAUuid() {
		for (String bad : new String[] { "c1", "client-1", "5b1f0c2e7d2a4c1b9e3f0000000000c1",
		        "5b1f0c2e-7d2a-4c1b-9e3f-0000000000c", "5b1f0c2e-7d2a-4c1b-9e3f-0000000000cg",
		        "{5b1f0c2e-7d2a-4c1b-9e3f-0000000000c1}", "1234AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }) {
			assertTrue(bad, expect400Message(() -> toColleague(bad)).contains("must be a UUID"));
		}
		assertTrue(rows.isEmpty());
		assertEquals(U1.toUpperCase(), toColleague(U1.toUpperCase()).getUuid()); // hex digits, either case
		assertNotNull(toColleague(null).getUuid()); // none given: the server mints one
		assertTrue(ConsultServiceImpl.isUuid(rows.get(1).getUuid()));
	}

	@Test
	public void voidedPatient_consultsUnlisted_andTransitionsRefused() {
		Consult c = toColleague(U1);
		Consult svc = toService(U2, "svc-pharmacy");
		as(pharmacist);
		service.accept(svc);
		patient.setVoided(true);
		assertTrue(service.getForMeAsAssignee(null, 0, 0).isEmpty());
		assertEquals(0L, service.countForMeAsAssignee(null));
		assertTrue(service.allowedActions(c).isEmpty());
		Encounter e = note(patient, pharmacist, pharmacistP, later(1), VISIT_NOTE);
		for (Call call : new Call[] { () -> service.accept(c), () -> service.accept(svc), () -> service.decline(c, "x"),
		        () -> service.answer(c, e.getUuid(), true) }) {
			assertTrue(expect400Message(call).contains("voided"));
		}
		as(doctor);
		assertTrue(service.getForMeAsRequester(null, 0, 0).isEmpty());
		assertEquals(0L, service.countForPatient(patient, null));
		assertTrue(expect400Message(() -> service.withdraw(c, null)).contains("voided"));
		assertTrue(expect400Message(() -> service.close(c)).contains("voided"));
		assertEquals(Consult.REQUESTED, c.getStatus());
		assertEquals(Consult.ACCEPTED, svc.getStatus());
		// unvoided again: back in the lists
		patient.setVoided(false);
		assertEquals(Arrays.asList(c, svc), service.getForMeAsRequester(null, 0, 0));
	}
}
