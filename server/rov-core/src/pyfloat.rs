//! Python and numpy numeric behaviour that responses depend on: `round(x, n)`, stable sorts and argsort.

/// Python's `round(x, ndigits)`: rounds the exact binary value half-to-even, then returns the nearest double.
pub fn py_round(x: f64, ndigits: usize) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    // Enough fraction digits to print the double exactly (at most 1074 for subnormals).
    let exp = x.abs().log2().floor() as i64;
    let digits = (52 - exp).clamp(ndigits as i64 + 1, 1100) as usize;
    let exact = format!("{:.*}", digits, x.abs());
    let (int_part, frac) = exact.split_once('.').unwrap_or((&exact, ""));
    let keep = &frac[..ndigits];
    let rest = &frac[ndigits..];
    let first = rest.as_bytes().first().copied().unwrap_or(b'0');
    let tail_nonzero = rest.bytes().skip(1).any(|b| b != b'0');
    let mut num: Vec<u8> = format!("{int_part}{keep}").into_bytes();
    let last_odd = num.last().is_some_and(|d| (d - b'0') % 2 == 1);
    let round_up = first > b'5' || (first == b'5' && (tail_nonzero || last_odd));
    if round_up {
        let mut i = num.len();
        loop {
            if i == 0 {
                num.insert(0, b'1');
                break;
            }
            i -= 1;
            if num[i] == b'9' {
                num[i] = b'0';
            } else {
                num[i] += 1;
                break;
            }
        }
    }
    let s = String::from_utf8(num).unwrap_or_default();
    let (ip, fp) = s.split_at(s.len() - ndigits);
    let text = if ndigits == 0 { ip.to_string() } else { format!("{ip}.{fp}") };
    let v: f64 = text.parse().unwrap_or(0.0);
    if x < 0.0 { -v } else { v }
}

macro_rules! impl_pairwise_sum {
    ($fn_name:ident, $ty:ty) => {
        pub fn $fn_name(a: &[$ty]) -> $ty {
            let n = a.len();
            if n < 8 {
                let mut r: $ty = 0.0;
                for &x in a {
                    r += x;
                }
                r
            } else if n <= 128 {
                let mut r = [0.0 as $ty; 8];
                r.copy_from_slice(&a[..8]);
                let mut i = 8;
                while i < n - (n % 8) {
                    for j in 0..8 {
                        r[j] += a[i + j];
                    }
                    i += 8;
                }
                let mut res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
                for &x in &a[i..] {
                    res += x;
                }
                res
            } else {
                let mut n2 = n / 2;
                n2 -= n2 % 8;
                $fn_name(&a[..n2]) + $fn_name(&a[n2..])
            }
        }
    };
}

impl_pairwise_sum!(pairwise_sum_f32, f32);
impl_pairwise_sum!(pairwise_sum_f64, f64);

/// `np.sum(row)` for a float32 row: the reduction starts from 0 and adds the pairwise sum.
pub fn np_sum_f32(a: &[f32]) -> f32 {
    0.0f32 + pairwise_sum_f32(a)
}

/// numpy's float64 pairwise summation, used by `arr.sum()` on a contiguous float64 row.
pub fn np_sum_f64(a: &[f64]) -> f64 {
    0.0f64 + pairwise_sum_f64(a)
}

/// `np.argsort(v)[::-1]`: indices by value, largest first; equal values keep the higher index first.
pub fn argsort_desc(v: &[f32]) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..v.len()).collect();
    idx.sort_by(|&a, &b| v[a].total_cmp(&v[b]));
    idx.reverse();
    idx
}

/// `np.argmax(v)`: first index of the maximum.
pub fn argmax(v: &[f32]) -> usize {
    let mut best = 0;
    for (i, &x) in v.iter().enumerate() {
        if x > v[best] {
            best = i;
        }
    }
    best
}

