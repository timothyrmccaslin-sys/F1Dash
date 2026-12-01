//! Session-time interpolation for gaps and along-track distance.
//! All filters are functions of session time so scrub / jump / pause are exact.

pub const EASE_MS: f64 = 300.0;
pub const BIG_GAP_S: f64 = 6.0;
pub const BIG_RATE: f64 = 0.9; // seconds of gap per second of session time

/// Interpolate gap-to-leader (seconds) at session time `now` (ms).
/// `t` / `gap_s` are non-null sample knots, sorted by time.
/// Pit-ins and implausibly large steps are not smeared across the whole
/// interval; they hold, then ease over the last ~0.3 s of session time.
pub fn interp_gap(t: &[f64], gap_s: &[f64], pits: &[f64], now: f64) -> Option<f64> {
    let n = t.len().min(gap_s.len());
    if n == 0 {
        return None;
    }
    if now <= t[0] {
        return Some(gap_s[0]);
    }
    if now >= t[n - 1] {
        return Some(gap_s[n - 1]);
    }
    let i = match t[..n].binary_search_by(|x| x.partial_cmp(&now).unwrap_or(std::cmp::Ordering::Equal))
    {
        Ok(i) => return Some(gap_s[i]),
        Err(j) => j.saturating_sub(1).min(n - 2),
    };
    let t0 = t[i];
    let t1 = t[i + 1];
    let g0 = gap_s[i];
    let g1 = gap_s[i + 1];
    let dt_s = ((t1 - t0) / 1000.0).max(1e-6);
    let dg = (g1 - g0).abs();
    let pit_in = pits.iter().any(|p| *p > t0 && *p <= t1);
    let discontinuous = pit_in || dg > BIG_GAP_S || dg / dt_s > BIG_RATE;
    if !discontinuous {
        let a = ((now - t0) / (t1 - t0).max(1e-9)).clamp(0.0, 1.0);
        return Some(g0 + a * (g1 - g0));
    }
    let ease_t0 = (t1 - EASE_MS).max(t0);
    if now < ease_t0 {
        return Some(g0);
    }
    let a = ((now - ease_t0) / (t1 - ease_t0).max(1.0)).clamp(0.0, 1.0);
    let a = a * a * (3.0 - 2.0 * a);
    Some(g0 + a * (g1 - g0))
}

/// Make along-track distance nearly monotone by unfolding wrap-arounds.
pub fn unwrap_s(s: &[f64], lap_len: f64) -> Vec<f64> {
    if s.is_empty() {
        return Vec::new();
    }
    let len = lap_len.max(1e-6);
    let half = len * 0.5;
    let mut out = Vec::with_capacity(s.len());
    out.push(s[0]);
    for i in 1..s.len() {
        let mut d = s[i] - s[i - 1];
        while d > half {
            d -= len;
        }
        while d < -half {
            d += len;
        }
        out.push(out[i - 1] + d);
    }
    out
}

/// Very light 3-tap smoothing on unwrapped s (about one 1 Hz sample).
pub fn smooth_unwrapped(s: &mut [f64]) {
    if s.len() < 3 {
        return;
    }
    let orig = s.to_vec();
    for i in 1..s.len() - 1 {
        s[i] = 0.12 * orig[i - 1] + 0.76 * orig[i] + 0.12 * orig[i + 1];
    }
}

/// Camera follow gain: dt-based, shorter tau at higher playback speeds so
/// 16× does not crawl. `dt_ms` is display-time milliseconds.
pub fn cam_alpha(dt_ms: f64, speed: f64) -> f64 {
    if !(dt_ms > 0.0) {
        return 1.0;
    }
    let tau = 0.12 / speed.clamp(0.5, 16.0);
    (1.0 - (-dt_ms / 1000.0 / tau).exp()).clamp(0.0, 1.0)
}

/// Hold window for OpenF1 position flicker (session ms).
pub const POS_HOLD_MS: f64 = 2500.0;
pub const FALL_WINDOW_MS: f64 = 15_000.0;
pub const FALL_PLACES: u8 = 3;

/// If the value at `now` started a run that will revert to the previous
/// value before `hold_ms` has elapsed, return the previous (stable) value.
/// Otherwise return the current value immediately — no added lag.
pub fn stable_run(times: &[f64], values: &[u8], now: f64, hold_ms: f64) -> u8 {
    let n = times.len().min(values.len());
    if n == 0 {
        return 0;
    }
    let i = match times[..n].binary_search_by(|x| x.partial_cmp(&now).unwrap_or(std::cmp::Ordering::Equal))
    {
        Ok(i) => i.min(n - 1),
        Err(i) => i.saturating_sub(1).min(n - 1),
    };
    let curr = values[i];
    let mut j = i;
    while j > 0 && values[j - 1] == curr {
        j -= 1;
    }
    if j == 0 {
        return curr;
    }
    let prev = values[j - 1];
    let deadline = times[j] + hold_ms;
    if now >= deadline {
        return curr;
    }
    let mut k = i;
    while k + 1 < n && times[k + 1] <= deadline {
        k += 1;
        if values[k] == prev {
            return prev;
        }
    }
    curr
}

