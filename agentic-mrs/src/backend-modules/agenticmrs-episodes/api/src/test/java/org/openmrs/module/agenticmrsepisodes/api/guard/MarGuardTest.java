/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.junit.Test;
import org.openmrs.Encounter;
import org.openmrs.EncounterType;
import org.openmrs.Obs;
import org.openmrs.api.EncounterService;
import org.openmrs.api.ObsService;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.impl.MarServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.springframework.aop.framework.ProxyFactory;

/**
 * The config.xml advice class on Spring AOP proxies of EncounterService and ObsService (the mechanism core uses for
 * {@code <advice>}): dose saves / voids are checked once, core's own nested obs calls pass, any other obs-level change
 * of a dose record and any unvoid / purge are refused.
 */
public class MarGuardTest {

	final List<String> calls = new ArrayList<String>();

	/** Encounters whose stored type is Medication administration (an in-memory retype must not hide them). */
	final java.util.Set<Encounter> storedDose = new java.util.HashSet<Encounter>();

	final MarService rules = (MarService) Proxy.newProxyInstance(getClass().getClassLoader(),
	    new Class<?>[] { MarService.class }, (proxy, method, args) -> {
		    calls.add(method.getName() + (args == null ? "" : Arrays.toString(args).replaceAll("@[0-9a-f]+", "")));
		    if ("refuse".equals(method.getName())) {
			    throw new ValidationException("refused " + args[0]);
		    }
		    if ("classifyEncounterSave".equals(method.getName()) || "isDoseRecord".equals(method.getName())) {
			    // the real service reads the STORED type too; here a stored dose is marked by storedDose
			    Encounter e = (Encounter) args[0];
			    boolean dose = MarServiceImpl.isMarType(e) || this.storedDose.contains(e);
			    if ("isDoseRecord".equals(method.getName())) {
				    return dose;
			    }
			    return !dose ? MarService.SAVE_OTHER : this.storedDose.contains(e) ? MarService.SAVE_DOSE
			            : MarService.SAVE_NEW_DOSE;
		    }
		    if ("enforceNewDose".equals(method.getName())) {
			    return ((MarService.DoseSave) args[1]).proceed(); // the real one: checkSave + core's save, one transaction
		    }
		    return null;
	    });

	final MarGuard guard = new MarGuard() {

		@Override
		protected MarService rules() {
			return rules;
		}
	};

	ObsService obsService;

	final EncounterService encounterService;

	{
		ObsService obsTarget = (ObsService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { ObsService.class }, (proxy, method, args) -> {
			    calls.add("core." + method.getName());
			    return args != null && method.getReturnType().isInstance(args[0]) ? args[0] : null;
		    });
		ProxyFactory op = new ProxyFactory(obsTarget);
		op.addInterface(ObsService.class);
		op.addAdvice(guard);
		obsService = (ObsService) op.getProxy();
		EncounterService target = (EncounterService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { EncounterService.class }, (proxy, method, args) -> {
			    calls.add("core." + method.getName());
			    Encounter e = (Encounter) args[0];
			    // core: saveEncounter saves each obs, voidEncounter voids each obs, through the ObsService proxy
			    for (Obs o : e.getAllObs(true)) {
				    if ("saveEncounter".equals(method.getName())) {
					    obsService.saveObs(o, null);
				    } else if ("voidEncounter".equals(method.getName())) {
					    obsService.voidObs(o, "x");
				    }
			    }
			    return e;
		    });
		ProxyFactory ep = new ProxyFactory(target);
		ep.addInterface(EncounterService.class);
		ep.addAdvice(guard);
		encounterService = (EncounterService) ep.getProxy();
	}

	static Encounter encounter(String typeUuid) {
		Encounter e = new Encounter();
		EncounterType t = new EncounterType();
		t.setUuid(typeUuid);
		e.setEncounterType(t);
		Obs o = new Obs();
		e.addObs(o);
		return e;
	}

