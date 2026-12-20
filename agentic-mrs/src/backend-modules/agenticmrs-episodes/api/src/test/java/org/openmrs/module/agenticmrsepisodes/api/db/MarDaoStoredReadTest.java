/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;

import org.hibernate.FlushMode;
import org.hibernate.Session;
import org.hibernate.SessionFactory;
import org.hibernate.StatelessSession;
import org.hibernate.Transaction;
import org.hibernate.query.NativeQuery;
import org.junit.Test;
import org.openmrs.api.db.hibernate.DbSessionFactory;

/**
 * SEC-1580 / SEC-1581: the stored state of an encounter being saved is read WITHOUT the caller's Hibernate session
 * (whose unflushed REST changes must not be flushed or committed): a stateless session on its own connection, its own
 * transaction rolled back. Mock Hibernate: the caller's session fails on flush, getTransaction, beginTransaction and
 * refresh; queries on it (the fallback for a row created in the caller's own open transaction) must be FlushMode
 * MANUAL before they run.
 */
public class MarDaoStoredReadTest {

	final List<String> log = new ArrayList<String>();

	/** Rows the separate connection sees (null = no committed row). */
	Object[] committed = { "mar-type", new Date(1766200741000L), 1, 2, 70, null, Boolean.FALSE };

	/** Rows the caller's own transaction sees (fallback). */
	Object[] own = { "own-type", new Date(1766200741000L), 1, 2, 70, null, Boolean.FALSE };

	FlushMode queryMode;

	Object query(final String sql, final Object[] row, final String who) {
		return Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { NativeQuery.class }, (p, m, a) -> {
			    if ("setHibernateFlushMode".equals(m.getName())) {
				    queryMode = (FlushMode) a[0];
				    return p;
			    }
			    if ("list".equals(m.getName())) {
				    String tag = sql.equals(MarDao.SAVED_ENCOUNTER_SQL) ? "encounter"
				            : sql.equals(MarDao.SAVED_OBS_SQL) ? "obs" : sql.equals(MarDao.SAVED_PROVIDERS_SQL) ? "providers" : sql;
				    log.add(who + (who.equals("caller") ? " " + queryMode : "") + " " + tag);
				    if (who.equals("caller") && queryMode != FlushMode.MANUAL) {
					    throw new AssertionError("a query on the caller's session without FlushMode MANUAL auto-flushes");
				    }
				    List<Object> out = new ArrayList<Object>();
				    if (row == null) {
					    return out;
				    }
				    if (sql.equals(MarDao.SAVED_ENCOUNTER_SQL)) {
					    out.add(row);
				    } else if (sql.equals(MarDao.SAVED_OBS_SQL)) {
					    out.addAll(Arrays.asList(11, 12));
				    } else {
					    out.add(new Object[] { 5, 6, 7 });
				    }
				    return out;
			    }
			    return m.getReturnType().isInstance(p) ? p : null;
		    });
	}

	final Session caller = (Session) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] { Session.class },
	    (p, m, a) -> {
		    switch (m.getName()) {
			    case "createSQLQuery":
			    case "createNativeQuery":
				    queryMode = null;
				    return query((String) a[0], own, "caller");
			    case "hashCode":
				    return 1;
			    default:
				    throw new AssertionError("caller's session: " + m.getName() + " must not be called here");
		    }
	    });

	StatelessSession stateless() {
		log.add("open");
		final boolean[] active = { false };
		final Transaction tx = (Transaction) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { Transaction.class }, (p, m, a) -> {
			    if ("isActive".equals(m.getName())) {
				    return active[0];
			    }
			    log.add("tx " + m.getName());
			    active[0] = false;
			    return null;
		    });
		return (StatelessSession) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { StatelessSession.class }, (p, m, a) -> {
			    if ("beginTransaction".equals(m.getName())) {
				    log.add("begin");
				    active[0] = true;
				    return tx;
			    }
			    if ("createNativeQuery".equals(m.getName())) {
				    return query((String) a[0], committed, "separate");
			    }
			    if ("close".equals(m.getName())) {
				    log.add("close");
				    return null;
			    }
			    throw new AssertionError("stateless: " + m.getName());
		    });
	}

	final SessionFactory factory = (SessionFactory) Proxy.newProxyInstance(getClass().getClassLoader(),
	    new Class<?>[] { SessionFactory.class }, (p, m, a) -> {
		    if ("getCurrentSession".equals(m.getName())) {
			    return caller;
		    }
		    if ("openStatelessSession".equals(m.getName())) {
			    return stateless();
		    }
		    throw new AssertionError("factory: " + m.getName());
	    });

	MarDao dao() {
		MarDao d = new MarDao();
		d.setSessionFactory(new DbSessionFactory(factory));
		return d;
	}

	@Test
	public void stored_row_is_read_on_a_separate_connection_never_the_callers_session() {
		MarDao.SavedEncounter s = dao().savedEncounter(900, true);
		assertEquals("mar-type", s.typeUuid);
		assertEquals(Integer.valueOf(2), s.visitId);
		assertEquals(new java.util.HashSet<Integer>(Arrays.asList(11, 12)), s.obsIds);
		assertEquals(new java.util.HashSet<String>(Arrays.asList("5:6:7")), s.providers);
		assertEquals("own transaction, read only (rolled back), closed; the caller's session untouched",
		    Arrays.asList("open", "begin", "separate encounter", "separate obs", "separate providers", "tx rollback", "close"),
		    log);
	}

	@Test
	public void a_row_created_in_the_callers_open_transaction_is_read_there_with_flush_mode_manual() {
		committed = null; // not committed yet: the separate connection cannot see it
		MarDao.SavedEncounter s = dao().savedEncounter(900, false);
		assertEquals("own-type", s.typeUuid);
		assertEquals(Arrays.asList("open", "begin", "separate encounter", "tx rollback", "close", "caller MANUAL encounter"),
		    log);
	}

	@Test
	public void no_row_anywhere_is_a_new_record() {
		committed = null;
		own = null;
		assertNull(dao().savedEncounter(900, true));
		assertNull(dao().savedEncounter(null, true));
	}

	@Test
	public void the_separate_session_is_closed_even_when_the_read_fails() {
		committed = new Object[] { 42 }; // a broken row: ClassCastException while reading it
		try {
			dao().savedEncounter(900, false);
		}
		catch (RuntimeException expected) {
			// propagated (a 500 rather than a guess)
		}
		assertEquals(Arrays.asList("open", "begin", "separate encounter", "tx rollback", "close"), log);
	}
}
