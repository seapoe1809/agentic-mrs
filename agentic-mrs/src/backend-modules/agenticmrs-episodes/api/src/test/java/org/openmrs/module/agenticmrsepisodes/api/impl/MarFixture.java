/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import org.openmrs.Allergen;
import org.openmrs.AllergenType;
import org.openmrs.Allergies;
import org.openmrs.Allergy;
import org.openmrs.Concept;
import org.openmrs.ConceptName;
import org.openmrs.Drug;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.EncounterType;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.OrderFrequency;
import org.openmrs.Patient;
import org.openmrs.PatientIdentifier;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.module.agenticmrsepisodes.api.db.MarDao;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarTestKb;

/**
 * In-memory world for the MAR rules: the REAL MarServiceImpl with its seams (user, privileges, clock, GP, allergies,
 * concepts) and its DAO replaced. Synthetic data only. The DAO fake returns record ROWS (as the SQL does), so the
 * real row → record conversion runs.
 */
class MarFixture {

	static final MarConfig CONFIG = MarTestKb.config();

	final Map<String, Object> objects = new HashMap<String, Object>();

	final Map<String, Concept> concepts = new HashMap<String, Concept>();

	final Set<String> privileges = new HashSet<String>();

	final Map<Integer, Set<String>> userPrivileges = new HashMap<Integer, Set<String>>();

	final Map<String, String> gps = new HashMap<String, String>();

	final List<MarDao.RecordRow> rows = new ArrayList<MarDao.RecordRow>();

	final List<String> calls = new ArrayList<String>();

	/** [encounterTypeId, patientId] of each records() query (SEC-1551). */
	final List<Integer[]> recordQueries = new ArrayList<Integer[]>();

	/** Stored encounter state by encounter id (SEC-1552). */
	final Map<Integer, MarDao.SavedEncounter> saved = new HashMap<Integer, MarDao.SavedEncounter>();

	final Set<String> usedNonces = new HashSet<String>();

	/** The test signing key (32 bytes); null = not configured. */
	byte[] tokenKey = MarTokens.KEY;

	final Set<String> existingEncounterUuids = new HashSet<String>();

	final List<DrugOrder> activeOrders = new ArrayList<DrugOrder>();

	final List<Encounter> adt = new ArrayList<Encounter>();

	final Map<Integer, Obs> weights = new HashMap<Integer, Obs>();

	final Map<Integer, List<Provider>> providersOf = new HashMap<Integer, List<Provider>>();

	final Map<Integer, List<User>> usersOf = new HashMap<Integer, List<User>>();

	final Map<Integer, User> users = new HashMap<Integer, User>();

	Allergies allergies = new Allergies();

	Date now = d("2026-12-19T08:10");

	boolean system;

	int ids = 5000;

	final Patient patient;

	final Visit visit;

	final Location ward = new Location(70);

	final EncounterType marType = new EncounterType();

	final User me;

	final Provider myProvider;

	final Provider otherNurse;

	final Concept oral, iv, im, sc, tablet;

	final EncounterRole administeredBy = new EncounterRole(1), secondChecker = new EncounterRole(2);

	final MarServiceImpl svc;