	@Test
	public void dose_save_is_checked_once_and_cores_obs_saves_pass() {
		Encounter e = encounter(MarConcepts.ENCOUNTER_TYPE);
		encounterService.saveEncounter(e);
		assertEquals("classifyEncounterSave", calls.get(0).replaceAll("\\[.*", ""));
		assertEquals("a new dose: checks + core's save inside enforceNewDose", "enforceNewDose",
		    calls.get(1).replaceAll("\\[.*", ""));
		assertTrue(calls.contains("core.saveEncounter"));
		assertTrue(calls.contains("core.saveObs"));
		assertEquals(1, calls.stream().filter(c -> c.startsWith("classifyEncounterSave")).count());
		assertEquals("core's nested obs saves of a dose are not re-checked", 0,
		    calls.stream().filter(c -> c.startsWith("checkObsOutsideDose")).count());
	}

	@Test
	public void other_encounter_types_get_only_the_dose_field_checks() {
		Encounter e = encounter("67a71486-1a54-468f-ac3e-7091a9a79584");
		encounterService.saveEncounter(e);
		encounterService.voidEncounter(e, "x");
		encounterService.unvoidEncounter(e);
		obsService.saveObs(e.getAllObs(true).iterator().next(), null);
		for (String c : calls) {
			String m = c.replaceAll("\\[.*", "");
			assertTrue(c, c.startsWith("core.") || m.equals("classifyEncounterSave") || m.equals("isDoseRecord")
			        || m.equals("checkObsOutsideDose"));
		}
		assertTrue("SEC-1551: every encounter save is checked", calls.get(0).startsWith("classifyEncounterSave"));
		assertTrue("SEC-1551: obs saves outside a dose are checked", calls.contains("core.saveObs")
		        && calls.stream().anyMatch(c -> c.startsWith("checkObsOutsideDose")));
		assertTrue(calls.contains("core.voidEncounter") && calls.contains("core.unvoidEncounter"));
	}

	@Test
	public void a_stored_dose_retyped_in_memory_is_still_guarded() {
		Encounter e = encounter("67a71486-1a54-468f-ac3e-7091a9a79584"); // retyped to Visit Note in memory
		storedDose.add(e);
		try {
			encounterService.unvoidEncounter(e);
			fail("must be refused");
		}
		catch (ValidationException expected) {
			assertTrue(expected.getMessage().startsWith("refused"));
		}
		encounterService.voidEncounter(e, "Entered in error");
		assertTrue("void of a stored dose runs the correction rules", calls.stream().anyMatch(c -> c.startsWith("checkVoid")));
	}

	@Test
	public void transfer_of_a_dose_is_refused() {
		Encounter e = encounter(MarConcepts.ENCOUNTER_TYPE);
		try {
			encounterService.transferEncounter(e, new org.openmrs.Patient(2));
			fail("must be refused");
		}
		catch (ValidationException expected) {
			assertTrue(expected.getMessage(), expected.getMessage().contains("moved to another patient"));
		}
		assertTrue(calls.stream().noneMatch(c -> c.startsWith("core.")));
	}

	@Test
	public void void_is_checked_with_the_reason() {
		Encounter e = encounter(MarConcepts.ENCOUNTER_TYPE);
		encounterService.voidEncounter(e, "Entered in error");
		assertTrue(calls.get(0), calls.get(0).startsWith("isDoseRecord"));
		assertTrue(calls.get(1), calls.get(1).startsWith("checkVoid") && calls.get(1).endsWith("Entered in error]"));
		assertTrue("core voids the obs inside the checked void", calls.contains("core.voidObs"));
	}

	@Test
	public void unvoid_purge_and_obs_level_changes_are_refused() {
		Encounter e = encounter(MarConcepts.ENCOUNTER_TYPE);
		Obs o = e.getAllObs(true).iterator().next();
		Runnable[] refused = { () -> encounterService.unvoidEncounter(e), () -> encounterService.purgeEncounter(e),
		        () -> obsService.saveObs(o, "edit"), () -> obsService.voidObs(o, "one field"),
		        () -> obsService.unvoidObs(o), () -> obsService.purgeObs(o) };
		for (Runnable r : refused) {
			try {
				r.run();
				fail("must be refused");
			}
			catch (ValidationException expected) {
				assertTrue(expected.getMessage().startsWith("refused"));
			}
		}
		for (String c : calls) {
			assertTrue("nothing reached core: " + c, !c.startsWith("core."));
		}
		obsService.getObs(1); // reads pass
	}
}
