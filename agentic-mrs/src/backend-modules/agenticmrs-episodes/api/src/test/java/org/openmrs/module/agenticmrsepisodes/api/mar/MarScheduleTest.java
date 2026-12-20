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
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.List;

import org.junit.Test;

/**
 * The due-list computation on the real knowledgebase rules (Asia/Kolkata ward times, CMS windows): OD, BD, TDS, QID,
 * q4h, q6h, PRN, STAT, plus the slot statuses.
 */
public class MarScheduleTest {

	static final MarConfig C = MarTestKb.config();

	static Date d(String local) {
		return Date.from(LocalDateTime.parse(local).atZone(C.zone).toInstant());
	}

	static List<String> hhmm(List<Date> dates) {
		List<String> out = new ArrayList<String>();
		for (Date x : dates) {
			out.add(DateTimeFormatter.ofPattern("MM-dd HH:mm").format(x.toInstant().atZone(C.zone)));
		}
		return out;
	}

	static List<Date> day(MarSchedule.Plan p) {
		return MarSchedule.slots(C, p, d("2026-12-18T00:00"), null, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
	}

	@Test
	public void od_once_daily_at_0800_window_2h() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Once daily", 1d, false, false, false);
		assertEquals(MarSchedule.Kind.SCHEDULED, p.kind);
		assertEquals("OD", p.key);
		assertEquals(120, p.windowMinutes); // CMS: daily or less often ±2 h
		assertFalse(p.timeCritical);
		assertEquals(Collections.singletonList("12-19 08:00"), hhmm(day(p)));
	}