	MarFixture() {
		for (String u : MarConcepts.ALL) {
			concept(u, "c" + u.substring(u.length() - 3));
		}
		oral = concept("160240AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "Oral administration");
		iv = concept("160242AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "Intravenous administration");
		im = concept("160243AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "Intramuscular administration");
		sc = concept("160245AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "Subcutaneous administration");
		tablet = concept("1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "Tablet");
		administeredBy.setUuid(MarConcepts.ROLE_ADMINISTERED_BY);
		secondChecker.setUuid(MarConcepts.ROLE_SECOND_CHECKER);
		objects.put(administeredBy.getUuid(), administeredBy);
		objects.put(secondChecker.getUuid(), secondChecker);
		marType.setUuid(MarConcepts.ENCOUNTER_TYPE);
		marType.setEncounterTypeId(74);
		objects.put(marType.getUuid(), marType);
		ward.setUuid("ward-uuid");
		patient = patient(1, "Zzmar", "Testpatient", "10002T-4", "1980-01-01T00:00");
		visit = new Visit(1);
		visit.setPatient(patient);
		me = user(10, "Asha", "Nurse", true);
		myProvider = providersOf.get(10).get(0);
		user(11, "Ravi", "Nurse", true);
		otherNurse = providersOf.get(11).get(0);
		privileges.add(MarConcepts.PRIV_ADMINISTER);
		privileges.add("Get Orders");
		privileges.add("Get Observations");
		privileges.add("Get Patients");
		gps.put(MarConfig.GP, MarTestKb.json(null));
		allergies.confirmNoKnownAllergies();
		svc = new MarServiceImpl() {

			@Override
			protected User currentUser() {
				return me;
			}

			@Override
			protected boolean isSystem(User user) {
				return system;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}

			@Override
			protected boolean userHasPrivilege(User user, String privilege) {
				Set<String> s = userPrivileges.get(user.getUserId());
				return s != null && s.contains(privilege);
			}

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected String globalProperty(String name) {
				return gps.get(name);
			}

			@Override
			protected Allergies allergies(Patient p) {
				calls.add("allergies");
				return allergies;
			}

			@Override
			protected Concept concept(String uuid) {
				return concepts.get(uuid);
			}

			@Override
			protected byte[] labelTokenKey() {
				return tokenKey;
			}

			/** A refused save rolls back its transaction, so the nonce it used is free again (as in the DB). */
			@Override
			public void checkSave(Encounter e) {
				Set<String> before = new HashSet<String>(usedNonces);
				try {
					super.checkSave(e);
				}
				catch (RuntimeException x) {
					usedNonces.retainAll(before);
					throw x;
				}
			}
		};
		svc.setDao(new FakeDao());
	}

	static Date d(String local) {
		return Date.from(LocalDateTime.parse(local).atZone(CONFIG.zone).toInstant());
	}

	Concept concept(String uuid, String name) {
		Concept c = new Concept(++ids);
		c.setUuid(uuid);
		c.addName(new ConceptName(name, Locale.ENGLISH));
		concepts.put(uuid, c);
		objects.put(uuid, c);
		return c;
	}

	Patient patient(int id, String given, String family, String identifier, String birth) {
		Patient p = new Patient(id);
		p.setUuid("patient-" + id);
		p.addName(new PersonName(given, null, family));
		PatientIdentifier pi = new PatientIdentifier();
		pi.setIdentifier(identifier);
		p.addIdentifier(pi);
		p.setBirthdate(d(birth));
		return p;
	}

	User user(int id, String given, String family, boolean administers) {
		Person person = new Person(id);
		person.setUuid("person-" + id);
		person.addName(new PersonName(given, null, family));
		User u = new User(id);
		u.setPerson(person);
		Provider p = new Provider(id);
		p.setUuid("prov-" + id);
		p.setPerson(person);
		providersOf.put(id, new ArrayList<Provider>(java.util.Collections.singletonList(p)));
		usersOf.put(id, new ArrayList<User>(java.util.Collections.singletonList(u)));
		users.put(id, u);
		Set<String> privs = new HashSet<String>();
		if (administers) {
			privs.add(MarConcepts.PRIV_ADMINISTER);
		}
		userPrivileges.put(id, privs);
		return u;
	}

	/** A drug order (synthetic). */
	DrugOrder order(int id, String drugName, String strength, String freqName, Double fpd, String activated) {
		Concept dc = concept("drugconcept-" + id, drugName.split(" ")[0]);
		Drug drug = new Drug(id);
		drug.setUuid("drug-" + id);
		drug.setName(drugName);
		drug.setStrength(strength);
		drug.setConcept(dc);
		drug.setDosageForm(tablet);
		DrugOrder o = new DrugOrder(id);
		o.setUuid("order-" + id);
		o.setPatient(patient);
		o.setDrug(drug);
		o.setConcept(dc);
		o.setDose(1d);
		o.setDoseUnits(tablet);
		o.setRoute(oral);
		if (freqName != null) {
			OrderFrequency f = new OrderFrequency();
			Concept fc = concept("freq-" + id, freqName);
			f.setConcept(fc);
			f.setFrequencyPerDay(fpd);
			o.setFrequency(f);
		}
		o.setDateActivated(d(activated));
		o.setAsNeeded(false);
		objects.put(o.getUuid(), o);
		activeOrders.add(o);
		return o;
	}

	/** A dose record as the REST conversion leaves it (obs group + members, order on the group only). */
	Encounter dose(DrugOrder o, String outcome, String actual, String scheduled) {
		Encounter e = new Encounter();
		e.setUuid(UUID.randomUUID().toString());
		e.setEncounterType(marType);
		e.setVisit(visit);
		e.setLocation(ward);
		e.setEncounterDatetime(d(actual));
		Obs g = new Obs();
		g.setConcept(concepts.get(MarConcepts.GROUP));
		g.setOrder(o);
		e.addObs(g);
		e.setPatient(patient); // after the obs, as a REST body may order its keys
		coded(e, MarConcepts.OUTCOME, outcome);
		if (MarConcepts.GIVEN.equals(outcome)) {
			numeric(e, MarConcepts.DOSE_GIVEN, 1d);
		}
		if (scheduled != null) {
			Obs s = member(e, MarConcepts.SCHEDULED_TIME);
			s.setValueDatetime(d(scheduled));
		}
		return e;
	}

	static Obs group(Encounter e) {
		for (Obs o : e.getAllObs(true)) {
			if (MarConcepts.GROUP.equals(o.getConcept().getUuid())) {
				return o;
			}
		}
		return null;
	}

	Obs member(Encounter e, String uuid) {
		Obs m = new Obs();
		m.setConcept(concepts.get(uuid));
		group(e).addGroupMember(m);
		return m;
	}

	static Obs find(Encounter e, String uuid) {
		Obs g = group(e);
		for (Obs m : g.getGroupMembers(true)) {
			if (uuid.equals(m.getConcept().getUuid())) {
				return m;
			}
		}
		return null;
	}

	Encounter coded(Encounter e, String q, String answer) {
		member(e, q).setValueCoded(concepts.get(answer));
		return e;
	}

	Encounter text(Encounter e, String q, String text) {
		member(e, q).setValueText(text);
		return e;
	}

	Encounter numeric(Encounter e, String q, double v) {
		Obs existing = find(e, q);
		(existing != null ? existing : member(e, q)).setValueNumeric(v);
		return e;
	}

	Encounter provider(Encounter e, Provider p, EncounterRole role) {
		EncounterProvider ep = new EncounterProvider();
		ep.setProvider(p);
		ep.setEncounterRole(role);
		e.getEncounterProviders().add(ep);
		return e;
	}

	/** A record already saved (two SQL rows: outcome + scheduled time). */
	void record(DrugOrder o, String outcome, String actual, String scheduled, int creator) {
		int gid = ++ids;
		MarDao.RecordRow a = new MarDao.RecordRow();
		a.groupId = gid;
		a.orderId = o.getOrderId();
		a.encounterUuid = "rec-" + gid;
		a.actual = d(actual);
		a.creator = creator;
		a.questionId = concepts.get(MarConcepts.OUTCOME).getConceptId();
		a.coded = concepts.get(outcome).getConceptId();
		rows.add(a);
		if (scheduled != null) {
			MarDao.RecordRow b = new MarDao.RecordRow();
			b.groupId = gid;
			b.orderId = o.getOrderId();
			b.encounterUuid = a.encounterUuid;
			b.actual = a.actual;
			b.creator = creator;
			b.questionId = concepts.get(MarConcepts.SCHEDULED_TIME).getConceptId();
			b.datetime = d(scheduled);
			rows.add(b);
		}
	}

	void allergy(Concept allergen) {
		Allergy a = new Allergy();
		a.setAllergen(new Allergen(AllergenType.DRUG, allergen, null));
		allergies.add(a);
	}

	void weight(double kg, String when) {
		Obs w = new Obs();
		w.setValueNumeric(kg);
		w.setObsDatetime(d(when));
		weights.put(patient.getPersonId(), w);
	}

	class FakeDao extends MarDao {

		@Override
		public <T> T find(Class<T> type, String uuid) {
			Object o = objects.get(uuid);
			return type.isInstance(o) ? type.cast(o) : null;
		}

		@Override
		public boolean encounterUuidExists(String uuid) {
			return existingEncounterUuids.contains(uuid);
		}

		@Override
		public DrugOrder lockDrugOrder(String uuid) {
			calls.add("lock " + uuid);
			return find(DrugOrder.class, uuid);
		}

		@Override
		public List<RecordRow> records(Collection<Integer> orderIds, Integer groupConceptId,
		        Collection<Integer> questionIds, Integer encounterTypeId, Integer patientId, boolean lock) {
			calls.add("records lock=" + lock);
			recordQueries.add(new Integer[] { encounterTypeId, patientId });
			List<RecordRow> out = new ArrayList<RecordRow>();
			for (RecordRow r : rows) {
				if (orderIds.contains(r.orderId)) {
					out.add(r);
				}
			}
			return out;
		}

		@Override
		public SavedEncounter savedEncounter(Integer id, boolean details) {
			calls.add("saved " + id + (details ? " details" : ""));
			return saved.get(id);
		}

		@Override
		public boolean useNonce(String nonce, Integer userId, Date issuedAt, Date at, Date purgeBefore) {
			calls.add("nonce " + nonce);
			return usedNonces.add(nonce);
		}

		@Override
		public List<DrugOrder> getActiveDrugOrders(Patient p, Date at) {
			List<DrugOrder> out = new ArrayList<DrugOrder>();
			for (DrugOrder o : activeOrders) {
				if (MarServiceImpl.samePatient(o.getPatient(), p)) {
					out.add(o);
				}
			}
			return out;
		}

		/** All of the patient's orders in {@code activeOrders} (stopped ones too); the service filters by time. */
		@Override
		public List<DrugOrder> getDrugOrdersSince(Patient p, Date since, Date at) {
			return getActiveDrugOrders(p, at);
		}

		@Override
		public DrugOrder previousDrugOrder(org.openmrs.Order child) {
			calls.add("previous " + child.getUuid());
			org.openmrs.Order p = child.getPreviousOrder();
			return p instanceof DrugOrder ? (DrugOrder) p : null;
		}

		@Override
		public Obs latestObs(Person person, String conceptUuid, Date at) {
			return weights.get(person.getPersonId());
		}

		@Override
		public List<Encounter> adtEncountersOfActiveVisits(Collection<String> typeUuids, int max) {
			return adt;
		}

		@Override
		public List<Provider> getProvidersOf(Person person) {
			List<Provider> p = providersOf.get(person.getPersonId());
			return p == null ? new ArrayList<Provider>() : p;
		}

		@Override
		public List<User> getUsersOf(Person person) {
			List<User> u = usersOf.get(person.getPersonId());
			return u == null ? new ArrayList<User>() : u;
		}

		@Override
		public User getUser(Integer userId) {
			return users.get(userId);
		}
	}

	/** Records the encounter's current state as the stored row (MarDao.savedEncounter). */
	MarDao.SavedEncounter store(Encounter e) {
		MarDao.SavedEncounter st = new MarDao.SavedEncounter();
		st.typeUuid = e.getEncounterType() == null ? null : e.getEncounterType().getUuid();
		st.datetime = e.getEncounterDatetime();
		st.patientId = e.getPatient() == null ? null : e.getPatient().getPatientId();
		st.visitId = e.getVisit() == null ? null : e.getVisit().getVisitId();
		st.locationId = e.getLocation() == null ? null : e.getLocation().getLocationId();
		st.formId = e.getForm() == null ? null : e.getForm().getFormId();
		st.voided = Boolean.TRUE.equals(e.getVoided());
		for (Obs o : MarServiceImpl.allObs(e)) {
			if (!Boolean.TRUE.equals(o.getVoided())) {
				st.obsIds.add(o.getObsId());
			}
		}
		for (org.openmrs.EncounterProvider ep : e.getEncounterProviders()) {
			if (!Boolean.TRUE.equals(ep.getVoided())) {
				st.providers.add(ep.getEncounterProviderId() + ":"
				        + (ep.getProvider() == null ? null : ep.getProvider().getProviderId()) + ":"
				        + (ep.getEncounterRole() == null ? null : ep.getEncounterRole().getEncounterRoleId()));
			}
		}
		saved.put(e.getEncounterId(), st);
		return st;
	}

	/** obs 118 as the phone sends it: the loose label signed for the signed-in user, issued now, for this order. */
	String signed(DrugOrder o, String looseLabel) {
		return MarTokens.signed(looseLabel, me.getUuid(), now.getTime() / 1000L, o.getUuid(), patient.getUuid());
	}

	static Set<String> set(String... s) {
		return new LinkedHashSet<String>(java.util.Arrays.asList(s));
	}
}
