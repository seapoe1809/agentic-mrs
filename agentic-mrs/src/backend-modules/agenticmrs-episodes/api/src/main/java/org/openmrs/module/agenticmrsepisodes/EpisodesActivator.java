/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import org.openmrs.api.context.Context;
import org.openmrs.module.BaseModuleActivator;
import org.openmrs.module.DaemonToken;
import org.openmrs.module.DaemonTokenAware;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialExpiryRunner;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.LegacyExpiryTaskGuard;
import org.openmrs.util.OpenmrsUtil;
import org.openmrs.util.PrivilegeConstants;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Module lifecycle hook. 1.8.2 (SEC-1782): at start, a credential storage folder GP outside the application data
 * directory is reported; the credentialing service then refuses every upload and download until it is fixed. 1.8.3:
 * starts / stops the module-owned daily credential expiry job ({@link CredentialExpiryRunner}) with the module's
 * daemon token. 1.9.3: also keeps the retired 1.8.0 core scheduler row unscheduled ({@link LegacyExpiryTaskGuard}),
 * because core 2.9 re-schedules it at every start.
 */
public class EpisodesActivator extends BaseModuleActivator implements DaemonTokenAware {

	private static final Logger log = LoggerFactory.getLogger(EpisodesActivator.class);

	private static volatile DaemonToken daemonToken;

	@Override
	public void setDaemonToken(DaemonToken token) {
		daemonToken = token;
	}

	/** 1.9.4: the module's daemon token (null before core hands it over); used by CredentialingServiceImpl#asSystem. */
	public static DaemonToken daemonToken() {
		return daemonToken;
	}

	private static final LegacyExpiryTaskGuard LEGACY_GUARD = new LegacyExpiryTaskGuard();

	@Override
	public void willStop() {
		stopExpiryJob();
		stopLegacyGuard();
	}

	@Override
	public void stopped() {
		stopExpiryJob();
		stopLegacyGuard();
	}

	protected LegacyExpiryTaskGuard legacyGuard() {
		return LEGACY_GUARD;
	}

	void startLegacyGuard() {
		try {
			legacyGuard().start(daemonToken);
		}
		catch (RuntimeException e) {
			log.error("legacy credential expiry row guard not started: {}", e.getClass().getSimpleName());
		}
	}

	void stopLegacyGuard() {
		try {
			legacyGuard().stop();
		}
		catch (RuntimeException e) {
			// nothing to stop
		}
	}

	void startExpiryJob() {
		try {
			CredentialExpiryRunner r = runner();
			if (r != null) {
				r.start(daemonToken);
			}
		}
		catch (RuntimeException e) {
			log.error("credential expiry job not scheduled: {}", e.getClass().getSimpleName());
		}
	}

	void stopExpiryJob() {
		try {
			CredentialExpiryRunner r = runner();
			if (r != null) {
				r.stop();
			}
		}
		catch (RuntimeException e) {
			// context already gone: the bean's destroy-method stops it
		}
	}

	protected CredentialExpiryRunner runner() {
		return Context.getRegisteredComponent(CredentialExpiryRunner.BEAN, CredentialExpiryRunner.class);
	}

	@Override
	public void started() {
		startExpiryJob();
		startLegacyGuard();
		try {
			Context.addProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
			String v = Context.getAdministrationService().getGlobalProperty(CredentialingService.GP_STORAGE_DIR);
			if (v != null && !v.trim().isEmpty()
			        && CredentialingServiceImpl.allowedStoreRoot(OpenmrsUtil.getApplicationDataDirectoryAsFile(), v) == null) {
				log.error("{} is outside the OpenMRS application data directory: credential uploads and downloads are "
				        + "refused until it is emptied or set to a folder inside it (SEC-1782)",
				    CredentialingService.GP_STORAGE_DIR);
			}
		}
		catch (RuntimeException e) {
			log.warn("could not check {} at start: {}", CredentialingService.GP_STORAGE_DIR, e.getClass().getSimpleName());
		}
		finally {
			try {
				Context.removeProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
			}
			catch (RuntimeException ignored) {
				// no user context at start: nothing to remove
			}
		}
	}
}