/// `float(arr.max())` for a float32 row.
pub fn max_f32(v: &[f32]) -> f32 {
    v.iter().copied().fold(f32::NEG_INFINITY, f32::max)
}

/// Python `max(a, b)`: keeps `a` unless `b` is strictly greater.
pub fn py_max(a: f64, b: f64) -> f64 {
    if b > a { b } else { a }
}

/// Python `repr(float)`: shortest round-trip digits, plain notation for exponents -5 < e < 16, else `1e+16` style.
pub fn py_repr(x: f64) -> String {
    if x.is_nan() {
        return "nan".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "inf".into() } else { "-inf".into() };
    }
    let sci = format!("{:e}", x.abs());
    let (mant, exp) = sci.split_once('e').unwrap();
    let e: i32 = exp.parse().unwrap();
    let sign = if x.is_sign_negative() { "-" } else { "" };
    if !(-5 < e && e < 16) {
        return format!("{sign}{mant}e{}{:02}", if e < 0 { '-' } else { '+' }, e.abs());
    }
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    if e >= 0 {
        let int_len = e as usize + 1;
        if digits.len() <= int_len {
            format!("{sign}{digits}{}.0", "0".repeat(int_len - digits.len()))
        } else {
            format!("{sign}{}.{}", &digits[..int_len], &digits[int_len..])
        }
    } else {
        format!("{sign}0.{}{digits}", "0".repeat((-e - 1) as usize))
    }
}

/// Python 3.12+ built-in `sum()` over floats (Neumaier compensated summation, starting from 0).
pub fn py_sum<I: IntoIterator<Item = f64>>(items: I) -> f64 {
    let (mut total, mut c) = (0.0f64, 0.0f64);
    for x in items {
        let t = total + x;
        if total.abs() >= x.abs() {
            c += (total - t) + x;
        } else {
            c += (x - t) + total;
        }
        total = t;
    }
    if c != 0.0 && c.is_finite() { total + c } else { total }
}

/// Python `format(x, f".{prec}f")` (round half to even on the exact binary value).
pub fn py_fixed(x: f64, prec: usize) -> String {
    format!("{x:.prec$}")
}

#[cfg(test)]
mod tests {
    use super::{py_fixed, py_repr, py_round};

    #[test]
    fn matches_python_round() {
        assert_eq!(py_round(2.675, 2), 2.67); // binary value is below the half
        assert_eq!(py_round(0.125, 2), 0.12); // exact half rounds to even
        assert_eq!(py_round(0.375, 2), 0.38);
        assert_eq!(py_round(-1.005, 2), -1.0);
        assert_eq!(py_round(99.995, 2), 100.0); // stored just above the half
        assert_eq!(py_round(9.999, 2), 10.0);
        assert_eq!(py_round(12.3456, 2), 12.35);
    }

    #[test]
    fn repr_and_fixed_match_python() {
        let cases = [
            (0.0, "0.0"),
            (-0.0, "-0.0"),
            (1.0, "1.0"),
            (0.1, "0.1"),
            (1e-5, "1e-05"),
            (0.0001, "0.0001"),
            (1e16, "1e+16"),
            (9999999999999998.0, "9999999999999998.0"),
            (123.456, "123.456"),
            (1.5e-7, "1.5e-07"),
            (2.5e20, "2.5e+20"),
            (-3.25, "-3.25"),
            (100.0, "100.0"),
            (1e15, "1000000000000000.0"),
        ];
        for (x, want) in cases {
            assert_eq!(py_repr(x), want, "{x}");
        }
        let fixed = [
            (0.5, 0, "0"),
            (1.5, 0, "2"),
            (2.5, 0, "2"),
            (0.125, 2, "0.12"),
            (0.375, 2, "0.38"),
            (66.66666666666667, 1, "66.7"),
            (12.25, 1, "12.2"),
            (1234.5, 0, "1234"),
        ];
        for (x, p, want) in fixed {
            assert_eq!(py_fixed(x, p), want, "{x} .{p}f");
        }
    }
}
