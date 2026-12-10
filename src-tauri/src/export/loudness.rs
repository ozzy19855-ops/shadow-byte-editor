//! Parses the JSON block loudnorm prints at the end of the analysis pass.

use super::compiler::Measured;
use serde_json::Value;

/// Returns `None` for silent programmes (loudnorm reports -inf).
pub fn parse(stderr: &str) -> Result<Option<Measured>, String> {
    let start = stderr.rfind('{').ok_or("loudness analysis produced no report")?;
    let end = stderr[start..].find('}').map(|e| start + e + 1).ok_or("truncated loudness report")?;
    let v: Value = serde_json::from_str(&stderr[start..end]).map_err(|e| format!("bad loudness report: {e}"))?;
    let f = |k: &str| -> Result<f64, String> {
        let s = v[k].as_str().ok_or(format!("loudness report missing {k}"))?;
        Ok(s.trim().parse::<f64>().unwrap_or(f64::NEG_INFINITY))
    };
    let m = Measured { input_i: f("input_i")?, input_tp: f("input_tp")?, input_lra: f("input_lra")?, input_thresh: f("input_thresh")?, target_offset: f("target_offset")? };
    if !m.input_i.is_finite() || !m.input_thresh.is_finite() || m.input_i < -70.0 {
        return Ok(None);
    }
    Ok(Some(Measured { input_tp: if m.input_tp.is_finite() { m.input_tp } else { -99.0 }, input_lra: if m.input_lra.is_finite() { m.input_lra } else { 0.0 }, target_offset: if m.target_offset.is_finite() { m.target_offset } else { 0.0 }, ..m }))
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn reads_report() {
        let log = "frame=1\n[Parsed_loudnorm_3 @ 0x55] \n{\n\t\"input_i\" : \"-23.10\",\n\t\"input_tp\" : \"-4.02\",\n\t\"input_lra\" : \"3.20\",\n\t\"input_thresh\" : \"-33.36\",\n\t\"output_i\" : \"-14.2\",\n\t\"output_tp\" : \"-1.0\",\n\t\"output_lra\" : \"3.1\",\n\t\"output_thresh\" : \"-24.3\",\n\t\"normalization_type\" : \"dynamic\",\n\t\"target_offset\" : \"0.12\"\n}\n";
        let m = parse(log).unwrap().unwrap();
        assert_eq!((m.input_i, m.input_tp, m.input_lra, m.input_thresh, m.target_offset), (-23.1, -4.02, 3.2, -33.36, 0.12));
    }

    #[test]
    fn silence_is_none() {
        let log = "{\"input_i\" : \"-inf\", \"input_tp\" : \"-inf\", \"input_lra\" : \"0.00\", \"input_thresh\" : \"-inf\", \"target_offset\" : \"inf\"}";
        assert!(parse(log).unwrap().is_none());
    }
}