/// True if official position will worsen by `places` or more within `window_ms`.
pub fn will_fall(times: &[f64], pos: &[u8], now: f64, window_ms: f64, places: u8) -> bool {
    let n = times.len().min(pos.len());
    if n == 0 {
        return false;
    }
    let i = match times[..n].binary_search_by(|x| x.partial_cmp(&now).unwrap_or(std::cmp::Ordering::Equal))
    {
        Ok(i) => i.min(n - 1),
        Err(i) => i.saturating_sub(1).min(n - 1),
    };
    let curr = pos[i];
    if curr == 0 {
        return false;
    }
    let end = now + window_ms;
    let mut worst = curr;
    let mut k = i;
    while k + 1 < n && times[k + 1] <= end {
        k += 1;
        if pos[k] > worst {
            worst = pos[k];
        }
    }
    worst >= curr.saturating_add(places)
}

#[cfg(test)]
mod tests {

    use super::*;

    #[test]
    fn linear_between_samples() {
        let t = [0.0, 5000.0];
        let g = [1.0, 2.0];
        let v = interp_gap(&t, &g, &[], 2500.0).unwrap();
        assert!((v - 1.5).abs() < 1e-9);
        assert!((interp_gap(&t, &g, &[], 0.0).unwrap() - 1.0).abs() < 1e-9);
        assert!((interp_gap(&t, &g, &[], 5000.0).unwrap() - 2.0).abs() < 1e-9);
    }

    #[test]
    fn pit_does_not_smear() {
        let t = [0.0, 10000.0];
        let g = [10.0, 40.0];
        let pits = [3000.0];
        let v = interp_gap(&t, &g, &pits, 5000.0).unwrap();
        assert!((v - 10.0).abs() < 1e-9, "held, got {v}");
        let v = interp_gap(&t, &g, &pits, 10000.0).unwrap();
        assert!((v - 40.0).abs() < 1e-9);
        let v = interp_gap(&t, &g, &pits, 10000.0 - 150.0).unwrap();
        assert!(v > 10.0 && v < 40.0, "mid-ease, got {v}");
    }

    #[test]
    fn large_step_holds_then_eases() {
        let t = [0.0, 20000.0];
        let g = [5.0, 25.0];
        let v = interp_gap(&t, &g, &[], 10000.0).unwrap();
        assert!((v - 5.0).abs() < 1e-9);
    }

    #[test]
    fn unwrap_wraps_forward() {
        let s = vec![0.9, 0.95, 0.05, 0.1];
        let u = unwrap_s(&s, 1.0);
        assert!((u[2] - 1.05).abs() < 1e-9);
        assert!((u[3] - 1.1).abs() < 1e-9);
    }

    #[test]
    fn cam_alpha_faster_at_16x() {
        let a1 = cam_alpha(16.6, 1.0);
        let a16 = cam_alpha(16.6, 16.0);
        assert!(a16 > a1);
        assert!(cam_alpha(0.0, 1.0) >= 1.0 - 1e-9);
    }

    #[test]
    fn pos_flicker_is_ignored_immediately() {
        // VER 5→4 at 1700877, back to 5 at 1703114 (2.237 s later)
        let times = [1_600_000.0, 1_700_877.0, 1_703_114.0, 1_800_000.0];
        let vals = [5, 4, 5, 5];
        assert_eq!(stable_run(&times, &vals, 1_700_877.0, POS_HOLD_MS), 5);
        assert_eq!(stable_run(&times, &vals, 1_702_000.0, POS_HOLD_MS), 5);
        assert_eq!(stable_run(&times, &vals, 1_703_114.0, POS_HOLD_MS), 5);
        assert_eq!(stable_run(&times, &vals, 1_800_000.0, POS_HOLD_MS), 5);
    }

    #[test]
    fn held_overtake_is_used_immediately() {
        // HAM 2→1 at 1659177, stays P1 for well over the hold window
        let times = [1_600_000.0, 1_659_177.0, 1_789_044.0];
        let vals = [2, 1, 2];
        assert_eq!(stable_run(&times, &vals, 1_659_177.0, POS_HOLD_MS), 1);
        assert_eq!(stable_run(&times, &vals, 1_662_000.0, POS_HOLD_MS), 1);
        assert_eq!(stable_run(&times, &vals, 1_600_000.0, POS_HOLD_MS), 2);
    }

    #[test]
    fn cascading_pit_drop_is_falling() {
        // LEC 7→15 over ~11 s around a pit
        let times = [
            1_812_545.0, 1_813_750.0, 1_814_024.0, 1_814_674.0, 1_815_264.0,
            1_816_798.0, 1_818_125.0, 1_823_758.0,
        ];
        let pos = [8, 9, 10, 11, 12, 13, 14, 15];
        // just as the slide starts, official pos is already 8 (from 7)
        assert!(will_fall(&[1_812_000.0, 1_812_545.0], &[7, 8], 1_812_545.0, FALL_WINDOW_MS, FALL_PLACES)
            || will_fall(
                &{
                    let mut t = vec![1_800_000.0];
                    t.extend_from_slice(&times);
                    t
                },
                &{
                    let mut p = vec![7];
                    p.extend_from_slice(&pos);
                    p
                },
                1_812_545.0,
                FALL_WINDOW_MS,
                FALL_PLACES,
            ));
    }
}
