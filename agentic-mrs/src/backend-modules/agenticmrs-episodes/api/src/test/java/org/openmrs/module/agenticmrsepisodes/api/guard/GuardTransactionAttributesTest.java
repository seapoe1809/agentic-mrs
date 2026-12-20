/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;

import org.junit.Test;
import org.openmrs.Encounter;
import org.openmrs.EncounterType;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.impl.MarServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionAttribute;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;

/**
 * 1.7.3 (SEC-1580/1581): the advice runs before core's transaction, on the request's session in FlushMode MANUAL; a
 * read-write transaction begun by a guard call is what flushed (and committed) the caller's REST changes on 1.7.2.
 * Here the real {@code @Transactional} attributes, as Spring's AnnotationTransactionAttributeSource reads them for
 * the module's TransactionProxyFactoryBean, and a transaction manager that fails on any read-write begin / commit.
 */
public class GuardTransactionAttributesTest {

	final AnnotationTransactionAttributeSource source = new AnnotationTransactionAttributeSource();

	TransactionAttribute attr(Class<?> iface, Class<?> impl, String name, Class<?>... args) throws Exception {
		Method m = iface.getMethod(name, args);
		return source.getTransactionAttribute(m, impl);
	}

	void noTransaction(TransactionAttribute a, String what) {
		assertEquals(what + ": SUPPORTS (never begins a transaction)", TransactionDefinition.PROPAGATION_SUPPORTS,
		    a.getPropagationBehavior());
		assertTrue(what + ": read-only (a joined commit never flushes for it)", a.isReadOnly());
	}

	@Test
	public void guard_path_methods_never_begin_a_transaction() throws Exception {
		noTransaction(attr(MarService.class, MarServiceImpl.class, "classifyEncounterSave", Encounter.class),
		    "classifyEncounterSave");
		noTransaction(attr(MarService.class, MarServiceImpl.class, "isDoseRecord", Encounter.class), "isDoseRecord");
		noTransaction(attr(MarService.class, MarServiceImpl.class, "checkObsOutsideDose", Obs.class),
		    "checkObsOutsideDose");
		noTransaction(attr(MarService.class, MarServiceImpl.class, "checkVoid", Encounter.class, String.class),
		    "checkVoid");
		noTransaction(attr(MarService.class, MarServiceImpl.class, "refuse", String.class), "refuse");
		noTransaction(attr(SupervisorService.class, SupervisorServiceImpl.class, "checkEncounterSave", Encounter.class),
		    "SupervisorService.checkEncounterSave");
		noTransaction(attr(SupervisorService.class, SupervisorServiceImpl.class, "checkNewOrder", Order.class,
		    Encounter.class), "SupervisorService.checkNewOrder");
	}

	@Test
	public void a_new_dose_runs_checks_and_cores_save_in_one_read_write_transaction() throws Exception {
		TransactionAttribute a = attr(MarService.class, MarServiceImpl.class, "enforceNewDose", Encounter.class,
		    MarService.DoseSave.class);
		assertEquals(TransactionDefinition.PROPAGATION_REQUIRED, a.getPropagationBehavior());
		assertFalse(a.isReadOnly());
		assertTrue("a checked exception from core's save rolls back too", a.rollbackOn(new Exception("x")));
		TransactionAttribute check = attr(MarService.class, MarServiceImpl.class, "checkSave", Encounter.class);
		assertEquals("checkSave only inside the dose transaction", TransactionDefinition.PROPAGATION_MANDATORY,
		    check.getPropagationBehavior());
	}

	/** Records begin / commit; any read-write transaction outside the new-dose path fails the test. */
	static class StrictManager extends AbstractPlatformTransactionManager {

		final List<String> log = new ArrayList<String>();

		boolean active;

		@Override
		protected Object doGetTransaction() {
			return new boolean[] { active };
		}

		@Override
		protected boolean isExistingTransaction(Object transaction) {
			return ((boolean[]) transaction)[0];
		}

		@Override
		protected void doBegin(Object transaction, TransactionDefinition definition) {
			log.add("begin " + (definition.isReadOnly() ? "ro" : "rw"));
			active = true;
		}

		@Override
		protected void doCommit(DefaultTransactionStatus status) {
			log.add("commit");
		}

		@Override
		protected void doRollback(DefaultTransactionStatus status) {
			log.add("rollback");
		}

		@Override
		protected void doCleanupAfterCompletion(Object transaction) {
			active = false;
		}
	}

	@Test
	public void through_the_real_proxy_obs_and_note_checks_begin_nothing_a_new_dose_one_transaction() throws Throwable {
		StrictManager tm = new StrictManager();
		MarServiceImpl impl = new MarServiceImpl() {

			@Override
			protected org.openmrs.User currentUser() {
				return new org.openmrs.User(10);
			}

			@Override
			protected boolean isSystem(org.openmrs.User user) {
				return false;
			}

			@Override
			public void checkSave(Encounter e) {
				// R1-R15 are covered by MarServiceImplTest; here only the transaction boundary counts
			}
		};
		ProxyFactory pf = new ProxyFactory(impl);
		pf.addInterface(MarService.class);
		pf.addAdvice(new TransactionInterceptor(tm, source));
		MarService mar = (MarService) pf.getProxy();
		Obs plain = new Obs();
		mar.checkObsOutsideDose(plain);
		Encounter note = new Encounter(); // new, not a dose: no stored row is read
		EncounterType t = new EncounterType();
		t.setUuid("d7151f82-c1f3-4152-a605-2f9ea7414a79");
		note.setEncounterType(t);
		assertEquals(MarService.SAVE_OTHER, mar.classifyEncounterSave(note));
		assertEquals("no transaction for the guard checks", new ArrayList<String>(), tm.log);
		final List<String> inside = new ArrayList<String>();
		Object out = mar.enforceNewDose(new Encounter(), () -> {
			inside.add("core.saveEncounter active=" + tm.active);
			return "saved";
		});
		assertEquals("saved", out);
		assertEquals("[core.saveEncounter active=true]", inside.toString());
		assertEquals("[begin rw, commit]", tm.log.toString());
		tm.log.clear();
		try {
			mar.enforceNewDose(new Encounter(), () -> {
				throw new Exception("core failed");
			});
			fail("propagated");
		}
		catch (Exception expected) {
			assertEquals("core failed", expected.getMessage());
		}
		assertEquals("a failed core save rolls the checks back (nonce, locks)", "[begin rw, rollback]",
		    tm.log.toString());
		try {
			mar.checkSave(new Encounter());
			fail("checkSave outside the dose transaction must not run (it would commit on its own)");
		}
		catch (IllegalTransactionStateException expected) {
			// MANDATORY
		}
	}
}
