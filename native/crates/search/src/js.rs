//! Numbers as JavaScript works them out, so a count made here is the count the page makes.

/// `Math.hypot` as V8 has it: scaled by the largest, summed with Kahan's compensation.
pub fn hypot(v: &[f64]) -> f64 {
    let mut max = 0f64;
    let mut nan = false;
    for x in v {
        let a = x.abs();
        nan |= a.is_nan();
        if a > max {
            max = a;
        }
    }
    if max == f64::INFINITY {
        return max;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0f64, 0f64);
    for x in v {
        let n = x.abs() / max;
        let add = n * n - comp;
        let next = sum + add;
        comp = (next - sum) - add;
        sum = next;
    }
    sum.sqrt() * max
}

/// `ToInt32`, as the bit operators take a number.
pub fn to_int32(v: f64) -> i32 {
    if !v.is_finite() {
        return 0;
    }
    const TWO32: f64 = 4294967296.0;
    let m = v.trunc() % TWO32;
    (if m < 0.0 { m + TWO32 } else { m }) as u32 as i32
}

/// `Math.min(a, b)`: NaN wins.
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

/// `Math.max(a, b)`: NaN wins.
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}
