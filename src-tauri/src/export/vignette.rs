//! Vignette masks for the export, matching `vignetteAlpha` in src/engine/effects.ts.

use std::path::Path;

pub const INNER: f64 = 0.4;

pub fn alpha(strength: f64, r: f64) -> f64 {
    let x = ((r - INNER) / (1.0 - INNER)).clamp(0.0, 1.0);
    strength * x * x * (3.0 - 2.0 * x)
}

/// Writes a black RGBA mask whose alpha darkens toward the corners.
pub fn write_mask(path: &Path, w: u32, h: u32, strength: f64) -> Result<(), String> {
    let mut data = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let u = 2.0 * (x as f64 + 0.5) / w as f64 - 1.0;
            let v = 2.0 * (y as f64 + 0.5) / h as f64 - 1.0;
            let r = (u * u + v * v).sqrt() / std::f64::consts::SQRT_2;
            data.extend_from_slice(&[0, 0, 0, (alpha(strength, r) * 255.0).round() as u8]);
        }
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let file = std::fs::File::create(path).map_err(|e| e.to_string())?;
    let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().and_then(|mut wr| wr.write_image_data(&data)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn falloff() {
        assert_eq!(super::alpha(0.5, 0.2), 0.0);
        assert!((super::alpha(0.5, 1.0) - 0.5).abs() < 1e-12);
        assert!((super::alpha(1.0, 0.7) - 0.5).abs() < 1e-12);
    }
}
