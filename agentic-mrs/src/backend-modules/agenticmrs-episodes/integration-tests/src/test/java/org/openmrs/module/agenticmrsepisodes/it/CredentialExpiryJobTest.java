/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialExpiryRunner;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingDao;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.ExpiryRun;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 1.8.3: the expiry job's run-now path on the REAL core transaction manager (Hibernate) and the REAL global property
 * write (proxy privileges, GP created when missing): the service runs inside a transaction, the last-run record is
 * stored, and the once-per-day guard then reads it back. The credentialing tables are not mapped in this core test
 * context, so the module DAO returns no past-expiry rows. Synthetic data only.
 */
public class CredentialExpiryJobTest extends BaseModuleWebContextSensitiveTest {

	@Autowired
	@Qualifier("transactionManager")
	PlatformTransactionManager transactionManager;

	@Test
	public void runNow_realTransaction_realLastRunRecord_thenTheGuardSeesIt() {
		assertNull(Context.getAdministrationService().getGlobalProperty(CredentialingService.GP_EXPIRY_LAST_RUN));
		final List<Boolean> inTx = new ArrayList<Boolean>();
		final CredentialingServiceImpl service = new CredentialingServiceImpl() {

			@Override
			protected boolean hasPrivilege(String privilege) {
				return true; // the admin with View + Manage Credentials (not core privileges: those are lent)
			}

			@Override
			public ExpiryRun runExpiryJob(String trigger, boolean force) {
				inTx.add(TransactionSynchronizationManager.isActualTransactionActive());
				return super.runExpiryJob(trigger, force);
			}
		};
		service.setDao(new CredentialingDao() {

			@Override
			public List<Credential> getCredentialsPastExpiry(Date today) {
				return Collections.emptyList();
			}
		});
		CredentialExpiryRunner runner = new CredentialExpiryRunner() {

			@Override
			protected CredentialingService service() {
				return service;
			}
		};
		runner.setTransactionManager(transactionManager);

		ExpiryRun r = runner.runNow();
		assertTrue(r.ran);
		assertEquals("manual", r.trigger);
		assertEquals(0, r.expired);
		assertEquals("01:30", r.runTime, "no expiry_run_time configured: the default");
		assertEquals(Collections.singletonList(true), inTx);
		String v = Context.getAdministrationService().getGlobalProperty(CredentialingService.GP_EXPIRY_LAST_RUN);
		assertTrue(v.matches("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d manual expired=0 providers=0"), v);
		assertEquals("alreadyRanToday",
		    service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false).outcome);
	}
}
