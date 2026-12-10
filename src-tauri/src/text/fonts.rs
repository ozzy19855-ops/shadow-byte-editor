//! Port of `src/text/fonts.ts`, reading the same metrics table.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::LazyLock;

const TABLE_JSON: &str = include_str!("../../../src/text/fonts.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceEntry {
    pub file: String,
    pub weight: u32,
    pub ass_name: String,
    pub ass_bold: bool,
    pub upm: f64,
    pub win_ascent: f64,
    pub win_descent: f64,
}

#[derive(Debug, Clone)]
pub struct Face {
    pub family: String,
    pub ass_name: String,
    pub ass_bold: bool,
    pub upm: f64,
    pub win_ascent: f64,
    pub win_descent: f64,
}

impl Face {
    /// libass sizes text so ascent+descent equals \fs; convert CSS px to \fs.
    pub fn ass_size(&self, css_px: f64) -> f64 {
        css_px * (self.win_ascent + self.win_descent) / self.upm
    }
}

static TABLE: LazyLock<HashMap<String, Vec<FaceEntry>>> = LazyLock::new(|| serde_json::from_str(TABLE_JSON).expect("fonts.json is valid"));

pub fn normalize_family(f: &str) -> &str {
    if f == "Inter Variable" { "Inter" } else { f }
}

pub fn bundled_files() -> Vec<String> {
    TABLE.values().flatten().map(|e| e.file.clone()).collect()
}

pub fn face_for(family: &str, weight: u32) -> Face {
    let fam = normalize_family(family);
    match TABLE.get(fam).filter(|v| !v.is_empty()) {
        None => Face { family: fam.into(), ass_name: fam.into(), ass_bold: weight >= 700, upm: 2048.0, win_ascent: 1854.0, win_descent: 434.0 },
        Some(faces) => {
            let mut best = &faces[0];
            for f in faces {
                if (f.weight as i64 - weight as i64).abs() < (best.weight as i64 - weight as i64).abs() {
                    best = f;
                }
            }
            Face { family: fam.into(), ass_name: best.ass_name.clone(), ass_bold: best.ass_bold, upm: best.upm, win_ascent: best.win_ascent, win_descent: best.win_descent }
        }
    }
}