	@Test
	public void bd_twice_daily_window_1h() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Twice daily", 2d, false, false, false);
		assertEquals("BD", p.key);
		assertEquals(60, p.windowMinutes); // more often than daily, at most every 4 h: ±1 h
		assertEquals(12d, p.intervalHours, 1e-9);
		assertEquals(Arrays.asList("12-19 08:00", "12-19 20:00"), hhmm(day(p)));
	}

	@Test
	public void tds_thrice_daily() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Thrice daily", 3d, false, false, false);
		assertEquals("TDS", p.key);
		assertEquals(60, p.windowMinutes);
		assertEquals(Arrays.asList("12-19 08:00", "12-19 14:00", "12-19 20:00"), hhmm(day(p)));
	}

	@Test
	public void qid_and_q6h_differ_although_both_are_4_a_day() {
		MarSchedule.Plan qid = MarSchedule.plan(C, "Four times daily", 4d, false, false, false);
		MarSchedule.Plan q6h = MarSchedule.plan(C, "Every six hours", 4d, false, false, false);
		assertEquals(Arrays.asList("12-19 06:00", "12-19 12:00", "12-19 18:00", "12-19 22:00"), hhmm(day(qid)));
		assertEquals(Arrays.asList("12-19 00:00", "12-19 06:00", "12-19 12:00", "12-19 18:00"), hhmm(day(q6h)));
		assertEquals(60, q6h.windowMinutes);
		// an unknown name with 4 a day falls back to QID (knowledgebase frequency_per_day_fallback)
		assertEquals("QID", MarSchedule.plan(C, "Some local name", 4d, false, false, false).key);
	}

	@Test
	public void q4h_is_not_time_critical_but_more_often_is() {
		MarSchedule.Plan q4h = MarSchedule.plan(C, "Every four hours", 6d, false, false, false);
		assertEquals(Arrays.asList("12-19 02:00", "12-19 06:00", "12-19 10:00", "12-19 14:00", "12-19 18:00",
		    "12-19 22:00"), hhmm(day(q4h)));
		assertEquals(60, q4h.windowMinutes); // "not more often than every 4 h" = ±1 h
		assertFalse(q4h.timeCritical);
		MarSchedule.Plan q2h = MarSchedule.plan(C, "Every two hours", 12d, false, false, false);
		assertTrue("more often than every 4 h = time-critical (ISMP 2011)", q2h.timeCritical);
		assertEquals(30, q2h.windowMinutes);
		assertEquals(12, day(q2h).size());
	}

	@Test
	public void time_critical_list_narrows_the_window() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Once daily", 1d, false, false, true);
		assertTrue(p.timeCritical);
		assertEquals(30, p.windowMinutes);
	}

	@Test
	public void prn_has_no_slots_but_an_interval_and_a_daily_limit() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Every six hours", 4d, true, false, false);
		assertEquals(MarSchedule.Kind.PRN, p.kind);
		assertEquals(6d, p.intervalHours, 1e-9);
		assertEquals(4, p.maxPer24h);
		assertTrue(day(p).isEmpty());
		List<MarSchedule.Record> rs = new ArrayList<MarSchedule.Record>();
		rs.add(new MarSchedule.Record("r1", MarSchedule.GIVEN, d("2026-12-19T06:10"), null, "Asha N"));
		rs.add(new MarSchedule.Record("r0", MarSchedule.NOT_GIVEN, d("2026-12-19T07:00"), null, "Asha N"));
		MarSchedule.PrnState s = MarSchedule.prn(p, rs, d("2026-12-19T09:00"));
		assertEquals("r1", s.last.uuid);
		assertEquals(1, s.givenLast24h);
		assertEquals(d("2026-12-19T12:10"), s.nextAllowedAt);
		assertFalse(s.limitReached);
		for (String t : new String[] { "2026-12-19T00:05", "2026-12-18T18:00", "2026-12-18T08:30" }) {
			rs.add(new MarSchedule.Record("x" + t, MarSchedule.GIVEN, d(t), null, null));
		}
		assertEquals("08:30 yesterday is outside the 24 h", 3, MarSchedule.prn(p, rs, d("2026-12-19T09:00")).givenLast24h);
		assertFalse(MarSchedule.prn(p, rs, d("2026-12-19T09:00")).limitReached);
		rs.add(new MarSchedule.Record("y", MarSchedule.GIVEN, d("2026-12-18T12:00"), null, null));
		assertTrue(MarSchedule.prn(p, rs, d("2026-12-19T09:00")).limitReached);
	}

	@Test
	public void stat_is_one_slot_at_the_start() {
		Date start = d("2026-12-19T09:17");
		MarSchedule.Plan byUrgency = MarSchedule.plan(C, null, null, false, true, false);
		MarSchedule.Plan byFreq = MarSchedule.plan(C, "Immediately", null, false, false, false);
		for (MarSchedule.Plan p : new MarSchedule.Plan[] { byUrgency, byFreq }) {
			assertEquals(MarSchedule.Kind.ONE_TIME, p.kind);
			assertEquals(30, p.windowMinutes);
			List<Date> s = MarSchedule.slots(C, p, start, null, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
			assertEquals(Collections.singletonList("12-19 09:17"), hhmm(s));
		}
		List<MarSchedule.Slot> st = MarSchedule.status(C, byUrgency, start, null, d("2026-12-19T00:00"),
		    d("2026-12-19T23:59"), d("2026-12-19T10:00"), new ArrayList<MarSchedule.Record>());
		assertEquals(MarSchedule.OVERDUE, st.get(0).status);
	}

	@Test
	public void slots_respect_start_and_stop() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Thrice daily", 3d, false, false, false);
		List<Date> s = MarSchedule.slots(C, p, d("2026-12-19T08:10"), d("2026-12-19T20:00"), d("2026-12-19T00:00"),
		    d("2026-12-19T23:59"));
		assertEquals("08:00 is before the order started; 20:00 is the stop time (exclusive)",
		    Collections.singletonList("12-19 14:00"), hhmm(s));
		assertTrue(MarSchedule.isSlot(C, p, d("2026-12-19T08:10"), null, d("2026-12-19T14:00")));
		assertFalse(MarSchedule.isSlot(C, p, d("2026-12-19T08:10"), null, d("2026-12-19T08:00")));
		assertFalse(MarSchedule.isSlot(C, p, d("2026-12-19T08:10"), null, d("2026-12-19T15:00")));
	}

	@Test
	public void weekly_every_seven_days() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Weekly", 1d / 7d, false, false, false);
		assertEquals("every_n_days", p.key);
		assertEquals(7, p.everyNDays);
		List<Date> s = MarSchedule.slots(C, p, d("2026-12-01T07:00"), null, d("2026-12-01T00:00"),
		    d("2026-12-20T00:00"));
		assertEquals(Arrays.asList("12-01 08:00", "12-08 08:00", "12-15 08:00"), hhmm(s));
		assertEquals(120, p.windowMinutes);
	}

	@Test
	public void unknown_frequency_has_no_set_times() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Before meals", null, false, false, false);
		assertEquals(MarSchedule.Kind.UNSCHEDULED, p.kind);
		assertTrue(day(p).isEmpty());
	}

	@Test
	public void statuses_later_soon_now_overdue_and_recorded() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Four times daily", 4d, false, false, false); // 06 12 18 22, ±60
		Date start = d("2026-12-18T00:00");
		List<MarSchedule.Record> rs = new ArrayList<MarSchedule.Record>();
		rs.add(new MarSchedule.Record("a", MarSchedule.NOT_GIVEN, d("2026-12-19T06:05"), d("2026-12-19T06:00"), "N1"));
		rs.add(new MarSchedule.Record("b", MarSchedule.GIVEN, d("2026-12-19T06:50"), d("2026-12-19T06:00"), "N1"));
		List<MarSchedule.Slot> s = MarSchedule.status(C, p, start, null, d("2026-12-19T00:00"), d("2026-12-19T23:59"),
		    d("2026-12-19T13:30"), rs);
		assertEquals(4, s.size());
		assertEquals("Given wins over an earlier Not given", MarSchedule.GIVEN, s.get(0).status);
		assertEquals("b", s.get(0).record.uuid);
		assertEquals("12:00 ±60, now 13:30", MarSchedule.OVERDUE, s.get(1).status);
		assertFalse(s.get(1).notRecorded);
		assertEquals("18:00 window opens 17:00; due soon from 16:00", MarSchedule.LATER, s.get(2).status);
		assertEquals(MarSchedule.LATER, s.get(3).status);
		s = MarSchedule.status(C, p, start, null, d("2026-12-19T00:00"), d("2026-12-19T23:59"), d("2026-12-19T16:30"),
		    rs);
		assertEquals(MarSchedule.DUE_SOON, s.get(2).status);
		s = MarSchedule.status(C, p, start, null, d("2026-12-19T00:00"), d("2026-12-19T23:59"), d("2026-12-19T17:10"),
		    rs);
		assertEquals(MarSchedule.DUE_NOW, s.get(2).status);
		assertTrue("12:00 still empty when the 18:00 window is open = not recorded", s.get(1).notRecorded);
		rs.add(new MarSchedule.Record("h", MarSchedule.HELD, d("2026-12-19T17:15"), d("2026-12-19T18:00"), "N2"));
		s = MarSchedule.status(C, p, start, null, d("2026-12-19T00:00"), d("2026-12-19T23:59"), d("2026-12-19T17:20"),
		    rs);
		assertEquals(MarSchedule.HELD, s.get(2).status);
		assertNull(s.get(3).record);
	}

	@Test
	public void next_slot_crosses_midnight() {
		MarSchedule.Plan p = MarSchedule.plan(C, "Twice daily", 2d, false, false, false);
		Date next = MarSchedule.nextSlot(C, p, d("2026-12-18T00:00"), null, d("2026-12-19T20:00"));
		assertEquals(d("2026-12-20T08:00"), next);
	}
}
