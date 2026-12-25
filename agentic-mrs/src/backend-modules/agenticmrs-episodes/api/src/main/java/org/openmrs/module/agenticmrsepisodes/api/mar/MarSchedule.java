/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * The deterministic dose schedule (TASK-0074, ADR 0018): which times a drug order is due, the CMS window of each
 * time, and the status of each slot against the doses already recorded. Pure functions of the order facts, the
 * {@link MarConfig} and "now", so the due list ({@code GET /agenticmrs/mar}) and the save guard use the same answer.
 * <ul>
 * <li><b>Kind:</b> PRN when the order is "as needed"; ONE_TIME for STAT urgency or a one-time frequency (STAT, Once);
 * SCHEDULED when the frequency name (or, failing that, its frequency per day) maps to standard ward times, or the
 * frequency is less often than daily (every n days at {@code less_than_daily_time}); else UNSCHEDULED ("no set
 * times": free-text dosing or an unknown frequency).</li>
 * <li><b>Window</b> (CMS S&amp;C 12-05, 2011): time-critical (knowledgebase list) ±30 min; more often than every 4 h
 * = time-critical ±30 min (ISMP 2011); more often than daily, at most every 4 h ±60 min; daily or less often ±120
 * min. One-time doses: due from the start, overdue after {@code windows_minutes.stat}.</li>
 * </ul>
 */
public final class MarSchedule {

	private MarSchedule() {
	}

	public enum Kind {
		SCHEDULED, PRN, ONE_TIME, UNSCHEDULED
	}

	public static final String GIVEN = "given";

	public static final String NOT_GIVEN = "not_given";

	public static final String HELD = "held";

	public static final String OVERDUE = "overdue";

	public static final String DUE_NOW = "due_now";

	public static final String DUE_SOON = "due_soon";

	public static final String LATER = "later";

	public static final String PRN = "prn";

	public static final String NO_SET_TIMES = "no_set_times";

	/** How an order is scheduled. */
	public static class Plan {

		public Kind kind;

		/** Key of standard_times ("BD", "q6h" ...), "every_n_days", a one-time key, or null. */
		public String key;

		public List<LocalTime> times = Collections.emptyList();

		/** Every n days (less often than daily); 0 otherwise. */
		public int everyNDays;

		/** Dosing interval in hours (24 / frequency per day); 0 when unknown. */
		public double intervalHours;

		public int windowMinutes;

		public boolean timeCritical;

		/** PRN: the most doses in 24 h (floor of the frequency per day); 0 = no limit known. */
		public int maxPer24h;
	}

	/** A dose already recorded against the order (not voided). */
	public static class Record {

		public final String uuid;

		/** {@link #GIVEN}, {@link #NOT_GIVEN} or {@link #HELD}. */
		public final String outcome;

		public final Date actual;

		/** The slot it fills (scheduled orders), else null. */
		public final Date scheduled;

		public final String by;

		/** BUG-0352: the order the record was saved on (uuid, order number); set by the service, null in pure tests. */
		public String orderUuid, orderNumber;

		/** BUG-0352: saved on an earlier order of the revision chain (Renew / Change dose) of the order it is shown for. */
		public boolean earlierOrder;

		public Record(String uuid, String outcome, Date actual, Date scheduled, String by) {
			this.uuid = uuid;
			this.outcome = outcome;
			this.actual = actual;
			this.scheduled = scheduled;
			this.by = by;
		}
	}

	/** One scheduled (or one-time) dose time and its status. */
	public static class Slot {

		public Date scheduled;

		public Date windowStart;

		public Date windowEnd;

		public String status;

		/** Overdue and the next slot is already open: the dose was never recorded. */
		public boolean notRecorded;

		public Record record;

		/**
		 * BUG-0360: a past slot of an earlier order of the revision chain (Renew / Change dose) with no record, shown on
		 * the renewed order's item; a dose for it is stored on that order ({@link #orderUuid}). Set by the service.
		 */
		public boolean earlierOrder;

		/** BUG-0360: the order the slot belongs to when {@link #earlierOrder}; null = the item's own order. */
		public String orderUuid, orderNumber;

		/**
		 * BUG-0361: the earlier order itself when {@link #earlierOrder} (its dose, dose units and route are shown on the
		 * slot, REST {@code slots[].dose} / {@code doseUnits} / {@code route}); null = the item's own order. Set by the
		 * service.
		 */
		public org.openmrs.DrugOrder sourceOrder;

		/**
		 * BUG-0364: a slot of an earlier order of the chain that was still in its window at the renewal / change and is
		 * now the item's own slot (not {@link #earlierOrder}; the item's order, dose and checks). Internal (not in
		 * REST: the slot reads as any own slot). Set by the service. DRAFT (ADR 0018 amendment 2026-12-23 d).
		 */
		public boolean openAtRenewal;
	}

	/** PRN summary. */
	public static class PrnState {

		public Record last;

		public int givenLast24h;

		public int maxPer24h;

		public Date nextAllowedAt;

		public boolean limitReached;
	}

	// ── plan ───────────────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * @param frequencyName the order frequency's concept name (any case), or null
	 * @param frequencyPerDay the order frequency's frequency per day, or null
	 * @param timeCriticalByList the drug is on the knowledgebase time-critical list
	 */
	public static Plan plan(MarConfig c, String frequencyName, Double frequencyPerDay, boolean asNeeded,
	        boolean statUrgency, boolean timeCriticalByList) {
		Plan p = new Plan();
		double fpd = frequencyPerDay == null ? 0d : frequencyPerDay;
		String key = frequencyName == null ? null : c.frequencyMap.get(frequencyName.trim().toLowerCase(Locale.ROOT));
		if (key == null && fpd > 0) {
			key = c.fpdFallback.get(MarConfig.fpdKey(fpd));
		}
		if (asNeeded) {
			p.kind = Kind.PRN;
			p.key = key;
			p.intervalHours = fpd > 0 ? 24d / fpd : 0d;
			p.maxPer24h = fpd > 0 ? (int) Math.floor(fpd + 1e-9) : 0;
			return p;
		}
		if (statUrgency || (key != null && c.oneTimeKeys.contains(key))) {
			p.kind = Kind.ONE_TIME;
			p.key = key == null ? "STAT" : key;
			p.windowMinutes = c.windowStat;
			return p;
		}
		if (key != null && c.standardTimes.containsKey(key)) {
			p.kind = Kind.SCHEDULED;
			p.key = key;
			p.times = c.standardTimes.get(key);
			p.intervalHours = fpd > 0 ? 24d / fpd : 24d / p.times.size();
		} else if (fpd > 0 && fpd < 1) {
			p.kind = Kind.SCHEDULED;
			p.key = "every_n_days";
			p.everyNDays = (int) Math.max(2, Math.round(1d / fpd));
			p.times = Collections.singletonList(c.lessThanDailyTime);
			p.intervalHours = 24d * p.everyNDays;
		} else {
			p.kind = Kind.UNSCHEDULED;
			p.key = key;
			p.intervalHours = fpd > 0 ? 24d / fpd : 0d;
			return p;
		}
		boolean moreOftenThanQ4h = p.intervalHours < c.timeCriticalMoreOftenThanHours - 1e-9;
		p.timeCritical = timeCriticalByList || moreOftenThanQ4h;
		if (timeCriticalByList) {
			p.windowMinutes = c.windowTimeCritical;
		} else if (moreOftenThanQ4h) {
			p.windowMinutes = c.windowMoreOftenThanQ4h;
		} else if (p.intervalHours < 24d - 1e-9) {
			p.windowMinutes = c.windowMoreThanDaily;
		} else {
			p.windowMinutes = c.windowDailyOrLess;
		}
		return p;
	}

	// ── slots ──────────────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Scheduled times in [from, to] while the order is active (start inclusive, stop exclusive). One-time orders have
	 * one slot at the start. PRN / UNSCHEDULED have none.
	 */
	public static List<Date> slots(MarConfig c, Plan p, Date start, Date stop, Date from, Date to) {
		List<Date> out = new ArrayList<Date>();
		if (start == null || from == null || to == null || from.after(to)) {
			return out;
		}
		if (p.kind == Kind.ONE_TIME) {
			if (!start.before(from) && !start.after(to) && (stop == null || start.before(stop))) {
				out.add(truncate(start));
			}
			return out;
		}
		if (p.kind != Kind.SCHEDULED) {
			return out;
		}
		LocalDate d0 = Instant.ofEpochMilli(Math.max(from.getTime(), start.getTime())).atZone(c.zone).toLocalDate()
		        .minusDays(1);
		LocalDate d1 = to.toInstant().atZone(c.zone).toLocalDate().plusDays(1);
		LocalDate first = null;
		if (p.everyNDays > 0) {
			LocalDate sd = start.toInstant().atZone(c.zone).toLocalDate();
			first = ZonedDateTime.of(sd, p.times.get(0), c.zone).toInstant().isBefore(start.toInstant()) ? sd.plusDays(1)
			        : sd;
		}
		for (LocalDate d = d0; !d.isAfter(d1); d = d.plusDays(1)) {
			if (first != null) {
				long n = ChronoUnit.DAYS.between(first, d);
				if (n < 0 || n % p.everyNDays != 0) {
					continue;
				}
			}
			for (LocalTime t : p.times) {
				Date s = Date.from(ZonedDateTime.of(d, t, c.zone).toInstant());
				if (s.before(truncateUp(start)) || (stop != null && !s.before(stop)) || s.before(from) || s.after(to)) {
					continue;
				}
				out.add(s);
			}
		}
		Collections.sort(out);
		return out;
	}

	/** Is {@code scheduled} (to the minute) one of the order's slots? */
	public static boolean isSlot(MarConfig c, Plan p, Date start, Date stop, Date scheduled) {
		if (scheduled == null) {
			return false;
		}
		Date s = truncate(scheduled);
		for (Date x : slots(c, p, start, stop, new Date(s.getTime() - 60000L), new Date(s.getTime() + 60000L))) {
			if (x.getTime() == s.getTime()) {
				return true;
			}
		}
		return false;
	}

	/** The slot after {@code slot}, or null. */
	public static Date nextSlot(MarConfig c, Plan p, Date start, Date stop, Date slot) {
		long span = (long) (Math.max(p.intervalHours, 1d) * 3600000L) * 2 + 86400000L;
		for (Date x : slots(c, p, start, stop, new Date(slot.getTime() + 60000L), new Date(slot.getTime() + span))) {
			return x;
		}
		return null;
	}

	// ── status ─────────────────────────────────────────────────────────────────────────────────────────────────

	/** Status of each slot in [from, to] against the records (newest record wins among not-given / held). */
	public static List<Slot> status(MarConfig c, Plan p, Date start, Date stop, Date from, Date to, Date now,
	        List<Record> records) {
		List<Slot> out = new ArrayList<Slot>();
		List<Date> times = slots(c, p, start, stop, from, to);
		for (int i = 0; i < times.size(); i++) {
			Date s = times.get(i);
			Slot slot = new Slot();
			slot.scheduled = s;
			long w = p.windowMinutes * 60000L;
			slot.windowStart = new Date(s.getTime() - w);
			slot.windowEnd = new Date(s.getTime() + w);
			slot.record = recordFor(p, s, records);
			if (slot.record != null) {
				slot.status = slot.record.outcome;
			} else if (now.before(new Date(slot.windowStart.getTime() - c.dueSoonMinutes * 60000L))) {
				slot.status = LATER;
			} else if (now.before(slot.windowStart)) {
				slot.status = DUE_SOON;
			} else if (!now.after(slot.windowEnd)) {
				slot.status = DUE_NOW;
			} else {
				slot.status = OVERDUE;
				Date next = i + 1 < times.size() ? times.get(i + 1) : nextSlot(c, p, start, stop, s);
				slot.notRecorded = next != null && !now.before(new Date(next.getTime() - w));
			}
			out.add(slot);
		}
		return out;
	}

	static Record recordFor(Plan p, Date slot, List<Record> records) {
		Record best = null;
		for (Record r : records) {
			boolean mine = p.kind == Kind.ONE_TIME
			        || (r.scheduled != null && truncate(r.scheduled).getTime() == slot.getTime());
			if (!mine) {
				continue;
			}
			if (GIVEN.equals(r.outcome)) {
				return r;
			}
			if (best == null || (r.actual != null && best.actual != null && r.actual.after(best.actual))) {
				best = r;
			}
		}
		return best;
	}

	/** PRN: last Given, Givens in the 24 h before {@code at}, the next time allowed by the interval. */
	public static PrnState prn(Plan p, List<Record> records, Date at) {
		PrnState s = new PrnState();
		s.maxPer24h = p.maxPer24h;
		long dayAgo = at.getTime() - 86400000L;
		for (Record r : records) {
			if (!GIVEN.equals(r.outcome) || r.actual == null || r.actual.after(at)) {
				continue;
			}
			if (s.last == null || r.actual.after(s.last.actual)) {
				s.last = r;
			}
			if (r.actual.getTime() > dayAgo) {
				s.givenLast24h++;
			}
		}
		if (s.last != null && p.intervalHours > 0) {
			s.nextAllowedAt = new Date(s.last.actual.getTime() + (long) (p.intervalHours * 3600000L));
		}
		s.limitReached = s.maxPer24h > 0 && s.givenLast24h >= s.maxPer24h;
		return s;
	}

	static Date truncate(Date d) {
		return new Date(d.getTime() - Math.floorMod(d.getTime(), 60000L));
	}

	static Date truncateUp(Date d) {
		long r = Math.floorMod(d.getTime(), 60000L);
		return r == 0 ? d : new Date(d.getTime() - r + 60000L);
	}
}
